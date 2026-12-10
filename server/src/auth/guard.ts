// Who is asking, and may they? Runs before every /api route.
//
// Each route declares config.auth:
//   public    anyone
//   optional  signed in or not (the handler decides)
//   session   a browser sign-in (cookie)
// A request that changes something must send Origin equal to publicUrl (CSRF).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../context.ts';
import { HttpError } from '../http/errors.ts';
import { SESSION_COOKIE, sessionUser } from './sessions.ts';

export type AuthMode = 'public' | 'optional' | 'session';

export interface Auth {
  userId: string;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    auth?: AuthMode;
  }
  interface FastifyRequest {
    auth: Auth | null;
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function resolve(ctx: Ctx, request: FastifyRequest, reply: FastifyReply): Auth | null {
  const cookie = request.cookies[SESSION_COOKIE];
  if (cookie === undefined) return null;
  const userId = sessionUser(ctx.db, ctx.config, reply, cookie);
  return userId === undefined ? null : { userId };
}

/** The signed-in user, for handlers on routes whose mode guarantees one. */
export function authOf(request: FastifyRequest): Auth {
  if (request.auth === null) throw new Error(`reebooks: ${request.routeOptions.url} reached its handler without a signed-in user`);
  return request.auth;
}

export function installGuard(app: FastifyInstance, ctx: Ctx): void {
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request, reply) => {
    const mode = request.routeOptions.config.auth;
    if (mode === undefined) {
      if (request.is404) return;
      throw new Error(`reebooks: route ${request.routeOptions.url} does not declare config.auth`);
    }
    if (!SAFE_METHODS.has(request.method) && request.headers.origin !== ctx.config.publicUrl) {
      throw new HttpError(403, `Requests that change something must come from ${ctx.config.publicUrl} (the Origin header did not match).`);
    }
    if (mode === 'public') return;
    const auth = resolve(ctx, request, reply);
    request.auth = auth;
    if (mode === 'optional') return;
    if (auth === null) throw new HttpError(401, 'Sign in first.');
  });
}
