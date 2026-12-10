// The export for the accountant's Xero, and the chart reader it leans on. The chart fixture is a cut of Xero's
// standard Australian chart with an invented partner name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { readXeroChart } from '../src/books/xero-chart.ts';
import { defaultGstKind, gstEffect, xeroExport } from '../src/books/xero-statement.ts';
import { FormatError, gstOf, parseAmount } from '../src/books/money.ts';
import type { ChartAccount, ExportLine } from '../src/books/types.ts';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const chartText = readFileSync(here('fixtures/xero-chart-sample.csv'), 'utf8');
const chart = readXeroChart(chartText, 'chart.csv');
const account = (name: string): ChartAccount => {
  const found = chart.find((a) => a.name === name);
  if (found === undefined) throw new Error(`no ${name} in the fixture chart`);
  return found;
};
const line = (over: Partial<ExportLine> & Pick<ExportLine, 'amount' | 'account'>): ExportLine => ({
  date: '2026-12-03', description: 'Bank text', note: '', question: '', gstKind: 'none', gst: 0, ...over,
});
const rowsOf = (csv: string): string[][] => parse(csv, { relax_column_count: false }) as string[][];

test('a Xero chart is read with its codes, types and tax codes', () => {
  assert.equal(chart.length, 12);
  assert.deepEqual(chart[1], { code: null, name: 'Cash at Bank', type: 'Bank', taxCode: 'BAS Excluded', description: '' });
  assert.deepEqual(account('Purchases'), { code: '270', name: 'Purchases', type: 'Direct Costs', taxCode: 'GST on Expenses', description: 'Trading Accounts' });
  assert.equal(account('Magazines, Journals & Periodicals').code, '396', 'a quoted name with a comma');
  assert.match(account('Trade Creditors').description, /^Xero system account, no manual journals allowed\./);
});

test('a file that is not a chart export, or has a broken row, is an error', () => {
  assert.throws(() => readXeroChart('Date,Amount\r\n01/01/2026,1.00\r\n', 'x.csv'), (err: unknown) => err instanceof FormatError && /not a Xero chart of accounts export/.test(err.message));
  assert.throws(() => readXeroChart(chartText.replace('230,REV.TRA,Sales,', '230,REV.TRA,,'), 'x.csv'), /x\.csv, line 5: the account has no name/);
  assert.throws(() => readXeroChart(chartText.replace(',Postage,', ',Sales,'), 'x.csv'), /the account Sales is also on line 5/);
  assert.throws(() => readXeroChart('', 'x.csv'), /no accounts/);
});

test('each sorted line becomes one precoded row with its account code and tax rate', () => {
  const out = xeroExport([
    line({ amount: -37000, account: account('Purchases'), gstKind: 'gst', gst: 3364, description: 'Transfer To Sam Example NetBank PS3, 2 controllers', note: 'He said "boxed"' }),
    line({ amount: 1148823, account: account('Sales'), gstKind: 'gst', gst: gstOf(1148823), date: '2026-12-08' }),
    line({ amount: -220400, account: account('Salaries & Wages') }),
    line({ amount: -5000, account: account('Purchases') }),
    line({ amount: 2500, account: account('Sales') }),
    line({ amount: 120, account: account('Interest Received') }),
    line({ amount: -1000, account: account('Bank Charges'), gstKind: 'gst', gst: 91 }),
    line({ amount: 981, account: account('Postage'), gstKind: 'gst', gst: 89 }),
  ], chart);
  assert.equal(out.codedRows, 8);
  assert.equal(out.uncodedRows, 0);
  assert.equal(out.uncodedCsv, '');
  assert.equal(out.customGstTransactions, 0);
  assert.ok(out.codedCsv.endsWith('\r\n'));
  assert.deepEqual(rowsOf(out.codedCsv), [
    ['Date', 'Amount', 'Payee', 'Description', 'Reference', 'Account Code', 'Tax Rate (Display Name)'],
    ['03/12/2026', '-370.00', '', 'Transfer To Sam Example NetBank PS3, 2 controllers', 'He said "boxed"', '270', 'GST on Expenses'],
    ['08/12/2026', '11488.23', '', 'Bank text', '', '230', 'GST on Income'],
    ['03/12/2026', '-2204.00', '', 'Bank text', '', '433', 'BAS Excluded'],        // the chart's own no-GST code
    ['03/12/2026', '-50.00', '', 'Bank text', '', '270', 'GST Free Expenses'],     // no GST in an account that defaults to GST
    ['03/12/2026', '25.00', '', 'Bank text', '', '230', 'GST Free Income'],
    ['03/12/2026', '1.20', '', 'Bank text', '', '199', 'GST Free Income'],
    ['03/12/2026', '-10.00', '', 'Bank text', '', '309', 'GST on Expenses'],       // GST in an account that defaults to none
    ['03/12/2026', '9.81', '', 'Bank text', '', '411', 'GST on Expenses'],         // a refund keeps the account's rate
  ]);
});

