/**
 * routes/index.ts — Registra tutte le routes sull'istanza Fastify.
 */
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db/client.js';
import type { OrangeHrmAdapter } from '../ohr/adapter.js';
import { healthRoutes } from './health.js';
import { meRoutes } from './me.js';
import { punchRoutes } from './punches.js';
import { authRoutes } from './auth.js';
import { attendanceRoutes } from './attendance.js';

export async function registerRoutes(
  app: FastifyInstance,
  { db, adapter }: { db: DbPool; adapter: OrangeHrmAdapter },
): Promise<void> {
  await app.register(healthRoutes, { db });
  await app.register(meRoutes, { db, adapter });
  await app.register(punchRoutes, { db, adapter });
  await app.register(authRoutes, { db });
  await app.register(attendanceRoutes);
}
