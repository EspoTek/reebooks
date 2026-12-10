// Sorting one line at a time: the queue, filing under a chart account (and the account's bucket), GST, Not sure,
// notes, undo and redo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, commbankCsv, pick, world } from './core-helpers.ts';

const LINES = [
  ['2026-08-03', -4400, 'OFFICEWORKS 0123 EXAMPLEVILLE'],
  ['2026-08-04', 110000, 'Direct Credit 123456 EBAY COMMERCE AU'],
  ['2026-08-05', -255000, 'Transfer To Jo Sample NetBank Wages'],
  ['2026-08-06', -33000, 'CUSTOMS BROKER PTY LTD'],
] as const;

async function setup() {
  const w = await world();
  const res = await w.importCsv(commbankCsv(100_000, LINES.map((l) => [...l])));
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().added, 4);
  // Purchases is "GST on Expenses" in the sample chart, Salaries & Wages "BAS Excluded".
  return { w, purchases: w.account('Purchases'), wages: w.account('Salaries & Wages') };
}

test('the queue gives the oldest line first, kicked lines last', async () => {
  const { w } = await setup();
  const next = async () => (await call(w.t, w.cookie, 'GET', `/api/bank-accounts/${w.bankId}/next`)).json();
  const first = await next();
  assert.equal(first.left, 4);
  assert.equal(first.transaction.description, 'OFFICEWORKS 0123 EXAMPLEVILLE');
  assert.equal(first.transaction.amount, -4400);
  assert.equal(first.transaction.balance, 95600);
  await w.act('Later', { type: 'kick', transactionId: first.transaction.id });
  assert.equal((await next()).transaction.description, 'Direct Credit 123456 EBAY COMMERCE AU');
  const s = await w.state();
  assert.equal(s.bankAccounts[0]!.toSort, 4);
  assert.equal(s.bankAccounts[0]!.lines, 4, 'every line the account holds');
});

test('the default GST of an account comes from the chart\'s tax rate', async () => {
  const { w } = await setup();
  const s = await w.state();
  const gst = Object.fromEntries(s.chart.map((c) => [c.name, c.defaultGst]));
  assert.deepEqual(gst, {
    'Paypal': 'none', 'Cash at Bank': 'none', 'Interest Received': 'none', 'Sales': 'gst', 'Purchases': 'gst', 'Bank Charges': 'none',
    'Magazines, Journals & Periodicals': 'gst', 'Postage': 'gst', 'Salaries & Wages': 'none', 'Drawings - Alex Example': 'none',
    'Trade Creditors': 'none', 'Provision for GST': 'none',
  });
});

