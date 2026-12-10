// The part of Up's API that reebooks uses, served from a scenario at the bank's current moment. Paths, parameters,
// field names and error bodies follow Up's published spec (github.com/up-banking/api); every response body is
// checked against that spec's schemas by server/test/feed-virtual-bank.test.ts. Anything else Up offers (categories,
// tags, webhooks, savers, the other filters) is left out and answered with an error, never quietly ignored.
import { amountAt, balanceAt, counts, everHeld, moments, ms, txState, type Scenario, type ScenarioTransaction } from './scenario.ts';

export interface Bank {
  scenario: Scenario;
  /** The bank's clock, as the scenario wrote that moment. */
  now: string;
  /** Where the API is served, e.g. http://127.0.0.1:8123/api/v1. Links in responses are built on it. */
  baseUrl: string;
}

export interface Reply {
  status: number;
  body: unknown;
}

export function newBank(scenario: Scenario, baseUrl: string): Bank {
  return { scenario, now: scenario.start, baseUrl };
}

// ------------------------------------------------------------------------------------------------------------------
// Up's API

/** Answer one request to Up's API. `path` is what follows the API root (e.g. "/accounts"). */
export function handleApi(bank: Bank, method: string, path: string, query: URLSearchParams, authorization: string | undefined): Reply {
  if (authorization !== `Bearer ${bank.scenario.token}`) {
    // The spec's own 401 body (GET /util/ping, "Not Authorized").
    return error(401, 'Not Authorized', 'The request was not authenticated because no valid credential was found in the Authorization header, or the Authorization header was not present.');
  }
  if (method !== 'GET') return error(405, 'Method Not Allowed', `The virtual bank only answers GET, not ${method}.`);

  const s = bank.scenario;
  const now = ms(bank.now);
  let m: RegExpExecArray | null;

  if (path === '/util/ping') {
    const bad = unsupported(query, []);
    if (bad !== null) return bad;
    return { status: 200, body: { meta: { id: s.customer.id, statusEmoji: '⚡️' } } };
  }
  if (path === '/accounts') {
    const bad = unsupported(query, ['page[size]', 'page[after]', 'page[before]']);
    if (bad !== null) return bad;
    return page(bank, '/accounts', query, [{ key: [s.account.createdAt, s.account.id], resource: accountResource(bank) }]);
  }
  if ((m = /^\/accounts\/([^/]+)$/.exec(path)) !== null) {
    const bad = unsupported(query, []);
    if (bad !== null) return bad;
    if (decodeURIComponent(m[1] ?? '') !== s.account.id) return notFound('account', m[1] ?? '');
    return { status: 200, body: { data: accountResource(bank) } };
  }
  if ((m = /^\/accounts\/([^/]+)\/transactions$/.exec(path)) !== null) {
    const bad = unsupported(query, ['page[size]', 'page[after]', 'page[before]', 'filter[status]', 'filter[since]', 'filter[until]']);
    if (bad !== null) return bad;
    if (decodeURIComponent(m[1] ?? '') !== s.account.id) return notFound('account', m[1] ?? '');
    const status = query.get('filter[status]');
    if (status !== null && status !== 'HELD' && status !== 'SETTLED') return badParam('filter[status]', `"${status}" is not HELD or SETTLED.`);
    const since = timeParam(query, 'filter[since]');
    const until = timeParam(query, 'filter[until]');
    if (typeof since === 'object' && since !== null) return since;
    if (typeof until === 'object' && until !== null) return until;
    const rows = s.transactions
      .filter((t) => {
        const st = txState(t, now);
        if (st !== 'held' && st !== 'settled') return false;
        if (status !== null && (status === 'HELD') !== (st === 'held')) return false;
        // The spec does not say whether since and until include the moment itself. The bank takes the stricter
        // reading for since (strictly after), so a client that relies on it being inclusive misses a transaction.
        const created = ms(t.createdAt);
        if (since !== null && created <= since) return false;
        if (until !== null && created > until) return false;
        return true;
      })
      .map((t) => ({ key: [t.createdAt, t.id] as [string, string], resource: transactionResource(bank, t, now) }));
    return page(bank, path, query, rows);
  }
  if ((m = /^\/transactions\/([^/]+)$/.exec(path)) !== null) {
    const bad = unsupported(query, []);
    if (bad !== null) return bad;
    const id = decodeURIComponent(m[1] ?? '');
    const t = s.transactions.find((x) => x.id === id);
    const st = t === undefined ? 'not yet' : txState(t, now);
    if (t === undefined || (st !== 'held' && st !== 'settled')) return notFound('transaction', id);
    return { status: 200, body: { data: transactionResource(bank, t, now) } };
  }
  return error(404, 'Not Found', `The virtual bank does not serve ${path}.`);
}

