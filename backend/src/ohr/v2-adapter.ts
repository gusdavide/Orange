/**
 * ohr/v2-adapter.ts — Implementazione OrangeHrmAdapter per API v2.
 *
 * Base URL: {OHRM_BASE_URL}/web/index.php
 * Usa curlRequest per massima affidabilità di rete.
 */
import { Temporal } from '@js-temporal/polyfill';
import { curlRequest } from './curl-client.js';
import type {
  OrangeHrmAdapter,
  AttendanceSnapshot,
  LocalDateTimeInput,
  MeResponse,
  OhrConfig,
} from './adapter.js';

// ---------------------------------------------------------------------------
// Errori Timbra
// ---------------------------------------------------------------------------

export class TimbraError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly detail?: unknown,
  ) {
    super(message);
    this.name = 'TimbraError';
  }
}

// ---------------------------------------------------------------------------
// Tipi interni risposta OrangeHRM v2
// ---------------------------------------------------------------------------

interface OhrPunchPayload {
  date: string;           // YYYY-MM-DD
  time: string;           // HH:MM
  timezoneOffset: string; // "1.0" o "2.0"
  timezoneName: string;
  note: string;
}

export interface OhrAttendanceRecordRaw {
  id: number;
  punchIn?: {
    utcDate?: string;
    utcTime?: string;
    userDate?: string;
    userTime?: string;
    offset?: string;
    note?: string | null;
  } | null;
  punchOut?: {
    utcDate?: string;
    utcTime?: string;
    userDate?: string;
    userTime?: string;
    offset?: string;
    note?: string | null;
  } | null;
  duration?: string; // ore decimali es. "5.62"
  state?: {
    id: string;
    name: string;
  };
}

export interface TodayStatsResponse {
  date: string;
  completedMinutes: number;
  totalWorkedMinutes: number;
  totalWorkedFormatted: string; // es. "5h 42m"
  currentShift: {
    punchInTime: string;
    elapsedMinutes: number;
  } | null;
  lastPause: {
    start: string;
    end: string | null;
    durationMinutes: number;
    isOngoing: boolean;
  } | null;
  records: Array<{
    id: number;
    punchInTime: string;
    punchOutTime: string | null;
    durationMinutes: number;
    noteIn: string | null;
    noteOut: string | null;
  }>;
}

// ---------------------------------------------------------------------------
// Implementazione
// ---------------------------------------------------------------------------

export class OrangeHrmV2Adapter implements OrangeHrmAdapter {
  private readonly baseUrl: string;

  constructor(
    ohrBaseUrl: string,
    private readonly getAuthHeader: () => Promise<{ [key: string]: string } | string>,
  ) {
    const cleanBase = ohrBaseUrl.replace(/\/web\/index\.php\/?$/, '').replace(/\/$/, '');
    this.baseUrl = `${cleanBase}/web/index.php`;
  }