test('filing under an account gives the chart\'s GST, or the owner\'s, and undo and redo take it back and forth', async () => {
  const { w, purchases, wages } = await setup();
  const officeworks = w.lineId('OFFICEWORKS 0123 EXAMPLEVILLE');
  const events = await w.act('Filed Officeworks in 270 Purchases', { type: 'sort', transactionId: officeworks, chartAccountId: purchases, gst: null });
  const stock = (await w.state()).buckets[0]!.id;
  assert.deepEqual(pick(w.line('OFFICEWORKS 0123 EXAMPLEVILLE'), 'status', 'bucket_id', 'gst_kind', 'gst'), { status: 'bucket', bucket_id: stock, gst_kind: 'gst', gst: 400 });
  assert.deepEqual(events.at(-1), { type: 'undo', label: 'Filed Officeworks in 270 Purchases', redoLabel: null });
  assert.ok(events.some((e) => e.type === 'transactions' && e.ids.includes(officeworks)));
  const view = (await call(w.t, w.cookie, 'GET', `/api/transactions/${officeworks}`)).json();
  assert.deepEqual([view.bucketId, view.chartAccountId], [stock, purchases], 'a sorted line names the account it is coded to');

  const pay = w.lineId('Transfer To Jo Sample NetBank Wages');
  await w.act('Wages', { type: 'sort', transactionId: pay, chartAccountId: wages, gst: null });
  assert.deepEqual(pick(w.line('Transfer To Jo Sample NetBank Wages'), 'gst_kind', 'gst'), { gst_kind: 'none', gst: 0 });

  const broker = w.lineId('CUSTOMS BROKER PTY LTD');
  await w.act('Broker', { type: 'sort', transactionId: broker, chartAccountId: purchases, gst: { kind: 'custom', cents: 30000 } });
  assert.deepEqual(pick(w.line('CUSTOMS BROKER PTY LTD'), 'bucket_id', 'gst_kind', 'gst'), { bucket_id: stock, gst_kind: 'custom', gst: 30000 });
  const tooMuch = await w.actFails(422, { type: 'setGst', transactionId: broker, gst: { kind: 'custom', cents: 40000 } });
  assert.match(tooMuch, /no more than the transaction's 330\.00/);
  await w.act('No GST', { type: 'setGst', transactionId: broker, gst: { kind: 'none' } });
  assert.equal(w.line('CUSTOMS BROKER PTY LTD')['gst'], 0);

  assert.equal((await w.undo()).undone, 'No GST');
  assert.equal(w.line('CUSTOMS BROKER PTY LTD')['gst'], 30000);
  await w.undo();
  await w.undo();
  assert.equal(w.line('Transfer To Jo Sample NetBank Wages')['status'], 'new');
  assert.equal((await w.redo()).redone, 'Wages');
  assert.equal(w.line('Transfer To Jo Sample NetBank Wages')['status'], 'bucket');
  const s = await w.state();
  assert.equal(s.undoLabel, 'Wages');
  assert.equal(s.redoLabel, 'Broker');
  assert.equal(s.buckets.find((b) => b.id === stock)!.lines, 1);
  const missing = await w.actFails(404, { type: 'sort', transactionId: 'nope', chartAccountId: purchases, gst: null });
  assert.equal(missing, 'There is no transaction with id nope.');
  const noAccount = await w.actFails(404, { type: 'sort', transactionId: pay, chartAccountId: 'nope', gst: null });
  assert.equal(noAccount, 'There is no chart account with id nope.');
});

test('the first filing under an account makes its bucket in the same step, and undo takes the bucket away again', async () => {
  const { w, purchases, wages } = await setup();
  const officeworks = w.lineId('OFFICEWORKS 0123 EXAMPLEVILLE');
  assert.deepEqual((await w.state()).buckets, [], 'no buckets before anything is filed');

  await w.act('First', { type: 'sort', transactionId: officeworks, chartAccountId: purchases, gst: null });
  const [made] = (await w.state()).buckets;
  assert.deepEqual(pick(made! as unknown as Record<string, unknown>, 'chartAccountId', 'code', 'name', 'position', 'defaultGst', 'lines'),
    { chartAccountId: purchases, code: '270', name: 'Purchases', position: 0, defaultGst: 'gst', lines: 1 });

  await w.undo();
  assert.deepEqual((await w.state()).buckets, [], 'undo took the line out and the bucket away');
  assert.equal(w.line('OFFICEWORKS 0123 EXAMPLEVILLE')['status'], 'new');
  await w.redo();
  const [back] = (await w.state()).buckets;
  assert.deepEqual([back!.id, back!.hue, back!.lines], [made!.id, made!.hue, 1], 'redo brings the same bucket back, in the same colour');

  // Another account gets a bucket of its own, after the first and in another colour.
  await w.act('Second', { type: 'sort', transactionId: w.lineId('Transfer To Jo Sample NetBank Wages'), chartAccountId: wages, gst: null });
  const two = (await w.state()).buckets;
  assert.deepEqual(two.map((b) => [b.code, b.position]), [['270', 0], ['433', 1]]);
  assert.notEqual(two[0]!.hue, two[1]!.hue);
  await w.act('Moved 433 Salaries & Wages', { type: 'moveBucket', bucketId: two[1]!.id, position: 0 });
  assert.deepEqual((await w.state()).buckets.map((b) => b.code), ['433', '270']);
});

test('an account has one bucket, which stays (empty, in its colour) when its last line leaves', async () => {
  const { w, purchases } = await setup();
  const a = w.lineId('OFFICEWORKS 0123 EXAMPLEVILLE');
  const b = w.lineId('Direct Credit 123456 EBAY COMMERCE AU');
  await w.act('One', { type: 'sort', transactionId: a, chartAccountId: purchases, gst: null });
  await w.act('Two', { type: 'sort', transactionId: b, chartAccountId: purchases, gst: null });
  const buckets = (await w.state()).buckets;
  assert.equal(buckets.length, 1, 'the second filing used the same bucket');
  const stock = buckets[0]!;
  assert.equal(stock.lines, 2);
  assert.throws(() => w.t.db.prepare('INSERT INTO buckets (id, user_id, chart_account_id, hue, position, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('second-bucket', w.userId, purchases, 10, 1, 1), /UNIQUE constraint failed: buckets.user_id, buckets.chart_account_id/);

  const lines = (await call(w.t, w.cookie, 'GET', `/api/buckets/${stock.id}/lines?from=2026-08-01&to=2026-08-31`)).json();
  assert.deepEqual(lines.totals, { lines: 2, amount: 105600, gst: 10000 - 400 });
  const bad = await call(w.t, w.cookie, 'GET', `/api/buckets/${stock.id}/lines?from=2026-08-31&to=2026-08-01`);
  assert.equal(bad.statusCode, 400);

  await w.act('Out', { type: 'unsort', transactionId: a }, { type: 'unsort', transactionId: b });
  const after = (await w.state()).buckets;
  assert.deepEqual(after.map((x) => [x.id, x.hue, x.lines]), [[stock.id, stock.hue, 0]], 'the empty bucket keeps its colour');
  await w.act('Again', { type: 'sort', transactionId: a, chartAccountId: purchases, gst: null });
  assert.equal(w.line('OFFICEWORKS 0123 EXAMPLEVILLE')['bucket_id'], stock.id);
});

test('Not sure, a note, and back to the queue', async () => {
  const { w, purchases } = await setup();
  const id = w.lineId('Direct Credit 123456 EBAY COMMERCE AU');
  await w.act('Not sure', { type: 'notSure', transactionId: id, question: '  Is this the July payout?  ' }, { type: 'setNote', transactionId: id, note: 'ask about it' });
  assert.deepEqual(pick(w.line('Direct Credit 123456 EBAY COMMERCE AU'), 'status', 'question', 'note', 'gst'), { status: 'unsure', question: 'Is this the July payout?', note: 'ask about it', gst: null });
  assert.equal((await w.state()).counts.notSure, 1);
  const pile = (await call(w.t, w.cookie, 'GET', '/api/not-sure')).json();
  assert.equal(pile.lines.length, 1);
  assert.equal(pile.lines[0].chartAccountId, null, 'a Not sure line is coded to no account');
  await w.act('Sales after all', { type: 'sort', transactionId: id, chartAccountId: purchases, gst: null });
  assert.equal(w.line('Direct Credit 123456 EBAY COMMERCE AU')['question'], null);
  await w.act('Back', { type: 'unsort', transactionId: id });
  assert.deepEqual(pick(w.line('Direct Credit 123456 EBAY COMMERCE AU'), 'status', 'bucket_id', 'gst', 'rules_exempt', 'note'), { status: 'new', bucket_id: null, gst: null, rules_exempt: 0, note: 'ask about it' });
  const detail = (await call(w.t, w.cookie, 'GET', `/api/transactions/${id}`)).json();
  assert.deepEqual(detail.how, { by: 'nobody' });
});

test('the actions that made, named, edited and deleted buckets by hand are refused as unknown', async () => {
  const { w, purchases } = await setup();
  await w.act('One', { type: 'sort', transactionId: w.lineId('OFFICEWORKS 0123 EXAMPLEVILLE'), chartAccountId: purchases, gst: null });
  const bucketId = (await w.state()).buckets[0]!.id;
  const gone = [
    { type: 'addBucket', id: 'bucket-0000-0001', name: 'Stock', chartAccountId: purchases, defaultGst: 'gst' },
    { type: 'renameBucket', bucketId, name: 'Stock' },
    { type: 'setBucketAccount', bucketId, chartAccountId: purchases },
    { type: 'setBucketGst', bucketId, defaultGst: 'none' },
    { type: 'deleteBucket', bucketId },
    { type: 'sort', transactionId: w.lineId('CUSTOMS BROKER PTY LTD'), bucketId, gst: null },
  ];
  for (const action of gone) {
    const res = await call(w.t, w.cookie, 'POST', '/api/actions', { label: 'old', place: {}, actions: [action] });
    assert.equal(res.statusCode, 400, `${action.type}: ${res.body}`);
  }
  assert.equal((await w.state()).buckets.length, 1);
  assert.equal((await w.state()).undoLabel, 'One');
});
