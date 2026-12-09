/**
 * db/client.ts — Pool PostgreSQL condiviso.
 */
import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;

export const db = new Pool({
  connectionString: config.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

// Verifica connessione all'avvio
db.on('error', (err) => {
  console.error('[DB] Errore pool inatteso:', err);
});

export type DbPool = typeof db;
