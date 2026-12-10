// /api/auth: the owner claim, signing in and out, changing the password, name and sign-in email, and two-step sign-in.
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { Ctx } from '../context.ts';
import type { DB } from '../db.ts';
import { tx } from '../db.ts';
import { hashPassword, hashToken, newId, verifyPassword } from '../crypto.ts';
import { HttpError } from '../http/errors.ts';
import { ErrorSchema, LoginBody, OwnerBody, PasswordBody, ProfileBody, TwoStepOffBody, TwoStepOnBody, jsonSchema } from '../api/schemas.ts';
import type { LoginResult, TwoStepOn, TwoStepSecret, User } from '../types.ts';
import { authOf } from './guard.ts';
import { createLoginLimiter } from './limiter.ts';
import { SESSION_COOKIE, endSession, startSession } from './sessions.ts';
import { consumeClaimToken } from './tokens.ts';
import {
  REFUSED, disableTwoStep, enableTwoStep, isAppCode, isTotpSecret, matchingStep, newTotpSecret, normaliseCode, otpauthUri,
  recoveryCodesLeft, twoStepOn, useCode,
} from './twostep.ts';

/** The name the authenticator app files the code under. */
const ISSUER = 'reebooks';

interface UserRow { id: string; email: string; name: string; password_hash: string }

/** The login as the API shows it. */
export function userView(db: DB, userId: string): User {
  const row = db.prepare('SELECT id, email, name FROM users WHERE id = ?').get(userId) as Omit<User, 'twoStep'> | undefined;
  if (row === undefined) throw new Error(`reebooks: no user ${userId}`);
  return {
    id: row.id, email: row.email, name: row.name,
    twoStep: twoStepOn(db, userId) ? { recoveryCodesLeft: recoveryCodesLeft(db, userId) } : null,
  };
}

export function userCount(db: DB): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
}

