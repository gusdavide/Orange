/**
 * server.ts — Bootstrap Fastify.
 *
 * Registra plugin, middleware, routes e avvia il server.
 */
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { config } from './config.js';
import { db } from './db/client.js';
import { registerRoutes } from './routes/index.js';
import { registerAuth } from './middleware/auth.js';
import { registerErrorHandler } from './middleware/error-handler.js';
import { OrangeHrmV2Adapter } from './ohr/v2-adapter.js';
import { getValidToken, keyFromHex } from './ohr/token-store.js';

const encKey = keyFromHex(config.TOKEN_ENC_KEY);

async function buildApp() {
  const app = Fastify({
    logger: {
      level: config.NODE_ENV === 'production' ? 'info' : 'debug',
      // In produzione usa pino transport JSON
      ...(config.NODE_ENV === 'production'
        ? {}
        : {
            transport: {
              target: 'pino-pretty',
              options: { colorize: true },
            },
          }),
    },
  });

  // -------------------------------------------------------------------------
  // Plugin di sicurezza
  // -------------------------------------------------------------------------
  await app.register(cors, {
    origin: config.NODE_ENV === 'production' ? config.APP_BASE_URL : true,
  });

  await app.register(helmet);

  await app.register(rateLimit, {
    max: 100,
    timeWindow: '1 minute',
    // In produzione preferire Redis; per MVP usa memoria
  });

  // -------------------------------------------------------------------------
  // Autenticazione JWT
  // -------------------------------------------------------------------------
  await registerAuth(app, config.JWT_SECRET);

  // -------------------------------------------------------------------------
  // Gestione errori
  // -------------------------------------------------------------------------
  registerErrorHandler(app);

  // -------------------------------------------------------------------------
  // Adapter OrangeHRM
  // -------------------------------------------------------------------------
  // L'adapter usa sempre l'access token del dipendente corrente.
  // Per le route che non hanno employeeLinkId nel contesto, il metodo
  // getValidToken verrà chiamato con l'ID estratto dal JWT.
  const adapter = new OrangeHrmV2Adapter(config.OHRM_BASE_URL, async () => {
    // Placeholder: il token reale viene recuperato per-richiesta nel service
    throw new Error('Usa getValidToken() per-richiesta, non il token globale');
  });

  // -------------------------------------------------------------------------
  // Routes
  // -------------------------------------------------------------------------
  await registerRoutes(app, { db, adapter });

  return app;
}

// ---------------------------------------------------------------------------
// Avvio server
// ---------------------------------------------------------------------------

async function main() {
  const app = await buildApp();

  try {
    await app.listen({ port: config.PORT, host: '0.0.0.0' });
    console.info(`[server] In ascolto su http://0.0.0.0:${config.PORT}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.info('[server] SIGTERM ricevuto, shutdown...');
  process.exit(0);
});

main().catch((err) => {
  console.error('[server] Errore fatale:', err);
  process.exit(1);
});

// Esporta buildApp per i test di integrazione
export { buildApp };
export { encKey, getValidToken };
