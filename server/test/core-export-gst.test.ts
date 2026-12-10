// The export for the accountant and GST per quarter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, commbankCsv, fixture, upload, world } from './core-helpers.ts';
import type { ExportResult, GstYear } from '../src/types.ts';

async function setup() {
  const w = await world();
  const ledger = { field: 'file', filename: 'ledger.xlsx', type: 'application/octet-stream', body: fixture('xero-ledger-sample.xlsx') };
  const l = await upload(w.t, w.cookie, '/api/imports/ledger', [ledger], { mapping: JSON.stringify({ 'Cash at Bank': { to: 'existing', bankAccountId: w.bankId }, Paypal: { to: 'leave' } }) });
  assert.equal(l.statusCode, 200, l.body);
  const res = await w.importCsv(commbankCsv(49284, [
    ['2026-08-01', 110000, 'Direct Credit 123456 EBAY COMMERCE AU'],
    ['2026-08-02', -4400, 'OFFICEWORKS 0123 EXAMPLEVILLE'],
    ['2026-08-03', -255000, 'Transfer To Jo Sample NetBank Wages'],
    ['2026-10-02', -33000, 'CUSTOMS BROKER PTY LTD'],
  ]));
  assert.equal(res.statusCode, 200, res.body);
  return { w, sales: w.account('Sales'), stock: w.account('Purchases') };
}

test('the export waits until every line in the range is sorted, then writes both files', async () => {
  const { w, sales, stock } = await setup();
  const ask = () => call(w.t, w.cookie, 'POST', '/api/exports', { bankAccountId: w.bankId, from: '2026-07-01', to: '2026-08-31' });
  const early = await ask();
  assert.equal(early.statusCode, 409);
  assert.equal(early.json().error, '3 lines from 01/07/2026 to 31/08/2026 are still to sort, the oldest on 01/08/2026. Sort them, or put them in Not sure, and export again.');
  await w.act('Sort', { type: 'sort', transactionId: w.lineId('Direct Credit 123456 EBAY COMMERCE AU'), chartAccountId: sales, gst: null },
    { type: 'sort', transactionId: w.lineId('OFFICEWORKS 0123 EXAMPLEVILLE'), chartAccountId: stock, gst: null },
    { type: 'notSure', transactionId: w.lineId('Transfer To Jo Sample NetBank Wages'), question: 'wages or drawings?' },
    { type: 'setNote', transactionId: w.lineId('OFFICEWORKS 0123 EXAMPLEVILLE'), note: 'toner' });
  const res = await ask();
  assert.equal(res.statusCode, 200, res.body);
  const e = res.json() as ExportResult;
  assert.deepEqual([e.transactions, e.historyLeftOut, e.codedRows, e.uncodedRows], [3, 9, 2, 1]);
  assert.equal(e.codedFilename, 'everyday-2026-07-01-to-2026-08-31-precoded.csv');
  assert.match(e.codedCsv, /01\/08\/2026,1100\.00,.*230,GST on Income/);
  assert.match(e.codedCsv, /toner/);
  assert.match(e.uncodedCsv, /Not sure: wages or drawings\?/);
  assert.equal(w.t.db.prepare('SELECT COUNT(*) AS n FROM exports').get()!['n'], 1);
});

test('GST per quarter counts sorted and history lines, and says what is left out', async () => {
  const { w, sales, stock } = await setup();
  await w.act('Sort', { type: 'sort', transactionId: w.lineId('Direct Credit 123456 EBAY COMMERCE AU'), chartAccountId: sales, gst: null },
    { type: 'sort', transactionId: w.lineId('OFFICEWORKS 0123 EXAMPLEVILLE'), chartAccountId: stock, gst: null },
    { type: 'sort', transactionId: w.lineId('CUSTOMS BROKER PTY LTD'), chartAccountId: stock, gst: { kind: 'custom', cents: 30000 } });
  const y = (await call(w.t, w.cookie, 'GET', '/api/gst?year=2027')).json() as GstYear;
  const [q1, q2] = y.quarters;
  assert.deepEqual([q1!.from, q1!.to, q2!.from], ['2026-07-01', '2026-09-30', '2026-10-01']);
  const history = w.t.db.prepare(`SELECT c.type, t.amount, t.gst FROM transactions t JOIN chart_accounts c ON c.id = t.chart_account_id
    WHERE t.status = 'history' AND t.gst > 0`).all() as { type: string; amount: number; gst: number }[];
  const income = new Set(['Revenue', 'Sales', 'Other Income']);
  const hc = history.filter((h) => income.has(h.type)).reduce((s, h) => s + (h.amount > 0 ? h.gst : -h.gst), 0);
  const hp = history.filter((h) => !income.has(h.type)).reduce((s, h) => s + (h.amount < 0 ? h.gst : -h.gst), 0);
  assert.equal(q1!.collected, hc + 10000);
  assert.equal(q1!.paid, hp + 400);
  assert.equal(q1!.net, q1!.collected - q1!.paid);
  assert.deepEqual([q1!.leftOutNew, q1!.leftOutNotSure], [1, 0], 'the wages line is still to sort');
  assert.deepEqual([q2!.paid, q2!.leftOutNew], [30000, 0]);
  const inQ1 = w.t.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE status = 'history' AND date BETWEEN '2026-07-01' AND '2026-09-30'").get()!['n'] as number;
  assert.equal(q1!.counted, inQ1 + 2, 'the history lines and the two lines sorted in the quarter');
  assert.equal(q2!.counted, 1, 'the customs line');
  // The ledger's PayPal account was left out when its history (1 to 7 July) was brought in: the quarter it covers says so.
  assert.deepEqual(q1!.ledgerAccountsLeftOut, ['Paypal']);
  assert.deepEqual(q2!.ledgerAccountsLeftOut, [], 'a quarter no ledger history reaches leaves nothing of the ledger out');
  const later = (await call(w.t, w.cookie, 'GET', '/api/gst?year=2030')).json() as GstYear;
  assert.deepEqual(later.quarters.map((q) => q.counted + q.leftOutNew + q.leftOutNotSure), [0, 0, 0, 0], 'a year with no lines says so');
});
