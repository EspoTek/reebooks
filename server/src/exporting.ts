// The export for the accountant: one bank account's sorted lines between two dates, as Xero's precoded bank
// statement (xero-statement.ts) plus a plain statement for what cannot be precoded. Refused while any line in the
// range is still to sort. History lines are in Xero already and are left out (and counted).
import type { DB } from './db.ts';
import { tx } from './db.ts';
import { newId } from './crypto.ts';
import type { ExportLine } from './books/types.ts';
import { xeroExport } from './books/xero-statement.ts';
import { formatDmy } from './books/money.ts';
import type { ExportResult } from './types.ts';
import { HttpError } from './http/errors.ts';
import { dateRange } from './state/reads.ts';
import { chartAccountOf } from './state/views.ts';
import { chartRows, type TransactionRow } from './state/views.ts';
import { ownBankAccount } from './imports/files.ts';

/** "CommBank Smart Access" -> "commbank-smart-access". */
function slug(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s === '' ? 'bank-account' : s;
}

export function exportForXero(db: DB, userId: string, bankAccountId: string, from: string, to: string): ExportResult {
  dateRange(from, to);
  return tx(db, () => {
    const account = ownBankAccount(db, userId, bankAccountId);
    const toSort = db.prepare(`SELECT COUNT(*) AS n, MIN(date) AS oldest FROM transactions
      WHERE bank_account_id = ? AND status = 'new' AND date BETWEEN ? AND ?`).get(bankAccountId, from, to) as { n: number; oldest: string | null };
    if (toSort.n > 0) {
      // MIN(date) is null only over no rows, and there is at least one here.
      const oldest = formatDmy(toSort.oldest!);
      throw new HttpError(409, `${toSort.n} ${toSort.n === 1 ? 'line' : 'lines'} from ${formatDmy(from)} to ${formatDmy(to)} ${toSort.n === 1 ? 'is' : 'are'} still to sort, the oldest on ${oldest}. Sort them, or put them in Not sure, and export again.`);
    }
    const { n: historyLeftOut } = db.prepare(`SELECT COUNT(*) AS n FROM transactions
      WHERE bank_account_id = ? AND status = 'history' AND date BETWEEN ? AND ?`).get(bankAccountId, from, to) as { n: number };
    const chart = chartRows(db, userId);
    const byId = new Map(chart.map((c) => [c.id, chartAccountOf(c)]));
    const rows = db.prepare(`SELECT t.*, b.chart_account_id AS bucket_account FROM transactions t LEFT JOIN buckets b ON b.id = t.bucket_id
      WHERE t.bank_account_id = ? AND t.status IN ('bucket', 'unsure') AND t.date BETWEEN ? AND ? ORDER BY t.date, t.seq`)
      .all(bankAccountId, from, to) as unknown as (TransactionRow & { bucket_account: string | null })[];
    const lines: ExportLine[] = rows.map((t) => {
      if (t.status === 'unsure') {
        // A Not sure line goes out uncoded with its question; it has no GST until it is sorted.
        return { date: t.date, amount: t.amount, description: t.description, note: t.note, account: null, question: t.question!, gstKind: 'none', gst: 0 };
      }
      const account = byId.get(t.bucket_account!);
      if (account === undefined) throw new Error(`reebooks: bucket ${t.bucket_id} is coded to chart account ${t.bucket_account}, which is not in the chart`);
      return { date: t.date, amount: t.amount, description: t.description, note: t.note, account, question: '', gstKind: t.gst_kind!, gst: t.gst! };
    });
    const out = xeroExport(lines, chart.map(chartAccountOf));
    db.prepare(`INSERT INTO exports (id, user_id, bank_account_id, date_from, date_to, coded_rows, uncoded_rows, transactions, history_left_out, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(newId(), userId, bankAccountId, from, to, out.codedRows, out.uncodedRows, lines.length, historyLeftOut, Date.now());
    const base = `${slug(account.name)}-${from}-to-${to}`;
    return {
      bankAccountId, from, to, transactions: lines.length, historyLeftOut,
      codedCsv: out.codedCsv, codedRows: out.codedRows, codedFilename: `${base}-precoded.csv`,
      uncodedCsv: out.uncodedCsv, uncodedRows: out.uncodedRows, uncodedFilename: `${base}-to-code-in-xero.csv`,
      customGstTransactions: out.customGstTransactions,
    };
  });
}
