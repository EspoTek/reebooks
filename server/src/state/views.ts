// Rows to API shapes, and the events that carry them to clients.
import type { DB } from '../db.ts';
import type {
  AttachmentView, BankAccountView, BucketView, ChartAccountView, Counts, DeletedRuleView, How, RuleView, ServerEvent,
  TransactionDetail, TransactionView,
} from '../types.ts';
import type { ChartAccount } from '../books/types.ts';
import { defaultGstKind } from '../books/xero-statement.ts';
import { notFound } from '../http/errors.ts';
import { labelOrNull } from './history.ts';

/**
 * The file types a browser shows by itself, served as exactly this type (GET /api/attachments/:id). Images and text are
 * sandboxed; a PDF is not, because Chrome's PDF viewer refuses a sandboxed document. Everything else downloads.
 */
export const OPENS_IN_BROWSER = new Map<string, { type: string; sandbox: boolean }>([
  ['application/pdf', { type: 'application/pdf', sandbox: false }],
  ['image/png', { type: 'image/png', sandbox: true }],
  ['image/jpeg', { type: 'image/jpeg', sandbox: true }],
  ['image/gif', { type: 'image/gif', sandbox: true }],
  ['image/webp', { type: 'image/webp', sandbox: true }],
  ['text/plain', { type: 'text/plain; charset=utf-8', sandbox: true }],
]);

export interface TransactionRow {
  id: string;
  user_id: string;
  bank_account_id: string;
  date: string;
  amount: number;
  description: string;
  balance: number | null;
  seq: number;
  source: 'csv' | 'feed' | 'ledger';
  import_id: string | null;
  provider_id: string | null;
  reference: string | null;
  chart_account_id: string | null;
  status: 'new' | 'bucket' | 'unsure' | 'history';
  bucket_id: string | null;
  gst_kind: 'gst' | 'none' | 'custom' | null;
  gst: number | null;
  note: string;
  question: string | null;
  kicked_at: number | null;
  rule_id: string | null;
  rule_seen: number;
  rules_exempt: number;
  created_at: number;
}

export interface BucketRow {
  id: string;
  user_id: string;
  chart_account_id: string;
  hue: number;
  position: number;
  created_at: number;
}

export interface RuleRow {
  id: string;
  user_id: string;
  position: number;
  terms_json: string;
  direction: 'in' | 'out' | 'any';
  bank_account_id: string | null;
  chart_account_id: string;
  gst_kind: 'gst' | 'none';
  created_at: number;
  deleted_at: number | null;
}

export interface BankAccountRow {
  id: string;
  user_id: string;
  name: string;
  position: number;
  created_at: number;
  feed_base_url: string | null;
  feed_token_enc: string | null;
  feed_account_id: string | null;
  feed_connected_at: number | null;
  feed_cursor: string | null;
  feed_last_sync_at: number | null;
  feed_last_error: string | null;
  feed_last_error_at: number | null;
  history_until: string | null;
}

export interface ChartRow {
  id: string;
  user_id: string;
  code: string | null;
  name: string;
  type: string;
  tax_code: string;
  description: string;
  position: number;
  created_at: number;
}

export interface AttachmentRow {
  id: string;
  user_id: string;
  transaction_id: string;
  name: string;
  content_type: string;
  size: number;
  created_at: number;
  deleted_at: number | null;
}

// ───── chart ─────

/** A chart row as the books' pure functions take it. */
export function chartAccountOf(c: Pick<ChartRow, 'code' | 'name' | 'type' | 'tax_code' | 'description'>): ChartAccount {
  return { code: c.code, name: c.name, type: c.type, taxCode: c.tax_code, description: c.description };
}

export function chartView(r: ChartRow, historyLines: number): ChartAccountView {
  return {
    id: r.id, code: r.code, name: r.name, type: r.type, taxCode: r.tax_code, description: r.description, position: r.position,
    defaultGst: defaultGstKind(chartAccountOf(r)), historyLines,
  };
}

export function chartRows(db: DB, userId: string): ChartRow[] {
  return db.prepare('SELECT * FROM chart_accounts WHERE user_id = ? ORDER BY position, name').all(userId) as unknown as ChartRow[];
}

export function chart(db: DB, userId: string): ChartAccountView[] {
  // How many ledger history lines are coded to each account (an account with none is not in the result: it has 0).
  const history = new Map((db.prepare(`SELECT chart_account_id AS id, COUNT(*) AS n FROM transactions
    WHERE user_id = ? AND status = 'history' GROUP BY chart_account_id`).all(userId) as { id: string; n: number }[]).map((h) => [h.id, h.n]));
  return chartRows(db, userId).map((r) => chartView(r, history.get(r.id) ?? 0));
}

// ───── bank accounts ─────

