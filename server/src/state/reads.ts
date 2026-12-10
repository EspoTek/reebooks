// Focused reads: what one screen shows. Nothing here changes anything.
import type { DB } from '../db.ts';
import type {
  BucketLines, FiledByRules, GstQuarter, GstYear, HistoryByAccount, NextToSort, NotSurePile, RulePreview, Totals, TransactionView,
} from '../types.ts';
import { realDate } from '../books/money.ts';
import { gstEffect } from '../books/xero-statement.ts';
import { HttpError, notFound } from '../http/errors.ts';
import { RULES_MAY_FILE, conditionsOf, firstMatchOrNull, liveRuleRows, type RuleConditions } from './rules.ts';
import { anyRuleView, chartAccountOf, chartRows, loadTransactions, type TransactionRow } from './views.ts';

/** A date range from the query, checked: real days, from no later than to. */
export function dateRange(from: string, to: string): { from: string; to: string } {
  realDate(from, 'The start date');
  realDate(to, 'The end date');
  if (from > to) throw new HttpError(400, `The range starts on ${from}, after it ends on ${to}.`);
  return { from, to };
}

export function requireBankAccount(db: DB, userId: string, id: string): void {
  if (db.prepare('SELECT 1 FROM bank_accounts WHERE id = ? AND user_id = ?').get(id, userId) === undefined) throw notFound('bank account', id);
}

/** GST signed like the amount it is in. */
const signedGst = (t: TransactionView): number => {
  if (t.gst === null) throw new Error(`reebooks: line ${t.id} is counted in GST totals but has no GST`);
  return t.amount < 0 ? -t.gst : t.gst;
};

export function totals(lines: TransactionView[]): Totals {
  let amount = 0;
  let gst = 0;
  for (const t of lines) {
    amount += t.amount;
    gst += signedGst(t);
  }
  return { lines: lines.length, amount, gst };
}

/** The sorting queue: lines still to sort, oldest first, kicked ones last in the order they were kicked. */
const QUEUE_ORDER = 't.kicked_at IS NOT NULL, t.kicked_at, t.date, t.seq';

export function nextToSort(db: DB, userId: string, bankAccountId: string): NextToSort {
  requireBankAccount(db, userId, bankAccountId);
  const where = "t.user_id = ? AND t.bank_account_id = ? AND t.status = 'new'";
  const first = loadTransactions(db, where, [userId, bankAccountId], QUEUE_ORDER, 1)[0];
  const { n } = db.prepare(`SELECT COUNT(*) AS n FROM transactions t WHERE ${where}`).get(userId, bankAccountId) as { n: number };
  return { transaction: first ?? null, left: n };
}

export function bucketLines(db: DB, userId: string, bucketId: string, from: string, to: string): BucketLines {
  if (db.prepare('SELECT 1 FROM buckets WHERE id = ? AND user_id = ?').get(bucketId, userId) === undefined) throw notFound('bucket', bucketId);
  dateRange(from, to);
  const lines = loadTransactions(db, "t.user_id = ? AND t.status = 'bucket' AND t.bucket_id = ? AND t.date BETWEEN ? AND ?", [userId, bucketId, from, to]);
  return { bucketId, from, to, lines, totals: totals(lines) };
}

export function filedByRules(db: DB, userId: string): FiledByRules {
  const lines = loadTransactions(db, 't.user_id = ? AND t.rule_id IS NOT NULL AND t.rule_seen = 0', [userId]);
  const byRule = new Map<string, TransactionView[]>();
  for (const t of lines) {
    const ruleId = t.ruleId!;
    let list = byRule.get(ruleId);
    if (list === undefined) byRule.set(ruleId, (list = []));
    list.push(t);
  }
  const groups = [...byRule.entries()].map(([ruleId, ls]) => {
    const { rule, deleted } = anyRuleView(db, ruleId);
    return { rule, ruleDeleted: deleted, lines: ls };
  });
  groups.sort((a, b) => Number(a.ruleDeleted) - Number(b.ruleDeleted)
    || ('position' in a.rule && 'position' in b.rule ? a.rule.position - b.rule.position : 0));
  return { rules: groups };
}

export function notSure(db: DB, userId: string): NotSurePile {
  return { lines: loadTransactions(db, "t.user_id = ? AND t.status = 'unsure'", [userId]) };
}

export function historyByAccount(db: DB, userId: string, from: string, to: string, bankAccountId: string | null): HistoryByAccount {
  dateRange(from, to);
  if (bankAccountId !== null) requireBankAccount(db, userId, bankAccountId);
  const lines = bankAccountId === null
    ? loadTransactions(db, "t.user_id = ? AND t.status = 'history' AND t.date BETWEEN ? AND ?", [userId, from, to])
    : loadTransactions(db, "t.user_id = ? AND t.status = 'history' AND t.date BETWEEN ? AND ? AND t.bank_account_id = ?", [userId, from, to, bankAccountId]);
  const accounts = chartRows(db, userId).flatMap((c) => {
    const mine = lines.filter((t) => t.chartAccountId === c.id);
    return mine.length === 0 ? [] : [{ chartAccountId: c.id, lines: mine, totals: totals(mine) }];
  });
  return { from, to, bankAccountId, accounts };
}