  // -------------------------------------------------------------------------
  // Helper HTTP con curlRequest
  // -------------------------------------------------------------------------

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const auth = await this.getAuthHeader();
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: 'application/json',
    };

    let cookieHeader: string | undefined;

    if (typeof auth === 'string') {
      if (auth.startsWith('_orangehrm=') || auth.includes('=')) {
        cookieHeader = auth;
      } else {
        headers['Authorization'] = `Bearer ${auth}`;
      }
    } else {
      for (const [k, v] of Object.entries(auth)) {
        if (k.toLowerCase() === 'cookie') {
          cookieHeader = v;
        } else {
          headers[k] = v;
        }
      }
    }

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const url = `${this.baseUrl}${path}`;
    const res = await curlRequest(url, {
      method,
      headers,
      cookies: cookieHeader,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (res.status < 200 || res.status >= 300) {
      let errorDetail: unknown;
      try {
        errorDetail = JSON.parse(res.body);
      } catch {
        errorDetail = res.body;
      }
      throw new TimbraError(
        `OHR_HTTP_${res.status}`,
        `OrangeHRM ha risposto con ${res.status}`,
        errorDetail,
      );
    }

    try {
      return JSON.parse(res.body) as T;
    } catch (parseErr) {
      throw new TimbraError('OHR_PARSE_ERROR', 'Risposta JSON non valida da OrangeHRM', res.body);
    }
  }

  // -------------------------------------------------------------------------
  // Conversione orario locale → payload OrangeHRM
  // -------------------------------------------------------------------------

  private toOhrPayload(
    targetAt: Temporal.Instant,
    timezone: string,
    note?: string,
  ): OhrPunchPayload {
    const zdt = targetAt.toZonedDateTimeISO(timezone);

    const date = zdt.toPlainDate().toString(); // YYYY-MM-DD
    const time = `${String(zdt.hour).padStart(2, '0')}:${String(zdt.minute).padStart(2, '0')}`;

    const offsetHours = (zdt.offsetNanoseconds / 3_600_000_000_000).toFixed(1);

    return {
      date,
      time,
      timezoneOffset: offsetHours,
      timezoneName: timezone,
      note: note ?? '',
    };
  }

  // -------------------------------------------------------------------------
  // Conversione record OHR → AttendanceSnapshot
  // -------------------------------------------------------------------------

  private toSnapshot(record: OhrAttendanceRecordRaw): AttendanceSnapshot {
    const parseOhrInstant = (date?: string, time?: string, offset?: string): Temporal.Instant | null => {
      if (!date || !time) return null;
      try {
        const offNum = parseFloat(offset || '0');
        const sign = offNum >= 0 ? '+' : '-';
        const absVal = Math.abs(offNum);
        const hours = Math.floor(absVal);
        const mins = Math.round((absVal - hours) * 60);
        const offStr = `${sign}${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
        const timeWithSec = time.length === 5 ? `${time}:00` : time;
        const iso = `${date}T${timeWithSec}${offStr}`;
        return Temporal.Instant.from(iso);
      } catch {
        return null;
      }
    };

    const punchInUtc = record.punchIn
      ? parseOhrInstant(record.punchIn.userDate, record.punchIn.userTime, record.punchIn.offset)
      : null;

    const punchOutUtc = record.punchOut
      ? parseOhrInstant(record.punchOut.userDate, record.punchOut.userTime, record.punchOut.offset)
      : null;

    const isPunchedIn = record.state?.id?.toUpperCase().includes('IN') || (punchInUtc && !punchOutUtc);

    return {
      id: record.id,
      state: isPunchedIn ? 'PUNCHED_IN' : 'PUNCHED_OUT',
      punchInUtc: punchInUtc || Temporal.Now.instant(),
      punchOutUtc,
      punchInNote: record.punchIn?.note ?? null,
      punchOutNote: record.punchOut?.note ?? null,
      raw: record,
    };
  }

  // -------------------------------------------------------------------------
  // Implementazione interfaccia
  // -------------------------------------------------------------------------

  async getMe(): Promise<MeResponse> {
    const data = await this.request<{
      data: { empNumber: number; employeeId: string; firstName: string; lastName: string };
    }>('GET', '/api/v2/pim/myself');

    const { empNumber, employeeId, firstName, lastName } = data.data;
    return {
      empNumber,
      employeeId,
      displayName: `${firstName} ${lastName}`.trim(),
    };
  }

  async getConfig(): Promise<OhrConfig> {
    const data = await this.request<{
      data: {
        canUserChangeCurrentTime: boolean;
        canUserModifyAttendance: boolean;
        canSupervisorModifyAttendance: boolean;
      };
    }>('GET', '/api/v2/attendance/configs');

    return data.data;
  }

  async getLatest(empNumber: number): Promise<AttendanceSnapshot | null> {
    try {
      const data = await this.request<{ data: OhrAttendanceRecordRaw }>(
        'GET',
        `/api/v2/attendance/records/latest?empNumber=${empNumber}`,
      );
      if (!data.data || !data.data.id) return null;
      return this.toSnapshot(data.data);
    } catch (err: unknown) {
      if (err instanceof TimbraError && err.code === 'OHR_HTTP_404') {
        return null;
      }
      throw err;
    }
  }

  async listRecords(
    empNumber: number,
    from: string,
    to: string,
  ): Promise<AttendanceSnapshot[]> {
    const params = new URLSearchParams({ empNumber: String(empNumber), fromDate: from, toDate: to });
    const data = await this.request<{ data: OhrAttendanceRecordRaw[] }>(
      'GET',
      `/api/v2/attendance/records?${params.toString()}`,
    );
    return (data.data || []).map((r) => this.toSnapshot(r));
  }

  /**
   * Recupera i record del giorno ed elabora statistiche (ore totali e pause).
   */
  async getTodayStats(dateStr: string): Promise<TodayStatsResponse> {
    const res = await this.request<{
      data: OhrAttendanceRecordRaw[];
      meta?: { sum?: { hours?: number; minutes?: number } };
    }>('GET', `/api/v2/attendance/records?date=${dateStr}`);

    const rawList = res.data || [];
    // Ordina in ordine cronologico crescente per calcolare pause
    const sorted = [...rawList].sort((a, b) => {
      const timeA = a.punchIn?.userTime || '00:00';
      const timeB = b.punchIn?.userTime || '00:00';
      return timeA.localeCompare(timeB);
    });

    const parseTimeToMinutes = (t?: string): number => {
      if (!t) return 0;
      const [h, m] = t.split(':').map(Number);
      return (h || 0) * 60 + (m || 0);
    };

    const now = new Date();
    const currentNowMinutes = now.getHours() * 60 + now.getMinutes();

    let completedMinutes = 0;
    let currentShift: TodayStatsResponse['currentShift'] = null;
    const formattedRecords: TodayStatsResponse['records'] = [];

    let lastCompletedOutMinutes: number | null = null;
    let lastCompletedOutStr: string | null = null;
    let lastPause: TodayStatsResponse['lastPause'] = null;

    for (const r of sorted) {
      const inTime = r.punchIn?.userTime || '';
      const outTime = r.punchOut?.userTime || null;
      const inMins = parseTimeToMinutes(inTime);

      // Se c'è stata una precedente uscita, calcola la pausa tra l'uscita precedente e questa entrata
      if (lastCompletedOutMinutes !== null && lastCompletedOutStr && inTime) {
        const pauseMins = Math.max(0, inMins - lastCompletedOutMinutes);
        lastPause = {
          start: lastCompletedOutStr,
          end: inTime,
          durationMinutes: pauseMins,
          isOngoing: false,
        };
      }

      if (outTime) {
        const outMins = parseTimeToMinutes(outTime);
        const shiftDuration = Math.max(0, outMins - inMins);
        completedMinutes += shiftDuration;
        lastCompletedOutMinutes = outMins;
        lastCompletedOutStr = outTime;

        formattedRecords.push({
          id: r.id,
          punchInTime: inTime,
          punchOutTime: outTime,
          durationMinutes: shiftDuration,
          noteIn: r.punchIn?.note ?? null,
          noteOut: r.punchOut?.note ?? null,
        });
      } else {
        // Turno aperto in corso
        const elapsed = Math.max(0, currentNowMinutes - inMins);
        currentShift = {
          punchInTime: inTime,
          elapsedMinutes: elapsed,
        };
        formattedRecords.push({
          id: r.id,
          punchInTime: inTime,
          punchOutTime: null,
          durationMinutes: elapsed,
          noteIn: r.punchIn?.note ?? null,
          noteOut: null,
        });
      }
    }

    // Se l'utente non ha turni aperti ma ha completato un turno oggi,
    // significa che è attualmente FUORI / IN PAUSA!
    if (!currentShift && lastCompletedOutMinutes !== null && lastCompletedOutStr) {
      const ongoingPauseMins = Math.max(0, currentNowMinutes - lastCompletedOutMinutes);
      lastPause = {
        start: lastCompletedOutStr,
        end: null,
        durationMinutes: ongoingPauseMins,
        isOngoing: true,
      };
    }

    const totalWorkedMinutes = completedMinutes + (currentShift ? currentShift.elapsedMinutes : 0);
    const totH = Math.floor(totalWorkedMinutes / 60);
    const totM = totalWorkedMinutes % 60;
    const totalWorkedFormatted = `${totH}h ${String(totM).padStart(2, '0')}m`;

    return {
      date: dateStr,
      completedMinutes,
      totalWorkedMinutes,
      totalWorkedFormatted,
      currentShift,
      lastPause,
      records: formattedRecords.reverse(), // mostriamo prima i più recenti
    };
  }

  async checkOverlap(
    _action: 'IN' | 'OUT',
    empNumber: number,
    input: LocalDateTimeInput,
  ): Promise<boolean> {
    const payload = this.toOhrPayload(input.targetAt, input.timezone, input.note);
    const endpoint = _action === 'IN' ? 'punch-in' : 'punch-out';
    try {
      const data = await this.request<{ data: { valid: boolean } }>(
        'GET',
        `/api/v2/attendance/${endpoint}/overlaps?empNumber=${empNumber}&timezoneOffset=${payload.timezoneOffset}&date=${payload.date}&time=${payload.time}`,
      );
      return data.data?.valid === false;
    } catch {
      return false;
    }
  }

  async punchIn(_empNumber: number, input: LocalDateTimeInput): Promise<AttendanceSnapshot> {
    const payload = this.toOhrPayload(input.targetAt, input.timezone, input.note);
    const data = await this.request<{ data: OhrAttendanceRecordRaw }>(
      'POST',
      `/api/v2/attendance/records`,
      payload,
    );
    return this.toSnapshot(data.data);
  }

  async punchOut(_empNumber: number, input: LocalDateTimeInput): Promise<AttendanceSnapshot> {
    const payload = this.toOhrPayload(input.targetAt, input.timezone, input.note);
    const data = await this.request<{ data: OhrAttendanceRecordRaw }>(
      'PUT',
      `/api/v2/attendance/records`,
      payload,
    );
    return this.toSnapshot(data.data);
  }
}