function accountResource(bank: Bank): unknown {
  const a = bank.scenario.account;
  return {
    type: 'accounts',
    id: a.id,
    attributes: {
      displayName: a.displayName,
      accountType: a.accountType,
      accountSubtype: null,
      ownershipType: a.ownershipType,
      balance: aud(balanceAt(bank.scenario, ms(bank.now))),
      createdAt: a.createdAt,
    },
    relationships: { transactions: { links: { related: `${bank.baseUrl}/accounts/${a.id}/transactions` } } },
    links: { self: `${bank.baseUrl}/accounts/${a.id}` },
  };
}

function transactionResource(bank: Bank, t: ScenarioTransaction, now: number): unknown {
  const s = bank.scenario;
  const settled = txState(t, now) === 'settled';
  const index = s.transactions.indexOf(t) + 1;
  return {
    type: 'transactions',
    id: t.id,
    attributes: {
      status: settled ? 'SETTLED' : 'HELD',
      rawText: t.rawText,
      description: t.description,
      message: t.message,
      isCategorizable: t.card !== null,
      holdInfo: everHeld(t) ? { amount: aud(t.amount), foreignAmount: t.foreignAmount } : null,
      roundUp: null,
      cashback: null,
      amount: aud(amountAt(t, now)),
      foreignAmount: t.foreignAmount,
      cardPurchaseMethod: t.card,
      settledAt: settled && t.settles !== null ? t.settles.at : null,
      createdAt: t.createdAt,
      transactionType: t.transactionType,
      note: null,
      performingCustomer: { displayName: s.customer.displayName },
      deepLinkURL: `up://transaction/${Buffer.from(`Transaction-${index}`).toString('base64')}`,
    },
    relationships: {
      account: { data: { type: 'accounts', id: s.account.id }, links: { related: `${bank.baseUrl}/accounts/${s.account.id}` } },
      transferAccount: { data: null },
      category: { data: null, links: { self: `${bank.baseUrl}/transactions/${t.id}/relationships/category` } },
      parentCategory: { data: null },
      tags: { data: [], links: { self: `${bank.baseUrl}/transactions/${t.id}/relationships/tags` } },
      attachment: { data: null },
    },
    links: { self: `${bank.baseUrl}/transactions/${t.id}` },
  };
}

/** Cents as Up's MoneyObject in Australian dollars. */
function aud(cents: number): { currencyCode: string; value: string; valueInBaseUnits: number } {
  const abs = Math.abs(cents);
  return { currencyCode: 'AUD', value: `${cents < 0 ? '-' : ''}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`, valueInBaseUnits: cents };
}

// ------------------------------------------------------------------------------------------------------------------
// Paging. Lists are newest first. Like Up, page[after] and page[before] hold an opaque key (base64 of the last row's
// [createdAt, id]), so a page boundary stays put when new transactions arrive between two page requests.

const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 100;

type Key = [string, string];

function page(bank: Bank, path: string, query: URLSearchParams, rows: { key: Key; resource: unknown }[]): Reply {
  const sizeText = query.get('page[size]');
  const size = sizeText === null ? DEFAULT_PAGE_SIZE : Number(sizeText);
  if (!/^\d+$/.test(sizeText ?? '1') || size < 1 || size > MAX_PAGE_SIZE) return badParam('page[size]', `"${sizeText}" is not a whole number from 1 to ${MAX_PAGE_SIZE}.`);
  const sorted = [...rows].sort((a, b) => -compareKeys(a.key, b.key));

  const after = keyParam(query, 'page[after]');
  const before = keyParam(query, 'page[before]');
  if (after === 'bad' || before === 'bad') return badParam(after === 'bad' ? 'page[after]' : 'page[before]', 'is not a page cursor this bank gave out.');
  if (after !== null && before !== null) return badParam('page[before]', 'cannot be given with page[after].');

  let start = 0;
  let end = Math.min(size, sorted.length);
  if (after !== null) {
    start = sorted.findIndex((r) => compareKeys(r.key, after) < 0);
    if (start === -1) start = sorted.length;
    end = Math.min(start + size, sorted.length);
  } else if (before !== null) {
    end = sorted.findIndex((r) => compareKeys(r.key, before) <= 0);
    if (end === -1) end = sorted.length;
    start = Math.max(0, end - size);
  }
  const shown = sorted.slice(start, end);
  const first = shown[0];
  const last = shown[shown.length - 1];
  return {
    status: 200,
    body: {
      data: shown.map((r) => r.resource),
      links: {
        prev: start > 0 && first !== undefined ? link(bank, path, query, 'page[before]', first.key) : null,
        next: end < sorted.length && last !== undefined ? link(bank, path, query, 'page[after]', last.key) : null,
      },
    },
  };
}

