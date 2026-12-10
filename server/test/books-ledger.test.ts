// The reader for the accountant's ledger (Xero's Account Transactions report). The fixture is an invented ledger in
// the real report's layout, written by fixtures/make-ledger-fixture.py. The tests at the bottom run on the real
// 2025-26 ledger in .dev/real/xero and are skipped by name when it is not there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readXeroChart } from '../src/books/xero-chart.ts';
import { readXeroLedger } from '../src/books/xero-ledger.ts';
import { FormatError, gstOf } from '../src/books/money.ts';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const chart = readXeroChart(readFileSync(here('fixtures/xero-chart-sample.csv'), 'utf8'), 'chart.csv');
const sample = readFileSync(here('fixtures/xero-ledger-sample.xlsx'));

test('a ledger is read as its bank transactions, each with the account and GST it was coded to', async () => {
  const ledger = await readXeroLedger(sample, 'ledger.xlsx', chart);
  assert.equal(ledger.organisation, 'Example Trading Partnership');
  assert.deepEqual([ledger.from, ledger.to], ['2026-07-01', '2026-07-31']);
  assert.deepEqual(ledger.bankAccounts, [
    { name: 'Cash at Bank', opening: 616292, closing: 49284, lines: 9, lastLine: '2026-07-07' },
    { name: 'Paypal', opening: 2000, closing: 2684, lines: 3, lastLine: '2026-07-07' },
  ]);
  assert.deepEqual(ledger.leftOut, { manualJournalLines: 1 });
  assert.equal(ledger.lines.length, 12);

  const bank = ledger.lines.filter((l) => l.bankAccount === 'Cash at Bank');
  assert.deepEqual(bank[0], {
    date: '2026-07-01', bankAccount: 'Cash at Bank', amount: 24600, contact: 'Square', detail: 'Card sales', reference: 'MIS',
    source: 'Receive Money', account: 'Sales', gst: 2236, gstKind: 'gst',
  });
  assert.deepEqual(bank[1], {
    date: '2026-07-01', bankAccount: 'Cash at Bank', amount: -37000, contact: 'Sam Example', detail: 'Used consoles', reference: 'NPP',
    source: 'Spend Money', account: 'Purchases', gst: 3364, gstKind: 'gst',
  });
  // A line with no description of its own, and no GST.
  assert.deepEqual(bank[2], {
    date: '2026-07-02', bankAccount: 'Cash at Bank', amount: -220400, contact: 'Sam Example', detail: '', reference: 'Pay',
    source: 'Spend Money', account: 'Salaries & Wages', gst: 0, gstKind: 'none',
  });
  // A refund coded back to the expense account.
  assert.deepEqual([bank[4]!.amount, bank[4]!.account, bank[4]!.gst], [981, 'Postage', 89]);
  // Two payments that look the same from the bank's side, coded to two accounts: each bank line gets one of them.
  const twins = bank.filter((l) => l.date === '2026-07-04');
  assert.deepEqual(twins.map((l) => l.amount), [-15000, -15000]);
  assert.deepEqual(twins.map((l) => l.account).sort(), ['Purchases', 'Salaries & Wages']);
});

test('a transfer between two bank accounts is one line under each, pointing at the other', async () => {
  const ledger = await readXeroLedger(sample, 'ledger.xlsx', chart);
  const transfers = ledger.lines.filter((l) => l.source === 'Bank Transfer');
  assert.deepEqual(transfers.map((l) => [l.bankAccount, l.amount, l.account, l.gst, l.reference]), [
    ['Cash at Bank', 10000, 'Paypal', 0, '5AB99999CD000001E'],
    ['Paypal', -10000, 'Cash at Bank', 0, '5AB99999CD000001E'],
  ]);
});

test('a ledger whose accounts are not in the chart is refused, naming them', async () => {
  const without = chart.filter((a) => a.name !== 'Postage' && a.name !== 'Bank Charges');
  await assert.rejects(readXeroLedger(sample, 'ledger.xlsx', without), (err: unknown) =>
    err instanceof FormatError && /not in your chart of accounts: Bank Charges, Postage\./.test(err.message));
});

test('a file that is not the report is refused', async () => {
  await assert.rejects(readXeroLedger(Buffer.from('not a spreadsheet'), 'notes.xlsx', chart), (err: unknown) => err instanceof FormatError && /notes\.xlsx could not be read as an Excel file/.test(err.message));
});

// --- the accountant's real ledger --------------------------------------------------------------------------------

const realDir = here('../../.dev/real/xero');
const realLedger = `${realDir}/AccountTransactions_2025-07-01_to_2026-06-30.xlsx`;
const skip = existsSync(realLedger) ? false : 'needs the accountant\'s ledger in .dev/real/xero, which is not on this machine';

test('real ledger: every bank line pairs with the account it was coded to, and the balances hold', { skip }, async () => {
  const realChart = readXeroChart(readFileSync(`${realDir}/ChartOfAccounts.csv`, 'utf8'), 'ChartOfAccounts.csv');
  const ledger = await readXeroLedger(readFileSync(realLedger), 'ledger.xlsx', realChart);
  assert.deepEqual([ledger.from, ledger.to], ['2025-07-01', '2026-06-30']);
  // Three bank accounts (named in the ledger, not here: the names are the owner's).
  assert.deepEqual(ledger.bankAccounts.map((b) => b.lines), [1805, 21, 138]);
  assert.equal(ledger.bankAccounts[0]!.name, 'Cash at Bank');
  const cash = ledger.bankAccounts[0]!;
  assert.deepEqual([cash.opening, cash.closing, cash.lastLine], [616292, 999261, '2026-06-30']);
  assert.equal(ledger.lines.length, 1964);
  assert.deepEqual(ledger.leftOut, { manualJournalLines: 10 });
  assert.equal(ledger.lines.filter((l) => l.source === 'Bank Transfer').length, 62);
  // Every GST amount in the year is exactly one eleventh, or nothing (which is where the rounding rule comes from).
  for (const l of ledger.lines) assert.ok(l.gst === 0 || l.gst === gstOf(l.amount), `${l.date} ${l.contact}`);
  assert.deepEqual([...new Set(ledger.lines.map((l) => l.gstKind))].sort(), ['gst', 'none']);
  // Each bank account's lines take it from its opening balance to its closing balance.
  for (const b of ledger.bankAccounts) {
    const moved = ledger.lines.filter((l) => l.bankAccount === b.name).reduce((sum, l) => sum + l.amount, 0);
    assert.equal(b.opening + moved, b.closing, b.name);
  }
});

test('real ledger: the older single-account layout is refused with what to run instead', { skip }, async () => {
  const older = `${realDir}/CashAtBank_2024-07-01_to_2025-06-30_older-layout.xlsx`;
  const realChart = readXeroChart(readFileSync(`${realDir}/ChartOfAccounts.csv`, 'utf8'), 'ChartOfAccounts.csv');
  await assert.rejects(readXeroLedger(readFileSync(older), 'older.xlsx', realChart), (err: unknown) => err instanceof FormatError && /laid out differently/.test(err.message));
});
