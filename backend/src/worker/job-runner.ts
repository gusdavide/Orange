/**
 * worker/job-runner.ts — Esecuzione di un singolo job di timbratura.
 *
 * Recupera il punch_request, costruisce l'adapter e chiama OrangeHRM.
 */
import { Temporal } from '@js-temporal/polyfill';
import type { DbPool } from '../db/client.js';
import { OrangeHrmV2Adapter } from '../ohr/v2-adapter.js';
import { getValidToken, keyFromHex } from '../ohr/token-store.js';
import { config } from '../config.js';

interface PunchJobRow {
  id: string;
  punch_request_id: string;
  employee_link_id: string;
  target_at: Date;
  max_attempts: number;
  attempts: number;
}

interface PunchRequestRow {
  id: string;
  action: 'IN' | 'OUT';
  final_note: string | null;
}

interface EmployeeLinkRow {
  emp_number: number;
  timezone_name: string;
  ohr_base_url: string;
  ohr_api_flavor: string;
}

const encKey = keyFromHex(config.TOKEN_ENC_KEY);

/**
 * Esegue un singolo job di timbratura.
 * In caso di successo aggiorna status → DONE.
 * In caso di fallimento, se raggiunge max_attempts → FAILED, altrimenti → PENDING (retry).
 */
export async function runJob(job: PunchJobRow, db: DbPool): Promise<void> {
  // Carica punch_request
  const { rows: prRows } = await db.query<PunchRequestRow>(
    `SELECT id, action, final_note FROM punch_request WHERE id = $1`,
    [job.punch_request_id],
  );

  if (prRows.length === 0) {
    throw new Error(`punch_request non trovato: ${job.punch_request_id}`);
  }

  const pr = prRows[0]!;

  // Carica employee_link
  const { rows: elRows } = await db.query<EmployeeLinkRow>(
    `SELECT emp_number, timezone_name, ohr_base_url, ohr_api_flavor
     FROM employee_link WHERE id = $1`,
    [job.employee_link_id],
  );

  if (elRows.length === 0) {
    throw new Error(`employee_link non trovato: ${job.employee_link_id}`);
  }

  const el = elRows[0]!;

  // Crea adapter con token fresco
  const adapter = new OrangeHrmV2Adapter(el.ohr_base_url, () =>
    getValidToken(job.employee_link_id, db, encKey),
  );

  const targetAt = Temporal.Instant.from(job.target_at.toISOString());
  const note = pr.final_note ?? undefined;

  try {
    const snapshot =
      pr.action === 'IN'
        ? await adapter.punchIn(el.emp_number, {
            targetAt,
            timezone: el.timezone_name,
            note,
          })
        : await adapter.punchOut(el.emp_number, {
            targetAt,
            timezone: el.timezone_name,
            note,
          });

    // Successo
    await db.query(
      `UPDATE punch_job SET status = 'DONE', updated_at = now() WHERE id = $1`,
      [job.id],
    );

    await db.query(
      `UPDATE punch_request
       SET status = 'SUCCEEDED',
           ohr_record_id = $1,
           ohr_state = $2,
           executed_at = now()
       WHERE id = $3`,
      [snapshot.id, snapshot.state, job.punch_request_id],
    );
  } catch (err) {
    const errorCode = (err as { code?: string }).code ?? 'OHR_ERROR';
    const isFinal = job.attempts >= job.max_attempts;

    await db.query(
      `UPDATE punch_job
       SET status = $1,
           last_error_code = $2,
           last_error_at = now(),
           locked_by = null,
           locked_at = null,
           lease_expires_at = null
       WHERE id = $3`,
      [isFinal ? 'FAILED' : 'PENDING', errorCode, job.id],
    );

    if (isFinal) {
      await db.query(
        `UPDATE punch_request
         SET status = 'FAILED', error_code = $1
         WHERE id = $2`,
        [errorCode, job.punch_request_id],
      );
    }

    throw err;
  }
}
