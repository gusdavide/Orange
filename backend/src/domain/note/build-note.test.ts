/**
 * domain/note/build-note.test.ts
 *
 * Test Vitest per buildNote.
 */
import { describe, it, expect } from 'vitest';
import { buildNote } from './build-note.js';

describe('buildNote', () => {
  it('solo userNote: restituisce userNote', () => {
    expect(buildNote('Riunione', '')).toBe('Riunione');
  });

  it('solo autoNote: restituisce autoNote', () => {
    expect(buildNote(undefined, 'Timbratura arretrata: 09:00')).toBe(
      'Timbratura arretrata: 09:00',
    );
  });

  it('entrambe: concatena con separatore', () => {
    expect(buildNote('Riunione', 'ore 09:00')).toBe('Riunione — ore 09:00');
  });

  it('separatore personalizzato', () => {
    expect(buildNote('Riunione', 'ore 09:00', ' | ')).toBe('Riunione | ore 09:00');
  });

  it('entrambe vuote: restituisce stringa vuota', () => {
    expect(buildNote(undefined, '')).toBe('');
    expect(buildNote('', '')).toBe('');
  });

  it('tronca a 250 caratteri', () => {
    const userNote = 'A'.repeat(200);
    const autoNote = 'B'.repeat(100);
    const result = buildNote(userNote, autoNote);
    expect(result.length).toBe(250);
  });

  it('nota esattamente 250 caratteri: non troncata', () => {
    const userNote = 'A'.repeat(123);
    const autoNote = 'B'.repeat(123);
    // userNote(123) + ' — '(3) + autoNote(123) = 249 → non troncata
    const result = buildNote(userNote, autoNote);
    expect(result.length).toBe(249);
  });

  it('userNote con spazi iniziali/finali: trimmata', () => {
    expect(buildNote('  ciao  ', '')).toBe('ciao');
  });

  it('autoNote con spazi iniziali/finali: trimmata', () => {
    expect(buildNote(undefined, '  ore 10:00  ')).toBe('ore 10:00');
  });
});
