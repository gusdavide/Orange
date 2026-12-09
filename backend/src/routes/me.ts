/**
 * routes/me.ts — GET /v1/me
 *
 * Restituisce i dati del dipendente collegato (da OrangeHRM + DB).
 */
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db/client.js';
import type { OrangeHrmAdapter } from '../ohr/adapter.js';
import { authenticate, getJwtPayload } from '../middleware/auth.js';

export async function meRoutes(
  app: FastifyInstance,
  { db, adapter }: { db: DbPool; adapter: OrangeHrmAdapter },
): Promise<void> {
  app.get(
    '/v1/me',
    { preHandler: authenticate },
    async (request, reply) => {
      const { employeeLinkId } = getJwtPayload(request);

      // Dati dal DB
      const { rows } = await db.query(
        `SELECT id, emp_number, employee_id, display_name, timezone_name,
                ohr_base_url, ohr_api_flavor, link_status, default_action,
                linked_at, last_refresh_at
         FROM employee_link
         WHERE id = $1`,
        [employeeLinkId],
      );

      if (rows.length === 0) {
        return reply.status(404).send({
          error: 'NOT_FOUND',
          message: 'Dipendente non trovato',
        });
      }

      const link = rows[0] as {
        id: string;
        emp_number: number;
        employee_id: string;
        display_name: string;
        timezone_name: string;
        ohr_base_url: string;
        ohr_api_flavor: string;
        link_status: string;
        default_action: string | null;
        linked_at: Date;
        last_refresh_at: Date | null;
      };

      // Dati live da OrangeHRM
      let ohrData;
      try {
        ohrData = await adapter.getMe();
      } catch {
        ohrData = null;
      }

      return reply.send({
        id: link.id,
        empNumber: link.emp_number,
        employeeId: link.employee_id,
        displayName: link.display_name,
        timezone: link.timezone_name,
        ohrBaseUrl: link.ohr_base_url,
        linkStatus: link.link_status,
        defaultAction: link.default_action,
        linkedAt: link.linked_at,
        lastRefreshAt: link.last_refresh_at,
        ohr: ohrData,
      });
    },
  );
}
