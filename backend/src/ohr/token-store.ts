/**
 * ohr/token-store.ts — Gestione token OrangeHRM cifrati con AES-256-GCM.
 *
 * Formato storage: v1:<keyId>:<nonce_b64>:<ciphertext_b64>:<tag_b64>
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import type { DbPool } from '../db/client.js';

const ALGORITHM = 'aes-256-gcm';
const KEY_ID = 'v1';
const NONCE_LEN = 12; // 96-bit nonce per GCM

// ---------------------------------------------------------------------------
// Cifratura / decifratura
// ---------------------------------------------------------------------------

/**
 * Cifra un testo in chiaro con AES-256-GCM.
 * @param plaintext - Testo da cifrare
 * @param key - Buffer di 32 byte (256 bit)
 * @returns Stringa nel formato "v1:<nonce_b64>:<ciphertext_b64>:<tag_b64>"
 */
export function encrypt(plaintext: string, key: Buffer): string {
  const nonce = randomBytes(NONCE_LEN);
  const cipher = createCipheriv(ALGORITHM, key, nonce);

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf-8'),
    cipher.final(),
  ]);

  const tag = cipher.getAuthTag();

  return [
    KEY_ID,
    nonce.toString('base64'),
    ciphertext.toString('base64'),
    tag.toString('base64'),
  ].join(':');
}

/**
 * Decifra una stringa prodotta da `encrypt`.
 * @param encrypted - Stringa nel formato "v1:<nonce_b64>:<ciphertext_b64>:<tag_b64>"
 * @param key - Buffer di 32 byte (256 bit)
 * @returns Testo in chiaro
 */
export function decrypt(encrypted: string, key: Buffer): string {
  const parts = encrypted.split(':');
  if (parts.length !== 4 || parts[0] !== KEY_ID) {
    throw new Error(`Formato token cifrato non valido (atteso ${KEY_ID}:...)`);
  }

  const [, nonceB64, ciphertextB64, tagB64] = parts as [string, string, string, string];

  const nonce = Buffer.from(nonceB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');

  const decipher = createDecipheriv(ALGORITHM, key, nonce);
  decipher.setAuthTag(tag);

  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf-8');
}

// ---------------------------------------------------------------------------
// Chiave AES dalla config (hex string → Buffer)
// ---------------------------------------------------------------------------

/**
 * Converte la chiave hex dalla config in un Buffer di 32 byte.
 */
export function keyFromHex(hexKey: string): Buffer {
  const buf = Buffer.from(hexKey.trim(), 'hex');
  if (buf.length !== 32) {
    throw new Error(
      `TOKEN_ENC_KEY deve essere 64 caratteri hex (32 byte). Trovati: ${buf.length} byte.`,
    );
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Token store: recupero e refresh
// ---------------------------------------------------------------------------

interface TokenRow {
  id: string;
  access_token_enc: string | null;
  access_token_expires_at: Date | null;
  refresh_token_enc: string | null;
  ohr_base_url: string;
  oauth_client_id: string;
}

/**
 * Recupera un access token valido per il dipendente indicato.
 * Se scaduto, lo refresha automaticamente tramite OrangeHRM.
 *
 * @param employeeLinkId - UUID del record employee_link
 * @param db - Pool PostgreSQL
 * @param encKey - Buffer 32 byte per decifratura
 */
export async function getValidToken(
  employeeLinkId: string,
  db: DbPool,
  encKey: Buffer,
): Promise<string> {
  const { rows } = await db.query<TokenRow>(
    `SELECT id, access_token_enc, access_token_expires_at, refresh_token_enc,
            ohr_base_url, oauth_client_id
     FROM employee_link
     WHERE id = $1 AND link_status = 'ACTIVE'`,
    [employeeLinkId],
  );

  if (rows.length === 0) {
    throw new Error(`employee_link non trovato o non attivo: ${employeeLinkId}`);
  }

  const row = rows[0]!;

  // Se il token è valido per almeno 60 secondi, lo restituiamo
  const now = new Date();
  const expiresAt = row.access_token_expires_at;
  const hasValidToken =
    row.access_token_enc &&
    expiresAt &&
    expiresAt.getTime() > now.getTime() + 60_000;

  if (hasValidToken && row.access_token_enc) {
    return decrypt(row.access_token_enc, encKey);
  }

  // Token scaduto o mancante: eseguiamo il refresh
  if (!row.refresh_token_enc) {
    throw new Error(`Token scaduto e nessun refresh token disponibile per: ${employeeLinkId}`);
  }

  const refreshToken = decrypt(row.refresh_token_enc, encKey);
  const newTokens = await refreshOAuthToken(row.ohr_base_url, row.oauth_client_id, refreshToken);

  // Aggiorna il DB con i nuovi token cifrati
  const newAccessEnc = encrypt(newTokens.accessToken, encKey);
  const newRefreshEnc = encrypt(newTokens.refreshToken, encKey);
  const newExpiry = new Date(Date.now() + newTokens.expiresIn * 1000);

  await db.query(
    `UPDATE employee_link
     SET access_token_enc = $1,
         access_token_expires_at = $2,
         refresh_token_enc = $3,
         refresh_token_rotated_at = now(),
         last_refresh_at = now(),
         last_refresh_error = null
     WHERE id = $4`,
    [newAccessEnc, newExpiry, newRefreshEnc, employeeLinkId],
  );

  return newTokens.accessToken;
}

// ---------------------------------------------------------------------------
// Helper: refresh OAuth2
// ---------------------------------------------------------------------------

interface OAuthTokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

async function refreshOAuthToken(
  ohrBaseUrl: string,
  clientId: string,
  refreshToken: string,
): Promise<OAuthTokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: refreshToken,
  });

  const res = await fetch(`${ohrBaseUrl}/web/index.php/oauth/issueToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Refresh token fallito (${res.status}): ${detail}`);
  }

  const data = await res.json() as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresIn: data.expires_in,
  };
}