export function bankAccounts(db: DB, userId: string): BankAccountView[] {
  const rows = db.prepare(`SELECT b.*,
      (SELECT COUNT(*) FROM transactions t WHERE t.bank_account_id = b.id) AS lines,
      (SELECT COUNT(*) FROM transactions t WHERE t.bank_account_id = b.id AND t.status = 'new') AS to_sort,
      (SELECT COUNT(*) FROM transactions t WHERE t.bank_account_id = b.id AND t.source = 'csv') AS csv_lines
    FROM bank_accounts b WHERE b.user_id = ? ORDER BY b.position, b.created_at, b.id`).all(userId) as unknown as (BankAccountRow & { lines: number; to_sort: number; csv_lines: number })[];
  return rows.map((b) => ({
    id: b.id,
    name: b.name,
    position: b.position,
    lines: b.lines,
    toSort: b.to_sort,
    csvLines: b.csv_lines,
    feed: b.feed_base_url === null ? null : {
      baseUrl: b.feed_base_url,
      feedAccountId: b.feed_account_id!,
      connectedAt: b.feed_connected_at!,
      lastSyncAt: b.feed_last_sync_at,
      lastError: b.feed_last_error,
      lastErrorAt: b.feed_last_error_at,
    },
    historyUntil: b.history_until,
  }));
}

// ───── buckets ─────

export function buckets(db: DB, userId: string): BucketView[] {
  const rows = db.prepare(`SELECT b.*, c.code, c.name, c.type, c.tax_code, c.description,
      (SELECT COUNT(*) FROM transactions t WHERE t.bucket_id = b.id) AS lines
    FROM buckets b JOIN chart_accounts c ON c.id = b.chart_account_id
    WHERE b.user_id = ? ORDER BY b.position, b.created_at, b.id`).all(userId) as unknown as
    (BucketRow & Pick<ChartRow, 'code' | 'name' | 'type' | 'tax_code' | 'description'> & { lines: number })[];
  return rows.map((b) => ({
    id: b.id, chartAccountId: b.chart_account_id, code: b.code, name: b.name, hue: b.hue, position: b.position,
    defaultGst: defaultGstKind(chartAccountOf(b)), lines: b.lines,
  }));
}

// ───── rules ─────

export function ruleTerms(r: RuleRow): string[] {
  return JSON.parse(r.terms_json) as string[];
}

type RuleCountRow = RuleRow & { filed: number; unseen: number };
const RULE_COUNTS = `SELECT r.*,
    (SELECT COUNT(*) FROM transactions t WHERE t.rule_id = r.id) AS filed,
    (SELECT COUNT(*) FROM transactions t WHERE t.rule_id = r.id AND t.rule_seen = 0) AS unseen
  FROM rules r`;

function liveRuleView(r: RuleCountRow): RuleView {
  return {
    id: r.id, position: r.position, terms: ruleTerms(r), direction: r.direction, bankAccountId: r.bank_account_id,
    chartAccountId: r.chart_account_id, gstKind: r.gst_kind, filed: r.filed, unseen: r.unseen,
  };
}

function deletedRuleView(r: RuleRow): DeletedRuleView {
  return {
    id: r.id, terms: ruleTerms(r), direction: r.direction, bankAccountId: r.bank_account_id, chartAccountId: r.chart_account_id,
    gstKind: r.gst_kind, deletedAt: r.deleted_at!,
  };
}

/** A rule as lines it filed name it: the live rule, or the deleted rule as it was. */
export function anyRuleView(db: DB, ruleId: string): { rule: RuleView | DeletedRuleView; deleted: boolean } {
  const r = db.prepare(`${RULE_COUNTS} WHERE r.id = ?`).get(ruleId) as RuleCountRow | undefined;
  if (r === undefined) throw new Error(`reebooks: rule ${ruleId} that a line names is gone`);
  return r.deleted_at === null ? { rule: liveRuleView(r), deleted: false } : { rule: deletedRuleView(r), deleted: true };
}

/** The live rules in order. */
export function rules(db: DB, userId: string): RuleView[] {
  const rows = db.prepare(`${RULE_COUNTS} WHERE r.user_id = ? AND r.deleted_at IS NULL ORDER BY r.position, r.created_at, r.id`).all(userId) as unknown as RuleCountRow[];
  return rows.map(liveRuleView);
}

// ───── counts ─────

export function counts(db: DB, userId: string): Counts {
  const row = db.prepare(`SELECT
      (SELECT COUNT(*) FROM transactions WHERE user_id = ? AND rule_id IS NOT NULL AND rule_seen = 0) AS filed,
      (SELECT COUNT(*) FROM transactions WHERE user_id = ? AND status = 'unsure') AS unsure`).get(userId, userId) as { filed: number; unsure: number };
  return { filedByRulesUnseen: row.filed, notSure: row.unsure };
}

// ───── transactions ─────

