/**
 * ohr/adapter.ts — Interfaccia OrangeHrmAdapter.
 *
 * Definisce il contratto che ogni implementazione OrangeHRM deve rispettare.
 */
import { Temporal } from '@js-temporal/polyfill';

// ---------------------------------------------------------------------------
// Tipi di input/output
// ---------------------------------------------------------------------------

export interface LocalDateTimeInput {
  targetAt: Temporal.Instant;
  timezone: string;
  note?: string;
}

export interface AttendanceSnapshot {
  id: number;
  /** Stato corrente del dipendente */
  state: 'PUNCHED_IN' | 'PUNCHED_OUT';
  /** Istante UTC di entrata */
  punchInUtc: Temporal.Instant;
  /** Istante UTC di uscita (null se non ancora uscito) */
  punchOutUtc: Temporal.Instant | null;
  /** Nota di entrata */
  punchInNote: string | null;
  /** Nota di uscita */
  punchOutNote: string | null;
  /** Payload grezzo dall'API OrangeHRM */
  raw: unknown;
}

export interface MeResponse {
  empNumber: number;
  employeeId: string;
  displayName: string;
}

export interface OhrConfig {
  canUserChangeCurrentTime: boolean;
  canUserModifyAttendance: boolean;
  canSupervisorModifyAttendance: boolean;
}

// ---------------------------------------------------------------------------
// Interfaccia adapter
// ---------------------------------------------------------------------------

export interface OrangeHrmAdapter {
  /** Dati del dipendente corrente */
  getMe(): Promise<MeResponse>;

  /** Configurazione permessi OrangeHRM */
  getConfig(): Promise<OhrConfig>;

  /** Ultimo record presenze del dipendente */
  getLatest(empNumber: number): Promise<AttendanceSnapshot | null>;

  /** Lista record presenze in un intervallo di date (formato ISO: YYYY-MM-DD) */
  listRecords(empNumber: number, from: string, to: string): Promise<AttendanceSnapshot[]>;

  /** Verifica se esiste sovrapposizione per l'azione richiesta */
  checkOverlap(
    action: 'IN' | 'OUT',
    empNumber: number,
    input: LocalDateTimeInput,
  ): Promise<boolean>;

  /** Effettua timbratura di entrata */
  punchIn(empNumber: number, input: LocalDateTimeInput): Promise<AttendanceSnapshot>;

  /** Effettua timbratura di uscita */
  punchOut(empNumber: number, input: LocalDateTimeInput): Promise<AttendanceSnapshot>;
}
