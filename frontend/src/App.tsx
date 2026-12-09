import React, { useState, useEffect, useCallback } from 'react';
import {
  Clock,
  LogIn,
  LogOut,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  User,
  XCircle,
  Send,
  Timer,
  Eraser,
  Coffee,
  Briefcase,
  ChevronDown,
  ChevronUp,
  Lock,
  KeyRound
} from 'lucide-react';

interface AttendanceRecord {
  id: number;
  state: 'PUNCHED_IN' | 'PUNCHED_OUT';
  punchInUtc: string;
  punchOutUtc?: string | null;
  punchInLocalTime?: string | null;
  punchOutLocalTime?: string | null;
  punchInNote?: string | null;
  punchOutNote?: string | null;
}

interface ScheduledJob {
  id: string;
  action: 'IN' | 'OUT';
  runAt: string;
  targetAt: string;
  jitterSeconds: number;
  note?: string;
}

interface TodayStats {
  date: string;
  completedMinutes: number;
  totalWorkedMinutes: number;
  totalWorkedFormatted: string;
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

const TOKEN_KEY = 'timbra_jwt_token';
const getSavedToken = (): string | null => localStorage.getItem(TOKEN_KEY);
const saveToken = (token: string) => localStorage.setItem(TOKEN_KEY, token);
const removeToken = () => localStorage.removeItem(TOKEN_KEY);

export default function App() {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => !!getSavedToken());
  const [pinInput, setPinInput] = useState<string>('');
  const [pinError, setPinError] = useState<string>('');
  const [isLoggingIn, setIsLoggingIn] = useState<boolean>(false);

  const [loading, setLoading] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [statusRecord, setStatusRecord] = useState<AttendanceRecord | null>(null);
  const [todayStats, setTodayStats] = useState<TodayStats | null>(null);
  const [showShiftDetails, setShowShiftDetails] = useState<boolean>(false);

