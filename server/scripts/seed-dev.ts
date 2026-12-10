// A dev server's data from the owner's real files in .dev/real/.
//
//   node --experimental-strip-types scripts/seed-dev.ts --data-dir ../.dev/data
//
// It creates the owner (and prints a dev password), imports the chart, creates "CommBank Smart Access", imports the
// 2025-26 ledger into it as history (the two PayPal accounts left out), imports the May to October statement (lines to
// 30 June are covered by history), and checks that the December statement is refused as a gap. No buckets (each
// appears as the owner files the first line under its account) and no rules. The data dir must be new: an existing
// owner is never touched.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DB_FILE, openDb, tx } from '../src/db.ts';
import { filesDir } from '../src/config.ts';
import { createHub } from '../src/events.ts';
import { createOwner } from '../src/auth/routes.ts';
import { importChart, importCsv, importLedger, insertBankAccount, previewLedger } from '../src/imports/files.ts';
import { StatementError } from '../src/books/commbank.ts';
import { formatAmount } from '../src/books/money.ts';
import type { LedgerMappingChoice } from '../src/types.ts';

const started = Date.now();
const say = (text: string) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);
const dollars = (cents: number) => `$${formatAmount(cents)}`;

const { values } = parseArgs({ options: { 'data-dir': { type: 'string' } } });
if (values['data-dir'] === undefined) throw new Error('seed-dev: --data-dir is required');
const dataDir = resolve(values['data-dir']);
if (existsSync(join(dataDir, DB_FILE))) throw new Error(`seed-dev: ${dataDir} already holds a database; give a new --data-dir`);

const real = fileURLToPath(new URL('../../.dev/real/', import.meta.url));
const file = (path: string): Buffer => {
  const full = join(real, path);
  if (!existsSync(full)) throw new Error(`seed-dev: ${full} is missing; the seed needs the owner's real files in .dev/real/`);
  return readFileSync(full);
};

mkdirSync(filesDir(dataDir), { recursive: true });
const db = openDb(dataDir);
const hub = createHub();
say(`Database at ${join(dataDir, DB_FILE)}`);

const password = randomBytes(12).toString('base64url');
const email = 'owner@reebooks.test';
const userId = tx(db, () => createOwner(db, 'Owner', email, password));
say(`Owner created: sign in as ${email} with the dev password ${password}`);

const chart = importChart(db, hub, userId, file('xero/ChartOfAccounts.csv').toString('utf8'), 'ChartOfAccounts.csv');
say(`Chart: ${chart.added} accounts`);

const bankId = tx(db, () => insertBankAccount(db, userId, 'CommBank Smart Access'));
say('Bank account "CommBank Smart Access" created');

const ledgerName = 'AccountTransactions_2025-07-01_to_2026-06-30.xlsx';
const ledgerFile = file(`xero/${ledgerName}`);
say('Reading the ledger (a few seconds)…');
const preview = await previewLedger(db, userId, ledgerFile, ledgerName);
const others = preview.bankAccounts.filter((b) => b.name !== 'Cash at Bank');
if (!preview.bankAccounts.some((b) => b.name === 'Cash at Bank') || others.length !== 2 || !others.every((b) => /paypal/i.test(b.name))) {
  throw new Error(`seed-dev: expected the ledger to hold Cash at Bank and two PayPal accounts; it holds ${preview.bankAccounts.map((b) => b.name).join(', ')}`);
}
const mapping: Record<string, LedgerMappingChoice> = { 'Cash at Bank': { to: 'existing', bankAccountId: bankId } };
for (const o of others) mapping[o.name] = { to: 'leave' };
const ledger = await importLedger(db, hub, userId, ledgerFile, ledgerName, mapping);
const cash = ledger.imported[0]!;
say(`Ledger ${ledger.from} to ${ledger.to}: ${cash.lines} history lines into CommBank Smart Access (opening ${dollars(cash.opening)}, closing ${dollars(cash.closing)}); left out ${ledger.leftOutAccounts.join(' and ')} and ${ledger.leftOut.manualJournalLines} manual journal lines`);

const may = '2026-05-01_to_2026-10-18.csv';
const csv = importCsv(db, hub, userId, bankId, file(`commbank/${may}`).toString('utf8'), may);
say(`Statement ${may}: ${csv.added} lines added, ${csv.coveredByHistory} covered by history, ${csv.alreadyHeld} already held, ${csv.filedByRules} filed by rules`);
if (csv.balanceCheck === null) throw new Error('seed-dev: the statement import gave no balance check against the ledger');
const bc = csv.balanceCheck;
say(`Balance check: the ledger closes ${bc.ledgerTo} at ${dollars(bc.ledgerClosing)}; the statement opens ${bc.fileFrom} at ${dollars(bc.fileOpening)}; ${bc.agrees ? 'they agree' : `the statement opens ${dollars(Math.abs(bc.fileOpening - bc.ledgerClosing))} ${bc.fileOpening < bc.ledgerClosing ? 'lower' : 'higher'}`}`);

const december = '2026-12-03_to_2026-12-10.csv';
try {
  importCsv(db, hub, userId, bankId, file(`commbank/${december}`).toString('utf8'), december);
  throw new Error(`seed-dev: ${december} was taken, but it leaves a gap after 18 October and should have been refused`);
} catch (err) {
  // The expected outcome: the gap is refused with a sentence for the owner.
  if (!(err instanceof StatementError) || err.kind !== 'gap') throw err;
  say(`Statement ${december} refused as expected: ${err.message}`);
}

const toSort = (db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE status = 'new'").get() as { n: number }).n;
say(`Done: ${toSort} lines to sort. Sign in as ${email} with ${password}`);
hub.closeAll();
db.close();
