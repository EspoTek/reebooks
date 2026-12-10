// Bank feeds: connecting a bank account to a feed (Up's API, src/feed/up.ts), syncing it now, and the poll every five
// minutes. New lines arrive as 'new' (source 'feed'), are deduped on the feed's id, and go through the rules. A sync
// that fails is recorded on the account (and shown by the app), never swallowed.
import type { DB } from '../db.ts';
import { tx } from '../db.ts';
import type { Ctx } from '../context.ts';
import { decryptSecret, encryptSecret } from '../crypto.ts';
import { upAccounts, upSync } from '../feed/up.ts';
import type { FeedAccountView, FeedSyncResult } from '../types.ts';
import { HttpError } from '../http/errors.ts';
import { fileArrivals } from '../state/rules.ts';
import { bankAccountsEvent, linesChangedEvents, type BankAccountRow } from '../state/views.ts';
import { insertNewLine, ownBankAccount } from './files.ts';

export const POLL_MS = 5 * 60_000;

/** The accounts a feed offers for this token: the app lists them so the owner can pick one to connect. A refusal is a 502 with the feed's reason. */
export async function feedAccounts(ctx: Ctx, baseUrl: string, token: string): Promise<FeedAccountView[]> {
  try {
    return await upAccounts({ baseUrl: baseUrl.replace(/\/+$/, ''), token, fetch: ctx.fetch });
  } catch (err) {
    throw new HttpError(502, `The feed did not list its accounts: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Connect a bank account to a feed, once the feed confirms the token and that the account is one of its own. */
export async function connectFeed(ctx: Ctx, userId: string, bankAccountId: string, input: { baseUrl: string; token: string; feedAccountId: string }): Promise<void> {
  const account = ownBankAccount(ctx.db, userId, bankAccountId);
  requireFeedable(ctx.db, account);
  const baseUrl = input.baseUrl.replace(/\/+$/, '');
  const offered = await feedAccounts(ctx, baseUrl, input.token);
  if (!offered.some((a) => a.id === input.feedAccountId)) {
    throw new HttpError(422, `The feed did not list an account with id ${input.feedAccountId} for this token, so nothing was connected.`);
  }
  tx(ctx.db, () => {
    requireFeedable(ctx.db, ownBankAccount(ctx.db, userId, bankAccountId));
    ctx.db.prepare(`UPDATE bank_accounts SET feed_base_url = ?, feed_token_enc = ?, feed_account_id = ?, feed_connected_at = ?, feed_cursor = NULL,
        feed_last_sync_at = NULL, feed_last_error = NULL, feed_last_error_at = NULL WHERE id = ?`)
      .run(baseUrl, encryptSecret(ctx.config.secretKey, input.token), input.feedAccountId, Date.now(), bankAccountId);
  });
  ctx.hub.publish(userId, [bankAccountsEvent(ctx.db, userId)]);
}

function requireFeedable(db: DB, account: BankAccountRow): void {
  if (account.feed_base_url !== null) throw new HttpError(409, `${account.name} is already connected to a feed; disconnect it first.`);
  const csv = db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE bank_account_id = ? AND source = 'csv'").get(account.id) as { n: number };
  if (csv.n > 0) throw new HttpError(409, `${account.name} holds ${csv.n} lines from CSV statements, so it cannot also take a feed. Add a new bank account for the feed.`);
}

/** Disconnect the feed. Its lines stay; the token is forgotten. */
export function disconnectFeed(ctx: Ctx, userId: string, bankAccountId: string): void {
  const account = ownBankAccount(ctx.db, userId, bankAccountId);
  if (account.feed_base_url === null) throw new HttpError(409, `${account.name} is not connected to a feed.`);
  ctx.db.prepare(`UPDATE bank_accounts SET feed_base_url = NULL, feed_token_enc = NULL, feed_account_id = NULL, feed_connected_at = NULL,
      feed_cursor = NULL, feed_last_sync_at = NULL, feed_last_error = NULL, feed_last_error_at = NULL WHERE id = ?`).run(bankAccountId);
  ctx.hub.publish(userId, [bankAccountsEvent(ctx.db, userId)]);
}

/** Syncs running now, by bank account: a second request for the same account waits for the first instead of racing it. */
const running = new WeakMap<Ctx, Map<string, Promise<FeedSyncResult>>>();

/** Sync one connected bank account now. A failure is recorded on the account, sent to the app, and thrown. */
export function syncFeed(ctx: Ctx, userId: string, bankAccountId: string): Promise<FeedSyncResult> {
  let mine = running.get(ctx);
  if (mine === undefined) running.set(ctx, (mine = new Map()));
  const already = mine.get(bankAccountId);
  if (already !== undefined) return already;
  const job = runSync(ctx, userId, bankAccountId).finally(() => mine.delete(bankAccountId));
  mine.set(bankAccountId, job);
  return job;
}

async function runSync(ctx: Ctx, userId: string, bankAccountId: string): Promise<FeedSyncResult> {
  const account = ownBankAccount(ctx.db, userId, bankAccountId);
  if (account.feed_base_url === null) throw new HttpError(409, `${account.name} is not connected to a feed.`);
  let fetched: Awaited<ReturnType<typeof upSync>>;
  try {
    fetched = await upSync({
      baseUrl: account.feed_base_url, token: decryptSecret(ctx.config.secretKey, account.feed_token_enc!), accountId: account.feed_account_id!,
      cursor: account.feed_cursor, fetch: ctx.fetch,
    });
  } catch (err) {
    // Recorded so the app can show it, then thrown on: the caller (the sync route, or the poll's log) reports it too.
    const message = err instanceof Error ? err.message : String(err);
    ctx.db.prepare('UPDATE bank_accounts SET feed_last_error = ?, feed_last_error_at = ? WHERE id = ?')
      .run(`The last sync with the feed failed: ${message}`, Date.now(), bankAccountId);
    ctx.hub.publish(userId, [bankAccountsEvent(ctx.db, userId)]);
    throw err;
  }
  const { result, ids } = tx(ctx.db, () => {
    const now = ownBankAccount(ctx.db, userId, bankAccountId);
    if (now.feed_base_url === null) throw new HttpError(409, `${now.name} was disconnected from its feed during the sync, so nothing was added.`);
    const until = now.history_until;
    const held = ctx.db.prepare('SELECT 1 FROM transactions WHERE bank_account_id = ? AND provider_id = ?');
    const { m } = ctx.db.prepare('SELECT MAX(seq) AS m FROM transactions WHERE bank_account_id = ?').get(bankAccountId) as { m: number | null };
    let seq = (m === null ? 0 : m) + 1;
    const ids: string[] = [];
    const seen = new Set<string>();
    let alreadyHeld = 0;
    let coveredByHistory = 0;
    for (const line of fetched.lines) {
      if (seen.has(line.providerId) || held.get(bankAccountId, line.providerId) !== undefined) {
        alreadyHeld += 1;
        continue;
      }
      seen.add(line.providerId);
      if (until !== null && line.date <= until) {
        coveredByHistory += 1;
        continue;
      }
      ids.push(insertNewLine(ctx.db, userId, bankAccountId, {
        date: line.date, amount: line.amount, description: line.description, balance: null, seq, source: 'feed', importId: null, providerId: line.providerId,
      }));
      seq += 1;
    }
    const filed = fileArrivals(ctx.db, userId, ids);
    ctx.db.prepare('UPDATE bank_accounts SET feed_cursor = ?, feed_last_sync_at = ?, feed_last_error = NULL, feed_last_error_at = NULL WHERE id = ?')
      .run(fetched.cursor, Date.now(), bankAccountId);
    return { result: { added: ids.length, alreadyHeld, coveredByHistory, filedByRules: filed.length }, ids };
  });
  ctx.hub.publish(userId, linesChangedEvents(ctx.db, userId, ids));
  return result;
}

/** Sync every connected bank account, one after another. Each failure is recorded on its account and passed to `failed`. */
export async function syncAllFeeds(ctx: Ctx, failed: (bankAccountId: string, err: unknown) => void): Promise<void> {
  const rows = ctx.db.prepare('SELECT id, user_id FROM bank_accounts WHERE feed_base_url IS NOT NULL ORDER BY position').all() as { id: string; user_id: string }[];
  for (const r of rows) {
    try {
      await syncFeed(ctx, r.user_id, r.id);
    } catch (err) {
      // One account's failure must not stop the others; it is already recorded on the account.
      failed(r.id, err);
    }
  }
}
