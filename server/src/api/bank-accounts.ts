// Bank accounts and their feed connections. Not undo steps: like reemail's mail accounts, they are settings.
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { Ctx } from '../context.ts';
import { tx } from '../db.ts';
import type { BankAccountView } from '../types.ts';
import { authOf } from '../auth/guard.ts';
import { HttpError, notFound } from '../http/errors.ts';
import { bankAccounts, bankAccountsEvent } from '../state/views.ts';
import { insertBankAccount, ownBankAccount } from '../imports/files.ts';
import { connectFeed, disconnectFeed, feedAccounts, syncFeed } from '../imports/feed.ts';
import { BankAccountPatch, ErrorSchema, FeedAccountsBody, FeedBody, IdParam, NewBankAccountBody, jsonSchema } from './schemas.ts';

function view(ctx: Ctx, userId: string, id: string): BankAccountView {
  const found = bankAccounts(ctx.db, userId).find((b) => b.id === id);
  if (found === undefined) throw notFound('bank account', id);
  return found;
}

export function bankAccountRoutes(app: FastifyInstance, ctx: Ctx): void {
  const error = jsonSchema(ErrorSchema, 'output');
  const params = jsonSchema(IdParam);
  const id = (request: { params: unknown }) => (request.params as { id: string }).id;
  const publish = (userId: string) => ctx.hub.publish(userId, [bankAccountsEvent(ctx.db, userId)]);

  app.post('/api/bank-accounts', {
    config: { auth: 'session' },
    schema: { tags: ['bank accounts'], summary: 'Add a bank account (BankAccountView)', description: 'Last in the switcher. 409 when the name is taken.', body: jsonSchema(NewBankAccountBody), response: { '4xx': error } },
  }, async (request): Promise<BankAccountView> => {
    const { userId } = authOf(request);
    const newId = tx(ctx.db, () => insertBankAccount(ctx.db, userId, (request.body as z.infer<typeof NewBankAccountBody>).name));
    publish(userId);
    return view(ctx, userId, newId);
  });

  app.patch('/api/bank-accounts/:id', {
    config: { auth: 'session' },
    schema: { tags: ['bank accounts'], summary: 'Rename a bank account or move it in the switcher (BankAccountView)', params, body: jsonSchema(BankAccountPatch), response: { '4xx': error } },
  }, async (request): Promise<BankAccountView> => {
    const { userId } = authOf(request);
    const body = request.body as z.infer<typeof BankAccountPatch>;
    tx(ctx.db, () => {
      const account = ownBankAccount(ctx.db, userId, id(request));
      if (body.name !== undefined) {
        const name = body.name.trim();
        if (name === '') throw new HttpError(400, 'The bank account name cannot be blank.');
        if (ctx.db.prepare('SELECT 1 FROM bank_accounts WHERE user_id = ? AND name = ? AND id != ?').get(userId, name, account.id) !== undefined) {
          throw new HttpError(409, `There is already a bank account called ${name}.`);
        }
        ctx.db.prepare('UPDATE bank_accounts SET name = ? WHERE id = ?').run(name, account.id);
      }
      if (body.position !== undefined) {
        const ids = (ctx.db.prepare('SELECT id FROM bank_accounts WHERE user_id = ? AND id != ? ORDER BY position, created_at, id').all(userId, account.id) as { id: string }[]).map((r) => r.id);
        if (body.position > ids.length) throw new HttpError(400, `There are ${ids.length + 1} bank accounts, so the position must be from 0 to ${ids.length}.`);
        ids.splice(body.position, 0, account.id);
        ids.forEach((x, position) => ctx.db.prepare('UPDATE bank_accounts SET position = ? WHERE id = ?').run(position, x));
      }
    });
    publish(userId);
    return view(ctx, userId, id(request));
  });

  app.delete('/api/bank-accounts/:id', {
    config: { auth: 'session' },
    schema: { tags: ['bank accounts'], summary: 'Delete an empty bank account', description: '409 while it holds any lines or a rule is for it only.', params, response: { '4xx': error } },
  }, async (request) => {
    const { userId } = authOf(request);
    tx(ctx.db, () => {
      const account = ownBankAccount(ctx.db, userId, id(request));
      const { n } = ctx.db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE bank_account_id = ?').get(account.id) as { n: number };
      if (n > 0) throw new HttpError(409, `${account.name} holds ${n} lines, so it cannot be deleted.`);
      if (ctx.db.prepare('SELECT 1 FROM rules WHERE bank_account_id = ?').get(account.id) !== undefined) {
        throw new HttpError(409, `A rule is for ${account.name} only, so change or delete that rule before deleting the bank account.`);
      }
      ctx.db.prepare('DELETE FROM bank_accounts WHERE id = ?').run(account.id);
      const ids = (ctx.db.prepare('SELECT id FROM bank_accounts WHERE user_id = ? ORDER BY position, created_at, id').all(userId) as { id: string }[]).map((r) => r.id);
      ids.forEach((x, position) => ctx.db.prepare('UPDATE bank_accounts SET position = ? WHERE id = ?').run(position, x));
    });
    publish(userId);
    return { ok: true };
  });

  app.post('/api/feed/accounts', {
    config: { auth: 'session' },
    schema: {
      tags: ['bank accounts'],
      summary: 'The accounts a feed offers for a token',
      description: 'Asks the feed (Up\'s API) for the accounts this token can read: [{ id, name, type, ownership, balance (cents) }]. Nothing is stored. The feed\'s refusal comes back as an error.',
      body: jsonSchema(FeedAccountsBody), response: { '4xx': error },
    },
  }, async (request) => {
    const b = request.body as z.infer<typeof FeedAccountsBody>;
    return feedAccounts(ctx, b.baseUrl, b.token);
  });

  app.post('/api/bank-accounts/:id/feed', {
    config: { auth: 'session' },
    schema: {
      tags: ['bank accounts'],
      summary: 'Connect a bank account to a feed (BankAccountView)',
      description: 'Checks the token and account id with the feed first (422 when the feed does not list that account). 409 when the account holds lines from CSV statements or is connected already. The first sync runs straight after; its failure is recorded on the account.',
      params, body: jsonSchema(FeedBody), response: { '4xx': error },
    },
  }, async (request): Promise<BankAccountView> => {
    const { userId } = authOf(request);
    await connectFeed(ctx, userId, id(request), request.body as z.infer<typeof FeedBody>);
    try {
      await syncFeed(ctx, userId, id(request));
    } catch (err) {
      // The connection stands; the failed first sync is recorded on the account, which this answer shows.
      request.log.warn({ err }, 'first feed sync failed');
    }
    return view(ctx, userId, id(request));
  });

  app.delete('/api/bank-accounts/:id/feed', {
    config: { auth: 'session' },
    schema: { tags: ['bank accounts'], summary: 'Disconnect a bank account from its feed', description: 'Its lines stay. The token is forgotten.', params, response: { '4xx': error } },
  }, async (request): Promise<BankAccountView> => {
    const { userId } = authOf(request);
    disconnectFeed(ctx, userId, id(request));
    return view(ctx, userId, id(request));
  });

  app.post('/api/bank-accounts/:id/feed/sync', {
    config: { auth: 'session' },
    schema: {
      tags: ['bank accounts'],
      summary: 'Sync a bank account with its feed now',
      description: 'Answers { added, alreadyHeld, coveredByHistory, filedByRules }. When the feed fails, the failure is recorded on the account (feed.lastError) and the answer is a 502 with the reason.',
      params, response: { '4xx': error, '5xx': error },
    },
  }, async (request) => {
    try {
      return await syncFeed(ctx, authOf(request).userId, id(request));
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, `The feed sync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
}
