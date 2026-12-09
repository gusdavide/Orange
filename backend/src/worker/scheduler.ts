/**
 * worker/scheduler.ts — Polling loop per l'esecuzione dei job schedulati.
 *
 * Processo separato dal server API. Polling ogni JOB_POLL_INTERVAL_MS.
 * Utilizza SELECT ... FOR UPDATE SKIP LOCKED per safe concurrent execution.
 */
import { randomUUID } from 'crypto';
import { db } from '../db/client.js';
import { config } from '../config.js';
import { runJob } from './job-runner.js';

const WORKER_ID = `worker-${randomUUID()}`;
const POLL_INTERVAL_MS = config.JOB_POLL_INTERVAL_MS;

// ---------------------------------------------------------------------------
// Riconciliazione lease scaduti
// ---------------------------------------------------------------------------

async function reconcileExpiredLeases(): Promise<void> {
  const { rowCount } = await db.query(
    `UPDATE punch_job
     SET status = 'PENDING',
         locked_by = null,
         locked_at = null,
         lease_expires_at = null
     WHERE status = 'RUNNING' AND lease_expires_at < now()`,
  );

  if (rowCount && rowCount > 0) {
    console.info(`[scheduler:${WORKER_ID}] Riconciliati ${rowCount} lease scaduti`);
  }
}

// ---------------------------------------------------------------------------
// Claim dei job dovuti
// ---------------------------------------------------------------------------

async function claimDueJobs() {
  const { rows } = await db.query(
    `WITH due AS (
       SELECT id FROM punch_job
       WHERE status = 'PENDING' AND run_at <= now()
       ORDER BY run_at
       FOR UPDATE SKIP LOCKED
       LIMIT 10
     )
     UPDATE punch_job j
     SET status = 'RUNNING',
         attempts = attempts + 1,
         locked_by = $1,
         locked_at = now(),
         lease_expires_at = now() + interval '60 seconds'
     FROM due WHERE j.id = due.id
     RETURNING j.*`,
    [WORKER_ID],
  );

  return rows as Array<{
    id: string;
    punch_request_id: string;
    employee_link_id: string;
    target_at: Date;
    max_attempts: number;
    attempts: number;
  }>;
}

// ---------------------------------------------------------------------------
// Loop principale
// ---------------------------------------------------------------------------

async function poll(): Promise<void> {
  try {
    // Prima riconcilia eventuali lease scaduti
    await reconcileExpiredLeases();

    const jobs = await claimDueJobs();

    if (jobs.length === 0) return;

    console.info(`[scheduler:${WORKER_ID}] Elaboro ${jobs.length} job`);

    // Esegue i job in parallelo (ciascuno ha la propria gestione errori)
    await Promise.allSettled(
      jobs.map(async (job) => {
        try {
          await runJob(job, db);
          console.info(`[scheduler:${WORKER_ID}] Job ${job.id} completato`);
        } catch (err) {
          console.error(`[scheduler:${WORKER_ID}] Job ${job.id} fallito:`, err);
        }
      }),
    );
  } catch (err) {
    console.error(`[scheduler:${WORKER_ID}] Errore poll:`, err);
  }
}

// ---------------------------------------------------------------------------
// Avvio
// ---------------------------------------------------------------------------

console.info(`[scheduler] Avviato worker ${WORKER_ID}, poll ogni ${POLL_INTERVAL_MS}ms`);

// Gestione graceful shutdown
let running = true;

async function start(): Promise<void> {
  while (running) {
    await poll();
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  await db.end();
  console.info(`[scheduler:${WORKER_ID}] Shutdown completato`);
}

process.on('SIGTERM', () => {
  console.info(`[scheduler:${WORKER_ID}] SIGTERM ricevuto, shutdown...`);
  running = false;
});

process.on('SIGINT', () => {
  console.info(`[scheduler:${WORKER_ID}] SIGINT ricevuto, shutdown...`);
  running = false;
});

start().catch((err) => {
  console.error('[scheduler] Errore fatale:', err);
  process.exit(1);
});
