// Search: the owner's lines, in any state and any bank account, narrowed by separate filters that each match only their
// own field (the bank's text, the amount, the direction, the day, the account, the note or question, the bank
// account). Every filter given must match. Plain matching, never ranked: newest first, at most SEARCH_LIMIT.
//
// The parsers below are pure: each takes one query parameter as it arrived and either returns its value or throws a
// 400 with the sentence the app shows. The page checks the same things before it asks; this is the server not
// trusting it.
import type { DB } from '../db.ts';
import type { TransactionSearch } from '../types.ts';
import { HttpError } from '../http/errors.ts';
import { loadTransactions } from './views.ts';

export const SEARCH_LIMIT = 100;
export const SEARCH_MAX_WORDS = 20;
export const SEARCH_MAX_CHARS = 200;

/** The query parameters as they arrive: every one optional, every one text. */
export interface SearchQuery {
  description?: string;
  minAmount?: string;
  maxAmount?: string;
  direction?: string;
  from?: string;
  to?: string;
  accountId?: string;
  note?: string;
  bankAccountId?: string;
}

/** The filters a search asks for, checked. null: that filter is not set. Amounts are whole cents, never negative. */
export interface SearchFilters {
  description: string[] | null;
  minAmount: number | null;
  maxAmount: number | null;
  direction: 'in' | 'out' | null;
  from: string | null;
  to: string | null;
  accountId: string | null;
  note: string[] | null;
  bankAccountId: string | null;
}

const refuse = (sentence: string): HttpError => new HttpError(400, sentence);

/**
 * The words of a text filter: trimmed, at least 2 characters, at most 200, and at most 20 words split on whitespace.
 * `what` names the filter in the refusal ("the description", "the note or question").
 */
export function textWords(text: string, what: 'the description' | 'the note or question'): string[] {
  const t = text.trim();
  if (t.length < 2) throw refuse(`Type at least 2 characters for ${what}.`);
  if (t.length > SEARCH_MAX_CHARS) throw refuse(`Keep ${what} to ${SEARCH_MAX_CHARS} characters or fewer.`);
  const words = t.split(/\s+/);
  if (words.length > SEARCH_MAX_WORDS) throw refuse(`Use at most ${SEARCH_MAX_WORDS} words in ${what}.`);
  return words;
}

/** An amount bound: whole cents as 1 to 13 digits ($0.00 to $99,999,999,999.99), so it stays a safe integer. */
export function centsParam(text: string): number {
  if (!/^\d{1,13}$/.test(text)) throw refuse('Amount must be whole cents (0 or more).');
  return Number(text);
}

export function directionParam(text: string): 'in' | 'out' {
  if (text === 'in' || text === 'out') return text;
  throw refuse('Direction must be money out or money in.');
}

/** A calendar day as YYYY-MM-DD that exists (2026-02-30 does not). */
export function dayParam(text: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const bad = refuse('Enter a real date as YYYY-MM-DD.');
  if (m === null) throw bad;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  // setUTCFullYear, not Date.UTC, which reads the years 0 to 99 as 1900 to 1999.
  const at = new Date(0);
  at.setUTCFullYear(y, mo - 1, d);
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) throw bad;
  return text;
}

/** Every parameter checked on its own and against its pair. Which ids are the owner's is checked by the search. */
export function parseSearch(q: SearchQuery): SearchFilters {
  const f: SearchFilters = {
    description: q.description === undefined ? null : textWords(q.description, 'the description'),
    minAmount: q.minAmount === undefined ? null : centsParam(q.minAmount),
    maxAmount: q.maxAmount === undefined ? null : centsParam(q.maxAmount),
    direction: q.direction === undefined ? null : directionParam(q.direction),
    from: q.from === undefined ? null : dayParam(q.from),
    to: q.to === undefined ? null : dayParam(q.to),
    accountId: q.accountId === undefined ? null : q.accountId,
    note: q.note === undefined ? null : textWords(q.note, 'the note or question'),
    bankAccountId: q.bankAccountId === undefined ? null : q.bankAccountId,
  };
  if (Object.values(f).every((v) => v === null)) throw refuse('Set at least one filter to search.');
  if (f.minAmount !== null && f.maxAmount !== null && f.minAmount > f.maxAmount) throw refuse('The minimum amount cannot be more than the maximum.');
  if (f.from !== null && f.to !== null && f.from > f.to) throw refuse('The first date has to come before the second.');
  return f;
}

/** A LIKE pattern (ESCAPE '\') that finds `word` anywhere, with LIKE's own characters (and the escape) taken literally. */
export function likeContaining(word: string): string {
  return `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

const LIKE = "LIKE ? ESCAPE '\\'";
/** The account a line is coded to: its bucket's for a sorted line, the ledger's for a history line; none otherwise. */
const LINE_ACCOUNT = 'COALESCE((SELECT b.chart_account_id FROM buckets b WHERE b.id = t.bucket_id), t.chart_account_id)';

/**
 * This user's lines that match every filter set (text ignoring case for ASCII letters, as SQLite's LIKE does; amounts
 * by their size in whole cents, the direction by the sign). Newest first, at most SEARCH_LIMIT, and whether more match.
 * An account or bank account that is not this user's is refused, never searched.
 */
export function searchTransactions(db: DB, userId: string, f: SearchFilters): TransactionSearch {
  const where = ['t.user_id = ?'];
  const params: (string | number)[] = [userId];
  const add = (sql: string, ...values: (string | number)[]) => { where.push(sql); params.push(...values); };
  for (const w of f.description ?? []) add(`t.description ${LIKE}`, likeContaining(w));
  if (f.minAmount !== null) add('ABS(t.amount) >= ?', f.minAmount);
  if (f.maxAmount !== null) add('ABS(t.amount) <= ?', f.maxAmount);
  if (f.direction === 'out') add('t.amount < 0');
  if (f.direction === 'in') add('t.amount > 0');
  if (f.from !== null) add('t.date >= ?', f.from);
  if (f.to !== null) add('t.date <= ?', f.to);
  if (f.accountId !== null) {
    if (db.prepare('SELECT 1 FROM chart_accounts WHERE id = ? AND user_id = ?').get(f.accountId, userId) === undefined) {
      throw refuse('That account is not in your chart of accounts.');
    }
    add(`${LINE_ACCOUNT} = ?`, f.accountId);
  }
  for (const w of f.note ?? []) add(`(t.note ${LIKE} OR t.question ${LIKE})`, likeContaining(w), likeContaining(w));
  if (f.bankAccountId !== null) {
    if (db.prepare('SELECT 1 FROM bank_accounts WHERE id = ? AND user_id = ?').get(f.bankAccountId, userId) === undefined) {
      throw refuse('That bank account was not found.');
    }
    add('t.bank_account_id = ?', f.bankAccountId);
  }
  // One more than the limit says whether there are more, without counting them.
  const lines = loadTransactions(db, where.join(' AND '), params, 't.date DESC, t.seq DESC, t.id DESC', SEARCH_LIMIT + 1);
  return { lines: lines.slice(0, SEARCH_LIMIT), hasMore: lines.length > SEARCH_LIMIT, limit: SEARCH_LIMIT };
}
