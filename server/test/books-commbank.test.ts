// The CommBank reader and the fitting of one export onto another. The fixture is invented people and amounts in the
// exact shape of a real export (cut from the layout of 2026-12-03_to_2026-12-10.csv). The tests at the bottom run on
// the owner's real exports in .dev/real/commbank and are skipped by name when that folder is not there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { StatementError, openingBalance, planStatementImport, readCommbankCsv } from '../src/books/commbank.ts';
import { FormatError } from '../src/books/money.ts';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const sample = readFileSync(here('fixtures/commbank-sample.csv'), 'utf8');
/** The fixture's rows as written, newest first. */
const rows = sample.trimEnd().split('\r\n');
/** A file of the fixture's rows `from` to `to`, counted oldest first from 0, written newest first as the bank does. */
const file = (from: number, to: number): string => rows.slice(rows.length - to, rows.length - from).join('\r\n') + '\r\n';

test('a CommBank export is read oldest first, with money as cents', () => {
  const lines = readCommbankCsv(sample, 'sample.csv');
  assert.equal(lines.length, 15);
  assert.deepEqual(lines[0], { date: '2026-12-01', amount: 24600, description: 'Direct Credit 485450 SQUARE AU PTY LT', balance: 274600 });
  assert.deepEqual(lines[14], { date: '2026-12-09', amount: -13185, description: 'aliexpress North Sydney Card xx1234', balance: 1074214 });
  assert.equal(lines[6]!.description, 'Transfer To Sam Example NetBank PS3, 2 controllers', 'a comma inside the description stays in it');
  assert.equal(lines[2]!.description, 'DIGITALOCEAN.COM GROSVENOR PLA USD7.54 Card xx1234 Value Date: 01/12/2026');
  assert.equal(openingBalance(lines), 250000);
});

test('a line that is not in the bank\'s shape is an error that names the file and the line', () => {
  const broken = (line: number, text: string): string => rows.map((r, i) => (i === line - 1 ? text : r)).join('\r\n');
  const expectAt = (text: string, pattern: RegExp): void => {
    assert.throws(() => readCommbankCsv(broken(3, text), 'x.csv'), (err: unknown) => err instanceof FormatError && err.message.startsWith('x.csv, line 3') && pattern.test(err.message), text);
  };
  expectAt('08/12/2026,"+11488.23","Direct Credit"', /4 columns .* this line has 3/);
  expectAt('08/12/2026,"+11,488.23","Direct Credit","+12471.43"', /not an amount/);
  expectAt('31/02/2026,"+11488.23","Direct Credit","+12471.43"', /not a real date/);
  expectAt('2026-12-08,"+11488.23","Direct Credit","+12471.43"', /not a date/);
  expectAt('08/12/2026,"+11488.23","  ","+12471.43"', /description is blank/);
  assert.throws(() => readCommbankCsv('', 'empty.csv'), /empty.csv has no transactions/);
});

