// The bank feed client: Up's public API (https://github.com/up-banking/api, spec copied to .dev/real/up/openapi.json).
// It reads accounts and settled transactions and nothing else. Every response is checked against the fields used here;
// a missing or wrong-typed field is an error naming it, and a non-2xx answer is an error carrying Up's own title and
// detail. Nothing is retried and nothing is defaulted: the server records a failed sync and shows it.
import { z } from 'zod';
import type { Cents } from '../books/money.ts';

/** One settled bank transaction, ready for the books. */
export interface FeedLine {
  /** Up's transaction id. The same transaction can come back on a later sync; callers dedupe on this. */
  providerId: string;
  /** YYYY-MM-DD: the day the transaction settled, in the time zone Up wrote it in (see settledDate). */
  date: string;
  amount: Cents;
  description: string;
}

export interface FeedAccount {
  id: string;
  name: string;
  /** Up's accountType as sent: TRANSACTIONAL, SAVER, HOME_LOAN today. */
  type: string;
  /** Up's ownershipType as sent: INDIVIDUAL or JOINT today. */
  ownership: string;
  /** Up's available balance, which already takes off amounts on hold. */
  balance: Cents;
}

/** A non-2xx answer from Up, with the status and Up's own error text from its error envelope. */
export class UpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'UpError';
    this.status = status;
  }
}

/** A 2xx answer that is not in the shape Up documents. */
export class UpResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpResponseError';
  }
}

interface UpOpts {
  baseUrl: string;
  token: string;
  fetch: typeof fetch;
}

// ------------------------------------------------------------------------------------------------------------------
// Response shapes: only the fields reebooks reads. Up's enums say "Currently returned values are…", so the account
// type and ownership are kept as plain strings and a new value from Up does not break the feed.

/** RFC 3339 with an explicit offset, as Up writes every date-time in its spec ("2026-11-28T04:00:00+11:00"). */
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:\d{2})$/;
const dateTime = z.string().regex(DATE_TIME, 'expected a date-time with a +hh:mm offset, like 2026-11-28T04:00:00+11:00');

const aud = z.object({
  currencyCode: z.literal('AUD'),
  valueInBaseUnits: z.number().int().refine(Number.isSafeInteger, 'expected whole cents'),
});

const links = z.object({ next: z.string().nullable() });

const accountsPage = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z.object({
        displayName: z.string(),
        accountType: z.string(),
        ownershipType: z.string(),
        balance: aud,
      }),
    }),
  ),
  links,
});

const transactionsPage = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z.object({
        status: z.enum(['HELD', 'SETTLED']),
        rawText: z.string().nullable(),
        description: z.string(),
        message: z.string().nullable(),
        amount: aud,
        createdAt: dateTime,
        settledAt: dateTime.nullable(),
      }),
    }),
  ),
  links,
});

const errorBody = z.object({
  errors: z.array(z.object({ status: z.string(), title: z.string(), detail: z.string() })).min(1),
});

// ------------------------------------------------------------------------------------------------------------------

/** The accounts the token can see, in Up's order. */
export async function upAccounts(opts: UpOpts): Promise<FeedAccount[]> {
  const first = new URL(`${opts.baseUrl}/accounts`);
  first.searchParams.set('page[size]', String(PAGE_SIZE));
  const out: FeedAccount[] = [];
  for await (const page of pages(opts, first.href, accountsPage, 'GET /accounts')) {
    for (const a of page.data) {
      out.push({
        id: a.id,
        name: a.attributes.displayName,
        type: a.attributes.accountType,
        ownership: a.attributes.ownershipType,
        balance: a.attributes.balance.valueInBaseUnits,
      });
    }
  }
  return out;
}

/**
 * Settled transactions on one account created since the cursor, oldest first, and the cursor for next time.
 *
 * The cursor is JSON, {"since": <createdAt> | null}, opaque to the caller. `since` is null before the first sync
 * (everything is fetched) and otherwise is one of Up's own createdAt strings, chosen like this:
 *
 * - Up's `filter[since]` selects by creation time, and a transaction is created HELD and settles later, sometimes days
 *   later, sometimes at a different amount, sometimes never. A held transaction is never handed to the books.
 * - So the cursor never moves past the createdAt of the oldest transaction that was still HELD on this sync. Each sync
 *   fetches every status from there on, so that transaction is seen again, and handed over once it has settled.
 * - When nothing is held the cursor is the createdAt of the newest transaction seen. It is never the client's clock,
 *   which knows nothing about the bank's.
 * - The request asks from one second before the cursor. The spec does not say whether `filter[since]` includes a
 *   transaction created exactly at that moment, and Up writes createdAt to the second while keeping finer time inside
 *   (its own page cursors carry microseconds), so the second before covers every reading.
 *
 * Lines can come back on a later sync (everything from the cursor on is fetched again); callers dedupe on providerId.
 */
