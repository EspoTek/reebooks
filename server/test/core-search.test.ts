// Search across transactions with separate filters: each filter's parsing (the server's, and the page's in
// web/search-filters.js), what each filter matches and only that, all of them together, newest first with a cap, the
// owner's lines and accounts only, and the requests refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { call, commbankCsv, fixture, upload, world, type Line, type World } from './core-helpers.ts';
import { SEARCH_LIMIT, centsParam, dayParam, directionParam, likeContaining, parseSearch, textWords } from '../src/state/search.ts';
import type { TransactionSearch } from '../src/types.ts';

// ───── the page's half: web/search-filters.js, loaded as the browser loads it ─────

interface PageFilters {
  desc: string; range: boolean; amt: string; amin: string; amax: string; direction: 'in' | 'out' | null;
  date: { from: string; to: string; fromBad: boolean; toBad: boolean } | null;
  account: { id: string | null; text: string } | null;
  note: string | null; bank: string | null;
}
interface PageSearch {
  amountOf: (text: string) => { kind: string; cents?: number };
  textOf: (text: string) => { kind: string; text?: string };
  check: (f: PageFilters) => { refusals: { field: string; say: string }[]; query: string };
}
const page: PageSearch = (() => {
  const window: { BKSearch?: PageSearch } = {};
  runInNewContext(readFileSync(new URL('../../web/search-filters.js', import.meta.url), 'utf8'), { window });
  const made = window.BKSearch;
  if (made === undefined) throw new Error('web/search-filters.js did not set window.BKSearch');
  // What it returns is made in its own context: copied out, so it compares as plain objects and arrays.
  const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  return { amountOf: (t) => plain(made.amountOf(t)), textOf: (t) => plain(made.textOf(t)), check: (f) => plain(made.check(f)) };
})();
const none: PageFilters = { desc: '', range: false, amt: '', amin: '', amax: '', direction: null, date: null, account: null, note: null, bank: null };
const checked = (f: Partial<PageFilters>) => page.check({ ...none, ...f });
const said = (f: Partial<PageFilters>) => checked(f).refusals.map((r) => [r.field, r.say]);

test('the page reads an amount in dollars only in the exact, unsigned shape, as whole cents', () => {
  const accepted: [string, number][] = [
    ['131.85', 13185], ['$131.85', 13185], ['50', 5000], ['$50', 5000], ['1,234.56', 123456], ['$1,234', 123400],
    ['0', 0], ['0.00', 0], ['$0.00', 0], ['  131  ', 13100], ['1,234,567', 123456700], ['99999999999.99', 9999999999999],
  ];
  for (const [text, cents] of accepted) assert.deepEqual(page.amountOf(text), { kind: 'cents', cents }, text);
  for (const text of ['-131.85', '+$50', '-0', '+5']) assert.deepEqual(page.amountOf(text), { kind: 'signed' }, text);
  const bad = ['131.8', '131.', '.85', '131.855', '1,23', '1234,567', '50-200', '50 to 200', '$', 'abc', '$-131.85', '999999999999', '12,34.00'];
  for (const text of bad) assert.deepEqual(page.amountOf(text), { kind: 'bad' }, text);
  assert.deepEqual(page.amountOf('   '), { kind: 'empty' });
});

