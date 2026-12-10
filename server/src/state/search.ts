// Search: the owner's lines, in any state and any bank account, where every word asked for matches. Plain matching,
// never ranked: newest first, at most SEARCH_LIMIT.
import type { DB } from '../db.ts';
import type { TransactionSearch } from '../types.ts';
import { HttpError } from '../http/errors.ts';
import { loadTransactions } from './views.ts';

export const SEARCH_LIMIT = 100;
export const SEARCH_MAX_WORDS = 20;

/** An amount a word names exactly, and which way the money went: 'out' for a leading -, 'in' for +, else either. */
export interface WordAmount {
  cents: number;
  direction: 'in' | 'out' | 'either';
}

/** One typed word as it is looked for. */
export interface SearchWord {
  /** A LIKE pattern (ESCAPE '\') that finds the word anywhere, with %, _ and \ taken literally. */
  like: string;
  /** The exact amount the word names, or null when it is not an amount (it is then only looked for as text). */
  amount: WordAmount | null;
}

/**
 * The one shape a word must have to be an amount: an optional sign, an optional $, whole dollars (plain, or with commas
 * between every three digits), and optionally a full stop and exactly two digits of cents.
 */
const AMOUNT = /^([+-]?)\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?$/;
/** At most this many digits of whole dollars, so cents stay a safe integer. */
const MAX_WHOLE_DIGITS = 11;

/**
 * The amount a word names exactly, in cents, or null when the word does not have the amount shape (131.8, 131.,
 * $-131.85, 131.855 and 1,23 do not). Never rounded and never partial: "131" is $131.00 and nothing else.
 */
export function wordAmountOrNull(word: string): WordAmount | null {
  const m = AMOUNT.exec(word);
  if (m === null) return null;
  const whole = m[2]!.replace(/,/g, '');
  if (whole.length > MAX_WHOLE_DIGITS) return null;
  const cents = Number(whole) * 100 + (m[3] === undefined ? 0 : Number(m[3]));
  return { cents, direction: m[1] === '-' ? 'out' : m[1] === '+' ? 'in' : 'either' };
}

/** A LIKE pattern that finds `word` anywhere, with LIKE's own characters (and the escape) taken literally. */
function contains(word: string): string {
  return `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function searchWord(word: string): SearchWord {
  return { like: contains(word), amount: wordAmountOrNull(word) };
}

/** The account a line is coded to: its bucket's for a sorted line, the ledger's for a history line; none otherwise. */
const LINE_ACCOUNT = 'COALESCE((SELECT b.chart_account_id FROM buckets b WHERE b.id = t.bucket_id), t.chart_account_id)';

/** The SQL (over alias t) and parameters for one word: it is in the text the line holds, or it is the line's amount. */
function wordCondition(w: SearchWord): { sql: string; params: (string | number)[] } {
  const like = "LIKE ? ESCAPE '\\'";
  const parts = [
    `t.description ${like}`,
    `t.note ${like}`,
    `t.question ${like}`,
    `EXISTS (SELECT 1 FROM chart_accounts c WHERE c.id = ${LINE_ACCOUNT}
      AND (c.name ${like} OR c.code ${like} OR REPLACE(c.code, ' ', '') ${like}))`,
  ];
  const params: (string | number)[] = [w.like, w.like, w.like, w.like, w.like, w.like];
  if (w.amount !== null) {
    if (w.amount.direction === 'either') {
      parts.push('ABS(t.amount) = ?');
      params.push(w.amount.cents);
    } else {
      parts.push('t.amount = ?');
      params.push(w.amount.direction === 'out' ? 0 - w.amount.cents : w.amount.cents);
    }
  }
  return { sql: `(${parts.join(' OR ')})`, params };
}

/**
 * This user's lines where every whitespace-separated word of q matches (ignoring case, for ASCII letters, as SQLite's
 * LIKE does) the bank's text, the note, the Not sure question, the code or name of the account the line is coded to,
 * or, for a word in the amount shape, the amount exactly. Newest first, at most SEARCH_LIMIT, and whether more match.
 */
export function searchTransactions(db: DB, userId: string, q: string): TransactionSearch {
  const text = q.trim();
  if (text.length < 2) throw new HttpError(400, 'Type at least 2 characters to search.');
  const words = text.split(/\s+/);
  if (words.length > SEARCH_MAX_WORDS) throw new HttpError(400, `Search with at most ${SEARCH_MAX_WORDS} words at a time.`);
  const where = ['t.user_id = ?'];
  const params: (string | number)[] = [userId];
  for (const word of words) {
    const c = wordCondition(searchWord(word));
    where.push(c.sql);
    params.push(...c.params);
  }
  // One more than the limit says whether there are more, without counting them.
  const lines = loadTransactions(db, where.join(' AND '), params, 't.date DESC, t.seq DESC, t.id DESC', SEARCH_LIMIT + 1);
  return { lines: lines.slice(0, SEARCH_LIMIT), hasMore: lines.length > SEARCH_LIMIT, limit: SEARCH_LIMIT };
}
