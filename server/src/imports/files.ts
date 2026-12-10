// Imports from files: the accountant's chart, a bank's CSV statement into one bank account, and the accountant's
// ledger as read-only history. The books core (src/books/) reads each file; this stores what it read. None of these
// is an undo step: each is logged in `imports`, and a ledger import can be removed again.
import type { DB } from '../db.ts';
import { tx } from '../db.ts';
import { newId } from '../crypto.ts';
import type { Hub } from '../events.ts';
import type { BankLine, ChartAccount, Ledger } from '../books/types.ts';
import { readXeroChart } from '../books/xero-chart.ts';
import { openingBalance, planStatementImport, readCommbankCsv } from '../books/commbank.ts';
import { readXeroLedger } from '../books/xero-ledger.ts';
import { formatDmy } from '../books/money.ts';
import type {
  BalanceCheck, ChartImportResult, CsvImportResult, ImportView, LedgerImportResult, LedgerMappingChoice, LedgerPreview,
} from '../types.ts';
import { HttpError, notFound } from '../http/errors.ts';
import { fileArrivals } from '../state/rules.ts';
import { accountBucket, insertBucketNow } from '../state/buckets.ts';
import {
  chartAccountOf, bankAccountsEvent, bucketsEvent, chart, chartEvent, chartRows, linesChangedEvents, type BankAccountRow,
} from '../state/views.ts';

export function ownBankAccount(db: DB, userId: string, id: string): BankAccountRow {
  const row = db.prepare('SELECT * FROM bank_accounts WHERE id = ? AND user_id = ?').get(id, userId) as BankAccountRow | undefined;
  if (row === undefined) throw notFound('bank account', id);
  return row;
}

/** The next position for a new bank account. */
function nextBankPosition(db: DB, userId: string): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM bank_accounts WHERE user_id = ?').get(userId) as { n: number }).n;
}

/** A new, empty bank account, last in the switcher. 409 when the name is taken. */
export function insertBankAccount(db: DB, userId: string, name: string): string {
  const clean = name.trim();
  if (clean === '') throw new HttpError(400, 'The bank account name cannot be blank.');
  if (db.prepare('SELECT 1 FROM bank_accounts WHERE user_id = ? AND name = ?').get(userId, clean) !== undefined) {
    throw new HttpError(409, `There is already a bank account called ${clean}.`);
  }
  const id = newId();
  db.prepare(`INSERT INTO bank_accounts (id, user_id, name, position, created_at, feed_base_url, feed_token_enc, feed_account_id,
      feed_connected_at, feed_cursor, feed_last_sync_at, feed_last_error, feed_last_error_at, history_until)
    VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)`).run(id, userId, clean, nextBankPosition(db, userId), Date.now());
  return id;
}

/** The seq for lines added after every line an account holds. */
function maxSeq(db: DB, bankAccountId: string): number {
  const { m } = db.prepare('SELECT MAX(seq) AS m FROM transactions WHERE bank_account_id = ?').get(bankAccountId) as { m: number | null };
  return m === null ? 0 : m;
}

function minSeq(db: DB, bankAccountId: string): number {
  const { m } = db.prepare('SELECT MIN(seq) AS m FROM transactions WHERE bank_account_id = ?').get(bankAccountId) as { m: number | null };
  return m === null ? 0 : m;
}

/** Insert a line still to sort. Returns its id. */
export function insertNewLine(db: DB, userId: string, bankAccountId: string, line: {
  date: string; amount: number; description: string; balance: number | null; seq: number;
  source: 'csv' | 'feed'; importId: string | null; providerId: string | null;
}): string {
  const id = newId();
  db.prepare(`INSERT INTO transactions (id, user_id, bank_account_id, date, amount, description, balance, seq, source, import_id,
      provider_id, reference, chart_account_id, status, bucket_id, gst_kind, gst, note, question, kicked_at, rule_id, rule_seen,
      rules_exempt, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'new', NULL, NULL, NULL, '', NULL, NULL, NULL, 0, 0, ?)`)
    .run(id, userId, bankAccountId, line.date, line.amount, line.description, line.balance, line.seq, line.source, line.importId,
      line.providerId, Date.now());
  return id;
}

