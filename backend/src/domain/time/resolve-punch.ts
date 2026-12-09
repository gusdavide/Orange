/**
 * domain/time/resolve-punch.ts
 *
 * Funzione core per la risoluzione dell'orario di timbratura.
 * Determina il modo (NOW/BACKDATED/SCHEDULED/LATE), l'istante target,
 * il jitter e la nota automatica.
 */
import { Temporal } from '@js-temporal/polyfill';

// ---------------------------------------------------------------------------
// Tipi pubblici
// ---------------------------------------------------------------------------

export type WhenInput =
  | { type: 'NOW' }
  | { type: 'RELATIVE'; minutes: number } // negativo = arretrato
  | { type: 'AT'; time: string; date?: string }; // "HH:MM", date opzionale = oggi

export type PunchMode = 'NOW' | 'BACKDATED' | 'SCHEDULED' | 'LATE';

export interface ResolvedPunch {
  mode: PunchMode;
  /** Istante UTC da usare come orario della timbratura */
  targetAt: Temporal.Instant;
  /** Quando eseguire il job (targetAt + jitter per SCHEDULED) */
  runAt: Temporal.Instant;
  jitterSeconds: number;
  /** Nota automatica da aggiungere alla timbratura */
  autoNote: string;
  /** Se true, richiede permesso backdating in OrangeHRM */
  needsBackdatingPermission: boolean;
}

export interface ResolveConfig {
  now: Temporal.Instant;
  timezone: string;
  jitterSeconds: number; // ampiezza jitter (±)
  scheduleMinLeadSeconds: number; // soglia minima per schedulare
  lateGraceSeconds: number; // tolleranza per considerare LATE
  maxBackdateMinutes: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Formatta un Temporal.Instant come "HH:MM" nel fuso orario dato.
 */
function formatTime(instant: Temporal.Instant, tz: string): string {
  const zdt = instant.toZonedDateTimeISO(tz);
  return `${String(zdt.hour).padStart(2, '0')}:${String(zdt.minute).padStart(2, '0')}`;
}

/**
 * Genera un jitter casuale intero in [-max, +max] secondi.
 */
function randomJitter(maxSeconds: number): number {
  return Math.round((Math.random() * 2 - 1) * maxSeconds);
}

// ---------------------------------------------------------------------------
// resolvePunch
// ---------------------------------------------------------------------------

/**
 * Risolve l'input temporale dell'utente in un ResolvedPunch concreto.
 *
 * @param when  - Richiesta dell'utente (NOW / RELATIVE / AT)
 * @param config - Parametri di configurazione (no globali)
 */
export function resolvePunch(when: WhenInput, config: ResolveConfig): ResolvedPunch {
  const { now, timezone, jitterSeconds, scheduleMinLeadSeconds, lateGraceSeconds } = config;

  switch (when.type) {
    // -----------------------------------------------------------------------
    case 'NOW': {
      return {
        mode: 'NOW',
        targetAt: now,
        runAt: now,
        jitterSeconds: 0,
        autoNote: '',
        needsBackdatingPermission: false,
      };
    }

    // -----------------------------------------------------------------------
    case 'RELATIVE': {
      const offsetSeconds = when.minutes * 60;
      const targetAt = now.add({ seconds: offsetSeconds });

      if (when.minutes > 0) {
        // Relativo positivo (es. "Tra 10 minuti"):
        // Se c'è sufficiente lead time (> scheduleMinLeadSeconds), è SCHEDULED
        if (offsetSeconds > scheduleMinLeadSeconds) {
          const jitter = randomJitter(jitterSeconds);
          const runAt = targetAt.add({ seconds: jitter });
          const targetTimeStr = formatTime(targetAt, timezone);
          const autoNote = `programmato per le ${targetTimeStr}`;

          return {
            mode: 'SCHEDULED',
            targetAt,
            runAt,
            jitterSeconds: jitter,
            autoNote,
            needsBackdatingPermission: false,
          };
        }

        // Se invece il tempo è brevissimo (es. < 90s), esegui subito
        return {
          mode: 'NOW',
          targetAt: now,
          runAt: now,
          jitterSeconds: 0,
          autoNote: '',
          needsBackdatingPermission: false,
        };
      }

      if (when.minutes === 0) {
        return {
          mode: 'NOW',
          targetAt: now,
          runAt: now,
          jitterSeconds: 0,
          autoNote: '',
          needsBackdatingPermission: false,
        };
      }

      // Arretrato: minutes < 0 (es. "10 minuti fa")
      const absMinutes = Math.abs(when.minutes);
      const nowTime = formatTime(now, timezone);
      const targetTime = formatTime(targetAt, timezone);
      const autoNote = `10 min fa: ore ${targetTime}`;

      return {
        mode: 'BACKDATED',
        targetAt,
        runAt: now,
        jitterSeconds: 0,
        autoNote,
        needsBackdatingPermission: true,
      };
    }

    // -----------------------------------------------------------------------
    case 'AT': {
      // Calcola la data target (oggi nel fuso orario, oppure quella fornita)
      const nowZdt = now.toZonedDateTimeISO(timezone);

      let targetDate: Temporal.PlainDate;
      if (when.date) {
        targetDate = Temporal.PlainDate.from(when.date);
      } else {
        targetDate = nowZdt.toPlainDate();
      }

      // Parse "HH:MM"
      const [hStr, mStr] = when.time.split(':');
      const hour = parseInt(hStr ?? '0', 10);
      const minute = parseInt(mStr ?? '0', 10);

      const targetZdt = targetDate.toZonedDateTime({
        timeZone: timezone,
        plainTime: Temporal.PlainTime.from({ hour, minute }),
      });

      const targetAt = targetZdt.toInstant();
      const deltaSeconds = Temporal.Instant.compare(targetAt, now) === 1
        ? Number(targetAt.epochSeconds) - Number(now.epochSeconds)
        : Number(now.epochSeconds) - Number(targetAt.epochSeconds);

      const isFuture = Temporal.Instant.compare(targetAt, now) > 0;
      const targetTimeStr = formatTime(targetAt, timezone);

      if (isFuture && (Number(targetAt.epochSeconds) - Number(now.epochSeconds)) > scheduleMinLeadSeconds) {
        // SCHEDULED: abbastanza tempo per programmare con jitter
        const jitter = randomJitter(jitterSeconds);
        const runAt = targetAt.add({ seconds: jitter });
        const autoNote = `Timbratura programmata per le ${targetTimeStr}`;

        return {
          mode: 'SCHEDULED',
          targetAt,
          runAt,
          jitterSeconds: jitter,
          autoNote,
          needsBackdatingPermission: false,
        };
      }

      // LATE: orario già passato, oppure delta < lead time
      // Timbra subito (now), ma con nota dell'orario richiesto
      const autoNote = `ore ${targetTimeStr}`;
      void deltaSeconds; // usato implicitamente nella condizione sopra

      return {
        mode: 'LATE',
        targetAt: now,
        runAt: now,
        jitterSeconds: 0,
        autoNote,
        needsBackdatingPermission: false,
      };
    }

    default: {
      // TypeScript exhaustive check
      const _never: never = when;
      throw new Error(`Tipo WhenInput sconosciuto: ${JSON.stringify(_never)}`);
    }
  }
}