function compareKeys(a: Key, b: Key): number {
  return ms(a[0]) - ms(b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
}

function link(bank: Bank, path: string, query: URLSearchParams, param: 'page[after]' | 'page[before]', key: Key): string {
  const q = new URLSearchParams(query);
  q.delete('page[after]');
  q.delete('page[before]');
  q.set(param, Buffer.from(JSON.stringify(key)).toString('base64'));
  return `${bank.baseUrl}${path}?${q.toString()}`;
}

function keyParam(query: URLSearchParams, name: string): Key | null | 'bad' {
  const text = query.get(name);
  if (text === null) return null;
  let key: unknown;
  try {
    key = JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
  } catch (e) {
    if (e instanceof SyntaxError) return 'bad';
    throw e;
  }
  if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== 'string' || typeof key[1] !== 'string' || Number.isNaN(Date.parse(key[0]))) return 'bad';
  return [key[0], key[1]];
}

/** An RFC 3339 query parameter as milliseconds, null when absent, or the 400 reply when it is not a date-time. */
function timeParam(query: URLSearchParams, name: string): number | null | Reply {
  const text = query.get(name);
  if (text === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(text) || Number.isNaN(Date.parse(text))) {
    return badParam(name, `"${text}" is not an rfc-3339 date-time. A "+" in the offset has to be sent as %2B.`);
  }
  return Date.parse(text);
}

// ------------------------------------------------------------------------------------------------------------------
// Errors, in the spec's ErrorResponse envelope. The spec gives an example body only for 401; the others use the same
// envelope with the matching status.

function error(status: number, title: string, detail: string, parameter?: string): Reply {
  const e: Record<string, unknown> = { status: String(status), title, detail };
  if (parameter !== undefined) e.source = { parameter };
  return { status, body: { errors: [e] } };
}

function notFound(what: string, id: string): Reply {
  return error(404, 'Not Found', `There is no ${what} with id ${id}.`);
}

function badParam(name: string, detail: string): Reply {
  return error(400, 'Invalid Request Parameter', `${name} ${detail}`, name);
}

function unsupported(query: URLSearchParams, allowed: string[]): Reply | null {
  for (const name of query.keys()) {
    if (!allowed.includes(name)) return badParam(name, 'is not supported by the virtual bank.');
  }
  return null;
}

// ------------------------------------------------------------------------------------------------------------------
// The clock (under /control/, not part of Up's API)

export interface ClockStatus {
  now: string;
  next: string | null;
  visible: number;
  held: number;
  settled: number;
}

export function clockStatus(bank: Bank): ClockStatus {
  const now = ms(bank.now);
  return { now: bank.now, next: moments(bank.scenario).find((m) => ms(m) > now) ?? null, ...counts(bank.scenario, now) };
}

/** Move the clock to the next moment something happens. Returns false when the script has run out. */
export function step(bank: Bank): boolean {
  const next = clockStatus(bank).next;
  if (next === null) return false;
  bank.now = next;
  return true;
}

/** Move the clock forward to a moment. Time never goes back. */
export function advanceTo(bank: Bank, to: string): void {
  if (Number.isNaN(Date.parse(to))) throw new RangeError(`"${to}" is not a date-time.`);
  if (Date.parse(to) < ms(bank.now)) throw new RangeError(`The bank's clock is at ${bank.now} and does not go back to ${to}.`);
  bank.now = to;
}
