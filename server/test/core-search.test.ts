// Search across transactions: which words count as an amount, what each word is matched against, newest first with a
// cap, the owner's lines only, and the requests refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, commbankCsv, fixture, upload, world, type Line, type World } from './core-helpers.ts';
import { SEARCH_LIMIT, searchWord, wordAmountOrNull } from '../src/state/search.ts';
import type { TransactionSearch } from '../src/types.ts';

test('a word is an amount only in the exact amount shape', () => {
  const amounts: [string, number, 'in' | 'out' | 'either'][] = [
    ['-131.85', 13185, 'out'], ['-$131.85', 13185, 'out'], ['-50', 5000, 'out'], ['-$50', 5000, 'out'], ['-1,234.56', 123456, 'out'],
    ['+131.85', 13185, 'in'], ['+$131.85', 13185, 'in'], ['+50', 5000, 'in'],
    ['131.85', 13185, 'either'], ['$131.85', 13185, 'either'], ['50', 5000, 'either'], ['$50', 5000, 'either'], ['1,234.56', 123456, 'either'],
    ['0', 0, 'either'], ['0.00', 0, 'either'], ['$0.00', 0, 'either'],
    ['131', 13100, 'either'], ['1,234,567', 123456700, 'either'], ['99999999999', 9999999999900, 'either'],
  ];
  for (const [word, cents, direction] of amounts) assert.deepEqual(wordAmountOrNull(word), { cents, direction }, word);
  const notAmounts = ['131.8', '131.', '$-131.85', '131.855', '1,23', '1234,567', '12,34.00', '.85', '$', '-', '+', '--5', '131.85.', 'abc', '13l', '999999999999'];
  for (const word of notAmounts) assert.equal(wordAmountOrNull(word), null, word);
});

test('a word is looked for as plain text, with %, _ and \\ taken literally', () => {
  assert.deepEqual(searchWord('courier'), { like: '%courier%', amount: null });
  assert.deepEqual(searchWord('50%'), { like: '%50\\%%', amount: null });
  assert.deepEqual(searchWord('a_b\\c'), { like: '%a\\_b\\\\c%', amount: null });
  assert.deepEqual(searchWord('131.85'), { like: '%131.85%', amount: { cents: 13185, direction: 'either' } });
});

// Invented lines after the sample ledger's history (which runs to 7 July 2026 in Everyday, closing at 492.84).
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

async function search(w: World, q: string): Promise<TransactionSearch> {
  const res = await call(w.t, w.cookie, 'GET', `/api/search?q=${encodeURIComponent(q)}`);
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as TransactionSearch;
}
const found = async (w: World, q: string) => (await search(w, q)).lines.map((t) => t.description);

