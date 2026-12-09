/**
 * services/punch-service.ts — Orchestrazione principale delle timbrature.
 *
 * Gestisce la pipeline completa: idempotenza → risoluzione temporale →
 * creazione record DB → chiamata OrangeHRM (o scheduling) → aggiornamento stato.
 */
import { Temporal } from '@js-temporal/polyfill';
import { v4 as uuidv4 } from 'uuid';
import type { DbPool } from '../db/client.js';
import type { OrangeHrmAdapter } from '../ohr/adapter.js';
import { resolvePunch, type WhenInput } from '../domain/time/resolve-punch.js';
import { buildNote } from '../domain/note/build-note.js';
import { config } from '../config.js';

// ---------------------------------------------------------------------------
// Tipi
// ---------------------------------------------------------------------------

export interface PunchParams {
  employeeLinkId: string;
  action: 'IN' | 'OUT';
  when: WhenInput;
  userNote?: string;
  clientRequestId: string;
  source: 'APP' | 'ALEXA';
}

export interface PunchResult {
  requestId: string;
  mode: string;
  status: string;
  targetAt: string;
  runAt: string;
  note: string | null;
  ohrRecordId: number | null;
  /** Per SCHEDULED: ID del job creato */
  jobId: string | null;
}

// ---------------------------------------------------------------------------
// executePunch
// ---------------------------------------------------------------------------

export async function executePunch(
  params: PunchParams,
  db: DbPool,
  adapter: OrangeHrmAdapter,
): Promise<PunchResult> {
  const { employeeLinkId, action, when, userNote, clientRequestId, source } = params;

  // -------------------------------------------------------------------------
  // 1. Idempotenza: se la richiesta esiste già, restituisci il risultato
  // -------------------------------------------------------------------------
  const existing = await db.query(
    `SELECT id, mode, status, target_at, final_note, ohr_record_id
     FROM punch_request
     WHERE employee_link_id = $1 AND client_request_id = $2`,
    [employeeLinkId, clientRequestId],
  );

  if (existing.rows.length > 0) {
    const r = existing.rows[0] as {
      id: string;
      mode: string;
      status: string;
      target_at: Date;
      final_note: string | null;
      ohr_record_id: number | null;
    };
    return {
      requestId: r.id,
      mode: r.mode,
      status: r.status,
      targetAt: r.target_at.toISOString(),
      runAt: r.target_at.toISOString(),
      note: r.final_note,
      ohrRecordId: r.ohr_record_id,
      jobId: null,
    };
  }

  // -------------------------------------------------------------------------
  // 2. Recupera dati dipendente (timezone)
  // -------------------------------------------------------------------------
  const { rows: linkRows } = await db.query(
    `SELECT emp_number, timezone_name FROM employee_link WHERE id = $1`,
    [employeeLinkId],
  );

  if (linkRows.length === 0) {
    throw new Error(`employee_link non trovato: ${employeeLinkId}`);
  }

  const link = linkRows[0] as { emp_number: number; timezone_name: string };

  // -------------------------------------------------------------------------
  // 3. Risolvi il timing
  // -------------------------------------------------------------------------
  const now = Temporal.Now.instant();
  const resolved = resolvePunch(when, {
    now,
    timezone: link.timezone_name,
    jitterSeconds: config.JITTER_SECONDS,
    scheduleMinLeadSeconds: config.SCHEDULE_MIN_LEAD_SECONDS,
    lateGraceSeconds: config.LATE_GRACE_SECONDS,
    maxBackdateMinutes: config.MAX_BACKDATE_MINUTES,
  });

  const finalNote = buildNote(userNote, resolved.autoNote);

  // -------------------------------------------------------------------------
  // 4. Crea punch_request nel DB
  // -------------------------------------------------------------------------
  const requestId = uuidv4();
  const whenType = when.type;
  const whenMinutes = when.type === 'RELATIVE' ? when.minutes : null;
  const whenTime = when.type === 'AT' ? when.time : null;
  const whenDate = when.type === 'AT' ? (when.date ?? null) : null;

  await db.query(
    `INSERT INTO punch_request
       (id, employee_link_id, client_request_id, action, mode, status, source,
        when_type, when_minutes, when_time, when_date,
        target_at, user_note, auto_note, final_note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::time,$11::date,$12,$13,$14,$15)`,
    [
      requestId,
      employeeLinkId,
      clientRequestId,
      action,
      resolved.mode,
      'RECEIVED',
      source,
      whenType,
      whenMinutes,
      whenTime,
      whenDate,
      new Date(Number(resolved.targetAt.epochMilliseconds)),
      userNote ?? null,
      resolved.autoNote,
      finalNote,
    ],
  );

  // -------------------------------------------------------------------------
  // 5. Esecuzione immediata vs schedulazione
  // -------------------------------------------------------------------------
  if (resolved.mode === 'SCHEDULED') {
    // Crea job per lo scheduler
    const jobId = uuidv4();
    const runAtDate = new Date(Number(resolved.runAt.epochMilliseconds));
    const runBucket = Math.floor(Number(resolved.runAt.epochSeconds) / 60);

    await db.query(
      `INSERT INTO punch_job
         (id, punch_request_id, employee_link_id, run_at, run_bucket,
          target_at, jitter_seconds, status, max_attempts)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'PENDING',$8)`,
      [
        jobId,
        requestId,
        employeeLinkId,
        runAtDate,
        runBucket,
        new Date(Number(resolved.targetAt.epochMilliseconds)),
        resolved.jitterSeconds,
        config.JOB_MAX_ATTEMPTS,
      ],
    );

    await db.query(
      `UPDATE punch_request SET status = 'SCHEDULED' WHERE id = $1`,
      [requestId],
    );

    return {
      requestId,
      mode: resolved.mode,
      status: 'SCHEDULED',
      targetAt: resolved.targetAt.toString(),
      runAt: resolved.runAt.toString(),
      note: finalNote || null,
      ohrRecordId: null,
      jobId,
    };
  }

  // Esecuzione immediata (NOW / BACKDATED / LATE)
  await db.query(
    `UPDATE punch_request SET status = 'EXECUTING', executed_at = now() WHERE id = $1`,
    [requestId],
  );

  try {
    const snapshot =
      action === 'IN'
        ? await adapter.punchIn(link.emp_number, {
            targetAt: resolved.targetAt,
            timezone: link.timezone_name,
            note: finalNote || undefined,
          })
        : await adapter.punchOut(link.emp_number, {
            targetAt: resolved.targetAt,
            timezone: link.timezone_name,
            note: finalNote || undefined,
          });

    await db.query(
      `UPDATE punch_request
       SET status = 'SUCCEEDED', ohr_record_id = $1, ohr_state = $2
       WHERE id = $3`,
      [snapshot.id, snapshot.state, requestId],
    );

    return {
      requestId,
      mode: resolved.mode,
      status: 'SUCCEEDED',
      targetAt: resolved.targetAt.toString(),
      runAt: resolved.runAt.toString(),
      note: finalNote || null,
      ohrRecordId: snapshot.id,
      jobId: null,
    };
  } catch (err) {
    const errorCode = (err as { code?: string }).code ?? 'OHR_ERROR';
    await db.query(
      `UPDATE punch_request
       SET status = 'FAILED', error_code = $1, error_detail = $2
       WHERE id = $3`,
      [errorCode, JSON.stringify({ message: String(err) }), requestId],
    );
    throw err;
  }
}
