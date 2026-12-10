// The HTTP app: plugins, error handling, the guarded API routes, and the web app (http/web.ts).
import Fastify, { type FastifyError, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import swagger from '@fastify/swagger';
import type { Ctx } from '../context.ts';
import { installGuard } from '../auth/guard.ts';
import { authRoutes } from '../auth/routes.ts';
import { SESSION_COOKIE } from '../auth/sessions.ts';
import { stateRoutes } from '../api/state.ts';
import { readRoutes } from '../api/reads.ts';
import { searchRoutes } from '../api/search.ts';
import { bankAccountRoutes } from '../api/bank-accounts.ts';
import { importRoutes } from '../api/imports.ts';
import { exportRoutes } from '../api/exports.ts';
import { attachmentRoutes, MAX_FILE_BYTES } from '../api/attachments.ts';
import { compatRoutes } from '../api/compat.ts';
import { FormatError } from '../books/money.ts';
import { StatementError } from '../books/commbank.ts';
import { HttpError } from './errors.ts';
import { webRoutes } from './web.ts';

export async function buildApp(ctx: Ctx, logger: FastifyServerOptions['logger']): Promise<FastifyInstance> {
  const app = Fastify({
    logger,
    // Behind `tailscale serve` or another proxy on the same machine, the client address comes from X-Forwarded-For.
    trustProxy: ['127.0.0.1', '::1'],
    // Reject unknown fields instead of silently dropping them, and never coerce types.
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_FILE_BYTES, files: 20, fields: 10, fieldSize: 100_000 } });
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'reebooks',
        version: ctx.version,
        description: 'The API of a reebooks server. The shapes it sends are written out, with a comment on every field, in server/src/types.ts.',
      },
      servers: [{ url: ctx.config.publicUrl }],
      components: {
        securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: SESSION_COOKIE, description: 'The web app\'s sign-in.' } },
      },
      security: [{ session: [] }],
    },
  });

  app.setErrorHandler((err: FastifyError, request, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, ...err.extra });
    // A statement that would leave a gap or contradict the lines held: the owner gets the books' sentence.
    if (err instanceof StatementError) return reply.code(409).send({ error: err.message, kind: err.kind });
    // A file or value not in the shape expected (a statement, a chart, a ledger, a custom GST amount).
    if (err instanceof FormatError) return reply.code(422).send({ error: err.message });
    if (err.validation !== undefined) return reply.code(400).send({ error: `The request is not valid: ${err.message}.` });
    // Errors that carry their own status (Fastify's and its plugins', e.g. 413 for a file over the limit) keep it.
    const status = err.statusCode !== undefined && err.statusCode >= 400 ? err.statusCode : 500;
    if (status >= 500) request.log.error({ err }, 'request failed');
    return reply.code(status).send({ error: status === 500 ? `The server hit an error: ${err.message}` : err.message });
  });
  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({ error: `There is nothing at ${request.method} ${request.url.split('?')[0]}.` });
  });
  app.addHook('preClose', async () => ctx.hub.closeAll());

  await app.register(async (api) => {
    installGuard(api, ctx);
    authRoutes(api, ctx);
    stateRoutes(api, ctx);
    readRoutes(api, ctx);
    searchRoutes(api, ctx);
    bankAccountRoutes(api, ctx);
    importRoutes(api, ctx);
    exportRoutes(api, ctx);
    attachmentRoutes(api, ctx);
    compatRoutes(api, ctx);
    api.get('/api/openapi.json', { config: { auth: 'public' }, schema: { hide: true } }, async () => app.swagger());
  });

  await webRoutes(app, ctx.webDir);
  return app;
}
