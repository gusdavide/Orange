/**
 * routes/attendance.ts — Route diretta per l'interazione PWA <-> OrangeHRM
 * con supporto per esecuzione immediata e scheduler in-memory attivo.
 */
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { OrangeHrmWebSession } from '../ohr/web-session.js';
import { OrangeHrmV2Adapter } from '../ohr/v2-adapter.js';
import { resolvePunch, type WhenInput } from '../domain/time/resolve-punch.js';
import { buildNote } from '../domain/note/build-note.js';
import { Temporal } from '@js-temporal/polyfill';
import { config as appConfig } from '../config.js';
import fs from 'node:fs';
import path from 'node:path';

// Legge le credenziali da process.env o .env locale
function getEnvCredentials() {
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  const possiblePaths = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../.env'),
    'r:/dg/Orange/.env',
  ];

  for (const envPath of possiblePaths) {
    if (fs.existsSync(envPath)) {
      try {
        const envContent = fs.readFileSync(envPath, 'utf-8');
        for (const line of envContent.split('\n')) {
          const idx = line.indexOf('=');
          if (idx > 0) {
            const key = line.slice(0, idx).trim();
            const val = line.slice(idx + 1).trim();
            if (!env[key]) env[key] = val;
          }
        }
        break;
      } catch {
        // ignora errori lettura
      }
    }
  }

  return {
    url: env.URL || env.OHRM_BASE_URL || 'https://hr.gussrl.it',
    user: env.USER || 'davide.giusto',
    pass: env.PASS || '',
  };
}

const creds = getEnvCredentials();
const webSession = new OrangeHrmWebSession(creds.url, creds.user, creds.pass);
const liveAdapter = new OrangeHrmV2Adapter(creds.url, () => webSession.getSessionCookie());

// Tabella dei job programmati in memoria (attivi finché il server è su)
interface ActiveScheduledJob {
  id: string;
  action: 'IN' | 'OUT';
  runAt: string;
  targetAt: string;
  jitterSeconds: number;
  note: string;
  timeoutHandle: NodeJS.Timeout;
}

const inMemoryJobs = new Map<string, ActiveScheduledJob>();

const PunchSchema = z.object({
  action: z.enum(['IN', 'OUT']),
  whenType: z.enum(['NOW', 'RELATIVE_MINUS_10', 'RELATIVE_PLUS_10', 'RELATIVE', 'AT']).default('NOW'),
  relativeMinutes: z.number().optional(),
  customTime: z.string().optional(),
  userNote: z.string().max(250).optional(),
});

