// Sorting: actions as one undo step, undo and redo (ported from reemail's state/actions.ts).
import type { DB } from '../db.ts';
import { tx } from '../db.ts';
import type { Action, Changes, GstChoice, RuleFields, ServerEvent } from '../types.ts';
import type { Hub } from '../events.ts';
import { HttpError, notFound } from '../http/errors.ts';
import { gstFor, type GstKind } from '../books/money.ts';
import { defaultGstKind } from '../books/xero-statement.ts';
import { Step, StuckStep, revert, type Touched } from './step.ts';
import { clearList, drop, latestOrNull, push, type List } from './history.ts';
import { accountBucket, type InsertBucket } from './buckets.ts';
import { runRules } from './rules.ts';
import {
  bankAccountsEvent, bucketsEvent, chartAccountOf, countsEvent, ownTransactionRow, rulesEvent, undoEvent,
  type AttachmentRow, type ChartRow, type RuleRow, type TransactionRow,
} from './views.ts';

/** The most JSON a step's place may hold (bytes). */
const PLACE_MAX = 1024;

export type Place = Record<string, unknown>;

/** A line the owner may sort: anything but ledger history, which is read-only. */
function sortableLine(db: DB, userId: string, id: string): TransactionRow {
  const t = ownTransactionRow(db, userId, id);
  if (t.status === 'history') {
    throw new HttpError(400, 'This line is ledger history, as it was coded in Xero, so it cannot be changed here. Remove the ledger import if it needs replacing.');
  }
  return t;
}

function requireBucket(db: DB, userId: string, id: string): void {
  if (db.prepare('SELECT 1 FROM buckets WHERE id = ? AND user_id = ?').get(id, userId) === undefined) throw notFound('bucket', id);
}

