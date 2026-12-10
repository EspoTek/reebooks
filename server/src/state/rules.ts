// Bank rules: written by hand by the owner, never guessed. A rule matches a line when every one of its texts appears in
// the bank's description (any case), the direction fits, and it is for the line's bank account or for every account.
// The live rules are tried in order and the first match files the line.
//
// Rules run on lines still to sort ('new') that the owner has not pulled out of a rule's filing (rules_exempt): as
// lines arrive (CSV import, feed sync), and on every such line when a rule is added or edited. They never touch a line
// the owner sorted, a Not sure line or a history line.
import type { DB } from '../db.ts';
import { gstFor } from '../books/money.ts';
import { accountBucket, insertBucketNow, type InsertBucket } from './buckets.ts';
import { ruleTerms, type RuleRow, type TransactionRow } from './views.ts';

export interface RuleConditions {
  terms: string[];
  direction: 'in' | 'out' | 'any';
  bankAccountId: string | null;
}

type Line = Pick<TransactionRow, 'amount' | 'description' | 'bank_account_id'>;

export function ruleMatches(rule: RuleConditions, line: Line): boolean {
  if (rule.bankAccountId !== null && rule.bankAccountId !== line.bank_account_id) return false;
  if (rule.direction === 'in' && !(line.amount > 0)) return false;
  if (rule.direction === 'out' && !(line.amount < 0)) return false;
  const text = line.description.toLowerCase();
  return rule.terms.every((term) => text.includes(term.toLowerCase()));
}

export function conditionsOf(r: RuleRow): RuleConditions {
  return { terms: ruleTerms(r), direction: r.direction, bankAccountId: r.bank_account_id };
}

/** The live rules in order. */
export function liveRuleRows(db: DB, userId: string): RuleRow[] {
  return db.prepare('SELECT * FROM rules WHERE user_id = ? AND deleted_at IS NULL ORDER BY position, created_at, id').all(userId) as unknown as RuleRow[];
}

/** The first of these rules that matches the line, or null when none does (the line stays to sort). */
export function firstMatchOrNull<R extends RuleConditions>(rules: R[], line: Line): R | null {
  for (const r of rules) if (ruleMatches(r, line)) return r;
  return null;
}

/** The columns a rule sets on a line it files into bucketId (the bucket of the rule's chart account). */
function filedCols(rule: RuleRow, bucketId: string, amount: number): Record<string, string | number | null> {
  return {
    status: 'bucket', bucket_id: bucketId, gst_kind: rule.gst_kind, gst: gstFor(rule.gst_kind, amount, null),
    rule_id: rule.id, rule_seen: 0, kicked_at: null,
  };
}

/** Lines rules may file: still to sort and not pulled out of a filing. `t` is the transactions alias. */
export const RULES_MAY_FILE = "t.status = 'new' AND t.rules_exempt = 0";

/**
 * Run the live rules over lines rules may file, among `ids` (lines that just arrived) or every such line of the
 * user's when ids is null. `write` makes each change and `insertBucket` makes the bucket of an account that has none:
 * straight to the table on arrival, through the undo step when a rule changed. Returns the ids of the lines filed.
 */
export function runRules(
  db: DB, userId: string, ids: string[] | null, write: (id: string, cols: Record<string, string | number | null>) => void, insertBucket: InsertBucket,
): string[] {
  const rules = liveRuleRows(db, userId);
  if (rules.length === 0) return [];
  const candidates = (ids === null
    ? db.prepare(`SELECT * FROM transactions t WHERE t.user_id = ? AND ${RULES_MAY_FILE}`).all(userId)
    : db.prepare(`SELECT * FROM transactions t WHERE t.user_id = ? AND ${RULES_MAY_FILE} AND t.id IN (SELECT value FROM json_each(?))`).all(userId, JSON.stringify(ids))
  ) as unknown as TransactionRow[];
  const conditions = rules.map((r) => ({ ...conditionsOf(r), row: r }));
  const filed: string[] = [];
  for (const line of candidates) {
    const match = firstMatchOrNull(conditions, line);
    if (match === null) continue;
    write(line.id, filedCols(match.row, accountBucket(db, userId, match.row.chart_account_id, insertBucket), line.amount));
    filed.push(line.id);
  }
  return filed;
}

/** Run the rules on lines that just arrived, outside any undo step. Returns how many were filed. */
export function fileArrivals(db: DB, userId: string, ids: string[]): string[] {
  return runRules(db, userId, ids, (id, cols) => {
    const names = Object.keys(cols);
    db.prepare(`UPDATE transactions SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE id = ?`).run(...names.map((n) => cols[n]!), id);
  }, insertBucketNow(db));
}