test('a mixed invoice with Custom GST becomes a part with GST and a part without', () => {
  // $100.00 at a shop, of which $4.00 is GST: $44.00 carried GST and $56.00 did not.
  const out = xeroExport([line({ amount: -10000, account: account('Purchases'), gstKind: 'custom', gst: 400, note: 'Stock and snacks' })], chart);
  assert.equal(out.customGstTransactions, 1);
  assert.deepEqual(rowsOf(out.codedCsv).slice(1), [
    ['03/12/2026', '-44.00', '', 'Bank text', 'Stock and snacks (Custom GST 4.00 of 100.00)', '270', 'GST on Expenses'],
    ['03/12/2026', '-56.00', '', 'Bank text', 'Stock and snacks (Custom GST 4.00 of 100.00)', '270', 'GST Free Expenses'],
  ]);
});

test('import GST above one eleventh goes to the GST account, and the rest to the line\'s account', () => {
  // A customs broker: $1,160.00 paid, $1,010.00 of it GST.
  const out = xeroExport([line({ amount: -116000, account: account('Purchases'), gstKind: 'custom', gst: 101000 })], chart);
  assert.deepEqual(rowsOf(out.codedCsv).slice(1), [
    ['03/12/2026', '-1010.00', '', 'Bank text', 'Custom GST 1010.00 of 1160.00', '892', 'GST on Imports'],
    ['03/12/2026', '-150.00', '', 'Bank text', 'Custom GST 1010.00 of 1160.00', '270', 'GST Free Expenses'],
  ]);
  // A payment that is GST and nothing else is one row.
  const all = xeroExport([line({ amount: -50000, account: account('Purchases'), gstKind: 'custom', gst: 50000 })], chart);
  assert.deepEqual(rowsOf(all.codedCsv).slice(1), [['03/12/2026', '-500.00', '', 'Bank text', 'Custom GST 500.00 of 500.00', '892', 'GST on Imports']]);
});

test('a custom amount that is exactly one eleventh is written as an ordinary GST row', () => {
  const out = xeroExport([line({ amount: -3500, account: account('Purchases'), gstKind: 'custom', gst: 318 })], chart);
  assert.equal(out.customGstTransactions, 0);
  assert.deepEqual(rowsOf(out.codedCsv).slice(1), [['03/12/2026', '-35.00', '', 'Bank text', '', '270', 'GST on Expenses']]);
});

test('lines with no code to give go in the plain statement for the accountant', () => {
  const out = xeroExport([
    line({ amount: -15000, account: null, question: 'Is this stock or a repair?', note: 'Marketplace pickup' }),
    line({ amount: -76174, account: account('Paypal'), date: '2026-12-04' }),
    line({ amount: -1100, account: account('Postage'), gstKind: 'gst', gst: 100 }),
  ], chart);
  assert.equal(out.codedRows, 1);
  assert.equal(out.uncodedRows, 2);
  assert.deepEqual(rowsOf(out.uncodedCsv), [
    ['Date', 'Amount', 'Payee', 'Description', 'Reference'],
    ['03/12/2026', '-150.00', '', 'Bank text', 'Not sure: Is this stock or a repair? (Marketplace pickup)'],
    ['04/12/2026', '-761.74', '', 'Bank text', 'Transfer, Paypal'],
  ]);
});

