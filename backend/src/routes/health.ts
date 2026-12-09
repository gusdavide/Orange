/**
 * routes/health.ts — GET /health
 *
 * Endpoint di liveness/readiness per load balancer e Docker health check.
 */
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db/client.js';

export async function healthRoutes(app: FastifyInstance, { db }: { db: DbPool }): Promise<void> {
  app.get('/', async () => ({
    name: 'Timbra API',
    status: 'ok',
    endpoints: {
      status: '/v1/attendance/status',
      health: '/health',
    },
  }));

  app.get('/health', async (_request, reply) => {
    // Verifica connessione DB
    let dbOk = false;
    let dbError: string | undefined;

    try {
      await db.query('SELECT 1');
      dbOk = true;
    } catch (err) {
      dbError = err instanceof Error ? err.message : String(err);
    }

    const status = dbOk ? 'ok' : 'degraded';
    const statusCode = dbOk ? 200 : 503;

    return reply.status(statusCode).send({
      status,
      timestamp: new Date().toISOString(),
      db: dbOk ? 'ok' : { error: dbError },
    });
  });
}