export async function attendanceRoutes(app: FastifyInstance): Promise<void> {
  // Middleware di verifica PIN (per PWA) o API Key (per Alexa)
  const checkAuth = async (request: FastifyRequest, reply: FastifyReply) => {
    const authHeader = request.headers.authorization;
    const apiKeyHeader = request.headers['x-api-key'] as string | undefined;

    let token = '';
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else if (apiKeyHeader) {
      token = apiKeyHeader.trim();
    }

    // 1. Chiave API di Alexa o PIN diretto
    if (token && (token === appConfig.ALEXA_API_KEY || token === appConfig.APP_PIN)) {
      return;
    }

    // 2. Token JWT valido rilasciato dalla PWA
    if (token) {
      try {
        const decoded = app.jwt.verify(token);
        if (decoded) return;
      } catch {
        // token non valido o scaduto
      }
    }

    return reply.status(401).send({
      error: 'UNAUTHORIZED',
      message: 'Accesso protetto: inserisci il PIN o fornisci un token valido.',
    });
  };

  // POST /v1/auth/pin-login — Login con PIN per sbloccare la PWA
  app.post('/v1/auth/pin-login', async (request, reply) => {
    const { pin } = (request.body || {}) as { pin?: string };
    if (!pin || String(pin).trim() !== String(appConfig.APP_PIN).trim()) {
      return reply.status(401).send({
        error: 'INVALID_PIN',
        message: 'PIN errato. Riprova.',
      });
    }

    const token = app.jwt.sign(
      { role: 'user', authenticatedAt: new Date().toISOString() },
      { expiresIn: '90d' }
    );

    return reply.send({
      ok: true,
      token,
      expiresIn: '90d',
      message: 'Accesso autorizzato.',
    });
  });

  // GET /v1/attendance/status — recupera lo stato reale direttamente da OrangeHRM
  app.get('/v1/attendance/status', { preHandler: [checkAuth] }, async (_request, reply) => {
    try {
      const me = await liveAdapter.getMe();
      const latest = await liveAdapter.getLatest(me.empNumber);
      const config = await liveAdapter.getConfig();

      let punchInLocalTime: string | null = null;
      let punchOutLocalTime: string | null = null;

      if (latest?.raw) {
        const raw = latest.raw as {
          punchIn?: { userDate?: string; userTime?: string; note?: string };
          punchOut?: { userDate?: string; userTime?: string; note?: string };
        };
        if (raw.punchIn?.userTime) {
          punchInLocalTime = `${raw.punchIn.userDate} ${raw.punchIn.userTime}`;
        }
        if (raw.punchOut?.userTime) {
          punchOutLocalTime = `${raw.punchOut.userDate} ${raw.punchOut.userTime}`;
        }
      }

      const activeJobsList = Array.from(inMemoryJobs.values()).map((j) => ({
        id: j.id,
        action: j.action,
        runAt: j.runAt,
        targetAt: j.targetAt,
        jitterSeconds: j.jitterSeconds,
        note: j.note,
      }));

      // Calcola statistiche della giornata di oggi
      const todayDateStr = new Date().toISOString().slice(0, 10);
      let todayStats = null;
      try {
        todayStats = await liveAdapter.getTodayStats(todayDateStr);
      } catch (err) {
        app.log.warn(err, 'Impossibile calcolare todayStats');
      }

      return reply.send({
        employee: me,
        config,
        todayStats,
        current: latest
          ? {
              id: latest.id,
              state: latest.state,
              punchInUtc: latest.punchInUtc?.toString(),
              punchOutUtc: latest.punchOutUtc?.toString(),
              punchInLocalTime,
              punchOutLocalTime,
              punchInNote: latest.punchInNote,
              punchOutNote: latest.punchOutNote,
            }
          : null,
        scheduledJobs: activeJobsList,
      });
    } catch (err: unknown) {
      app.log.error(err, 'Errore recupero status OrangeHRM');
      return reply.status(502).send({
        error: 'ORANGEHRM_UNAVAILABLE',
        message: 'Impossibile contattare OrangeHRM. Verifica che la VPN Wireguard sia attiva.',
        detail: String(err),
      });
    }
  });

  // POST /v1/attendance/punch — esegue o programma la timbratura su OrangeHRM
  app.post('/v1/attendance/punch', { preHandler: [checkAuth] }, async (request, reply) => {
    try {
      const body = PunchSchema.parse(request.body);
      const me = await liveAdapter.getMe();

      let whenInput: WhenInput = { type: 'NOW' };
      if (body.whenType === 'RELATIVE_MINUS_10') {
        whenInput = { type: 'RELATIVE', minutes: -10 };
      } else if (body.whenType === 'RELATIVE_PLUS_10') {
        whenInput = { type: 'RELATIVE', minutes: 10 };
      } else if (body.whenType === 'RELATIVE' && typeof body.relativeMinutes === 'number') {
        whenInput = { type: 'RELATIVE', minutes: body.relativeMinutes };
      } else if (body.whenType === 'AT' && body.customTime) {
        whenInput = { type: 'AT', time: body.customTime };
      }

      const now = Temporal.Now.instant();
      const resolved = resolvePunch(whenInput, {
        now,
        timezone: 'Europe/Rome',
        jitterSeconds: 20,
        scheduleMinLeadSeconds: 90,
        lateGraceSeconds: 60,
        maxBackdateMinutes: 1440,
      });

      // La nota registrata è esclusivamente quella passata dall'utente (nessun testo automatico forzato)
      const finalNote = body.userNote?.trim() || undefined;

      if (resolved.mode === 'SCHEDULED') {
        // Calcola il delay in ms per l'esecuzione
        const delayMs = Math.max(
          1000,
          Number(resolved.runAt.epochMilliseconds) - Number(now.epochMilliseconds)
        );

        const jobId = Math.random().toString(36).substring(2, 9);
        const zdt = resolved.runAt.toZonedDateTimeISO('Europe/Rome');
        const formattedRunAt = `${String(zdt.hour).padStart(2, '0')}:${String(zdt.minute).padStart(2, '0')}:${String(zdt.second).padStart(2, '0')}`;

        app.log.info(
          `[Scheduler] Job ${jobId} programmato: timbratura ${body.action} alle ${formattedRunAt} (tra ${Math.round(delayMs / 1000)}s)`
        );

        const timeoutHandle = setTimeout(async () => {
          try {
            app.log.info(`[Scheduler] Esecuzione job ${jobId}: timbratura ${body.action} su OrangeHRM...`);
            const execNow = Temporal.Now.instant();
            if (body.action === 'IN') {
              await liveAdapter.punchIn(me.empNumber, {
                targetAt: execNow,
                timezone: 'Europe/Rome',
                note: finalNote,
              });
            } else {
              await liveAdapter.punchOut(me.empNumber, {
                targetAt: execNow,
                timezone: 'Europe/Rome',
                note: finalNote,
              });
            }
            app.log.info(`[Scheduler] Job ${jobId} completato con successo!`);
          } catch (execErr) {
            app.log.error(execErr, `[Scheduler] Errore esecuzione job ${jobId}`);
          } finally {
            inMemoryJobs.delete(jobId);
          }
        }, delayMs);

        inMemoryJobs.set(jobId, {
          id: jobId,
          action: body.action,
          runAt: formattedRunAt,
          targetAt: resolved.targetAt.toString(),
          jitterSeconds: resolved.jitterSeconds,
          note: finalNote || '',
          timeoutHandle,
        });

        return reply.status(202).send({
          mode: 'SCHEDULED',
          jobId,
          scheduledFor: formattedRunAt,
          jitterSeconds: resolved.jitterSeconds,
          finalNote,
          message: `Timbratura ${body.action === 'IN' ? 'entrata' : 'uscita'} programmata per le ${formattedRunAt} (con variazione di ${resolved.jitterSeconds}s).`,
        });
      }

      // Esecuzione immediata (NOW, BACKDATED o LATE)
      // Nota: poiché su OrangeHRM canUserChangeCurrentTime è false (tolleranza max 180s),
      // l'orario effettivo di registrazione su OrangeHRM deve essere l'istante reale corrente (now),
      // mentre la nota conterrà l'indicazione dell'orario desiderato/giustificato.
      app.log.info(`Esecuzione immediata (${resolved.mode}) timbratura ${body.action}...`);
      const effectiveInstant = now;

      const snapshot =
        body.action === 'IN'
          ? await liveAdapter.punchIn(me.empNumber, {
              targetAt: effectiveInstant,
              timezone: 'Europe/Rome',
              note: finalNote,
            })
          : await liveAdapter.punchOut(me.empNumber, {
              targetAt: effectiveInstant,
              timezone: 'Europe/Rome',
              note: finalNote,
            });

      const modeDesc = resolved.mode === 'LATE' ? 'tardiva' : resolved.mode === 'BACKDATED' ? 'arretrata' : 'immediata';

      return reply.status(200).send({
        mode: resolved.mode,
        state: snapshot.state,
        snapshot,
        finalNote,
        message: `Timbratura ${body.action === 'IN' ? 'entrata' : 'uscita'} (${modeDesc}) registrata con successo su OrangeHRM!`,
      });
    } catch (err: unknown) {
      app.log.error(err, 'Errore esecuzione timbratura su OrangeHRM');
      const msg = err instanceof Error ? err.message : String(err);
      let detailStr = '';
      if (err && typeof err === 'object' && 'detail' in err) {
        detailStr = typeof (err as { detail: unknown }).detail === 'object'
          ? JSON.stringify((err as { detail: unknown }).detail)
          : String((err as { detail: unknown }).detail);
      }
      return reply.status(500).send({
        error: 'PUNCH_FAILED',
        message: `OrangeHRM: ${msg} ${detailStr}`.trim(),
        detail: detailStr || msg,
      });
    }
  });

  // DELETE /v1/attendance/jobs — annulla tutte le timbrature programmate
  app.delete('/v1/attendance/jobs', { preHandler: [checkAuth] }, async (_request, reply) => {
    const count = inMemoryJobs.size;
    for (const [id, job] of inMemoryJobs.entries()) {
      clearTimeout(job.timeoutHandle);
      inMemoryJobs.delete(id);
    }
    app.log.info(`[Scheduler] Tutte le timbrature programmate (${count}) sono state annullate`);
    return reply.status(200).send({
      message: count > 0 ? `Cancellate ${count} timbrature programmate.` : 'Nessuna timbratura programmata attiva.',
      cancelledCount: count,
    });
  });

  // DELETE /v1/attendance/jobs/:id — annulla una timbratura programmata in memoria
  app.delete('/v1/attendance/jobs/:id', { preHandler: [checkAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = inMemoryJobs.get(id);
    if (!job) {
      return reply.status(404).send({ error: 'NOT_FOUND', message: 'Job programmato non trovato' });
    }
    clearTimeout(job.timeoutHandle);
    inMemoryJobs.delete(id);
    app.log.info(`[Scheduler] Job ${id} annullato manualmente`);
    return reply.status(200).send({ message: 'Timbratura programmata annullata con successo.' });
  });
}
