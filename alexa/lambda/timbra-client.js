/**
 * timbra-client.js
 * Client HTTP per comunicare con il backend Timbra API.
 */

const BASE_URL = process.env.TIMBRA_API_URL || 'https://arrivatest.gussrl.it';
const API_TOKEN = process.env.TIMBRA_API_TOKEN || 'timbra-alexa-secret-key-2026';

async function request(path, options = {}) {
  const url = `${BASE_URL.replace(/\/$/, '')}${path}`;
  const headers = {
    'Content-Type': 'application/json',
    ...(API_TOKEN ? { Authorization: `Bearer ${API_TOKEN}` } : {}),
    ...options.headers,
  };

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || 8000;
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      ...options,
      headers,
      signal: controller.signal,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || `Errore HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') {
      const timeoutErr = new Error('Il server Timbra ha impiegato troppo tempo a rispondere.');
      timeoutErr.code = 'TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function getStatus() {
  return request('/v1/attendance/status');
}

async function punch({ action, whenType, relativeMinutes, customTime, userNote }) {
  return request('/v1/attendance/punch', {
    method: 'POST',
    body: JSON.stringify({
      action,
      whenType: whenType || 'NOW',
      ...(relativeMinutes !== undefined ? { relativeMinutes } : {}),
      ...(customTime ? { customTime } : {}),
      ...(userNote ? { userNote } : {}),
    }),
  });
}

async function cancelScheduledJobs() {
  return request('/v1/attendance/jobs', {
    method: 'DELETE',
  });
}

module.exports = {
  getStatus,
  punch,
  cancelScheduledJobs,
};