test('the rows of an export add up to the bank lines that went in', () => {
  const lines = [
    line({ amount: -116000, account: account('Purchases'), gstKind: 'custom', gst: 101000 }),
    line({ amount: -10000, account: account('Purchases'), gstKind: 'custom', gst: 400 }),
    line({ amount: 1148823, account: account('Sales'), gstKind: 'gst', gst: gstOf(1148823) }),
    line({ amount: -15000, account: null, question: 'What is this?' }),
  ];
  const out = xeroExport(lines, chart);
  const total = [...rowsOf(out.codedCsv).slice(1), ...rowsOf(out.uncodedCsv).slice(1)].reduce((sum, r) => sum + parseAmount(r[1]!, 'row'), 0);
  assert.equal(total, lines.reduce((sum, l) => sum + l.amount, 0));
});

test('a line whose GST does not fit its kind is a bug, not a row', () => {
  assert.throws(() => xeroExport([line({ amount: -3500, account: account('Purchases'), gstKind: 'gst', gst: 300 })], chart), /not one eleventh/);
  assert.throws(() => xeroExport([line({ amount: -3500, account: account('Purchases'), gstKind: 'none', gst: 300 })], chart), /no-GST line carries/);
  assert.throws(() => xeroExport([line({ amount: -3500, account: account('Purchases'), gstKind: 'custom', gst: 3600 })], chart), /custom GST of 3600/);
  assert.throws(() => xeroExport([line({ amount: 0, account: account('Purchases') })], chart), /for nothing/);
});

test('an account\'s default GST comes from the chart\'s own tax rate', () => {
  assert.equal(defaultGstKind(account('Sales')), 'gst');                 // GST on Income
  assert.equal(defaultGstKind(account('Purchases')), 'gst');             // GST on Expenses
  assert.equal(defaultGstKind(account('Salaries & Wages')), 'none');     // BAS Excluded
  assert.equal(defaultGstKind(account('Interest Received')), 'none');    // GST Free Income
  assert.equal(defaultGstKind(account('Cash at Bank')), 'none');
});

test('GST counts as collected on income and paid on everything else, and refunds take it back', () => {
  assert.deepEqual(gstEffect(account('Sales'), 11000, 1000), { collected: 1000, paid: 0 });
  assert.deepEqual(gstEffect(account('Sales'), -11000, 1000), { collected: -1000, paid: 0 });        // a refund to a customer
  assert.deepEqual(gstEffect(account('Purchases'), -11000, 1000), { collected: 0, paid: 1000 });
  assert.deepEqual(gstEffect(account('Postage'), 981, 89), { collected: 0, paid: -89 });             // a refund from a courier
  assert.deepEqual(gstEffect(account('Salaries & Wages'), -220400, 0), { collected: 0, paid: 0 });
});

// --- the accountant's real chart ---------------------------------------------------------------------------------

const realChart = here('../../.dev/real/xero/ChartOfAccounts.csv');
const skip = existsSync(realChart) ? false : 'needs the accountant\'s chart in .dev/real/xero, which is not on this machine';

test('real chart: every account reads, with three bank accounts and one GST account', { skip }, () => {
  const accounts = readXeroChart(readFileSync(realChart, 'utf8'), 'ChartOfAccounts.csv');
  assert.equal(accounts.length, 171);
  assert.deepEqual(accounts.filter((a) => a.type === 'Bank').map((a) => a.code), [null, null, null]);
  assert.deepEqual(accounts.filter((a) => a.code === null).map((a) => a.type), ['Bank', 'Bank', 'Bank'], 'only bank accounts have no code');
  assert.deepEqual(accounts.filter((a) => a.type === 'GST').map((a) => a.code), ['892']);
  assert.deepEqual([...new Set(accounts.map((a) => a.taxCode))].sort(), ['BAS Excluded', 'GST Free Income', 'GST on Expenses', 'GST on Income']);
});