test('the page refuses each filter with its own sentence, in filter order, and asks nothing while any is refused', () => {
  assert.deepEqual(said({ desc: 'c' }), [['f-desc', 'Type at least 2 characters for the description.']]);
  assert.deepEqual(said({ desc: Array.from({ length: 21 }, (_, i) => `w${i}`).join(' ') }), [['f-desc', 'Use at most 20 words in the description.']]);
  assert.deepEqual(said({ desc: 'x'.repeat(201) }), [['f-desc', 'Keep the description to 200 characters or fewer.']]);
  assert.deepEqual(said({ amt: '-131.85' }), [['f-amt', 'Leave out + or - in the amount and choose Money out or Money in instead.']]);
  assert.deepEqual(said({ amt: '131.8' }), [['f-amt', 'Enter an exact amount like 131.85 or 50, or switch to a range.']]);
  assert.deepEqual(said({ range: true, amin: '50-', amax: '+2' }), [
    ['f-amin', 'Enter an amount like 50 or 131.85.'], ['f-amax', 'Leave out + or - in the amount and choose Money out or Money in instead.']]);
  assert.deepEqual(said({ range: true, amin: '200', amax: '50' }), [['f-amin', 'The minimum amount cannot be more than the maximum.']]);
  assert.deepEqual(said({ date: { from: '', to: '', fromBad: true, toBad: false } }), [['f-from', 'Enter a real date.']]);
  assert.deepEqual(said({ date: { from: '2026-07-10', to: '2026-07-01', fromBad: false, toBad: false } }), [['f-from', 'The first date has to come before the second.']]);
  assert.deepEqual(said({ account: { id: null, text: '41' } }), [['f-acct', 'Choose an account from the list, or clear the account box.']]);
  assert.deepEqual(said({ account: { id: 'c1', text: 'post' } }), [['f-acct', 'Choose an account from the list, or clear the account box.']], 'changing an account chosen');
  assert.deepEqual(said({ note: 'q' }), [['f-note', 'Type at least 2 characters for the note or question.']]);
  assert.deepEqual(said({ note: Array.from({ length: 21 }, () => 'e').join(' ') }), [['f-note', 'Use at most 20 words in the note or question.']]);
  assert.deepEqual(said({ note: 'y'.repeat(201) }), [['f-note', 'Keep the note or question to 200 characters or fewer.']]);
  const two = checked({ desc: 'p', amt: '1.5', direction: 'out' });
  assert.deepEqual(two.refusals.map((r) => r.field), ['f-desc', 'f-amt']);
  assert.equal(two.query, '', 'a refused filter is never left out of a search: nothing is asked');
});

test('the page asks for exactly the filters set, and nothing for Either alone or empty filters', () => {
  assert.equal(checked({}).query, '');
  assert.equal(checked({ date: { from: '', to: '', fromBad: false, toBad: false }, account: { id: null, text: '' }, note: '' }).query, '', 'filters added and left empty');
  assert.equal(checked({ desc: '  australia   post ' }).query, 'description=australia%20%20%20post');
  assert.equal(checked({ desc: '50% a_b' }).query, 'description=50%25%20a_b');
  assert.equal(checked({ amt: '$1,234.56' }).query, 'minAmount=123456&maxAmount=123456');
  assert.equal(checked({ range: true, amin: '50' }).query, 'minAmount=5000');
  assert.equal(checked({ range: true, amax: '200' }).query, 'maxAmount=20000');
  assert.equal(checked({ range: true, amin: '50', amax: '50.00' }).query, 'minAmount=5000&maxAmount=5000');
  assert.equal(checked({ range: true, amt: '99' }).query, '', 'the exact box is not read in range mode');
  assert.equal(checked({ direction: 'out' }).query, 'direction=out');
  assert.equal(checked({ amt: '0', direction: 'in' }).query, 'minAmount=0&maxAmount=0&direction=in');
  assert.equal(checked({ date: { from: '2026-07-04', to: '2026-07-04', fromBad: false, toBad: false } }).query, 'from=2026-07-04&to=2026-07-04');
  assert.equal(checked({ date: { from: '', to: '2026-07-04', fromBad: false, toBad: false } }).query, 'to=2026-07-04');
  assert.equal(checked({ account: { id: 'acc 1', text: '  ' } }).query, 'accountId=acc%201');
  assert.equal(checked({ note: 'order 412' }).query, 'note=order%20412');
  assert.equal(checked({ bank: 'b1' }).query, 'bankAccountId=b1');
});

// ───── the server's half: each parameter as it arrives ─────

const refusal = (fn: () => unknown, sentence: string) => assert.throws(fn, (e: Error & { status?: number }) => e.status === 400 && e.message === sentence, sentence);