function logImport(db: DB, userId: string, row: {
  kind: 'chart' | 'csv' | 'ledger'; filename: string; bankAccountId: string | null; lines: number; from: string | null; to: string | null;
  ledgerAccount: string | null; opening: number | null; closing: number | null;
  /** ledger only (null otherwise): the ledger's bank accounts left out of the same file. */
  leftOutAccounts: string[] | null;
}): string {
  const id = newId();
  db.prepare(`INSERT INTO imports (id, user_id, kind, filename, bank_account_id, lines, period_from, period_to, ledger_account, opening,
      closing, left_out_json, created_at, removed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`)
    .run(id, userId, row.kind, row.filename, row.bankAccountId, row.lines, row.from, row.to, row.ledgerAccount, row.opening, row.closing,
      row.leftOutAccounts === null ? null : JSON.stringify(row.leftOutAccounts), Date.now());
  return id;
}

// ───── the chart ─────

/**
 * Bring in the accountant's chart: accounts are matched by name, added or updated, and those no longer in the file
 * removed. Refused when that would remove an account a bucket, a rule or a history line points at.
 */
export function importChart(db: DB, hub: Hub, userId: string, text: string, filename: string): ChartImportResult {
  const accounts = readXeroChart(text, filename);
  const result = tx(db, () => {
    const existing = new Map(chartRows(db, userId).map((c) => [c.name, c]));
    const inFile = new Set(accounts.map((a) => a.name));
    for (const c of existing.values()) {
      if (inFile.has(c.name)) continue;
      if (db.prepare('SELECT 1 FROM buckets WHERE chart_account_id = ?').get(c.id) !== undefined) {
        throw new HttpError(409, `${filename} has no account called ${c.name}, which you have sorted lines under, so the chart was not changed.`);
      }
      const rule = db.prepare('SELECT terms_json, deleted_at FROM rules WHERE chart_account_id = ? ORDER BY deleted_at IS NOT NULL, position LIMIT 1').get(c.id) as { terms_json: string; deleted_at: number | null } | undefined;
      if (rule !== undefined) {
        const terms = (JSON.parse(rule.terms_json) as string[]).map((t) => `"${t}"`).join(' and ');
        throw new HttpError(409, rule.deleted_at === null
          ? `${filename} has no account called ${c.name}, which your rule for ${terms} files under, so the chart was not changed. Change or delete that rule first.`
          : `${filename} has no account called ${c.name}, which your deleted rule for ${terms} filed under, so the chart was not changed.`);
      }
      if (db.prepare('SELECT 1 FROM transactions WHERE chart_account_id = ? LIMIT 1').get(c.id) !== undefined) {
        throw new HttpError(409, `${filename} has no account called ${c.name}, which ledger history is coded to, so the chart was not changed.`);
      }
    }
    let added = 0;
    let updated = 0;
    let removed = 0;
    const now = Date.now();
    accounts.forEach((a, position) => {
      const was = existing.get(a.name);
      if (was === undefined) {
        db.prepare(`INSERT INTO chart_accounts (id, user_id, code, name, type, tax_code, description, position, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(newId(), userId, a.code, a.name, a.type, a.taxCode, a.description, position, now);
        added += 1;
      } else {
        db.prepare('UPDATE chart_accounts SET code = ?, type = ?, tax_code = ?, description = ?, position = ? WHERE id = ?')
          .run(a.code, a.type, a.taxCode, a.description, position, was.id);
        updated += 1;
      }
    });
    for (const c of existing.values()) {
      if (inFile.has(c.name)) continue;
      db.prepare('DELETE FROM chart_accounts WHERE id = ?').run(c.id);
      removed += 1;
    }
    logImport(db, userId, { kind: 'chart', filename, bankAccountId: null, lines: accounts.length, from: null, to: null, ledgerAccount: null, opening: null, closing: null, leftOutAccounts: null });
    return { added, updated, removed };
  });
  hub.publish(userId, [chartEvent(db, userId), bucketsEvent(db, userId)]);
  return { ...result, chart: chart(db, userId) };
}

// ───── a bank's CSV statement ─────

/** The lines an account holds from CSV statements, oldest first, as the books core reads them. */
function csvLinesOf(db: DB, bankAccountId: string): BankLine[] {
  return db.prepare("SELECT date, amount, description, balance FROM transactions WHERE bank_account_id = ? AND source = 'csv' ORDER BY date, seq")
    .all(bankAccountId) as unknown as BankLine[];
}

/** The account's latest ledger import still in: the one its history_until comes from. */
function latestLedgerImport(db: DB, bankAccountId: string): { period_to: string; closing: number } {
  const row = db.prepare(`SELECT period_to, closing FROM imports WHERE bank_account_id = ? AND kind = 'ledger' AND removed_at IS NULL
    ORDER BY period_to DESC LIMIT 1`).get(bankAccountId) as { period_to: string; closing: number } | undefined;
  if (row === undefined) throw new Error(`reebooks: bank account ${bankAccountId} has history_until but no ledger import`);
  return row;
}

/**
 * Bring a CommBank CSV statement into one bank account: lines covered by ledger history are left out, the rest are
 * placed against the lines the account holds (overlaps merged; a gap or a contradiction refused with the books'
 * sentence), added, and run through the rules.
 */
export function importCsv(db: DB, hub: Hub, userId: string, bankAccountId: string, text: string, filename: string): CsvImportResult {
  const lines = readCommbankCsv(text, filename);
  if (lines.length === 0) throw new HttpError(422, `${filename} has no lines in it.`);
  const { result, ids } = tx(db, () => {
    const account = ownBankAccount(db, userId, bankAccountId);
    if (account.feed_base_url !== null) {
      throw new HttpError(409, `${account.name} gets its lines from a bank feed, so it does not take CSV statements. Disconnect the feed first if you want to bring statements in instead.`);
    }
    const until = account.history_until;
    const kept = until === null ? lines : lines.filter((l) => l.date > until);
    const coveredByHistory = lines.length - kept.length;
    let added: BankLine[] = [];
    let alreadyHeld = 0;
    const importId = logImport(db, userId, {
      kind: 'csv', filename, bankAccountId, lines: 0, from: lines[0]!.date, to: lines.at(-1)!.date, ledgerAccount: null, opening: null, closing: null, leftOutAccounts: null,
    });
    const ids: string[] = [];
    if (kept.length > 0) {
      const plan = planStatementImport(csvLinesOf(db, bankAccountId), kept);
      alreadyHeld = plan.alreadyHeld;
      const low = minSeq(db, bankAccountId) - plan.before.length;
      plan.before.forEach((l, i) => ids.push(insertNewLine(db, userId, bankAccountId, { ...l, seq: low + i, source: 'csv', importId, providerId: null })));
      const high = maxSeq(db, bankAccountId) + 1;
      plan.after.forEach((l, i) => ids.push(insertNewLine(db, userId, bankAccountId, { ...l, seq: high + i, source: 'csv', importId, providerId: null })));
      added = [...plan.before, ...plan.after];
    }
    db.prepare('UPDATE imports SET lines = ? WHERE id = ?').run(added.length, importId);
    const filed = fileArrivals(db, userId, ids);
    let balanceCheck: BalanceCheck | null = null;
    if (until !== null && kept.length > 0) {
      const ledger = latestLedgerImport(db, bankAccountId);
      const fileOpening = openingBalance(kept);
      balanceCheck = { ledgerTo: ledger.period_to, ledgerClosing: ledger.closing, fileFrom: kept[0]!.date, fileOpening, agrees: ledger.closing === fileOpening };
    }
    const result: CsvImportResult = {
      importId, added: added.length, alreadyHeld, coveredByHistory, filedByRules: filed.length,
      fileFrom: lines[0]!.date, fileTo: lines.at(-1)!.date, balanceCheck,
    };
    return { result, ids };
  });
  hub.publish(userId, linesChangedEvents(db, userId, ids));
  return result;
}

// ───── the accountant's ledger ─────

function chartForBooks(db: DB, userId: string): ChartAccount[] {
  const rows = chartRows(db, userId);
  if (rows.length === 0) throw new HttpError(409, 'Bring in the chart of accounts first: the ledger is read against it.');
  return rows.map(chartAccountOf);
}

async function readLedger(db: DB, userId: string, file: Buffer, filename: string): Promise<Ledger> {
  return readXeroLedger(file, filename, chartForBooks(db, userId));
}

export async function previewLedger(db: DB, userId: string, file: Buffer, filename: string): Promise<LedgerPreview> {
  const ledger = await readLedger(db, userId, file, filename);
  return { organisation: ledger.organisation, from: ledger.from, to: ledger.to, bankAccounts: ledger.bankAccounts, leftOut: ledger.leftOut };
}

/**
 * An account has its colour from the first line it holds, and history counts (the owner, 2026-12-10: a code that
 * holds lines and shows with no colour reads as a mistake). This makes the bucket of every chart account that history
 * lines are coded to and that has none yet, in chart order, so the same ledger always gives the same hues.
 */
export function colourHistoryAccounts(db: DB, userId: string): void {
  const coded = db.prepare(`SELECT c.id FROM chart_accounts c WHERE c.user_id = ?
    AND EXISTS (SELECT 1 FROM transactions t WHERE t.chart_account_id = c.id AND t.status = 'history')
    ORDER BY c.position, c.name`).all(userId) as { id: string }[];
  const insert = insertBucketNow(db);
  for (const c of coded) accountBucket(db, userId, c.id, insert);
}

/** The last day an account's ledger imports still in cover, or null when it has none. */
function recomputeHistoryUntil(db: DB, bankAccountId: string): void {
  db.prepare(`UPDATE bank_accounts SET history_until = (SELECT MAX(period_to) FROM imports
    WHERE bank_account_id = ? AND kind = 'ledger' AND removed_at IS NULL) WHERE id = ?`).run(bankAccountId, bankAccountId);
}

/**
 * Bring the ledger's bank transactions in as read-only history, each ledger bank account into the bank account the
 * mapping names (an existing one, a new one) or left out. Every ledger bank account must be in the mapping.
 *
 * An account's history ends on the date of the ledger's last line for it, not at the end of the report's period: a
 * report run to today says nothing about the days after the last line that was coded, and bank lines from those days
 * must still reach the owner to be sorted. Refused when a target account already holds lines between the report's
 * first day and that last line.
 */
export async function importLedger(db: DB, hub: Hub, userId: string, file: Buffer, filename: string,
  mapping: Record<string, LedgerMappingChoice>): Promise<LedgerImportResult> {
  const ledger = await readLedger(db, userId, file, filename);
  const names = new Set(ledger.bankAccounts.map((b) => b.name));
  const unknown = Object.keys(mapping).filter((n) => !names.has(n));
  if (unknown.length > 0) throw new HttpError(400, `The ledger has no bank account called ${unknown.join(' or ')}.`);
  const missing = ledger.bankAccounts.filter((b) => mapping[b.name] === undefined).map((b) => b.name);
  if (missing.length > 0) throw new HttpError(400, `Say what to do with ${missing.join(' and ')} from the ledger: bring it into a bank account, or leave it out.`);

  const result = tx(db, () => {
    const chartIds = new Map(chartRows(db, userId).map((c) => [c.name, c.id]));
    const targets = new Set<string>();
    const imported: LedgerImportResult['imported'] = [];
    const leftOutAccounts = ledger.bankAccounts.filter((b) => mapping[b.name]!.to === 'leave').map((b) => b.name);
    for (const lb of ledger.bankAccounts) {
      const choice = mapping[lb.name]!;
      if (choice.to === 'leave') continue;
      const historyTo = lb.lastLine;
      if (historyTo === null) throw new HttpError(400, `${lb.name} has no transactions in this ledger, so there is nothing to bring in. Leave it out.`);
      const bankAccountId = choice.to === 'new' ? insertBankAccount(db, userId, choice.name) : ownBankAccount(db, userId, choice.bankAccountId).id;
      const account = ownBankAccount(db, userId, bankAccountId);
      if (targets.has(bankAccountId)) throw new HttpError(400, `Two of the ledger's bank accounts are going into ${account.name}; each needs its own.`);
      targets.add(bankAccountId);
      const inside = db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE bank_account_id = ? AND date BETWEEN ? AND ?')
        .get(bankAccountId, ledger.from, historyTo) as { n: number };
      if (inside.n > 0) {
        throw new HttpError(409, `${account.name} already holds ${inside.n} lines between ${formatDmy(ledger.from)} and ${formatDmy(historyTo)}, the days this ledger covers for it, so nothing was brought in. Remove the earlier ledger import first if this file replaces it.`);
      }
      const lines = ledger.lines.filter((l) => l.bankAccount === lb.name);
      const importId = logImport(db, userId, {
        kind: 'ledger', filename, bankAccountId, lines: lines.length, from: ledger.from, to: historyTo, ledgerAccount: lb.name,
        opening: lb.opening, closing: lb.closing, leftOutAccounts,
      });
      let seq = maxSeq(db, bankAccountId) + 1;
      const now = Date.now();
      const insert = db.prepare(`INSERT INTO transactions (id, user_id, bank_account_id, date, amount, description, balance, seq, source,
          import_id, provider_id, reference, chart_account_id, status, bucket_id, gst_kind, gst, note, question, kicked_at, rule_id,
          rule_seen, rules_exempt, created_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 'ledger', ?, NULL, ?, ?, 'history', NULL, ?, ?, '', NULL, NULL, NULL, 0, 0, ?)`);
      for (const l of lines) {
        const chartAccountId = chartIds.get(l.account);
        if (chartAccountId === undefined) throw new Error(`reebooks: the ledger codes a line to ${l.account}, which the books core did not find in the chart`);
        insert.run(newId(), userId, bankAccountId, l.date, l.amount, l.detail === '' ? l.contact : `${l.contact} - ${l.detail}`, seq, importId,
          l.reference, chartAccountId, l.gstKind, l.gst, now);
        seq += 1;
      }
      recomputeHistoryUntil(db, bankAccountId);
      imported.push({ ledgerAccount: lb.name, bankAccountId, importId, lines: lines.length, opening: lb.opening, closing: lb.closing, historyTo });
    }
    colourHistoryAccounts(db, userId);
    return { organisation: ledger.organisation, from: ledger.from, to: ledger.to, imported, leftOutAccounts, leftOut: ledger.leftOut };
  });
  hub.publish(userId, [bankAccountsEvent(db, userId), { type: 'resync' }]);
  return result;
}

/** Take a ledger import out again: its history lines go and the account's history_until is worked out again. */
export function removeLedgerImport(db: DB, hub: Hub, userId: string, importId: string): void {
  tx(db, () => {
    const row = db.prepare("SELECT bank_account_id FROM imports WHERE id = ? AND user_id = ? AND kind = 'ledger' AND removed_at IS NULL")
      .get(importId, userId) as { bank_account_id: string } | undefined;
    if (row === undefined) throw notFound('ledger import still in', importId);
    db.prepare("DELETE FROM transactions WHERE import_id = ? AND status = 'history'").run(importId);
    db.prepare('UPDATE imports SET removed_at = ? WHERE id = ?').run(Date.now(), importId);
    recomputeHistoryUntil(db, row.bank_account_id);
  });
  hub.publish(userId, [bankAccountsEvent(db, userId), { type: 'resync' }]);
}

export function importLog(db: DB, userId: string): ImportView[] {
  const rows = db.prepare('SELECT * FROM imports WHERE user_id = ? ORDER BY created_at DESC, id').all(userId) as {
    id: string; kind: 'chart' | 'csv' | 'ledger'; filename: string; bank_account_id: string | null; lines: number; period_from: string | null;
    period_to: string | null; ledger_account: string | null; opening: number | null; closing: number | null; created_at: number; removed_at: number | null;
  }[];
  return rows.map((r) => ({
    id: r.id, kind: r.kind, filename: r.filename, bankAccountId: r.bank_account_id, lines: r.lines, from: r.period_from, to: r.period_to,
    ledgerAccount: r.ledger_account, opening: r.opening, closing: r.closing, createdAt: r.created_at, removedAt: r.removed_at,
  }));
}