function ownLiveRule(db: DB, userId: string, id: string): RuleRow {
  const row = db.prepare('SELECT * FROM rules WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(id, userId) as RuleRow | undefined;
  if (row === undefined) throw notFound('rule', id);
  return row;
}

function ownChartAccount(db: DB, userId: string, id: string): ChartRow {
  const row = db.prepare('SELECT * FROM chart_accounts WHERE id = ? AND user_id = ?').get(id, userId) as ChartRow | undefined;
  if (row === undefined) throw notFound('chart account', id);
  return row;
}

function requireBankAccount(db: DB, userId: string, id: string): void {
  if (db.prepare('SELECT 1 FROM bank_accounts WHERE id = ? AND user_id = ?').get(id, userId) === undefined) throw notFound('bank account', id);
}

function requireFreeRuleId(db: DB, id: string): void {
  if (db.prepare('SELECT 1 FROM rules WHERE id = ?').get(id) !== undefined) throw new HttpError(409, `The id ${id} is already taken; make up a new one.`);
}

function trimmed(value: string, what: string): string {
  const out = value.trim();
  if (out === '') throw new HttpError(400, `The ${what} cannot be blank.`);
  return out;
}

/** The GST kind and cents for a line. A custom amount out of range is a FormatError with the books' own sentence (422). */
function gstCols(choice: GstChoice, amount: number): { gst_kind: GstKind; gst: number } {
  return { gst_kind: choice.kind, gst: gstFor(choice.kind, amount, choice.kind === "custom" ? choice.cents : null) };
}

/** The ids of the rows of a positioned table in their order (live rules only). */
function order(db: DB, userId: string, table: 'buckets' | 'rules'): string[] {
  const live = table === 'rules' ? 'AND deleted_at IS NULL' : '';
  return (db.prepare(`SELECT id FROM ${table} WHERE user_id = ? ${live} ORDER BY position, created_at, id`).all(userId) as { id: string }[]).map((r) => r.id);
}

/** Give the rows positions 0..n-1 in this order, recording each one that changes in the step. */
function renumber(db: DB, step: Step, table: 'buckets' | 'rules', ids: string[]): void {
  ids.forEach((id, position) => {
    const { position: was } = db.prepare(`SELECT position FROM ${table} WHERE id = ?`).get(id) as { position: number };
    if (was !== position) step.update(table, id, { position });
  });
}

function move(db: DB, step: Step, userId: string, table: 'buckets' | 'rules', id: string, position: number): void {
  const ids = order(db, userId, table).filter((x) => x !== id);
  if (position > ids.length) {
    throw new HttpError(400, `There are ${ids.length + 1} ${table}, so the position must be from 0 to ${ids.length}.`);
  }
  ids.splice(position, 0, id);
  renumber(db, step, table, ids);
}

/** A rule's fields, checked and cleaned for storing. */
function ruleCols(db: DB, userId: string, f: RuleFields): Record<string, string | null> {
  const terms = f.terms.map((t) => trimmed(t, 'text a rule looks for'));
  ownChartAccount(db, userId, f.chartAccountId);
  if (f.bankAccountId !== null) requireBankAccount(db, userId, f.bankAccountId);
  return { terms_json: JSON.stringify(terms), direction: f.direction, bank_account_id: f.bankAccountId, chart_account_id: f.chartAccountId, gst_kind: f.gstKind };
}

/** What a line goes back to when it returns to the sorting queue. */
const BACK_TO_NEW = { status: 'new', bucket_id: null, gst_kind: null, gst: null, question: null, kicked_at: null, rule_id: null, rule_seen: 0 };

function applyOne(db: DB, step: Step, userId: string, a: Action): void {
  const now = Date.now();
  const insertBucket: InsertBucket = (row) => step.insert('buckets', row);
  switch (a.type) {
    case 'sort': {
      const t = sortableLine(db, userId, a.transactionId);
      const account = ownChartAccount(db, userId, a.chartAccountId);
      const bucketId = accountBucket(db, userId, account.id, insertBucket);
      step.update('transactions', t.id, {
        status: 'bucket', bucket_id: bucketId, ...gstCols(a.gst ?? { kind: defaultGstKind(chartAccountOf(account)) }, t.amount),
        question: null, kicked_at: null, rule_id: null, rule_seen: 0,
      });
      return;
    }
    case 'setGst': {
      const t = sortableLine(db, userId, a.transactionId);
      if (t.status !== 'bucket') throw new HttpError(400, 'This line is not in a bucket yet; put it in one to give it GST.');
      step.update('transactions', t.id, gstCols(a.gst, t.amount));
      return;
    }
    case 'unsort': {
      const t = sortableLine(db, userId, a.transactionId);
      // Pulled out of a rule's filing: no rule files it again.
      step.update('transactions', t.id, { ...BACK_TO_NEW, ...(t.rule_id !== null ? { rules_exempt: 1 } : {}) });
      return;
    }
    case 'notSure': {
      const t = sortableLine(db, userId, a.transactionId);
      step.update('transactions', t.id, {
        status: 'unsure', bucket_id: null, gst_kind: null, gst: null, question: a.question.trim(), kicked_at: null, rule_id: null, rule_seen: 0,
        ...(t.rule_id !== null ? { rules_exempt: 1 } : {}),
      });
      return;
    }
    case 'kick': {
      const t = sortableLine(db, userId, a.transactionId);
      if (t.status !== 'new') throw new HttpError(400, 'Only a line still to sort can be put at the end of the queue.');
      step.update('transactions', t.id, { kicked_at: now });
      return;
    }
    case 'setNote': {
      const t = sortableLine(db, userId, a.transactionId);
      step.update('transactions', t.id, { note: a.note.trim() });
      return;
    }
    case 'moveBucket':
      requireBucket(db, userId, a.bucketId);
      move(db, step, userId, 'buckets', a.bucketId, a.position);
      return;
    case 'addRule':
      requireFreeRuleId(db, a.id);
      step.insert('rules', {
        id: a.id, user_id: userId, position: order(db, userId, 'rules').length, ...ruleCols(db, userId, a), created_at: now, deleted_at: null,
      });
      runRules(db, userId, null, (id, cols) => step.update('transactions', id, cols), insertBucket);
      return;
    case 'editRule':
      ownLiveRule(db, userId, a.ruleId);
      step.update('rules', a.ruleId, ruleCols(db, userId, a));
      runRules(db, userId, null, (id, cols) => step.update('transactions', id, cols), insertBucket);
      return;
    case 'moveRule':
      ownLiveRule(db, userId, a.ruleId);
      move(db, step, userId, 'rules', a.ruleId, a.position);
      return;
    case 'deleteRule':
      ownLiveRule(db, userId, a.ruleId);
      step.update('rules', a.ruleId, { deleted_at: now });
      renumber(db, step, 'rules', order(db, userId, 'rules'));
      return;
    case 'seeFilings':
      for (const id of a.transactionIds) {
        const t = ownTransactionRow(db, userId, id);
        if (t.rule_id === null) throw new HttpError(400, 'One of these lines was not filed by a rule (it may have been moved since); load the list again.');
        if (t.rule_seen === 0) step.update('transactions', id, { rule_seen: 1 });
      }
      return;
    case 'deleteAttachment': {
      const f = db.prepare('SELECT * FROM attachments WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(a.attachmentId, userId) as AttachmentRow | undefined;
      if (f === undefined) throw notFound('file', a.attachmentId);
      step.update('attachments', f.id, { deleted_at: now });
      return;
    }
  }
}

export function eventsFor(db: DB, userId: string, touched: Touched): ServerEvent[] {
  const events: ServerEvent[] = [];
  if (touched.transactions.size > 0 || touched.buckets) events.push(bankAccountsEvent(db, userId), bucketsEvent(db, userId));
  if (touched.transactions.size > 0 || touched.rules) events.push(rulesEvent(db, userId), countsEvent(db, userId));
  if (touched.transactions.size > 0) events.push({ type: 'transactions', ids: [...touched.transactions] });
  return events;
}

function requireSmallPlace(place: Place): void {
  if (Buffer.byteLength(JSON.stringify(place)) > PLACE_MAX) throw new HttpError(400, `The place is more than ${PLACE_MAX} bytes of JSON, which is the most a step can keep.`);
}

/**
 * Apply actions in one transaction as one undo step, then broadcast what changed. A step empties the redo list.
 * Actions that change nothing make no step, so undo still takes back the step before.
 */
export function applyActions(db: DB, hub: Hub, userId: string, label: string, place: Place, actions: Action[]): Changes {
  requireSmallPlace(place);
  const touched = tx(db, () => {
    const step = new Step(db);
    for (const a of actions) applyOne(db, step, userId, a);
    const changes = step.changes();
    if (changes.length > 0) {
      clearList(db, userId, 'redo');
      push(db, userId, 'undo', label.trim(), place, changes);
    }
    return step.touched;
  });
  const events = [...eventsFor(db, userId, touched), undoEvent(db, userId)];
  hub.publish(userId, events);
  return { events };
}

/**
 * Take back the latest step of one list and put what that changed on the other. A step whose every change has been
 * changed again since changes nothing: it leaves its list all the same, nothing goes on the other list, and the label
 * says so.
 */
function takeBack(db: DB, hub: Hub, userId: string, from: List): { label: string; place: Place; events: ServerEvent[] } {
  try {
    return takeBackOnce(db, hub, userId, from);
  } catch (err) {
    if (!(err instanceof StuckStep)) throw err;
    // It can never be taken back, so it leaves the list: otherwise it would block every step before it.
    const entry = latestOrNull(db, userId, from);
    if (entry === null) throw new Error('reebooks: a stuck step vanished from its list');
    drop(db, entry.id);
    hub.publish(userId, [undoEvent(db, userId)]);
    const verb = from === 'undo' ? 'Undo' : 'Redo';
    throw new HttpError(409, `${verb} cannot take back "${entry.label}", because ${err.message}. It has left the ${from} list, so ${from} now goes on to the step before it.`);
  }
}

function takeBackOnce(db: DB, hub: Hub, userId: string, from: List): { label: string; place: Place; events: ServerEvent[] } {
  const to: List = from === 'undo' ? 'redo' : 'undo';
  const { label, place, touched } = tx(db, () => {
    const entry = latestOrNull(db, userId, from);
    if (entry === null) throw new HttpError(409, from === 'undo' ? 'There is nothing to undo.' : 'There is nothing to redo.');
    const step = revert(db, entry.changes);
    drop(db, entry.id);
    const changes = step.changes();
    if (changes.length > 0) push(db, userId, to, entry.label, entry.place, changes);
    const label = changes.length > 0 ? entry.label
      : `${entry.label} (it had all changed since, so nothing was ${from === 'undo' ? 'put back' : 'done again'})`;
    return { label, place: entry.place, touched: step.touched };
  });
  const events = [...eventsFor(db, userId, touched), undoEvent(db, userId)];
  hub.publish(userId, events);
  return { label, place, events };
}

export function undo(db: DB, hub: Hub, userId: string): Changes & { undone: string; place: Place } {
  const { label, place, events } = takeBack(db, hub, userId, 'undo');
  return { undone: label, place, events };
}

export function redo(db: DB, hub: Hub, userId: string): Changes & { redone: string; place: Place } {
  const { label, place, events } = takeBack(db, hub, userId, 'redo');
  return { redone: label, place, events };
}
