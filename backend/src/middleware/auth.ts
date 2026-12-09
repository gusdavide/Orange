/**
 * middleware/auth.ts — Verifica JWT Timbra (NON OrangeHRM).
 *
 * Dopo jwtVerify(), il payload JWT è accessibile via request.user.
 * Usiamo una funzione helper per estrarre employeeLinkId in modo type-safe.
 */
import type { FastifyRequest, FastifyReply, FastifyInstance } from 'fastify';

// ---------------------------------------------------------------------------
// Tipo del payload JWT Timbra
// ---------------------------------------------------------------------------

export interface TimbraJwtPayload {
  employeeLinkId: string;
  iat?: number;
  exp?: number;
}

// ---------------------------------------------------------------------------
// Helper: estrae il payload dal JWT verificato
// ---------------------------------------------------------------------------

/**
 * Restituisce il payload JWT Timbra dalla request già autenticata.
 * @throws Se employeeLinkId manca nel payload
 */
export function getJwtPayload(request: FastifyRequest): TimbraJwtPayload {
  // @fastify/jwt imposta request.user dopo jwtVerify()
  const raw = request.user as Record<string, unknown>;
  if (!raw || typeof raw['employeeLinkId'] !== 'string') {
    throw new Error('Token JWT non contiene employeeLinkId');
  }
  return raw as unknown as TimbraJwtPayload;
}

// ---------------------------------------------------------------------------
// Hook di autenticazione (preHandler)
// ---------------------------------------------------------------------------

/**
 * Verifica il JWT Timbra.
 * Usare come `preHandler` sulle route protette.
 */
export async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    await request.jwtVerify();
    // Validazione extra: assicura che il payload contenga employeeLinkId
    getJwtPayload(request);
  } catch (err) {
    const message =
      err instanceof Error && err.message === 'Token JWT non contiene employeeLinkId'
        ? err.message
        : 'Token JWT non valido o scaduto';

    return reply.status(401).send({
      error: 'UNAUTHORIZED',
      message,
    });
  }
}

// ---------------------------------------------------------------------------
// Registrazione plugin JWT
// ---------------------------------------------------------------------------

/**
 * Registra il plugin JWT su Fastify.
 */
export async function registerAuth(app: FastifyInstance, jwtSecret: string): Promise<void> {
  await app.register(import('@fastify/jwt'), {
    secret: jwtSecret,
  });
}
