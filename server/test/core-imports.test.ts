// Imports: the chart, CommBank statements (overlaps, gaps, history cover, the balance check), and the ledger as history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, commbankCsv, fixture, upload, world, type World } from './core-helpers.ts';
import type { CsvImportResult, HistoryByAccount, ImportView, LedgerImportResult, LedgerPreview } from '../src/types.ts';

const ledgerFile = { field: 'file', filename: 'ledger.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: fixture('xero-ledger-sample.xlsx') };

async function importLedger(w: World, mapping: object) {
  return upload(w.t, w.cookie, '/api/imports/ledger', [ledgerFile], { mapping: JSON.stringify(mapping) });
}

test('a ledger: the dry run says what it holds, the import brings it in as read-only history', async () => {
  const w = await world();
  const preview = await upload(w.t, w.cookie, '/api/imports/ledger/preview', [ledgerFile]);
  assert.equal(preview.statusCode, 200, preview.body);
  const p = preview.json() as LedgerPreview;
  assert.deepEqual([p.from, p.to, p.leftOut.manualJournalLines], ['2026-07-01', '2026-07-31', 1]);
  // The report runs to 31 July, and each account's last line is on the 7th: that is where its history will end.
  assert.deepEqual(p.bankAccounts.map((b) => [b.name, b.lines, b.lastLine]), [['Cash at Bank', 9, '2026-07-07'], ['Paypal', 3, '2026-07-07']]);
  assert.equal(w.t.db.prepare('SELECT COUNT(*) AS n FROM transactions').get()!['n'], 0, 'the dry run stores nothing');

  const missing = await importLedger(w, { 'Cash at Bank': { to: 'existing', bankAccountId: w.bankId } });
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.json().error, 'Say what to do with Paypal from the ledger: bring it into a bank account, or leave it out.');

  const res = await importLedger(w, { 'Cash at Bank': { to: 'existing', bankAccountId: w.bankId }, Paypal: { to: 'leave' } });
  assert.equal(res.statusCode, 200, res.body);
  const r = res.json() as LedgerImportResult;
  assert.deepEqual(r.leftOutAccounts, ['Paypal']);
  assert.equal(r.imported[0]!.lines, 9);
  assert.equal(r.imported[0]!.historyTo, '2026-07-07');
  const square = w.line('Square - Card sales');
  assert.equal(square['status'], 'history');
  assert.equal(square['reference'], 'MIS');
  assert.equal(square['gst'], 2236);
  assert.equal(square['chart_account_id'], w.account('Sales'));
  assert.equal((await w.state()).bankAccounts[0]!.historyUntil, '2026-07-07', 'history ends at the last ledger line, not at the end of the report');
  // Each chart account says how many history lines are coded to it (what the "most used" list counts), and 0 when none.
  const used = new Map((await w.state()).chart.map((c) => [c.name, c.historyLines]));
  assert.deepEqual([used.get('Sales'), used.get('Purchases'), used.get('Salaries & Wages'), used.get('Postage'), used.get('Interest Received')], [1, 2, 2, 2, 0]);
  // Every account history is coded to has its colour straight away: a bucket of its own, holding none of the owner's
  // lines yet, each with a different hue. An account with no lines at all (Interest Received) has none.
  const coloured = (await w.state()).buckets;
  assert.deepEqual(coloured.map((b) => b.name).sort(), ['Drawings - Alex Example', 'Paypal', 'Postage', 'Purchases', 'Salaries & Wages', 'Sales']);
  assert.deepEqual(coloured.map((b) => b.lines), [0, 0, 0, 0, 0, 0]);
  assert.equal(new Set(coloured.map((b) => b.hue)).size, 6);

  const refused = await w.actFails(400, { type: 'sort', transactionId: square['id'] as string, chartAccountId: w.account('Purchases'), gst: null });
  assert.match(refused, /ledger history, as it was coded in Xero/);
  const attach = await upload(w.t, w.cookie, `/api/transactions/${square['id']}/attachments`, [{ field: 'f', filename: 'a.txt', type: 'text/plain', body: 'x' }]);
  assert.equal(attach.statusCode, 400);

  const history = (await call(w.t, w.cookie, 'GET', '/api/history?from=2026-07-01&to=2026-07-31')).json() as HistoryByAccount;
  const sales = history.accounts.find((a) => a.chartAccountId === w.account('Sales'))!;
  assert.equal(sales.lines.length, 1);
  assert.deepEqual(sales.totals, { lines: 1, amount: 24600, gst: 2236 });

  const twice = await importLedger(w, { 'Cash at Bank': { to: 'existing', bankAccountId: w.bankId }, Paypal: { to: 'new', name: 'PayPal' } });
  assert.equal(twice.statusCode, 409);
  assert.match(twice.json().error, /^Everyday already holds 9 lines between 01\/07\/2026 and 07\/07\/2026, the days this ledger covers for it/);
  assert.equal((await w.state()).bankAccounts.length, 1, 'the refused import made no new bank account');
});

