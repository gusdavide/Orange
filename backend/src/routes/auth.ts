/**
 * routes/auth.ts — Flusso OAuth2 PKCE per collegare un dipendente a OrangeHRM.
 *
 * GET /v1/auth/link          → genera URL di autorizzazione OrangeHRM
 * GET /v1/auth/link/callback → riceve il codice e scambia per token
 */
import type { FastifyInstance } from 'fastify';
import { randomBytes, createHash } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import type { DbPool } from '../db/client.js';
import { config } from '../config.js';
import { encrypt, keyFromHex } from '../ohr/token-store.js';

export async function authRoutes(app: FastifyInstance, { db }: { db: DbPool }): Promise<void> {
  const encKey = keyFromHex(config.TOKEN_ENC_KEY);

  // -------------------------------------------------------------------------
  // GET /v1/auth/link — genera URL PKCE per OrangeHRM
  // -------------------------------------------------------------------------
  app.get<{
    Querystring: { redirect_uri?: string; employee_link_id?: string };
  }>('/v1/auth/link', async (request, reply) => {
    const redirectUri = request.query.redirect_uri ?? `${config.APP_BASE_URL}/v1/auth/link/callback`;
    const employeeLinkId = request.query.employee_link_id;

    // Genera code_verifier e code_challenge per PKCE
    const codeVerifier = randomBytes(64).toString('base64url');
    const codeChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

    // Stato opaco per prevenire CSRF
    const state = randomBytes(32).toString('hex');

    // Salva lo stato nel DB (scade in 10 minuti)
    const codeVerifierEnc = encrypt(codeVerifier, encKey);
    await db.query(
      `INSERT INTO oauth_link_state
         (state, code_verifier_enc, employee_link_id, redirect_uri, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '10 minutes')`,
      [state, codeVerifierEnc, employeeLinkId ?? null, redirectUri],
    );

    // Costruisce URL OrangeHRM
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: config.OHRM_CLIENT_ID ?? '',
      redirect_uri: redirectUri,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });

    const authUrl = `${config.OHRM_BASE_URL}/web/index.php/oauth/authorize?${params.toString()}`;

    return reply.send({ authUrl, state });
  });

  // -------------------------------------------------------------------------
  // GET /v1/auth/link/callback — scambia codice per token
  // -------------------------------------------------------------------------
  app.get<{
    Querystring: { code?: string; state?: string; error?: string };
  }>('/v1/auth/link/callback', async (request, reply) => {
    const { code, state, error } = request.query;

    if (error) {
      return reply.status(400).send({
        error: 'AUTH_DENIED',
        message: `OrangeHRM ha rifiutato l'autorizzazione: ${error}`,
      });
    }

    if (!code || !state) {
      return reply.status(400).send({
        error: 'MISSING_PARAMS',
        message: 'Parametri code e state obbligatori',
      });
    }

    // Recupera stato dal DB
    const { rows } = await db.query(
      `SELECT state, code_verifier_enc, employee_link_id, redirect_uri
       FROM oauth_link_state
       WHERE state = $1 AND consumed_at IS NULL AND expires_at > now()`,
      [state],
    );

    if (rows.length === 0) {
      return reply.status(400).send({
        error: 'INVALID_STATE',
        message: 'State OAuth non valido o scaduto',
      });
    }

    const stateRow = rows[0] as {
      state: string;
      code_verifier_enc: string;
      employee_link_id: string | null;
      redirect_uri: string;
    };

    // Consuma lo stato
    await db.query(
      `UPDATE oauth_link_state SET consumed_at = now() WHERE state = $1`,
      [state],
    );

    // Decifratura code_verifier
    const { decrypt } = await import('../ohr/token-store.js');
    const codeVerifier = decrypt(stateRow.code_verifier_enc, encKey);

    // Scambio codice → token
    const tokenRes = await fetch(`${config.OHRM_BASE_URL}/web/index.php/oauth/issueToken`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: config.OHRM_CLIENT_ID ?? '',
        code,
        redirect_uri: stateRow.redirect_uri,
        code_verifier: codeVerifier,
      }).toString(),
    });

    if (!tokenRes.ok) {
      const detail = await tokenRes.text();
      return reply.status(502).send({
        error: 'TOKEN_EXCHANGE_FAILED',
        message: 'Scambio token OrangeHRM fallito',
        detail,
      });
    }

    const tokenData = await tokenRes.json() as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
      token_type: string;
    };

    // Cifra i token
    const accessTokenEnc = encrypt(tokenData.access_token, encKey);
    const refreshTokenEnc = encrypt(tokenData.refresh_token, encKey);
    const expiresAt = new Date(Date.now() + tokenData.expires_in * 1000);

    let employeeLinkId = stateRow.employee_link_id;

    if (employeeLinkId) {
      // Aggiorna record esistente
      await db.query(
        `UPDATE employee_link
         SET access_token_enc = $1,
             access_token_expires_at = $2,
             refresh_token_enc = $3,
             refresh_token_rotated_at = now(),
             link_status = 'ACTIVE',
             last_refresh_at = now()
         WHERE id = $4`,
        [accessTokenEnc, expiresAt, refreshTokenEnc, employeeLinkId],
      );
    } else {
      // Crea nuovo record
      employeeLinkId = uuidv4();
      await db.query(
        `INSERT INTO employee_link
           (id, emp_number, ohr_base_url, ohr_api_flavor, oauth_client_id,
            access_token_enc, access_token_expires_at, refresh_token_enc,
            refresh_token_rotated_at, link_status)
         VALUES ($1, 0, $2, $3, $4, $5, $6, $7, now(), 'ACTIVE')`,
        [
          employeeLinkId,
          config.OHRM_BASE_URL,
          config.OHRM_API_FLAVOR,
          config.OHRM_CLIENT_ID ?? '',
          accessTokenEnc,
          expiresAt,
          refreshTokenEnc,
        ],
      );
    }

    return reply.send({
      employeeLinkId,
      message: 'Collegamento OrangeHRM completato',
    });
  });
}
