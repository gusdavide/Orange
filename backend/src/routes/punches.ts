/**
 * routes/punches.ts — Endpoint timbrature.
 *
 * POST   /v1/punches          → esegui timbratura
 * GET    /v1/punches          → lista timbrature (paginata)
 * GET    /v1/punches/status   → stato corrente
 * DELETE /v1/punches/:id      → annulla job SCHEDULED
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DbPool } from '../db/client.js';
import type { OrangeHrmAdapter } from '../ohr/adapter.js';
import { authenticate, getJwtPayload } from '../middleware/auth.js';
import { executePunch } from '../services/punch-service.js';
import type { WhenInput } from '../domain/time/resolve-punch.js';

// ---------------------------------------------------------------------------
// Schema Zod per il body POST /v1/punches
// ---------------------------------------------------------------------------

const WhenSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('NOW') }),
  z.object({ type: z.literal('RELATIVE'), minutes: z.number().int() }),
  z.object({
    type: z.literal('AT'),
    time: z.string().regex(/^\d{2}:\d{2}$/, 'Formato HH:MM richiesto'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }),
]);

const PunchBodySchema = z.object({
  action: z.enum(['IN', 'OUT']),
  when: WhenSchema,
  userNote: z.string().max(200).optional(),
  clientRequestId: z.string().uuid('clientRequestId deve essere un UUID'),
  source: z.enum(['APP', 'ALEXA']).default('APP'),
});

export async function punchRoutes(
  app: FastifyInstance,
  { db, adapter }: { db: DbPool; adapter: OrangeHrmAdapter },
): Promise<void> {

  // -------------------------------------------------------------------------
  // POST /v1/punches
  // -------------------------------------------------------------------------
  app.post(
    '/v1/punches',
    { preHandler: authenticate },
    async (request, reply) => {
      const body = PunchBodySchema.parse(request.body);
      const { employeeLinkId } = getJwtPayload(request);

      const result = await executePunch(
        {
          employeeLinkId,
          action: body.action,
          when: body.when as WhenInput,
          userNote: body.userNote,
          clientRequestId: body.clientRequestId,
          source: body.source,
        },
        db,
        adapter,
      );

      const statusCode = result.status === 'SCHEDULED' ? 202 : 201;
      return reply.status(statusCode).send(result);
    },
  );

  // -------------------------------------------------------------------------
  // GET /v1/punches/status — stato corrente (latest da OHR)
  // -------------------------------------------------------------------------
  app.get(
    '/v1/punches/status',
    { preHandler: authenticate },
    async (request, reply) => {
      const { employeeLinkId } = getJwtPayload(request);

      const { rows } = await db.query(
        `SELECT emp_number FROM employee_link WHERE id = $1`,
        [employeeLinkId],
      );

      if (rows.length === 0) {
        return reply.status(404).send({ error: 'NOT_FOUND', message: 'Dipendente non trovato' });
      }

      const { emp_number } = rows[0] as { emp_number: number };
      const snapshot = await adapter.getLatest(emp_number);

      // Job SCHEDULED pendente?
      const { rows: jobRows } = await db.query(
        `SELECT j.id, j.run_at, pr.action
         FROM punch_job j
         JOIN punch_request pr ON pr.id = j.punch_request_id
         WHERE j.employee_link_id = $1 AND j.status = 'PENDING'
         ORDER BY j.run_at
         LIMIT 1`,
        [employeeLinkId],
      );

      const pendingJob = jobRows[0] as { id: string; run_at: Date; action: string } | undefined;

      return reply.send({
        current: snapshot
          ? {
              state: snapshot.state,
              punchInAt: snapshot.punchInUtc?.toString(),
              punchOutAt: snapshot.punchOutUtc?.toString(),
            }
          : null,
        pendingJob: pendingJob
          ? { jobId: pendingJob.id, runAt: pendingJob.run_at, action: pendingJob.action }
          : null,
      });
    },
  );

  // -------------------------------------------------------------------------
  // GET /v1/punches — lista timbrature paginata
  // -------------------------------------------------------------------------
  app.get<{
    Querystring: { limit?: string; offset?: string };
  }>(
    '/v1/punches',
    { preHandler: authenticate },
    async (request, reply) => {
      const { employeeLinkId } = getJwtPayload(request);
      const limit = Math.min(Number(request.query.limit ?? 20), 100);
      const offset = Number(request.query.offset ?? 0);

      const { rows, rowCount } = await db.query(
        `SELECT id, action, mode, status, source,
                target_at, executed_at, final_note,
                ohr_record_id, error_code, created_at
         FROM punch_request
         WHERE employee_link_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [employeeLinkId, limit, offset],
      );

      return reply.send({ items: rows, total: rowCount, limit, offset });
    },
  );

  // -------------------------------------------------------------------------
  // DELETE /v1/punches/:id — annulla job SCHEDULED
  // -------------------------------------------------------------------------
  app.delete<{ Params: { id: string } }>(
    '/v1/punches/:id',
    { preHandler: authenticate },
    async (request, reply) => {
      const { employeeLinkId } = getJwtPayload(request);
      const { id } = request.params;

      // Verifica ownership e stato
      const { rows } = await db.query(
        `SELECT pr.id, pr.status, j.id AS job_id
         FROM punch_request pr
         LEFT JOIN punch_job j ON j.punch_request_id = pr.id
         WHERE pr.id = $1 AND pr.employee_link_id = $2`,
        [id, employeeLinkId],
      );

      if (rows.length === 0) {
        return reply.status(404).send({ error: 'NOT_FOUND', message: 'Timbratura non trovata' });
      }

      const row = rows[0] as { id: string; status: string; job_id: string | null };

      if (row.status !== 'SCHEDULED') {
        return reply.status(409).send({
          error: 'CONFLICT',
          message: `Impossibile annullare una timbratura in stato "${row.status}"`,
        });
      }

      // Annulla job e request
      await db.query(`UPDATE punch_job SET status = 'CANCELED' WHERE id = $1`, [row.job_id]);
      await db.query(`UPDATE punch_request SET status = 'CANCELED' WHERE id = $1`, [id]);

      return reply.status(204).send();
    },
  );
}