test('the server reads each parameter strictly and refuses with the same sentences', () => {
  assert.deepEqual(textWords('  Australia  POST ', 'the description'), ['Australia', 'POST']);
  assert.deepEqual(textWords(Array.from({ length: 20 }, () => 'e').join(' '), 'the note or question').length, 20);
  for (const t of ['', ' ', 'a', ' a ']) refusal(() => textWords(t, 'the description'), 'Type at least 2 characters for the description.');
  refusal(() => textWords('x'.repeat(201), 'the description'), 'Keep the description to 200 characters or fewer.');
  refusal(() => textWords(Array.from({ length: 21 }, () => 'e').join(' '), 'the note or question'), 'Use at most 20 words in the note or question.');

  for (const [text, cents] of [['0', 0], ['13185', 13185], ['007', 7], ['9999999999999', 9999999999999]] as const) assert.equal(centsParam(text), cents, text);
  for (const text of ['', '-1', '+1', '1.5', '131.85', ' 5', '1e3', '0x10', '10000000000000', 'abc']) refusal(() => centsParam(text), 'Amount must be whole cents (0 or more).');

  assert.equal(directionParam('out'), 'out');
  assert.equal(directionParam('in'), 'in');
  for (const text of ['', 'any', 'either', 'OUT', 'money out']) refusal(() => directionParam(text), 'Direction must be money out or money in.');

  for (const day of ['2026-07-04', '2024-02-29', '2026-12-31', '0001-01-01']) assert.equal(dayParam(day), day);
  for (const day of ['2026-02-30', '2025-02-29', '2026-13-01', '2026-00-10', '2026-01-32', '2026-1-01', '26-01-01', '2026/01/01', '04/07/2026', '']) {
    refusal(() => dayParam(day), 'Enter a real date as YYYY-MM-DD.');
  }

  refusal(() => parseSearch({}), 'Set at least one filter to search.');
  refusal(() => parseSearch({ minAmount: '5000', maxAmount: '4999' }), 'The minimum amount cannot be more than the maximum.');
  refusal(() => parseSearch({ from: '2026-07-05', to: '2026-07-04' }), 'The first date has to come before the second.');
  assert.deepEqual(parseSearch({ minAmount: '13185', maxAmount: '13185', direction: 'out' }), {
    description: null, minAmount: 13185, maxAmount: 13185, direction: 'out', from: null, to: null, accountId: null, note: null, bankAccountId: null,
  });

  assert.equal(likeContaining('courier'), '%courier%');
  assert.equal(likeContaining('50%'), '%50\\%%');
  assert.equal(likeContaining('a_b\\c'), '%a\\_b\\\\c%');
});

// ───── what each filter finds ─────

// Invented lines after the sample ledger's history (which runs 1 to 7 July 2026 in Everyday, closing at 492.84).
const LINES: Line[] = [
  ['2026-07-10', -13185, 'AUSTRALIA POST PARCEL EXAMPLEVILLE'],
  ['2026-07-11', 13185, 'Direct Credit 555 REFUND 131.85 BAYSIDE'],
  ['2026-07-12', -8420, 'STARTRAK EXPRESS EXAMPLEVILLE'],
  ['2026-07-13', -19600, 'TOLL PRIORITY EXAMPLEVILLE'],
  ['2026-07-14', -5000, 'SALE 50% OFF SIGNS'],
  ['2026-07-15', -1000, 'ABC SUPPLIES'],
  ['2026-07-16', 0, 'ZERO DOLLAR CHECK'],
];