test('every word has to match the bank text, note, question, or account code or name, in any order and any case', async () => {
  const w = await setup();
  assert.deepEqual(await found(w, 'examplevil'), ['TOLL PRIORITY EXAMPLEVILLE', 'STARTRAK EXPRESS EXAMPLEVILLE', 'AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  assert.deepEqual(await found(w, 'australia parcel'), ['AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  assert.deepEqual(await found(w, 'PARCEL Australia'), ['AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  // "post" is in the bank's text of one line and in the name of the account two more are coded to (Postage).
  assert.deepEqual(await found(w, 'post parcel'), ['STARTRAK EXPRESS EXAMPLEVILLE', 'AUSTRALIA POST PARCEL EXAMPLEVILLE', 'Couriers - Parcels']);
  assert.deepEqual(await found(w, 'order 412'), ['STARTRAK EXPRESS EXAMPLEVILLE'], 'the note');
  assert.deepEqual(await found(w, 'freight'), ['TOLL PRIORITY EXAMPLEVILLE'], 'the Not sure question');
  // The code and name of the account a line is coded to: the owner's filing (by its bucket) and the ledger's history.
  assert.deepEqual(await found(w, '411'), ['STARTRAK EXPRESS EXAMPLEVILLE', 'Couriers - Refund', 'Couriers - Parcels']);
  assert.deepEqual(await found(w, 'postage'), ['STARTRAK EXPRESS EXAMPLEVILLE', 'Couriers - Refund', 'Couriers - Parcels']);
  assert.deepEqual(await found(w, 'postage refund'), ['Couriers - Refund']);
  assert.deepEqual(await found(w, 'parcel nowhere'), [], 'a word that matches nothing leaves nothing');
});

test('lines in every state come back as the app shows them elsewhere', async () => {
  const w = await setup();
  const r = await search(w, 'examplevil');
  assert.deepEqual(r.lines.map((t) => [t.status, t.note, t.question]), [
    ['unsure', '', 'Is this stock freight or shop fittings?'],
    ['bucket', 'Express parcel for order 412', null],
    ['new', '', null],
  ]);
  const filed = r.lines[1]!;
  assert.equal(filed.chartAccountId, w.account('Postage'));
  assert.ok(filed.bucketId !== null);
  const history = (await search(w, 'couriers parcels')).lines[0]!;
  assert.deepEqual([history.status, history.chartAccountId, history.bucketId], ['history', w.account('Postage'), null]);
});

test('an amount matches exactly: unsigned either way, - money out only, + money in only, never in part', async () => {
  const w = await setup();
  // The refund's own text holds "131.85", so it is found by text whatever the sign; the parcel only by its amount.
  assert.deepEqual(await found(w, '131.85'), ['Direct Credit 555 REFUND 131.85 BAYSIDE', 'AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  assert.deepEqual(await found(w, '$131.85'), ['Direct Credit 555 REFUND 131.85 BAYSIDE', 'AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  assert.deepEqual(await found(w, '-131.85'), ['AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  assert.deepEqual(await found(w, '-$131.85'), ['AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  assert.deepEqual(await found(w, '+84.20'), [], 'StarTrak is money out');
  assert.deepEqual(await found(w, '-84.20'), ['STARTRAK EXPRESS EXAMPLEVILLE']);
  assert.deepEqual(await found(w, '+$9.81'), ['Couriers - Refund'], 'history lines are matched by amount too');
  assert.deepEqual(await found(w, '-9.81'), []);
  assert.deepEqual(await found(w, '131'), ['Direct Credit 555 REFUND 131.85 BAYSIDE'], '131 is $131.00, so the parcel is not found; the refund is, by its text');
  assert.deepEqual(await found(w, '31.85'), ['Direct Credit 555 REFUND 131.85 BAYSIDE'], 'only the text holds 31.85; no amount is $31.85');
  assert.deepEqual(await found(w, '131.8'), ['Direct Credit 555 REFUND 131.85 BAYSIDE'], 'not an amount: text only');
  assert.deepEqual(await found(w, '$-131.85'), [], 'not an amount, and no text holds it');
  assert.deepEqual(await found(w, '$50'), ['SALE 50% OFF SIGNS']);
  assert.deepEqual(await found(w, '50'), ['SALE 50% OFF SIGNS', 'Alex Example'], 'and as text, in the code 50103 of the drawings account');
  assert.deepEqual(await found(w, '0.00'), ['ZERO DOLLAR CHECK']);
  assert.deepEqual(await found(w, '-0'), ['ZERO DOLLAR CHECK']);
  assert.deepEqual(await found(w, 'post 131.85'), ['AUSTRALIA POST PARCEL EXAMPLEVILLE'], 'an amount and a word together');
});

test('% and _ are matched literally', async () => {
  const w = await setup();
  assert.deepEqual(await found(w, '50%'), ['SALE 50% OFF SIGNS']);
  assert.deepEqual(await found(w, 'a_c'), [], '_ is not any one character');
  assert.deepEqual(await found(w, '%%'), []);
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
  const r = await search(w, 'market stall');
  assert.equal(r.limit, SEARCH_LIMIT);
  assert.equal(r.hasMore, true);
  assert.equal(r.lines.length, 100);
  assert.deepEqual(r.lines.slice(0, 6).map((t) => t.description), ['MARKET STALL 104', 'MARKET STALL 103', 'MARKET STALL 102', 'MARKET STALL 101', 'MARKET STALL 100', 'MARKET STALL 99']);
  assert.equal(r.lines.at(-1)!.description, 'MARKET STALL 5');
  const exact = await search(w, 'stall 10');
  assert.equal(exact.hasMore, false);
  assert.deepEqual(exact.lines.map((t) => t.description), ['MARKET STALL 104', 'MARKET STALL 103', 'MARKET STALL 102', 'MARKET STALL 101', 'MARKET STALL 100', 'MARKET STALL 10']);
});

test('only the signed-in owner\'s lines are ever found', async () => {
  const w = await setup();
  const db = w.t.db;
  db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u2', 'other@example.test', 'Other Person', 'scrypt$1$1$1$x$y', 1)").run();
  db.prepare("INSERT INTO bank_accounts (id, user_id, name, position, created_at) VALUES ('b2', 'u2', 'Other Bank', 0, 1)").run();
  db.prepare(`INSERT INTO chart_accounts (id, user_id, code, name, type, tax_code, description, position, created_at)
    VALUES ('c2', 'u2', '411', 'Postage', 'Expense', 'GST on Expenses', '', 0, 1)`).run();
  db.prepare(`INSERT INTO transactions (id, user_id, bank_account_id, date, amount, description, balance, seq, source, provider_id, status, note, question, rule_seen, rules_exempt, created_at)
    VALUES ('t2', 'u2', 'b2', '2026-07-20', -13185, 'AUSTRALIA POST PARCEL EXAMPLEVILLE', NULL, 1, 'feed', 'p2', 'unsure', 'order 412', 'freight?', 0, 0, 1)`).run();
  for (const q of ['australia post', '-131.85', 'order 412', 'freight', '411', 'postage']) {
    const ids = (await search(w, q)).lines.map((t) => t.id);
    assert.ok(!ids.includes('t2'), `another person's line came back for "${q}"`);
  }
  assert.deepEqual(await found(w, 'australia post'), ['AUSTRALIA POST PARCEL EXAMPLEVILLE']);
  const signedOut = await w.t.app.inject({ method: 'GET', url: '/api/search?q=australia' });
  assert.equal(signedOut.statusCode, 401);
});

test('too short, too many words and too long are refused with a sentence', async () => {
  const w = await setup();
  for (const q of ['', 'a', '  a  ']) {
    const res = await call(w.t, w.cookie, 'GET', `/api/search?q=${encodeURIComponent(q)}`);
    assert.equal(res.statusCode, 400, q);
    assert.equal(res.json().error, 'Type at least 2 characters to search.');
  }
  const words = Array.from({ length: 21 }, (_, i) => `w${i}`).join(' ');
  const many = await call(w.t, w.cookie, 'GET', `/api/search?q=${encodeURIComponent(words)}`);
  assert.equal(many.statusCode, 400);
  assert.equal(many.json().error, 'Search with at most 20 words at a time.');
  const twenty = await call(w.t, w.cookie, 'GET', `/api/search?q=${encodeURIComponent(Array.from({ length: 20 }, () => 'e').join(' '))}`);
  assert.equal(twenty.statusCode, 200, twenty.body);
  const long = await call(w.t, w.cookie, 'GET', `/api/search?q=${'x'.repeat(501)}`);
  assert.equal(long.statusCode, 400);
  const missing = await call(w.t, w.cookie, 'GET', '/api/search');
  assert.equal(missing.statusCode, 400);
});