/** A line with its file count and, while it is in a bucket, the bucket's chart account. */
export type TransactionRowWithCount = TransactionRow & { attachment_count: number; bucket_account_id: string | null };

export function transactionView(t: TransactionRowWithCount): TransactionView {
  return {
    id: t.id,
    bankAccountId: t.bank_account_id,
    date: t.date,
    amount: t.amount,
    description: t.description,
    balance: t.balance,
    source: t.source,
    reference: t.reference,
    status: t.status,
    bucketId: t.bucket_id,
    chartAccountId: t.status === 'bucket' ? t.bucket_account_id : t.chart_account_id,
    gstKind: t.gst_kind,
    gst: t.gst,
    note: t.note,
    question: t.question,
    kickedAt: t.kicked_at,
    ruleId: t.rule_id,
    ruleSeen: t.rule_seen === 1,
    rulesExempt: t.rules_exempt === 1,
    attachmentCount: t.attachment_count,
  };
}

/** The lines matching `where` (over alias t, with params), in `order`, as the API shows them. */
export function loadTransactions(db: DB, where: string, params: (string | number)[], order = 't.date, t.seq', limit?: number): TransactionView[] {
  const rows = db.prepare(`SELECT t.*,
      (SELECT COUNT(*) FROM attachments a WHERE a.transaction_id = t.id AND a.deleted_at IS NULL) AS attachment_count,
      (SELECT b.chart_account_id FROM buckets b WHERE b.id = t.bucket_id) AS bucket_account_id
    FROM transactions t WHERE ${where} ORDER BY ${order}${limit === undefined ? '' : ` LIMIT ${limit}`}`).all(...params) as unknown as TransactionRowWithCount[];
  return rows.map(transactionView);
}

export function ownTransactionRow(db: DB, userId: string, id: string): TransactionRow {
  const row = db.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ?').get(id, userId) as TransactionRow | undefined;
  if (row === undefined) throw notFound('transaction', id);
  return row;
}

export function attachmentView(a: AttachmentRow): AttachmentView {
  return {
    id: a.id, transactionId: a.transaction_id, name: a.name, contentType: a.content_type, size: a.size, createdAt: a.created_at,
    opens: OPENS_IN_BROWSER.has(a.content_type.toLowerCase()),
  };
}

function how(db: DB, t: TransactionRow): How {
  if (t.status === 'history') {
    if (t.import_id === null || t.chart_account_id === null) throw new Error(`reebooks: history line ${t.id} has no import or chart account`);
    return { by: 'ledger', importId: t.import_id, chartAccountId: t.chart_account_id };
  }
  if (t.status === 'new') return { by: 'nobody' };
  if (t.rule_id !== null) {
    const { rule, deleted } = anyRuleView(db, t.rule_id);
    return { by: 'rule', rule, ruleDeleted: deleted, seen: t.rule_seen === 1 };
  }
  return { by: 'hand' };
}

/** One line of this user's, with its files and how it got where it is. A 404 when it is not theirs. */
export function transactionDetail(db: DB, userId: string, id: string): TransactionDetail {
  const row = ownTransactionRow(db, userId, id);
  const view = loadTransactions(db, 't.id = ?', [id])[0]!;
  const files = db.prepare('SELECT * FROM attachments WHERE transaction_id = ? AND deleted_at IS NULL ORDER BY created_at, id').all(id) as unknown as AttachmentRow[];
  return { ...view, attachments: files.map(attachmentView), how: how(db, row) };
}

// ───── undo and events ─────

export const undoLabel = (db: DB, userId: string): string | null => labelOrNull(db, userId, 'undo');
export const redoLabel = (db: DB, userId: string): string | null => labelOrNull(db, userId, 'redo');

export const bankAccountsEvent = (db: DB, userId: string): ServerEvent => ({ type: 'bankAccounts', bankAccounts: bankAccounts(db, userId) });
export const bucketsEvent = (db: DB, userId: string): ServerEvent => ({ type: 'buckets', buckets: buckets(db, userId) });
export const chartEvent = (db: DB, userId: string): ServerEvent => ({ type: 'chart', chart: chart(db, userId) });
export const rulesEvent = (db: DB, userId: string): ServerEvent => ({ type: 'rules', rules: rules(db, userId) });
export const countsEvent = (db: DB, userId: string): ServerEvent => ({ type: 'counts', counts: counts(db, userId) });
export const undoEvent = (db: DB, userId: string): ServerEvent => ({ type: 'undo', label: undoLabel(db, userId), redoLabel: redoLabel(db, userId) });

/** The events after lines arrived or changed outside a step (an import, a feed sync, a ledger import removed). */
export function linesChangedEvents(db: DB, userId: string, ids: string[]): ServerEvent[] {
  return [bankAccountsEvent(db, userId), bucketsEvent(db, userId), rulesEvent(db, userId), countsEvent(db, userId), { type: 'transactions', ids }];
}
