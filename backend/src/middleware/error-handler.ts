/**
 * middleware/error-handler.ts — Formato errori uniforme.
 *
 * Gestisce errori Fastify, Zod e generici restituendo sempre
 * { error, message, detail? } con il codice HTTP appropriato.
 */
import type { FastifyError, FastifyRequest, FastifyReply, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';

export interface ErrorResponse {
  error: string;
  message: string;
  detail?: unknown;
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(
    (error: FastifyError | Error, _request: FastifyRequest, reply: FastifyReply) => {
      // Errori di validazione Zod
      if (error instanceof ZodError) {
        return reply.status(400).send({
          error: 'VALIDATION_ERROR',
          message: 'Parametri non validi',
          detail: error.issues,
        } satisfies ErrorResponse);
      }

      // Errori Fastify con statusCode (es. 404, 405...)
      const fastifyError = error as FastifyError;
      if (fastifyError.statusCode) {
        return reply.status(fastifyError.statusCode).send({
          error: fastifyError.code ?? 'ERROR',
          message: fastifyError.message,
        } satisfies ErrorResponse);
      }

      // Errori applicativi Timbra (con codice)
      if ('code' in error && typeof (error as { code: unknown }).code === 'string') {
        const appError = error as { code: string; message: string; detail?: unknown };
        return reply.status(422).send({
          error: appError.code,
          message: appError.message,
          detail: appError.detail,
        } satisfies ErrorResponse);
      }

      // Errore generico
      app.log.error(error, 'Errore non gestito');
      return reply.status(500).send({
        error: 'INTERNAL_SERVER_ERROR',
        message: 'Si è verificato un errore interno',
      } satisfies ErrorResponse);
    },
  );
}