test('a statement after the ledger: lines up to its last line are left out, later ones are kept, and the balance is checked', async () => {
  const w = await world();
  await importLedger(w, { 'Cash at Bank': { to: 'existing', bankAccountId: w.bankId }, Paypal: { to: 'leave' } });
  // The ledger's last line is on 7 July, leaving 492.84, though its report runs to the 31st. A bank line later in July
  // is not in the ledger, so it has to reach the owner.
  const csv = commbankCsv(50_000, [
    ['2026-07-06', -716, 'Covered by the ledger'],
    ['2026-07-30', 24600, 'Direct Credit 485450 SQUARE AU PTY LT'],
    ['2026-08-02', -4400, 'OFFICEWORKS 0123 EXAMPLEVILLE'],
  ]);
  const res = await w.importCsv(csv, 'august.csv');
  assert.equal(res.statusCode, 200, res.body);
  const r = res.json() as CsvImportResult;
  assert.deepEqual({ added: r.added, covered: r.coveredByHistory, held: r.alreadyHeld, from: r.fileFrom, to: r.fileTo },
    { added: 2, covered: 1, held: 0, from: '2026-07-06', to: '2026-08-02' });
  assert.deepEqual(r.balanceCheck, { ledgerTo: '2026-07-07', ledgerClosing: 49284, fileFrom: '2026-07-30', fileOpening: 49284, agrees: true });

  const again = (await w.importCsv(csv)).json() as CsvImportResult;
  assert.deepEqual([again.added, again.alreadyHeld], [0, 2], 'the same file twice adds nothing');

  const gap = await w.importCsv(commbankCsv(70_000, [['2026-09-10', -100, 'Much later']]), 'september.csv');
  assert.equal(gap.statusCode, 409);
  assert.match(gap.json().error, /the transactions in between are missing/);
  assert.equal(gap.json().kind, 'gap', 'the app says which refusal it is from this, not from the sentence');
  assert.equal(w.t.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE source = 'csv'").get()!['n'], 2);

  const log = (await call(w.t, w.cookie, 'GET', '/api/imports')).json() as ImportView[];
  assert.deepEqual(log.map((l) => l.kind), ['csv', 'csv', 'ledger', 'chart']);
  const bad = await w.importCsv('not,a,statement\n', 'notes.csv');
  assert.equal(bad.statusCode, 422);
  assert.match(bad.json().error, /notes\.csv/);
  assert.equal(bad.json().kind, undefined, 'a file that is not a statement is not a gap or a conflict');
});

test('a ledger import can be removed, and a CSV statement goes where the history was', async () => {
  const w = await world();
  const r = (await importLedger(w, { 'Cash at Bank': { to: 'existing', bankAccountId: w.bankId }, Paypal: { to: 'new', name: 'PayPal' } })).json() as LedgerImportResult;
  assert.equal((await w.state()).bankAccounts.length, 2);
  const cash = r.imported.find((i) => i.ledgerAccount === 'Cash at Bank')!;
  assert.equal((await call(w.t, w.cookie, 'DELETE', `/api/imports/${cash.importId}`)).statusCode, 200);
  assert.equal((await w.state()).bankAccounts.find((b) => b.id === w.bankId)!.historyUntil, null);
  assert.equal(w.t.db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE bank_account_id = ?').get(w.bankId)!['n'], 0);
  const res = (await w.importCsv(commbankCsv(10_000, [['2026-07-15', 500, 'Now from the bank']]))).json() as CsvImportResult;
  assert.deepEqual([res.added, res.balanceCheck], [1, null]);
  assert.equal((await call(w.t, w.cookie, 'DELETE', `/api/imports/${cash.importId}`)).statusCode, 404, 'it is out already');
});

test('a chart import refuses to drop an account a bucket or a rule uses, and changes nothing', async () => {
  const w = await world();
  assert.equal((await w.importCsv(commbankCsv(0, [['2026-08-01', -1100, 'AUSPOST EXAMPLEVILLE']]))).statusCode, 200);
  await w.act('Filed', { type: 'sort', transactionId: w.lineId('AUSPOST EXAMPLEVILLE'), chartAccountId: w.account('Postage'), gst: null });
  await w.act('Rule', { type: 'addRule', id: 'rule-mags-0001', terms: ['newsagent'], direction: 'out', bankAccountId: null, chartAccountId: w.account('Magazines, Journals & Periodicals'), gstKind: 'gst' });
  const without = (code: string) => fixture('xero-chart-sample.csv').toString('utf8').split('\n').filter((l) => !l.startsWith(`${code},`)).join('\n');
  const res = await upload(w.t, w.cookie, '/api/imports/chart', [{ field: 'file', filename: 'chart-2.csv', type: 'text/csv', body: without('411') }]);
  assert.equal(res.statusCode, 409, res.body);
  assert.equal(res.json().error, 'chart-2.csv has no account called Postage, which you have sorted lines under, so the chart was not changed.');
  const ruled = await upload(w.t, w.cookie, '/api/imports/chart', [{ field: 'file', filename: 'chart-3.csv', type: 'text/csv', body: without('396') }]);
  assert.equal(ruled.statusCode, 409, ruled.body);
  assert.equal(ruled.json().error, 'chart-3.csv has no account called Magazines, Journals & Periodicals, which your rule for "newsagent" files under, so the chart was not changed. Change or delete that rule first.');
  const same = await upload(w.t, w.cookie, '/api/imports/chart', [{ field: 'file', filename: 'chart.csv', type: 'text/csv', body: fixture('xero-chart-sample.csv') }]);
  assert.deepEqual([same.json().added, same.json().updated, same.json().removed], [0, 12, 0]);
});

test('an account on a feed takes no CSV statement', async () => {
  const w = await world();
  w.t.db.prepare("UPDATE bank_accounts SET feed_base_url = 'https://feed.test', feed_token_enc = 'x', feed_account_id = 'a', feed_connected_at = 1 WHERE id = ?").run(w.bankId);
  const res = await w.importCsv(commbankCsv(0, [['2026-08-01', 100, 'x']]));
  assert.equal(res.statusCode, 409);
  assert.match(res.json().error, /gets its lines from a bank feed/);
});
