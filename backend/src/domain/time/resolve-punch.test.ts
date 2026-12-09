/**
 * domain/time/resolve-punch.test.ts
 *
 * Test Vitest per resolvePunch.
 * Copertura: NOW, BACKDATED, SCHEDULED, LATE, edge case mezzanotte, delta < lead time.
 */
import { describe, it, expect } from 'vitest';
import { Temporal } from '@js-temporal/polyfill';
import { resolvePunch, type ResolveConfig, type WhenInput } from './resolve-punch.js';

// ---------------------------------------------------------------------------
// Config di base per i test
// ---------------------------------------------------------------------------
const BASE_CONFIG: ResolveConfig = {
  now: Temporal.Instant.from('2024-06-15T09:00:00Z'), // 11:00 Europe/Rome (CEST +2)
  timezone: 'Europe/Rome',
  jitterSeconds: 20,
  scheduleMinLeadSeconds: 90,
  lateGraceSeconds: 60,
  maxBackdateMinutes: 1440,
};

// ---------------------------------------------------------------------------
// NOW
// ---------------------------------------------------------------------------
describe('resolvePunch — NOW', () => {
  it('restituisce mode NOW con targetAt = now', () => {
    const result = resolvePunch({ type: 'NOW' }, BASE_CONFIG);
    expect(result.mode).toBe('NOW');
    expect(result.targetAt.epochSeconds).toBe(BASE_CONFIG.now.epochSeconds);
    expect(result.runAt.epochSeconds).toBe(BASE_CONFIG.now.epochSeconds);
    expect(result.autoNote).toBe('');
    expect(result.needsBackdatingPermission).toBe(false);
    expect(result.jitterSeconds).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// BACKDATED (RELATIVE con minuti negativi)
// ---------------------------------------------------------------------------
describe('resolvePunch — BACKDATED', () => {
  it('10 minuti fa: mode BACKDATED con targetAt corretto', () => {
    const when: WhenInput = { type: 'RELATIVE', minutes: -10 };
    const result = resolvePunch(when, BASE_CONFIG);

    expect(result.mode).toBe('BACKDATED');
    expect(result.needsBackdatingPermission).toBe(true);
    // targetAt deve essere 10 minuti prima di now
    const expectedEpoch = Number(BASE_CONFIG.now.epochSeconds) - 600;
    expect(Number(result.targetAt.epochSeconds)).toBe(expectedEpoch);
    // runAt = ora
    expect(Number(result.runAt.epochSeconds)).toBe(Number(BASE_CONFIG.now.epochSeconds));
    // nota deve contenere informazioni sull'orario
    expect(result.autoNote).toContain('10 min');
  });

  it('1 minuto fa: nota corretta con orari locali', () => {
    const when: WhenInput = { type: 'RELATIVE', minutes: -1 };
    const result = resolvePunch(when, BASE_CONFIG);
    expect(result.mode).toBe('BACKDATED');
    expect(result.autoNote).toMatch(/\d{2}:\d{2}/); // contiene almeno un orario formattato
  });

  it('RELATIVE con minuti positivi > lead time: mode SCHEDULED', () => {
    const when: WhenInput = { type: 'RELATIVE', minutes: 5 };
    const result = resolvePunch(when, BASE_CONFIG);
    expect(result.mode).toBe('SCHEDULED');
    expect(result.needsBackdatingPermission).toBe(false);
  });

  it('RELATIVE con minuti positivi < lead time: mode NOW', () => {
    const when: WhenInput = { type: 'RELATIVE', minutes: 1 }; // 60s < 90s
    const result = resolvePunch(when, BASE_CONFIG);
    expect(result.mode).toBe('NOW');
    expect(result.needsBackdatingPermission).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// SCHEDULED (AT con orario futuro)
// ---------------------------------------------------------------------------
describe('resolvePunch — SCHEDULED', () => {
  it('AT con orario futuro (>90s di anticipo): mode SCHEDULED con jitter', () => {
    // now = 11:00, richiesta alle 12:00 → 3600s di anticipo → SCHEDULED
    const when: WhenInput = { type: 'AT', time: '12:00' };
    const result = resolvePunch(when, BASE_CONFIG);

    expect(result.mode).toBe('SCHEDULED');
    expect(result.needsBackdatingPermission).toBe(false);
    expect(result.autoNote).toContain('programmata');
    expect(result.autoNote).toContain('12:00');
    // jitter deve essere nell'intervallo ±20s
    expect(result.jitterSeconds).toBeGreaterThanOrEqual(-20);
    expect(result.jitterSeconds).toBeLessThanOrEqual(20);
    // runAt deve essere targetAt + jitter
    const expectedRunAt = Number(result.targetAt.epochSeconds) + result.jitterSeconds;
    expect(Number(result.runAt.epochSeconds)).toBe(expectedRunAt);
  });

  it('AT con data esplicita nel futuro: mode SCHEDULED', () => {
    // now = 2024-06-15T09:00Z, richiesta per 2024-06-16T10:00 (Europe/Rome)
    const when: WhenInput = { type: 'AT', time: '10:00', date: '2024-06-16' };
    const result = resolvePunch(when, BASE_CONFIG);
    expect(result.mode).toBe('SCHEDULED');
  });
});

// ---------------------------------------------------------------------------
// LATE (AT con orario passato o delta < lead time)
// ---------------------------------------------------------------------------
describe('resolvePunch — LATE', () => {
  it('AT con orario già passato: mode LATE, targetAt = now', () => {
    // now = 11:00, richiesta alle 10:00 (già passata)
    const when: WhenInput = { type: 'AT', time: '10:00' };
    const result = resolvePunch(when, BASE_CONFIG);

    expect(result.mode).toBe('LATE');
    expect(result.targetAt.epochSeconds).toBe(BASE_CONFIG.now.epochSeconds);
    expect(result.runAt.epochSeconds).toBe(BASE_CONFIG.now.epochSeconds);
    expect(result.autoNote).toContain('10:00');
    expect(result.needsBackdatingPermission).toBe(false);
  });

  it('AT con orario futuro ma delta < scheduleMinLeadSeconds (60s): mode LATE', () => {
    // now = 11:00:00, richiesta alle 11:01 → delta = 60s < 90s → LATE
    const now = Temporal.Instant.from('2024-06-15T09:00:00Z');
    const when: WhenInput = { type: 'AT', time: '11:01' }; // 11:01 locale = 09:01 UTC
    const result = resolvePunch(when, { ...BASE_CONFIG, now, scheduleMinLeadSeconds: 90 });

    expect(result.mode).toBe('LATE');
  });
});

// ---------------------------------------------------------------------------
// Edge case: mezzanotte
// ---------------------------------------------------------------------------
describe('resolvePunch — edge case mezzanotte', () => {
  it('AT "00:05" a mezzanotte (23:58) con 7 minuti di anticipo: LATE (< 90s lead)', () => {
    // now = 23:58 Europe/Rome → 21:58 UTC
    const now = Temporal.Instant.from('2024-06-15T21:58:00Z');
    const when: WhenInput = { type: 'AT', time: '00:05' }; // giorno dopo locale
    // Senza data esplicita usa "oggi" nel fuso → stessa data → 00:05 è passata
    // (00:05 del 15 è prima del 23:58 del 15)
    const result = resolvePunch(when, { ...BASE_CONFIG, now });
    // 00:05 dello stesso giorno è ampiamente nel passato → LATE
    expect(result.mode).toBe('LATE');
  });

  it('AT "00:30" con data domani: SCHEDULED', () => {
    const now = Temporal.Instant.from('2024-06-15T21:58:00Z'); // 23:58 Rome
    const when: WhenInput = { type: 'AT', time: '00:30', date: '2024-06-16' };
    const result = resolvePunch(when, { ...BASE_CONFIG, now });
    // 00:30 del 16 è tra ~32 minuti → >90s → SCHEDULED
    expect(result.mode).toBe('SCHEDULED');
  });

  it('BACKDATED a cavallo della mezzanotte: targetAt nel giorno precedente', () => {
    // now = 00:05 Rome (22:05 UTC del giorno prima)
    const now = Temporal.Instant.from('2024-06-15T22:05:00Z');
    const when: WhenInput = { type: 'RELATIVE', minutes: -10 };
    const result = resolvePunch(when, { ...BASE_CONFIG, now });
    expect(result.mode).toBe('BACKDATED');
    // targetAt deve essere 10 minuti prima
    expect(Number(result.targetAt.epochSeconds)).toBe(Number(now.epochSeconds) - 600);
  });
});

// ---------------------------------------------------------------------------
// Edge case: delta esatto = scheduleMinLeadSeconds
// ---------------------------------------------------------------------------
describe('resolvePunch — delta boundary', () => {
  it('delta esattamente = scheduleMinLeadSeconds: LATE (non SCHEDULED)', () => {
    // now = 11:00:00, target alle 11:01:30 → delta = 90s, NON > 90 → LATE
    const now = Temporal.Instant.from('2024-06-15T09:00:00Z');
    const when: WhenInput = { type: 'AT', time: '11:01', date: '2024-06-15' };
    const result = resolvePunch(when, {
      ...BASE_CONFIG,
      now,
      scheduleMinLeadSeconds: 60, // delta 60s, lead 60 → non strettamente maggiore → LATE
    });
    expect(result.mode).toBe('LATE');
  });

  it('delta > scheduleMinLeadSeconds: SCHEDULED', () => {
    const now = Temporal.Instant.from('2024-06-15T09:00:00Z');
    // 11:02 → 7320s di anticipo
    const when: WhenInput = { type: 'AT', time: '11:02', date: '2024-06-15' };
    const result = resolvePunch(when, {
      ...BASE_CONFIG,
      now,
      scheduleMinLeadSeconds: 90,
    });
    expect(result.mode).toBe('SCHEDULED');
  });
});