test('balances that do not add up are refused, since the file may be edited or mixed', () => {
  const edited = sample.replace('"-83.84"', '"-80.00"');
  assert.throws(() => readCommbankCsv(edited, 'x.csv'), (err: unknown) => err instanceof FormatError && /balances do not add up at 06\/12\/2026 "BUNNINGS/.test(err.message));
  const oldestFirst = [...rows].reverse().join('\r\n');
  assert.throws(() => readCommbankCsv(oldestFirst, 'x.csv'), /not newest first/);
});

test('a first import takes every line', () => {
  const incoming = readCommbankCsv(sample, 'sample.csv');
  assert.deepEqual(planStatementImport([], incoming), { before: [], after: incoming, alreadyHeld: 0 });
});

test('an export that overlaps what is held adds only the new lines', () => {
  const held = readCommbankCsv(file(0, 10), 'a.csv');
  const plan = planStatementImport(held, readCommbankCsv(file(6, 15), 'b.csv'));
  assert.equal(plan.alreadyHeld, 4);
  assert.equal(plan.before.length, 0);
  assert.deepEqual(plan.after.map((l) => l.balance), [348320, 98320, 1247143, 1087399, 1074214]);
  assert.equal(plan.after[0]!.description, 'BUNNINGS 123000 EXAMPLEVILLE VIC AU');
  assert.equal(openingBalance(plan.after), held.at(-1)!.balance, 'the new lines pick up from the last one held');
});

test('the same export twice adds nothing', () => {
  const held = readCommbankCsv(sample, 'a.csv');
  assert.deepEqual(planStatementImport(held, readCommbankCsv(sample, 'a.csv')), { before: [], after: [], alreadyHeld: 15 });
  assert.deepEqual(planStatementImport(held, readCommbankCsv(file(3, 9), 'part.csv')), { before: [], after: [], alreadyHeld: 6 });
});

test('a wider export adds lines at both ends', () => {
  const held = readCommbankCsv(file(4, 9), 'a.csv');
  const plan = planStatementImport(held, readCommbankCsv(sample, 'all.csv'));
  assert.equal(plan.alreadyHeld, 5);
  assert.equal(plan.before.length, 4);
  assert.equal(plan.after.length, 6);
  assert.equal(plan.before.at(-1)!.balance, openingBalance(held));
  assert.equal(openingBalance(plan.after), held.at(-1)!.balance);
});

test('an older export that overlaps the start adds the earlier lines', () => {
  const held = readCommbankCsv(file(5, 15), 'a.csv');
  const plan = planStatementImport(held, readCommbankCsv(file(0, 8), 'older.csv'));
  assert.deepEqual([plan.before.length, plan.after.length, plan.alreadyHeld], [5, 0, 3]);
});

test('exports that share no line must meet exactly by their balances', () => {
  const early = readCommbankCsv(file(0, 7), 'early.csv');
  const late = readCommbankCsv(file(7, 15), 'late.csv');
  assert.deepEqual(planStatementImport(early, late), { before: [], after: late, alreadyHeld: 0 });
  assert.deepEqual(planStatementImport(late, early), { before: early, after: [], alreadyHeld: 0 });
});

test('a gap between exports is refused, with the dates to export again', () => {
  const early = readCommbankCsv(file(0, 5), 'early.csv');
  const late = readCommbankCsv(file(9, 15), 'late.csv');
  assert.throws(() => planStatementImport(early, late), (err: unknown) => {
    assert.ok(err instanceof StatementError);
    assert.equal(err.kind, 'gap');
    assert.match(err.message, /up to date to 03\/12\/2026, with a balance of \$4,269\.81/);
    assert.match(err.message, /starts on 05\/12\/2026 from a balance of \$4,567\.04/);
    assert.match(err.message, /Export from CommBank again starting on 03\/12\/2026/);
    return true;
  });
  assert.throws(() => planStatementImport(late, early), (err: unknown) => err instanceof StatementError && err.kind === 'gap' && /ends on 03\/12\/2026/.test(err.message));
});

test('a file from another account is refused as a conflict', () => {
  const held = readCommbankCsv(sample, 'a.csv');
  // The same days, other transactions: an export of a different account.
  const other = ['05/12/2026,"-20.00","Card purchase","+80.00"', '04/12/2026,"+100.00","Opening deposit","+100.00"'].join('\r\n');
  assert.throws(() => planStatementImport(held, readCommbankCsv(other, 'other.csv')), (err: unknown) => err instanceof StatementError && err.kind === 'conflict');
  // A file that starts on a held line and then disagrees.
  const forked = readCommbankCsv(file(10, 15), 'tail.csv').map((l, i) => (i === 0 ? l : { ...l, description: `${l.description} (changed)` }));
  assert.throws(() => planStatementImport(held, forked), (err: unknown) => err instanceof StatementError && err.kind === 'conflict');
});

// --- the owner's real exports ------------------------------------------------------------------------------------

const realDir = here('../../.dev/real/commbank');
const real = existsSync(realDir);
const skip = real ? false : 'needs the real CommBank exports in .dev/real/commbank, which are not on this machine';

test('real exports: every line reads and every balance chains', { skip }, () => {
  const counts: Record<string, number> = { '2024-07-01_to_2025-06-30.csv': 1857, '2026-05-01_to_2026-10-18.csv': 699, '2026-12-03_to_2026-12-10.csv': 40 };
  for (const [name, count] of Object.entries(counts)) {
    assert.equal(readCommbankCsv(readFileSync(`${realDir}/${name}`, 'utf8'), name).length, count, name);
  }
});

test('real exports: December does not follow on from October, and the gap is named', { skip }, () => {
  const toOctober = readCommbankCsv(readFileSync(`${realDir}/2026-05-01_to_2026-10-18.csv`, 'utf8'), 'may-oct.csv');
  const december = readCommbankCsv(readFileSync(`${realDir}/2026-12-03_to_2026-12-10.csv`, 'utf8'), 'dec.csv');
  assert.throws(() => planStatementImport(toOctober, december), (err: unknown) => {
    assert.ok(err instanceof StatementError && err.kind === 'gap');
    assert.match(err.message, /up to date to 18\/10\/2026/);
    assert.match(err.message, /starts on 03\/12\/2026/);
    return true;
  });
  assert.deepEqual(planStatementImport(toOctober, toOctober), { before: [], after: [], alreadyHeld: 699 });
});
