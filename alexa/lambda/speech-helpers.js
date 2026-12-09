/**
 * speech-helpers.js
 * Funzioni di supporto per rendere naturali i dialoghi in lingua italiana su Alexa.
 */

const HOURS_IT = {
  0: 'mezzanotte',
  1: "l'una",
  2: 'le due',
  3: 'le tre',
  4: 'le quattro',
  5: 'le cinque',
  6: 'le sei',
  7: 'le sette',
  8: 'le otto',
  9: 'le nove',
  10: 'le dieci',
  11: 'le undici',
  12: 'mezzogiorno',
  13: "l'una",
  14: 'le quattordici',
  15: 'le quindici',
  16: 'le sedici',
  17: 'le diciassette',
  18: 'le diciotto',
  19: 'le diciannove',
  20: 'le venti',
  21: 'le ventuno',
  22: 'le ventidue',
  23: 'le ventitré',
};

const MINUTES_IT = {
  0: '',
  5: 'e cinque',
  10: 'e dieci',
  15: 'e un quarto',
  20: 'e venti',
  25: 'e venticinque',
  30: 'e mezza',
  35: 'e trentacinque',
  40: 'e quaranta',
  45: 'e tre quarti',
  50: 'e cinquanta',
  55: 'e cinquantacinque',
};

/**
 * Converte "HH:MM" (es. "09:15") in forma parlata naturale italiana (es. "le nove e un quarto").
 */
function formatTimeItalian(timeStr) {
  if (!timeStr) return '';
  const parts = timeStr.split(':');
  if (parts.length < 2) return timeStr;

  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);

  if (isNaN(h) || isNaN(m)) return timeStr;

  const hourText = HOURS_IT[h] || `le ${h}`;
  if (m === 0) {
    if (h === 12 || h === 0) return hourText;
    return `${hourText} in punto`;
  }

  if (MINUTES_IT[m]) {
    return `${hourText} ${MINUTES_IT[m]}`;
  }

  return `${hourText} e ${m}`;
}

/**
 * Converte un intervallo di minuti in formato parlato italiano (es. 125 -> "2 ore e 5 minuti").
 */
function formatMinutesItalian(totalMinutes) {
  if (!totalMinutes || totalMinutes <= 0) return '0 minuti';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours === 0) {
    return `${minutes} ${minutes === 1 ? 'minuto' : 'minuti'}`;
  }
  const hText = `${hours} ${hours === 1 ? 'ora' : 'ore'}`;
  if (minutes === 0) return hText;
  return `${hText} e ${minutes} ${minutes === 1 ? 'minuto' : 'minuti'}`;
}

/**
 * Converte una stringa di durata ISO 8601 (es. "PT10M", "PT1H", "PT1H30M") in minuti interi.
 */
function parseIsoDuration(durationStr) {
  if (!durationStr) return null;
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(durationStr);
  if (!match) return null;

  const hours = parseInt(match[1] || '0', 10);
  const minutes = parseInt(match[2] || '0', 10);
  const seconds = parseInt(match[3] || '0', 10);

  const total = hours * 60 + minutes + Math.round(seconds / 60);
  return total > 0 ? total : null;
}

/**
 * Normalizza il valore dello slot AMAZON.TIME ("15:00", "15:00:00", ecc.) in "HH:MM".
 */
function normalizeTime(slotValue) {
  if (!slotValue) return null;
  const match = /(\d{1,2}):(\d{2})/.exec(slotValue);
  if (!match) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

module.exports = {
  formatTimeItalian,
  formatMinutesItalian,
  parseIsoDuration,
  normalizeTime,
};