  const [employeeName, setEmployeeName] = useState<string>('Caricamento...');
  const [action, setAction] = useState<'IN' | 'OUT'>('OUT');
  const [whenType, setWhenType] = useState<'NOW' | 'RELATIVE_MINUS_10' | 'RELATIVE_PLUS_10' | 'AT'>('NOW');
  const [customTime, setCustomTime] = useState<string>('');
  const [userNote, setUserNote] = useState<string>('');
  const [alert, setAlert] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);

  // Job programmati
  const [scheduledJobs, setScheduledJobs] = useState<ScheduledJob[]>([]);

  // Orologio tempo reale
  const [currentDate, setCurrentDate] = useState<Date>(new Date());
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentDate(new Date());
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const currentTimeStr = currentDate.toLocaleTimeString('it-IT', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  // Client fetch autenticato (gestisce Bearer Token e logout automatico su 401)
  const authFetch = useCallback(async (url: string, options: RequestInit = {}): Promise<Response> => {
    const token = getSavedToken();
    const headers = new Headers(options.headers || {});
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    const res = await fetch(url, { ...options, headers });
    if (res.status === 401) {
      removeToken();
      setIsAuthenticated(false);
    }
    return res;
  }, []);

  // Funzione per recuperare lo stato reale da OrangeHRM tramite il backend
  const fetchStatus = useCallback(async (isManualRefresh = false) => {
    if (isManualRefresh) setRefreshing(true);
    try {
      const res = await authFetch('/v1/attendance/status');
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || `Errore HTTP ${res.status}`);
      }
      const data = await res.json();
      if (data.employee?.displayName) {
        setEmployeeName(data.employee.displayName);
      }
      if (data.current) {
        setStatusRecord(data.current);
        if (data.current.state === 'PUNCHED_IN') {
          setAction('OUT');
        } else {
          setAction('IN');
        }
      } else {
        setStatusRecord(null);
        setAction('IN');
      }
      if (data.todayStats) {
        setTodayStats(data.todayStats);
      }
      if (Array.isArray(data.scheduledJobs)) {
        setScheduledJobs(data.scheduledJobs);
      }
      if (isManualRefresh) {
        setAlert({ type: 'info', message: 'Stato sincronizzato con OrangeHRM.' });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setAlert({
        type: 'error',
        message: `Impossibile sincronizzare lo stato: ${msg}. Verifica che la VPN Wireguard sia attiva e il backend avviato.`,
      });
    } finally {
      if (isManualRefresh) setRefreshing(false);
    }
  }, [authFetch]);

  // Caricamento iniziale quando autenticato
  useEffect(() => {
    if (isAuthenticated) {
      fetchStatus();
    }
  }, [isAuthenticated, fetchStatus]);

  // Sottomissione del PIN
  const handlePinSubmit = useCallback(async (pinToSubmit: string) => {
    if (!pinToSubmit || isLoggingIn) return;
    setIsLoggingIn(true);
    setPinError('');
    try {
      const res = await fetch('/v1/auth/pin-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pinToSubmit }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPinError(data.message || 'PIN errato. Riprova.');
        setPinInput('');
      } else if (data.token) {
        saveToken(data.token);
        setIsAuthenticated(true);
        setPinInput('');
        setPinError('');
      }
    } catch {
      setPinError('Impossibile contattare il server.');
      setPinInput('');
    } finally {
      setIsLoggingIn(false);
    }
  }, [isLoggingIn]);

  const handleKeypadPress = useCallback((digit: string) => {
    if (isLoggingIn) return;
    setPinInput((prev) => {
      const next = prev + digit;
      if (next.length === 4) {
        handlePinSubmit(next);
      }
      return next.slice(0, 8);
    });
  }, [isLoggingIn, handlePinSubmit]);

  // Listener da tastiera fisica
  useEffect(() => {
    if (isAuthenticated) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key >= '0' && e.key <= '9') {
        handleKeypadPress(e.key);
      } else if (e.key === 'Backspace') {
        setPinInput((prev) => prev.slice(0, -1));
      } else if (e.key === 'Escape' || e.key === 'c' || e.key === 'C') {
        setPinInput('');
      } else if (e.key === 'Enter' && pinInput.length > 0) {
        handlePinSubmit(pinInput);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAuthenticated, pinInput, handleKeypadPress, handlePinSubmit]);

  // Gestione selezione preset con proposta automatica nel campo nota
  const handleSelectPreset = (type: 'NOW' | 'RELATIVE_MINUS_10' | 'RELATIVE_PLUS_10' | 'AT') => {
    setWhenType(type);
    const now = new Date();
    if (type === 'NOW') {
      if (userNote.startsWith('ore ') || userNote.startsWith('10 min fa') || userNote.startsWith('programmato')) {
        setUserNote('');
      }
    } else if (type === 'RELATIVE_MINUS_10') {
      const past = new Date(now.getTime() - 10 * 60 * 1000);
      const pastStr = past.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
      setUserNote(`10 min fa: ore ${pastStr}`);
    } else if (type === 'RELATIVE_PLUS_10') {
      const future = new Date(now.getTime() + 10 * 60 * 1000);
      const futureStr = future.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
      setUserNote(`programmato per le ore ${futureStr}`);
    } else if (type === 'AT' && customTime) {
      setUserNote(`ore ${customTime}`);
    }
  };

  const handleCustomTimeChange = (val: string) => {
    setCustomTime(val);
    if (val) {
      setUserNote(`ore ${val}`);
    }
  };

  const remainingChars = 250 - userNote.length;

  const handlePunch = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setAlert(null);

    try {
      if (whenType === 'AT' && !customTime) {
        setAlert({ type: 'error', message: 'Inserisci un orario valido per la timbratura.' });
        setLoading(false);
        return;
      }

      const res = await authFetch('/v1/attendance/punch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          whenType,
          customTime: whenType === 'AT' ? customTime : undefined,
          userNote: userNote.trim() || undefined,
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(data.message || `Errore HTTP ${res.status}`);
      }

      if (res.status === 202) {
        setAlert({
          type: 'success',
          message: data.message || `Timbratura programmata con successo!`,
        });
      } else {
        setAlert({
          type: 'success',
          message: data.message || `Timbratura registrata con successo su OrangeHRM!`,
        });
      }

      await fetchStatus();
      setUserNote('');
      setWhenType('NOW');
      setCustomTime('');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setAlert({
        type: 'error',
        message: `Errore durante la registrazione: ${msg}`,
      });
    } finally {
      setLoading(false);
    }
  };

  const handleCancelJob = async (id: string) => {
    try {
      await authFetch(`/v1/attendance/jobs/${id}`, { method: 'DELETE' });
      setScheduledJobs((prev) => prev.filter((j) => j.id !== id));
      setAlert({ type: 'info', message: 'Timbratura programmata annullata.' });
    } catch {
      setScheduledJobs((prev) => prev.filter((j) => j.id !== id));
    }
  };

  // Calcolo formattazione dell'orario di entrata
  const formatPunchInDisplay = (): string => {
    if (!statusRecord?.punchInUtc) return '--:--';
    if (statusRecord.punchInLocalTime) {
      const parts = statusRecord.punchInLocalTime.split(' ');
      if (parts[1]) return parts[1];
    }
    const d = new Date(statusRecord.punchInUtc);
    return d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  };

  // Helper formattazione minuti in H:mm
  const formatMinutes = (totalMins: number): string => {
    const h = Math.floor(Math.max(0, totalMins) / 60);
    const m = Math.floor(Math.max(0, totalMins) % 60);
    return `${h}h ${String(m).padStart(2, '0')}m`;
  };

  // Calcolo dinamico in tempo reale del turno aperto e delle ore totali
  const computeLiveStats = () => {
    if (!todayStats) {
      return {
        totalWorkedStr: '--h --m',
        currentShiftElapsedStr: null,
        currentShiftElapsedMinutes: 0,
        pauseDisplayStr: null,
      };
    }

    const nowMinutes = currentDate.getHours() * 60 + currentDate.getMinutes();
    let currentShiftMins = 0;
    let currentShiftElapsedStr: string | null = null;

    if (todayStats.currentShift) {
      const [h, m] = todayStats.currentShift.punchInTime.split(':').map(Number);
      const inMins = h * 60 + m;
      currentShiftMins = Math.max(0, nowMinutes - inMins);
      currentShiftElapsedStr = formatMinutes(currentShiftMins);
    }

    const liveTotalMinutes = todayStats.completedMinutes + currentShiftMins;
    const totalWorkedStr = formatMinutes(liveTotalMinutes);

    // Gestione visualizzazione pausa
    let pauseDisplayStr: string | null = null;
    if (todayStats.lastPause) {
      const p = todayStats.lastPause;
      if (p.isOngoing) {
        // Pausa attualmente in corso
        const [outH, outM] = p.start.split(':').map(Number);
        const pauseStartMins = outH * 60 + outM;
        const currentPauseDuration = Math.max(0, nowMinutes - pauseStartMins);
        pauseDisplayStr = `In pausa da ${formatMinutes(currentPauseDuration)} (dalle ${p.start})`;
      } else {
        // Pausa precedente conclusa
        pauseDisplayStr = `${formatMinutes(p.durationMinutes)} (dalle ${p.start} alle ${p.end})`;
      }
    }

    return {
      totalWorkedStr,
      currentShiftElapsedStr,
      currentShiftElapsedMinutes: currentShiftMins,
      pauseDisplayStr,
    };
  };

  if (!isAuthenticated) {
    return (
      <div className="max-w-md mx-auto px-4 py-12 flex flex-col items-center justify-center min-h-[85vh]">
        <div className="w-16 h-16 rounded-3xl bg-orange-50 border border-orange-200 text-orange-600 flex items-center justify-center mb-4 shadow-sm">
          <KeyRound className="w-8 h-8" />
        </div>
        <h1 className="text-2xl font-bold text-slate-900 mb-1 flex items-center gap-2">
          <span className="w-3 h-3 rounded-full bg-orange-500 inline-block animate-pulse"></span>
          Timbra
        </h1>
        <p className="text-sm text-slate-500 mb-6 font-medium">Inserisci il PIN per accedere</p>

        {/* Indicatori cifre PIN */}
        <div className="flex gap-4 mb-6">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className={`w-4 h-4 rounded-full border-2 transition-all duration-150 ${
                pinInput.length > idx
                  ? 'bg-orange-600 border-orange-600 scale-110 shadow-sm'
                  : 'bg-slate-100 border-slate-300'
              }`}
            />
          ))}
        </div>

        {/* Messaggio di errore */}
        {pinError && (
          <div className="mb-4 text-xs font-semibold text-rose-600 bg-rose-50 border border-rose-200 px-3.5 py-2 rounded-xl flex items-center gap-1.5">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {pinError}
          </div>
        )}

        {/* Tastierino numerico mobile-friendly */}
        <div className="grid grid-cols-3 gap-3 w-64 mb-6">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num) => (
            <button
              key={num}
              onClick={() => handleKeypadPress(String(num))}
              disabled={isLoggingIn}
              className="h-14 rounded-2xl bg-white border border-slate-200 text-2xl font-semibold text-slate-800 hover:bg-orange-50 hover:border-orange-300 active:scale-95 transition shadow-sm flex items-center justify-center cursor-pointer"
            >
              {num}
            </button>
          ))}
          <button
            onClick={() => { setPinInput(''); setPinError(''); }}
            disabled={isLoggingIn}
            className="h-14 rounded-2xl bg-slate-50 border border-slate-200 text-sm font-semibold text-slate-500 hover:bg-slate-100 active:scale-95 transition flex items-center justify-center cursor-pointer"
          >
            C
          </button>
          <button
            onClick={() => handleKeypadPress('0')}
            disabled={isLoggingIn}
            className="h-14 rounded-2xl bg-white border border-slate-200 text-2xl font-semibold text-slate-800 hover:bg-orange-50 hover:border-orange-300 active:scale-95 transition shadow-sm flex items-center justify-center cursor-pointer"
          >
            0
          </button>
          <button
            onClick={() => setPinInput((prev) => prev.slice(0, -1))}
            disabled={isLoggingIn}
            className="h-14 rounded-2xl bg-slate-50 border border-slate-200 text-slate-600 hover:bg-slate-100 active:scale-95 transition flex items-center justify-center cursor-pointer text-lg font-bold"
          >
            ⌫
          </button>
        </div>

        <p className="text-xs text-slate-400 text-center font-medium">
          Puoi digitare il PIN anche dalla tastiera
        </p>
      </div>
    );
  }

  const live = computeLiveStats();

  return (
    <div className="max-w-md mx-auto px-4 py-6">
      {/* Header */}
      <header className="flex items-center justify-between mb-5 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <span className="w-3 h-3 rounded-full bg-orange-500 inline-block animate-pulse"></span>
            Timbra
          </h1>
          <p className="text-xs text-slate-500 font-medium">OrangeHRM • Presenze & Note</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-right">
            <div className="text-sm font-semibold text-slate-800 flex items-center gap-1 justify-end">
              <User className="w-3.5 h-3.5 text-slate-400" />
              {employeeName}
            </div>
            <div className="text-xs text-slate-400 font-mono">{currentTimeStr}</div>
          </div>
          <button
            onClick={() => fetchStatus(true)}
            disabled={refreshing}
            className="p-2 rounded-full hover:bg-slate-100 text-slate-600 transition"
            title="Sincronizza stato con OrangeHRM"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-orange-600' : ''}`} />
          </button>
          <button
            onClick={() => {
              removeToken();
              setIsAuthenticated(false);
              setStatusRecord(null);
            }}
            className="p-2 rounded-full hover:bg-rose-50 text-slate-400 hover:text-rose-600 transition"
            title="Blocca applicazione (Logout)"
          >
            <Lock className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Notifiche / Alert */}
      {alert && (
        <div
          className={`mb-4 p-3.5 rounded-xl text-sm flex items-start gap-2.5 transition ${
            alert.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
              : alert.type === 'error'
              ? 'bg-rose-50 text-rose-800 border border-rose-200'
              : 'bg-blue-50 text-blue-800 border border-blue-200'
          }`}
        >
          {alert.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 mt-0.5 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          )}
          <div className="flex-1 font-medium">{alert.message}</div>
          <button onClick={() => setAlert(null)} className="text-xs opacity-60 hover:opacity-100">
            ×
          </button>
        </div>
      )}

      {/* Card Stato Corrente */}
      <div className="bg-white rounded-2xl p-5 shadow-sm border border-slate-200 mb-4">
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Stato Attuale
          </span>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold ${
              statusRecord?.state === 'PUNCHED_IN'
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-slate-100 text-slate-600'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                statusRecord?.state === 'PUNCHED_IN' ? 'bg-emerald-500' : 'bg-slate-400'
              }`}
            />
            {statusRecord?.state === 'PUNCHED_IN' ? 'ENTRATO (Al lavoro)' : 'USCITO (Fuori)'}
          </span>
        </div>

        {statusRecord?.state === 'PUNCHED_IN' ? (
          <div className="space-y-2">
            <div className="flex items-baseline justify-between">
              <div>
                <span className="text-3xl font-extrabold text-slate-900 font-mono">
                  {formatPunchInDisplay()}
                </span>
                <span className="text-xs text-slate-500 ml-2">ora di ingresso</span>
              </div>
              {live.currentShiftElapsedStr && (
                <div className="text-right">
                  <span className="text-xs text-slate-400 block font-medium">al lavoro da</span>
                  <span className="text-base font-bold text-emerald-700 font-mono">
                    {live.currentShiftElapsedStr}
                  </span>
                </div>
              )}
            </div>
            {statusRecord.punchInNote && (
              <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-100 text-xs text-slate-600 italic">
                <span className="font-semibold text-slate-500 not-italic">Nota: </span>"
                {statusRecord.punchInNote}"
              </div>
            )}
          </div>
        ) : (
          <div className="py-1">
            <p className="text-sm text-slate-600 font-medium">
              Nessun turno aperto in questo momento.
            </p>
            {live.pauseDisplayStr && (
              <p className="text-xs text-amber-700 mt-1 font-medium flex items-center gap-1">
                <Coffee className="w-3.5 h-3.5" />
                {live.pauseDisplayStr}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Card Statistiche Giornaliere (Ore Lavorate Oggi & Pausa) */}
      <div className="bg-gradient-to-br from-slate-900 to-slate-800 text-white rounded-2xl p-5 shadow-sm mb-5">
        <div className="flex items-center justify-between pb-3 border-b border-slate-700/60">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-orange-500/20 text-orange-400 flex items-center justify-center">
              <Briefcase className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Ore Totali Oggi
              </div>
              <div className="text-2xl font-black font-mono text-white tracking-tight">
                {live.totalWorkedStr}
              </div>
            </div>
          </div>

          {/* Badge ultima pausa */}
          {live.pauseDisplayStr && (
            <div className="text-right">
              <div className="text-[10px] uppercase font-semibold text-slate-400 flex items-center gap-1 justify-end">
                <Coffee className="w-3 h-3 text-amber-400" />
                {todayStats?.lastPause?.isOngoing ? 'Pausa in corso' : 'Ultima pausa'}
              </div>
              <div className="text-xs font-semibold text-amber-300 font-mono mt-0.5">
                {live.pauseDisplayStr}
              </div>
            </div>
          )}
        </div>

        {/* Toggle dettaglio turni di oggi */}
        {todayStats && todayStats.records.length > 0 && (
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setShowShiftDetails(!showShiftDetails)}
              className="w-full flex items-center justify-between text-[11px] text-slate-400 hover:text-white transition py-1"
            >
              <span>Dettaglio turni di oggi ({todayStats.records.length})</span>
              {showShiftDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>

            {showShiftDetails && (
              <div className="mt-2 space-y-1.5 pt-2 border-t border-slate-700/50">
                {todayStats.records.map((r, idx) => (
                  <div
                    key={r.id || idx}
                    className="flex items-center justify-between text-xs py-1 px-2.5 rounded-lg bg-slate-800/80 border border-slate-700/40"
                  >
                    <div className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-orange-400"></span>
                      <span className="font-mono">
                        {r.punchInTime} ➔ {r.punchOutTime || 'in corso'}
                      </span>
                    </div>
                    <span className="font-mono font-semibold text-orange-300">
                      {formatMinutes(r.durationMinutes)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Form di Timbratura */}
      <form onSubmit={handlePunch} className="bg-white rounded-2xl p-5 shadow-sm border border-slate-200 space-y-5">
        {/* Scelta Azione (Entrata / Uscita) */}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
            Azione
          </label>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setAction('IN')}
              className={`py-3 px-4 rounded-xl font-bold flex items-center justify-center gap-2 border transition ${
                action === 'IN'
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-md shadow-emerald-200'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <LogIn className="w-5 h-5" />
              ENTRATA
            </button>
            <button
              type="button"
              onClick={() => setAction('OUT')}
              className={`py-3 px-4 rounded-xl font-bold flex items-center justify-center gap-2 border transition ${
                action === 'OUT'
                  ? 'bg-orange-600 text-white border-orange-600 shadow-md shadow-orange-200'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <LogOut className="w-5 h-5" />
              USCITA
            </button>
          </div>
        </div>

        {/* Preset Orari ("Quando?") */}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5" />
            Quando vuoi timbrare?
          </label>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <button
              type="button"
              onClick={() => handleSelectPreset('NOW')}
              className={`p-2.5 rounded-lg border font-medium text-left transition ${
                whenType === 'NOW'
                  ? 'bg-orange-50 border-orange-500 text-orange-950 font-semibold'
                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              ⚡ Adesso
              <span className="block text-[10px] text-slate-400 mt-0.5">Orario istantaneo</span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectPreset('RELATIVE_MINUS_10')}
              className={`p-2.5 rounded-lg border font-medium text-left transition ${
                whenType === 'RELATIVE_MINUS_10'
                  ? 'bg-orange-50 border-orange-500 text-orange-950 font-semibold'
                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              ⏪ 10 minuti fa
              <span className="block text-[10px] text-slate-400 mt-0.5">Propone nota orario</span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectPreset('RELATIVE_PLUS_10')}
              className={`p-2.5 rounded-lg border font-medium text-left transition ${
                whenType === 'RELATIVE_PLUS_10'
                  ? 'bg-orange-50 border-orange-500 text-orange-950 font-semibold'
                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              ⏩ Tra 10 minuti
              <span className="block text-[10px] text-slate-400 mt-0.5">Programmata (±20s)</span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectPreset('AT')}
              className={`p-2.5 rounded-lg border font-medium text-left transition ${
                whenType === 'AT'
                  ? 'bg-orange-50 border-orange-500 text-orange-950 font-semibold'
                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              🕒 Alle HH:MM...
              <span className="block text-[10px] text-slate-400 mt-0.5">Orario specifico</span>
            </button>
          </div>

          {whenType === 'AT' && (
            <div className="mt-3">
              <input
                type="time"
                value={customTime}
                onChange={(e) => handleCustomTimeChange(e.target.value)}
                required
                className="w-full p-2.5 border border-slate-300 rounded-lg text-base font-mono focus:outline-none focus:ring-2 focus:ring-orange-500 bg-white"
              />
              <p className="text-[11px] text-slate-500 mt-1">
                Se l'orario è futuro verrà schedulato con ±20s di variazione casuale; se passato verrà timbrato subito.
              </p>
            </div>
          )}
        </div>

        {/* Campo Nota Utente con pulsante scopetta / clear */}
        <div>
          <div className="flex justify-between items-center mb-1.5">
            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Nota o Giustificativo
              </label>
              {userNote && (
                <button
                  type="button"
                  onClick={() => setUserNote('')}
                  className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md bg-slate-100 hover:bg-rose-50 text-slate-500 hover:text-rose-600 transition"
                  title="Cancella nota"
                >
                  <Eraser className="w-3 h-3" />
                  Cancella nota
                </button>
              )}
            </div>
            <span
              className={`text-xs font-mono ${
                remainingChars < 20 ? 'text-rose-600 font-bold' : 'text-slate-400'
              }`}
            >
              {remainingChars} car. rimasti
            </span>
          </div>
          <div className="relative">
            <textarea
              value={userNote}
              onChange={(e) => setUserNote(e.target.value)}
              maxLength={250}
              rows={2}
              placeholder="Nessuna nota automatica: scrivi solo se desideri aggiungere una motivazione..."
              className="w-full p-2.5 pr-8 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
            {userNote && (
              <button
                type="button"
                onClick={() => setUserNote('')}
                className="absolute top-2.5 right-2.5 text-slate-400 hover:text-slate-600"
                title="Svuota campo"
              >
                <XCircle className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="mt-1.5 text-[11px] text-slate-400">
            {userNote ? (
              <span className="text-amber-700 font-medium">Nota che verrà registrata: "{userNote}"</span>
            ) : (
              <span>Nessuna nota verrà inviata.</span>
            )}
          </div>
        </div>

        {/* Pulsante Invio */}
        <button
          type="submit"
          disabled={loading || remainingChars < 0}
          className={`w-full py-3.5 px-4 rounded-xl font-bold text-white flex items-center justify-center gap-2 shadow-lg transition active:scale-[0.99] ${
            action === 'IN'
              ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-200'
              : 'bg-orange-600 hover:bg-orange-700 shadow-orange-200'
          } ${loading ? 'opacity-70 cursor-not-allowed' : ''}`}
        >
          {loading ? (
            <RefreshCw className="w-5 h-5 animate-spin" />
          ) : (
            <Send className="w-5 h-5" />
          )}
          CONFERMA TIMBRATURA {action === 'IN' ? 'ENTRATA' : 'USCITA'}
        </button>
      </form>

      {/* Sezione Timbrature Programmate */}
      {scheduledJobs.length > 0 && (
        <div className="mt-6 bg-white rounded-2xl p-5 shadow-sm border border-slate-200">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-3 flex items-center gap-1.5">
            <Timer className="w-3.5 h-3.5 text-orange-500" />
            Timbrature Schedulate ({scheduledJobs.length})
          </h2>
          <div className="space-y-2.5">
            {scheduledJobs.map((job) => (
              <div
                key={job.id}
                className="flex items-center justify-between p-3 rounded-xl bg-orange-50/50 border border-orange-200/60 text-xs"
              >
                <div>
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] uppercase font-bold ${
                        job.action === 'IN' ? 'bg-emerald-100 text-emerald-800' : 'bg-orange-100 text-orange-800'
                      }`}
                    >
                      {job.action}
                    </span>
                    Programmata per le {job.runAt}
                    <span className="text-slate-400 font-normal">
                      ({job.jitterSeconds >= 0 ? `+${job.jitterSeconds}` : job.jitterSeconds}s jitter)
                    </span>
                  </div>
                  {job.note && <div className="text-slate-500 mt-1 italic">"{job.note}"</div>}
                </div>
                <button
                  onClick={() => handleCancelJob(job.id)}
                  className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition"
                  title="Annulla schedulazione"
                >
                  <XCircle className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Footer informativo */}
      <footer className="mt-8 text-center text-xs text-slate-400">
        <p>Collegato a hr.gussrl.it • Versione API v2</p>
      </footer>
    </div>
  );
}