/** Create the one owner. Used by the claim route and by the dev seed. */
export function createOwner(db: DB, name: string, email: string, password: string): string {
  if (userCount(db) > 0) throw new HttpError(409, 'This server already has an owner; sign in instead.');
  const id = newId();
  db.prepare('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, email, name, hashPassword(password), Date.now());
  return id;
}

export function authRoutes(app: FastifyInstance, ctx: Ctx): void {
  const limiter = createLoginLimiter();
  // Wrong current passwords on the settings forms: a borrowed sign-in cannot guess its way to the password.
  const confirmLimiter = createLoginLimiter();
  const error = jsonSchema(ErrorSchema, 'output');

  /**
   * Check the signed-in owner's current password, and then `code` when one is given (a check of a code that returns
   * null when it is right and the sentence for the refusal otherwise). 403 for a wrong password (not 401: to the app a
   * 401 means the sign-in itself has ended), 422 for a wrong code, 429 after too many of either. The lockout is reset
   * only when everything passed, so a right password cannot clear the wrong codes typed with it.
   */
  function confirmLogin(userId: string, password: string, code?: () => string | null): void {
    const keys = [`user:${userId}`];
    const wait = confirmLimiter.wait(keys);
    if (wait > 0) throw new HttpError(429, `Too many wrong tries, so wait ${Math.ceil(wait / 1000)} seconds before trying again.`);
    const user = ctx.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string } | undefined;
    if (user === undefined) throw new Error(`reebooks: signed-in user ${userId} has no users row`);
    if (!verifyPassword(password, user.password_hash)) {
      confirmLimiter.fail(keys);
      throw new HttpError(403, 'That is not your current password.');
    }
    const refused = code === undefined ? null : code();
    if (refused !== null) {
      confirmLimiter.fail(keys);
      throw new HttpError(422, refused);
    }
    confirmLimiter.succeed(keys);
  }

  app.post('/api/auth/owner', {
    config: { auth: 'public' },
    schema: {
      tags: ['auth'],
      summary: 'Create the owner account (first start only)',
      description: 'Works only while the server has no owner, with the claim token from the link the server logged at first start. Signs the owner in (session cookie).',
      body: jsonSchema(OwnerBody),
      response: { '4xx': error },
    },
  }, async (request, reply): Promise<User> => {
    const body = request.body as z.infer<typeof OwnerBody>;
    const name = body.name.trim();
    if (name === '') throw new HttpError(400, 'Your name cannot be blank.');
    const userId = tx(ctx.db, () => {
      if (userCount(ctx.db) > 0) throw new HttpError(409, 'This server already has an owner; sign in instead.');
      consumeClaimToken(ctx.db, body.claim);
      return createOwner(ctx.db, name, body.email.trim(), body.password);
    });
    startSession(ctx.db, ctx.config, reply, userId, request.headers['user-agent'] ?? '');
    return userView(ctx.db, userId);
  });

  app.post('/api/auth/login', {
    config: { auth: 'public' },
    schema: {
      tags: ['auth'],
      summary: 'Sign in',
      description: 'Sets an httpOnly session cookie that lasts 90 days and renews as it is used. After five wrong tries the email address and the address it came from wait, longer each time (429). When the login has two-step sign-in on, the right email and password answer { needsCode: true } and sign nothing in: send them again with code.',
      body: jsonSchema(LoginBody),
      response: { '4xx': error },
    },
  }, async (request, reply): Promise<LoginResult> => {
    const body = request.body as z.infer<typeof LoginBody>;
    const keys = [`ip:${request.ip}`, `email:${body.email.trim().toLowerCase()}`];
    const wait = limiter.wait(keys);
    if (wait > 0) throw new HttpError(429, `Too many failed sign-ins, so wait ${Math.ceil(wait / 1000)} seconds before trying again.`);
    const user = ctx.db.prepare('SELECT id, email, name, password_hash FROM users WHERE email = ?').get(body.email.trim()) as UserRow | undefined;
    if (user === undefined || !verifyPassword(body.password, user.password_hash)) {
      limiter.fail(keys);
      throw new HttpError(401, 'That email address and password do not match.');
    }
    if (twoStepOn(ctx.db, user.id)) {
      // A right password alone does not clear the lockout, so it cannot be used to guess codes without limit.
      if (body.code === undefined) return { needsCode: true };
      const code = body.code;
      const refused = tx(ctx.db, () => useCode(ctx.db, ctx.config.secretKey, user.id, code, Date.now()));
      if (refused !== null) {
        limiter.fail(keys);
        throw new HttpError(401, refused);
      }
    }
    limiter.succeed(keys);
    startSession(ctx.db, ctx.config, reply, user.id, request.headers['user-agent'] ?? '');
    return userView(ctx.db, user.id);
  });

  app.post('/api/auth/logout', {
    config: { auth: 'session' },
    schema: { tags: ['auth'], summary: 'Sign out this browser' },
  }, async (request, reply) => {
    endSession(ctx.db, reply, request.cookies[SESSION_COOKIE]!);
    return { ok: true };
  });

  app.get('/api/auth/me', {
    config: { auth: 'optional' },
    schema: {
      tags: ['auth'],
      summary: 'Who am I?',
      description: 'The signed-in owner (User), or { needsOwner: true } while the server has no owner yet. 401 when not signed in.',
      response: { '4xx': error },
    },
  }, async (request) => {
    if (userCount(ctx.db) === 0) return { needsOwner: true };
    if (request.auth === null) throw new HttpError(401, 'Sign in first.');
    return userView(ctx.db, request.auth.userId);
  });

  app.post('/api/auth/password', {
    config: { auth: 'session' },
    schema: {
      tags: ['auth'],
      summary: 'Change the password',
      description: 'Needs the current password (403 when it is wrong). Ends every other sign-in and keeps this one. Answers { signedOut: <how many other sign-ins ended> }.',
      body: jsonSchema(PasswordBody),
      response: { '4xx': error },
    },
  }, async (request) => {
    const body = request.body as z.infer<typeof PasswordBody>;
    const userId = authOf(request).userId;
    confirmLogin(userId, body.currentPassword);
    const keep = hashToken(request.cookies[SESSION_COOKIE]!);
    const signedOut = tx(ctx.db, () => {
      ctx.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(body.newPassword), userId);
      return Number(ctx.db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, keep).changes);
    });
    return { signedOut };
  });

  app.patch('/api/auth/me', {
    config: { auth: 'session' },
    schema: {
      tags: ['auth'],
      summary: 'Change the name and the sign-in email',
      description: 'Needs the current password (403 when it is wrong). Answers with the User.',
      body: jsonSchema(ProfileBody),
      response: { '4xx': error },
    },
  }, async (request): Promise<User> => {
    const body = request.body as z.infer<typeof ProfileBody>;
    const userId = authOf(request).userId;
    const name = body.name.trim();
    if (name === '') throw new HttpError(400, 'Your name cannot be blank.');
    confirmLogin(userId, body.currentPassword);
    ctx.db.prepare('UPDATE users SET name = ?, email = ? WHERE id = ?').run(name, body.email.trim(), userId);
    return userView(ctx.db, userId);
  });

  app.post('/api/auth/two-step/secret', {
    config: { auth: 'session' },
    schema: {
      tags: ['auth'],
      summary: 'Make a secret for turning two-step sign-in on',
      description: 'Nothing is stored: the app shows the secret (as a QR code of uri, and as text) and sends it back with a code to POST /api/auth/two-step. Answers TwoStepSecret. 409 when two-step sign-in is already on.',
      response: { '4xx': error },
    },
  }, async (request): Promise<TwoStepSecret> => {
    const user = userView(ctx.db, authOf(request).userId);
    if (user.twoStep !== null) throw new HttpError(409, 'Two-step sign-in is already on.');
    const secret = newTotpSecret();
    return { secret, uri: otpauthUri(secret, user.email, ISSUER) };
  });

  app.post('/api/auth/two-step', {
    config: { auth: 'session' },
    schema: {
      tags: ['auth'],
      summary: 'Turn two-step sign-in on',
      description: 'Needs the current password, the secret from POST /api/auth/two-step/secret and a code the authenticator app shows for it now (403 wrong password, 422 wrong code). Answers TwoStepOn with the recovery codes, which are never shown again. Other sign-ins stay signed in.',
      body: jsonSchema(TwoStepOnBody),
      response: { '4xx': error },
    },
  }, async (request): Promise<TwoStepOn> => {
    const body = request.body as z.infer<typeof TwoStepOnBody>;
    const userId = authOf(request).userId;
    if (!isTotpSecret(body.secret)) throw new HttpError(400, 'That secret did not come from this server; start again.');
    let step: number | null = null;
    confirmLogin(userId, body.currentPassword, () => {
      const code = normaliseCode(body.code);
      step = isAppCode(code) ? matchingStep(body.secret, code, Date.now()) : null;
      return step === null ? REFUSED.app : null;
    });
    if (step === null) throw new Error('reebooks: the code was accepted without a matching step');
    const matched: number = step;
    return tx(ctx.db, () => {
      if (twoStepOn(ctx.db, userId)) throw new HttpError(409, 'Two-step sign-in is already on.');
      return { recoveryCodes: enableTwoStep(ctx.db, ctx.config.secretKey, userId, body.secret, matched) };
    });
  });

  app.delete('/api/auth/two-step', {
    config: { auth: 'session' },
    schema: {
      tags: ['auth'],
      summary: 'Turn two-step sign-in off',
      description: 'Needs the current password and a code from the authenticator app or a recovery code (403 wrong password, 422 wrong code). The recovery codes stop working. Answers with the User.',
      body: jsonSchema(TwoStepOffBody),
      response: { '4xx': error },
    },
  }, async (request): Promise<User> => {
    const body = request.body as z.infer<typeof TwoStepOffBody>;
    const userId = authOf(request).userId;
    if (!twoStepOn(ctx.db, userId)) throw new HttpError(409, 'Two-step sign-in is already off.');
    confirmLogin(userId, body.currentPassword, () => tx(ctx.db, () => useCode(ctx.db, ctx.config.secretKey, userId, body.code, Date.now())));
    disableTwoStep(ctx.db, userId);
    return userView(ctx.db, userId);
  });
}