const ledgerFile = { field: 'file', filename: 'ledger.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: fixture('xero-ledger-sample.xlsx') };

async function setup(): Promise<World> {
  const w = await world();
  const ledger = await upload(w.t, w.cookie, '/api/imports/ledger', [ledgerFile], { mapping: JSON.stringify({ 'Cash at Bank': { to: 'existing', bankAccountId: w.bankId }, Paypal: { to: 'leave' } }) });
  assert.equal(ledger.statusCode, 200, ledger.body);
  const csv = await w.importCsv(commbankCsv(49284, LINES));
  assert.equal(csv.statusCode, 200, csv.body);
  await w.act('Filed StarTrak', { type: 'sort', transactionId: w.lineId('STARTRAK EXPRESS EXAMPLEVILLE'), chartAccountId: w.account('Postage'), gst: null });
  await w.act('Note', { type: 'setNote', transactionId: w.lineId('STARTRAK EXPRESS EXAMPLEVILLE'), note: 'Express parcel for order 412' });
  await w.act('Not sure', { type: 'notSure', transactionId: w.lineId('TOLL PRIORITY EXAMPLEVILLE'), question: 'Is this stock freight or shop fittings?' });
  return w;
}

type Params = Record<string, string>;
const qs = (p: Params) => new URLSearchParams(p).toString();
async function search(w: World, p: Params): Promise<TransactionSearch> {
  const res = await call(w.t, w.cookie, 'GET', `/api/search?${qs(p)}`);
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as TransactionSearch;
}
const found = async (w: World, p: Params) => (await search(w, p)).lines.map((t) => t.description);
const exact = (cents: number, more: Params = {}): Params => ({ minAmount: String(cents), maxAmount: String(cents), ...more });

test('description: every word in the bank\'s text, in any order and any case, and nothing else', async () => {
  const w = await setup();
  assert.deepEqual(await found(w, { description: 'examplevil' }), ['TOLL PRIORITY EXAMPLEVILLE', 'STARTRAK EXPRESS EXAMPLEVILLE', 'AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  assert.deepEqual(await found(w, { description: 'australia parcel' }), ['AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  assert.deepEqual(await found(w, { description: 'PARCEL Australia' }), ['AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  assert.deepEqual(await found(w, { description: 'couriers' }), ['Couriers - Refund', 'Couriers - Parcels'], 'history lines by the ledger\'s text');
  // Not the note, the question, the account's code or name, or the amount.
  assert.deepEqual(await found(w, { description: 'order 412' }), []);
  assert.deepEqual(await found(w, { description: 'freight' }), []);
  assert.deepEqual(await found(w, { description: '411' }), []);
  assert.deepEqual(await found(w, { description: 'postage' }), []);
  assert.deepEqual(await found(w, { description: '131.85' }), ['Direct Credit 555 REFUND 131.85 BAYSIDE'], 'only the text that holds it');
  assert.deepEqual(await found(w, { description: '84.20' }), []);
  // %, _ and \ are themselves.
  assert.deepEqual(await found(w, { description: '50%' }), ['SALE 50% OFF SIGNS']);
  assert.deepEqual(await found(w, { description: 'a_c' }), []);
  assert.deepEqual(await found(w, { description: '%%' }), []);
  assert.deepEqual(await found(w, { description: 'parcel nowhere' }), [], 'a word that matches nothing leaves nothing');
});

test('amount: the size in whole cents either way, exact or a range with one end or both, never rounded', async () => {
  const w = await setup();
  assert.deepEqual(await found(w, exact(13185)), ['Direct Credit 555 REFUND 131.85 BAYSIDE', 'AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  assert.deepEqual(await found(w, exact(13100)), [], '131 is $131.00, never $131.85');
  assert.deepEqual(await found(w, exact(13180)), []);
  assert.deepEqual(await found(w, exact(981)), ['Couriers - Refund'], 'history lines by their amount too');
  assert.deepEqual(await found(w, exact(0)), ['ZERO DOLLAR CHECK']);
  assert.deepEqual(await found(w, { minAmount: '200000' }), ['Alex Example', 'Sam Example']);
  assert.deepEqual(await found(w, { maxAmount: '1000' }), ['ZERO DOLLAR CHECK', 'ABC SUPPLIES', 'Couriers - Refund']);
  assert.deepEqual(await found(w, { minAmount: '5000', maxAmount: '13185' }), [
    'SALE 50% OFF SIGNS', 'STARTRAK EXPRESS EXAMPLEVILLE', 'Direct Credit 555 REFUND 131.85 BAYSIDE', 'AUSTRALIA POST PARCEL EXAMPLEVILLE',
    'Bank Transfer from Paypal to Cash at Bank',
  ], 'both ends included');
});

test('direction: money out below zero, money in above it, alone or with an amount; $0.00 is neither', async () => {
  const w = await setup();
  assert.deepEqual(await found(w, exact(13185, { direction: 'out' })), ['AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  assert.deepEqual(await found(w, exact(13185, { direction: 'in' })), ['Direct Credit 555 REFUND 131.85 BAYSIDE']);
  assert.deepEqual(await found(w, exact(0, { direction: 'out' })), []);
  assert.deepEqual(await found(w, exact(0, { direction: 'in' })), []);
  assert.deepEqual(await found(w, { direction: 'in' }), ['Direct Credit 555 REFUND 131.85 BAYSIDE', 'Bank Transfer from Paypal to Cash at Bank', 'Couriers - Refund', 'Square - Card sales']);
  const out = await found(w, { direction: 'out' });
  assert.equal(out.length, 11, '5 bank lines and 6 history lines are money out');
  assert.ok(!out.includes('ZERO DOLLAR CHECK'));
  assert.deepEqual(await found(w, { minAmount: '100000', direction: 'out' }), ['Alex Example', 'Sam Example']);
});

test('date: on or after the first day, on or before the last, or one day', async () => {
  const w = await setup();
  assert.deepEqual(await found(w, { from: '2026-07-04', to: '2026-07-04' }), ['Sam Example', 'Sam Example - Used consoles']);
  assert.deepEqual(await found(w, { from: '2026-07-14' }), ['ZERO DOLLAR CHECK', 'ABC SUPPLIES', 'SALE 50% OFF SIGNS']);
  assert.deepEqual(await found(w, { to: '2026-07-01' }), ['Sam Example - Used consoles', 'Square - Card sales']);
  assert.deepEqual(await found(w, { from: '2026-07-08', to: '2026-07-09' }), []);
});

test('account: lines filed under it and history coded to it, never lines to sort or Not sure', async () => {
  const w = await setup();
  const postage = await search(w, { accountId: w.account('Postage') });
  assert.deepEqual(postage.lines.map((t) => [t.description, t.status]), [
    ['STARTRAK EXPRESS EXAMPLEVILLE', 'bucket'], ['Couriers - Refund', 'history'], ['Couriers - Parcels', 'history'],
  ]);
  assert.deepEqual(await found(w, { accountId: w.account('Paypal') }), ['Bank Transfer from Paypal to Cash at Bank'], 'an account with no code');
  assert.deepEqual(await found(w, { accountId: w.account('Sales') }), ['Square - Card sales']);
  assert.deepEqual(await found(w, { accountId: w.account('Postage'), direction: 'in' }), ['Couriers - Refund']);
});

test('note or question: every word in the note or the Not sure question, never the bank\'s text', async () => {
  const w = await setup();
  assert.deepEqual(await found(w, { note: 'order 412' }), ['STARTRAK EXPRESS EXAMPLEVILLE']);
  assert.deepEqual(await found(w, { note: 'FREIGHT shop' }), ['TOLL PRIORITY EXAMPLEVILLE'], 'the question');
  assert.deepEqual(await found(w, { note: 'parcel' }), ['STARTRAK EXPRESS EXAMPLEVILLE'], 'the parcel line has "parcel" only in its bank text');
  assert.deepEqual(await found(w, { note: 'express freight' }), [], 'every word, though one is in the note and one in another line\'s question');
  const toll = (await search(w, { note: 'fittings' })).lines[0]!;
  assert.deepEqual([toll.status, toll.question], ['unsure', 'Is this stock freight or shop fittings?']);
});

test('bank account: only its lines; every filter set must match', async () => {
  const w = await setup();
  const second = await call(w.t, w.cookie, 'POST', '/api/bank-accounts', { name: 'Practice Up Account' });
  assert.equal(second.statusCode, 200, second.body);
  const upId = second.json().id as string;
  const up = await upload(w.t, w.cookie, `/api/bank-accounts/${upId}/imports/csv`, [{ field: 'file', filename: 'up.csv', type: 'text/csv',
    body: commbankCsv(10000, [['2026-07-12', -13185, 'AUSTRALIA POST PARCEL BAYSIDE']]) }]);
  assert.equal(up.statusCode, 200, up.body);
  assert.deepEqual(await found(w, { description: 'australia post' }), ['AUSTRALIA POST PARCEL BAYSIDE', 'AUSTRALIA POST PARCEL EXAMPLEVILLE'], 'every bank account by default');
  assert.deepEqual(await found(w, { description: 'australia post', bankAccountId: upId }), ['AUSTRALIA POST PARCEL BAYSIDE']);
  assert.deepEqual(await found(w, { bankAccountId: w.bankId, ...exact(13185, { direction: 'out' }) }), ['AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  // All of them at once: each narrows what the others found.
  const all = { description: 'examplevil', minAmount: '8000', maxAmount: '20000', direction: 'out', from: '2026-07-11', to: '2026-07-13', bankAccountId: w.bankId };
  assert.deepEqual(await found(w, all), ['TOLL PRIORITY EXAMPLEVILLE', 'STARTRAK EXPRESS EXAMPLEVILLE']);
  assert.deepEqual(await found(w, { ...all, accountId: w.account('Postage') }), ['STARTRAK EXPRESS EXAMPLEVILLE']);
  assert.deepEqual(await found(w, { ...all, note: 'freight' }), ['TOLL PRIORITY EXAMPLEVILLE']);
  assert.deepEqual(await found(w, { ...all, bankAccountId: upId }), []);
});

test('what the page asks for, the server answers', async () => {
  const w = await setup();
  const asks: Partial<PageFilters>[] = [
    { desc: 'post' }, { amt: '$131.85', direction: 'out' }, { range: true, amin: '50', amax: '1,000' }, { range: true, amax: '0.00' },
    { date: { from: '2026-07-04', to: '2026-07-04', fromBad: false, toBad: false } }, { account: { id: w.account('Postage'), text: '' } },
    { note: '50% a_b \\' }, { bank: w.bankId }, { direction: 'in', desc: 'refund 131.85' },
  ];
  for (const f of asks) {
    const { query, refusals } = checked(f);
    assert.deepEqual(refusals, [], JSON.stringify(f));
    const res = await call(w.t, w.cookie, 'GET', `/api/search?${query}`);
    assert.equal(res.statusCode, 200, `${query}: ${res.body}`);
  }
  assert.deepEqual((await call(w.t, w.cookie, 'GET', `/api/search?${checked({ amt: '131.85', direction: 'out' }).query}`)).json().lines.map((t: { description: string }) => t.description),
    ['AUSTRALIA POST PARCEL EXAMPLEVILLE']);
});

test('newest first, at most 100, and hasMore says there are more without counting them', async () => {
  const w = await world();
  const lines: Line[] = [];
  for (let i = 0; i < 105; i++) {
    const day = `2026-08-${String(1 + Math.floor(i / 5)).padStart(2, '0')}`;
    lines.push([day, -(100 + i), `MARKET STALL ${i}`]);
  }
  const csv = await w.importCsv(commbankCsv(1_000_000, lines));
  assert.equal(csv.statusCode, 200, csv.body);
  const r = await search(w, { description: 'market stall' });
  assert.equal(r.limit, SEARCH_LIMIT);
  assert.equal(r.hasMore, true);
  assert.equal(r.lines.length, 100);
  assert.deepEqual(r.lines.slice(0, 6).map((t) => t.description), ['MARKET STALL 104', 'MARKET STALL 103', 'MARKET STALL 102', 'MARKET STALL 101', 'MARKET STALL 100', 'MARKET STALL 99']);
  assert.equal(r.lines.at(-1)!.description, 'MARKET STALL 5');
  const few = await search(w, { description: 'stall', minAmount: '200' });
  assert.equal(few.hasMore, false);
  assert.deepEqual(few.lines.map((t) => t.description), ['MARKET STALL 104', 'MARKET STALL 103', 'MARKET STALL 102', 'MARKET STALL 101', 'MARKET STALL 100']);
});

test('only the signed-in owner\'s lines are found, and another person\'s account or bank account is refused', async () => {
  const w = await setup();
  const db = w.t.db;
  db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u2', 'other@example.test', 'Other Person', 'scrypt$1$1$1$x$y', 1)").run();
  db.prepare("INSERT INTO bank_accounts (id, user_id, name, position, created_at) VALUES ('b2', 'u2', 'Other Bank', 0, 1)").run();
  db.prepare(`INSERT INTO chart_accounts (id, user_id, code, name, type, tax_code, description, position, created_at)
    VALUES ('c2', 'u2', '411', 'Postage', 'Expense', 'GST on Expenses', '', 0, 1)`).run();
  db.prepare(`INSERT INTO transactions (id, user_id, bank_account_id, date, amount, description, balance, seq, source, provider_id, status, note, question, rule_seen, rules_exempt, created_at)
    VALUES ('t2', 'u2', 'b2', '2026-07-20', -13185, 'AUSTRALIA POST PARCEL EXAMPLEVILLE', NULL, 1, 'feed', 'p2', 'unsure', 'order 412', 'freight?', 0, 0, 1)`).run();
  const asks: Params[] = [{ description: 'australia post' }, exact(13185), exact(13185, { direction: 'out' }), { note: 'order 412' }, { note: 'freight' },
    { from: '2026-07-20' }, { direction: 'out' }];
  for (const p of asks) {
    const ids = (await search(w, p)).lines.map((t) => t.id);
    assert.ok(!ids.includes('t2'), `another person's line came back for ${qs(p)}`);
  }
  assert.deepEqual(await found(w, { from: '2026-07-20' }), []);
  const acct = await call(w.t, w.cookie, 'GET', '/api/search?accountId=c2');
  assert.equal(acct.statusCode, 400);
  assert.equal(acct.json().error, 'That account is not in your chart of accounts.');
  const bank = await call(w.t, w.cookie, 'GET', '/api/search?bankAccountId=b2');
  assert.equal(bank.statusCode, 400);
  assert.equal(bank.json().error, 'That bank account was not found.');
  const unknown = await call(w.t, w.cookie, 'GET', '/api/search?accountId=nope&description=post');
  assert.equal(unknown.json().error, 'That account is not in your chart of accounts.');
  const signedOut = await w.t.app.inject({ method: 'GET', url: '/api/search?description=australia' });
  assert.equal(signedOut.statusCode, 401);
});

test('a request with no filter, a filter it cannot read, or the old q is refused with a sentence', async () => {
  const w = await setup();
  const refused = async (query: string, sentence: string | RegExp) => {
    const res = await call(w.t, w.cookie, 'GET', `/api/search${query}`);
    assert.equal(res.statusCode, 400, `${query}: ${res.body}`);
    if (typeof sentence === 'string') assert.equal(res.json().error, sentence, query);
    else assert.match(res.json().error, sentence, query);
  };
  await refused('', 'Set at least one filter to search.');
  await refused('?description=a', 'Type at least 2 characters for the description.');
  await refused(`?description=${encodeURIComponent(Array.from({ length: 21 }, (_, i) => `w${i}`).join(' '))}`, 'Use at most 20 words in the description.');
  await refused(`?description=${'x'.repeat(201)}`, 'Keep the description to 200 characters or fewer.');
  await refused('?note=%20q%20', 'Type at least 2 characters for the note or question.');
  await refused('?minAmount=-13185', 'Amount must be whole cents (0 or more).');
  await refused('?maxAmount=131.85', 'Amount must be whole cents (0 or more).');
  await refused('?minAmount=5000&maxAmount=100', 'The minimum amount cannot be more than the maximum.');
  await refused('?direction=either', 'Direction must be money out or money in.');
  await refused('?from=2026-02-30', 'Enter a real date as YYYY-MM-DD.');
  await refused('?from=2026-07-05&to=2026-07-04', 'The first date has to come before the second.');
  await refused('?q=australia', /^The request is not valid: /);
  await refused('?description=post&q=australia', /^The request is not valid: /);
  await refused('?description=post&description=parcel', /^The request is not valid: /);
  const twenty = await call(w.t, w.cookie, 'GET', `/api/search?${qs({ description: Array.from({ length: 20 }, () => 'e').join(' ') })}`);
  assert.equal(twenty.statusCode, 200, twenty.body);
});