/** How many of the first matches a preview lists. */
const PREVIEW_FIRST = 10;

/**
 * What saving a rule would file now: the live rules with this one in its place (an edited rule where it is, a new one
 * last), run over the lines rules may file, counting the lines this one would be the first match for.
 */
export function rulePreview(db: DB, userId: string, cond: RuleConditions, ruleId: string | null): RulePreview {
  if (cond.bankAccountId !== null) requireBankAccount(db, userId, cond.bankAccountId);
  const terms = cond.terms.map((t) => t.trim());
  if (terms.some((t) => t === '')) throw new HttpError(400, 'The text a rule looks for cannot be blank.');
  const candidate = { terms, direction: cond.direction, bankAccountId: cond.bankAccountId, id: '' };
  const live = liveRuleRows(db, userId).map((r) => ({ ...conditionsOf(r), id: r.id }));
  if (ruleId !== null && !live.some((r) => r.id === ruleId)) throw notFound('rule', ruleId);
  const list = ruleId === null ? [...live, candidate] : live.map((r) => (r.id === ruleId ? candidate : r));
  const lines = db.prepare(`SELECT * FROM transactions t WHERE t.user_id = ? AND ${RULES_MAY_FILE} ORDER BY t.date, t.seq`).all(userId) as unknown as TransactionRow[];
  const winners = lines.filter((line) => firstMatchOrNull(list, line) === candidate);
  const firstIds = winners.slice(0, PREVIEW_FIRST).map((t) => t.id);
  return {
    count: winners.length,
    first: loadTransactions(db, 't.id IN (SELECT value FROM json_each(?))', [JSON.stringify(firstIds)]),
  };
}

/** The quarters of the Australian financial year ending 30 June of `year`. */
function quarters(year: number): { quarter: 1 | 2 | 3 | 4; from: string; to: string }[] {
  const y = String(year - 1);
  const z = String(year);
  return [
    { quarter: 1, from: `${y}-07-01`, to: `${y}-09-30` },
    { quarter: 2, from: `${y}-10-01`, to: `${y}-12-31` },
    { quarter: 3, from: `${z}-01-01`, to: `${z}-03-31` },
    { quarter: 4, from: `${z}-04-01`, to: `${z}-06-30` },
  ];
}

/**
 * GST collected and paid per quarter across every bank account, from sorted lines (coded by their bucket's chart
 * account) and history lines (coded by the ledger), with how many lines in each quarter are left out because they are
 * still to sort or Not sure.
 */
export function gstYear(db: DB, userId: string, year: number): GstYear {
  if (!Number.isInteger(year) || year < 1900 || year > 2999) throw new HttpError(400, `${year} is not a year.`);
  const accounts = new Map(chartRows(db, userId).map((c) => [c.id, chartAccountOf(c)]));
  const out: GstQuarter[] = quarters(year).map((q) => {
    const rows = db.prepare(`SELECT t.amount, t.gst, CASE t.status WHEN 'bucket' THEN b.chart_account_id ELSE t.chart_account_id END AS account_id
      FROM transactions t LEFT JOIN buckets b ON b.id = t.bucket_id
      WHERE t.user_id = ? AND t.status IN ('bucket', 'history') AND t.date BETWEEN ? AND ?`).all(userId, q.from, q.to) as
      { amount: number; gst: number; account_id: string }[];
    let collected = 0;
    let paid = 0;
    for (const r of rows) {
      const account = accounts.get(r.account_id);
      if (account === undefined) throw new Error(`reebooks: a line is coded to chart account ${r.account_id}, which is not in the chart`);
      const effect = gstEffect(account, r.amount, r.gst);
      collected += effect.collected;
      paid += effect.paid;
    }
    const left = db.prepare(`SELECT
        (SELECT COUNT(*) FROM transactions WHERE user_id = ? AND status = 'new' AND date BETWEEN ? AND ?) AS new_lines,
        (SELECT COUNT(*) FROM transactions WHERE user_id = ? AND status = 'unsure' AND date BETWEEN ? AND ?) AS unsure`)
      .get(userId, q.from, q.to, userId, q.from, q.to) as { new_lines: number; unsure: number };
    // Ledger history still in that covers part of the quarter, and the ledger bank accounts left out of those files.
    const ledgers = db.prepare(`SELECT left_out_json FROM imports WHERE user_id = ? AND kind = 'ledger' AND removed_at IS NULL
      AND period_from <= ? AND period_to >= ?`).all(userId, q.to, q.from) as { left_out_json: string }[];
    const ledgerAccountsLeftOut = [...new Set(ledgers.flatMap((l) => JSON.parse(l.left_out_json) as string[]))].sort();
    return {
      ...q, collected, paid, net: collected - paid, counted: rows.length, leftOutNew: left.new_lines, leftOutNotSure: left.unsure,
      ledgerAccountsLeftOut,
    };
  });
  return { year, quarters: out };
}