export async function upSync(opts: UpOpts & { accountId: string; cursor: string | null }): Promise<{ lines: FeedLine[]; cursor: string }> {
  const since = opts.cursor === null ? null : readCursor(opts.cursor);
  const first = new URL(`${opts.baseUrl}/accounts/${encodeURIComponent(opts.accountId)}/transactions`);
  first.searchParams.set('page[size]', String(PAGE_SIZE));
  if (since !== null) first.searchParams.set('filter[since]', new Date(Date.parse(since) - 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'));

  const settled: { line: FeedLine; settledAt: number; createdAt: number }[] = [];
  let oldestHeld: { at: number; text: string } | null = null;
  let newest: { at: number; text: string } | null = null;
  const what = `GET /accounts/${opts.accountId}/transactions`;
  for await (const page of pages(opts, first.href, transactionsPage, what)) {
    for (const t of page.data) {
      const a = t.attributes;
      const createdAt = Date.parse(a.createdAt);
      if (newest === null || createdAt > newest.at) newest = { at: createdAt, text: a.createdAt };
      if (a.status === 'HELD') {
        if (oldestHeld === null || createdAt < oldestHeld.at) oldestHeld = { at: createdAt, text: a.createdAt };
        continue;
      }
      if (a.settledAt === null) throw new UpResponseError(`${what}: transaction ${t.id} is SETTLED but its settledAt is null.`);
      settled.push({
        line: { providerId: t.id, date: settledDate(a.settledAt), amount: a.amount.valueInBaseUnits, description: describe(a) },
        settledAt: Date.parse(a.settledAt),
        createdAt,
      });
    }
  }

  // Oldest first by the moment the money moved; ties keep a stable order so repeated syncs agree.
  settled.sort((x, y) => x.settledAt - y.settledAt || x.createdAt - y.createdAt || (x.line.providerId < y.line.providerId ? -1 : 1));
  const next = oldestHeld ?? newest;
  return { lines: settled.map((s) => s.line), cursor: JSON.stringify({ since: next === null ? since : next.text }) };
}

// ------------------------------------------------------------------------------------------------------------------

/** Up's spec gives no largest page size; 100 is the most its published clients ask for. */
const PAGE_SIZE = 100;

/**
 * The day the money moved. The spec describes settledAt as "the date-time at which this transaction settled" and
 * writes every example in the customer's local offset ("2026-11-28T04:00:00+11:00", Melbourne in summer), and it says
 * Up works out days "in the customer's time zone" (spending_timeseries). So the date is settledAt's own calendar
 * date as Up wrote it. Converting to UTC first would put that 4 am purchase on the 27th, a day before the bank's.
 */
function settledDate(settledAt: string): string {
  const m = DATE_TIME.exec(settledAt);
  if (m === null || m[1] === undefined) throw new UpResponseError(`settledAt "${settledAt}" is not a date-time with an offset.`);
  return m[1];
}

/**
 * The text a bookkeeper reads and writes bank rules against. Up splits what a bank statement puts on one line across
 * three fields (spec wording in quotes):
 * - description, always present: "a short description for this transaction, usually the merchant name for purchases",
 *   and for a payment the other person's name ("David Taylor" in the spec's example). It comes first because it is
 *   the name a person recognises.
 * - rawText, "the original, unprocessed text of the transaction … useful for reconciliation", null for transfers.
 *   It is the closest thing to the line the owner's current bank prints (e.g. "WARUNG BEBEK, UBUD INDONES"), so rules
 *   written against bank text keep working. Left out when it says exactly what description says.
 * - message, "attached message for this transaction, such as a payment message, or a transfer note". It is the memo
 *   that tells wages from stock when the payee is the same, so it is always kept.
 * The parts are joined with " · ", which none of them is likely to contain, so each stays readable on its own.
 */
function describe(a: { description: string; rawText: string | null; message: string | null }): string {
  const parts = [a.description];
  if (a.rawText !== null && a.rawText !== a.description) parts.push(a.rawText);
  if (a.message !== null) parts.push(a.message);
  return parts.join(' · ');
}

function readCursor(cursor: string): string | null {
  const parsed = z.object({ since: dateTime.nullable() }).safeParse(JSON.parse(cursor));
  if (!parsed.success) throw new Error(`reebooks: the Up feed cursor ${JSON.stringify(cursor)} is not one upSync wrote.`);
  return parsed.data.since;
}

/** Every page of a list, following links.next until it is null. A next link off the API root is refused, because
 *  following it would send the bearer token somewhere else. */
async function* pages<T extends { links: { next: string | null } }>(opts: UpOpts, firstUrl: string, schema: z.ZodType<T>, what: string): AsyncGenerator<T> {
  let url: string | null = firstUrl;
  while (url !== null) {
    if (!url.startsWith(`${opts.baseUrl}/`)) throw new UpResponseError(`${what}: links.next "${url}" is not under ${opts.baseUrl}.`);
    const page: T = await getJson(opts, url, schema, what);
    yield page;
    url = page.links.next;
  }
}

async function getJson<T>(opts: UpOpts, url: string, schema: z.ZodType<T>, what: string): Promise<T> {
  const res = await opts.fetch(url, { headers: { Authorization: `Bearer ${opts.token}`, Accept: 'application/json' } });
  const text = await res.text();
  if (!res.ok) {
    const err = errorBody.safeParse(parseJsonOrNull(text));
    if (!err.success) throw new UpError(res.status, `Up answered ${what} with HTTP ${res.status} and a body that is not its error format: ${text.slice(0, 200)}`);
    const detail = err.data.errors.map((e) => `${e.title}: ${e.detail}`).join('; ');
    throw new UpError(res.status, `Up answered ${what} with HTTP ${res.status}. ${detail}`);
  }
  const parsed = schema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${fieldPath(i.path)}: ${i.message}`).join('; ');
    throw new UpResponseError(`Up's answer to ${what} is not in the documented shape. ${issues}`);
  }
  return parsed.data;
}

/** The body of an error answer as JSON, or null when it is not JSON (a proxy's HTML page): the caller then reports
 *  the raw text instead of Up's error envelope. */
function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    if (e instanceof SyntaxError) return null;
    throw e;
  }
}

function fieldPath(path: PropertyKey[]): string {
  return path.reduce<string>((s, p) => (typeof p === 'number' ? `${s}[${p}]` : s === '' ? String(p) : `${s}.${String(p)}`), '');
}
