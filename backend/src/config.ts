/**
 * config.ts — Validazione variabili d'ambiente con Zod e caricamento automatico .env
 */
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';

// Caricamento leggero del file .env se presente
function loadEnvFile() {
  const possiblePaths = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../.env'),
    'r:/dg/Orange/.env',
  ];

  for (const envPath of possiblePaths) {
    if (fs.existsSync(envPath)) {
      try {
        const content = fs.readFileSync(envPath, 'utf-8');
        for (const line of content.split('\n')) {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith('#')) {
            const idx = trimmed.indexOf('=');
            if (idx > 0) {
              const key = trimmed.slice(0, idx).trim();
              const val = trimmed.slice(idx + 1).trim();
              if (!process.env[key]) {
                process.env[key] = val;
              }
            }
          }
        }
      } catch {
        // ignora errori di lettura
      }
    }
  }
}

loadEnvFile();

// Mappatura comoda di URL -> OHRM_BASE_URL
if (!process.env.OHRM_BASE_URL && process.env.URL) {
  process.env.OHRM_BASE_URL = process.env.URL;
}

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().default('postgres://timbra:timbra@localhost:5432/timbra'),
  OHRM_BASE_URL: z.string().url().default('https://hr.gussrl.it'),
  OHRM_API_FLAVOR: z.enum(['v1', 'v2']).default('v2'),
  OHRM_CLIENT_ID: z.string().optional(),
  OHRM_SERVICE_CLIENT_ID: z.string().optional(),
  OHRM_SERVICE_CLIENT_SECRET: z.string().optional(),
  TOKEN_ENC_KEY: z.string().min(32).default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
  APP_BASE_URL: z.string().url().default('http://localhost:5173'),
  DEFAULT_TIMEZONE: z.string().default('Europe/Rome'),
  JITTER_SECONDS: z.coerce.number().default(20),
  SCHEDULE_MIN_LEAD_SECONDS: z.coerce.number().default(90),
  LATE_GRACE_SECONDS: z.coerce.number().default(60),
  MAX_BACKDATE_MINUTES: z.coerce.number().default(1440),
  JOB_POLL_INTERVAL_MS: z.coerce.number().default(1000),
  JOB_MAX_ATTEMPTS: z.coerce.number().default(3),
  JWT_SECRET: z.string().min(32).default('super-secret-jwt-key-for-development-32-chars-min'),
  APP_PIN: z.string().default('1234'),
  ALEXA_API_KEY: z.string().default('timbra-alexa-secret-key-2026'),
});

export type Config = z.infer<typeof ConfigSchema>;

function loadConfig(): Config {
  const result = ConfigSchema.safeParse(process.env);
  if (!result.success) {
    const errors = result.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Configurazione non valida:\n${errors}`);
  }
  return result.data;
}

export const config = loadConfig();
