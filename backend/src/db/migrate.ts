/**
 * db/migrate.ts — Runner migrazioni SQL sequenziali.
 * Eseguire con: npm run migrate
 */
import { readdir, readFile } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import { config } from '../config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, 'migrations');

async function migrate() {
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
  const client = await pool.connect();

  try {
    // Tabella di tracking delle migrazioni applicate
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const files = (await readdir(MIGRATIONS_DIR))
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const { rowCount } = await client.query(
        'SELECT 1 FROM schema_migrations WHERE filename = $1',
        [file],
      );

      if (rowCount && rowCount > 0) {
        console.log(`[migrate] ✓ già applicata: ${file}`);
        continue;
      }

      console.log(`[migrate] → applico: ${file}`);
      const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf-8');

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1)',
          [file],
        );
        await client.query('COMMIT');
        console.log(`[migrate] ✓ completata: ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migrazione fallita [${file}]: ${err}`);
      }
    }

    console.log('[migrate] Tutte le migrazioni applicate.');
  } finally {
    client.release();
    await pool.end();
  }
}

migrate().catch((err) => {
  console.error('[migrate] ERRORE:', err);
  process.exit(1);
});
