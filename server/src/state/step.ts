// One step of the undo history: what a batch of sorting actions changed, or what an undo or a redo changed, so it can
// be taken back exactly. Actions, undo and redo all record what they change in this one format (ported from reemail).
//
// Each touched row is recorded once, in first-touch order:
//   update  the columns the step changed, with their value before the step and after it
//   insert  a row the step inserted, as it was at the end of the step
//   delete  a row the step deleted, as it was before the step
// Taking a step back (revert) works through its changes backwards. An update puts a column's earlier value back only
// while the column still holds the value the step gave it: a column something else has changed since keeps that newer
// value. A row the step inserted is deleted; a row it deleted comes back.
// Undo reverts the latest step and records what that changed as a step on the redo list; redo reverts that in turn.
//
// Imports and feed syncs are not steps: they add lines (and file some by rules) outside the history. So a row a step
// inserted can have gained references since:
//   - a rule a later import filed lines with: taking it away is refused with a sentence, never done by cutting them;
//   - the bucket of an account a later import filed lines under: it stays (it is that account's one bucket, and those
//     lines are in it), and the rest of the step is taken back.
// The other way round, putting back a bucket the step took away is refused when a later import has made the account
// a bucket of its own since, because an account has exactly one.
import type { DB } from '../db.ts';

export type Table = 'transactions' | 'buckets' | 'rules' | 'attachments';
export type Val = string | number | null;
export type Row = Record<string, Val>;

export type Change =
  | { op: 'update'; table: Table; id: string; cols: Record<string, [before: Val, after: Val]> }
  | { op: 'insert'; table: Table; row: Row }
  | { op: 'delete'; table: Table; row: Row };

/** Which rows a step (or its undo or redo) touched, for the events sent to clients. */
export interface Touched {
  /** Transactions changed, including those whose attachments changed. */
  transactions: Set<string>;
  buckets: boolean;
  rules: boolean;
}

export function noneTouched(): Touched {
  return { transactions: new Set(), buckets: false, rules: false };
}

function touch(touched: Touched, table: Table, id: string, row: Row): void {
  if (table === 'transactions') touched.transactions.add(id);
  else if (table === 'buckets') touched.buckets = true;
  else if (table === 'rules') touched.rules = true;
  else touched.transactions.add(row['transaction_id'] as string);
}

function readRow(db: DB, table: Table, id: string): Row | undefined {
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Row | undefined;
}

/** A row a step recorded must still be there: these tables' rows are only deleted through steps (ledger history,
 *  which a ledger import's removal deletes, is never touched by a step). */
function existingRow(db: DB, table: Table, id: string): Row {
  const row = readRow(db, table, id);
  if (row === undefined) throw new Error(`reebooks: the ${table} row ${id} that a step recorded is gone`);
  return row;
}

function writeCols(db: DB, table: Table, id: string, cols: Row): void {
  const names = Object.keys(cols);
  db.prepare(`UPDATE ${table} SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE id = ?`).run(...names.map((n) => cols[n]!), id);
}

function insertRow(db: DB, table: Table, row: Row): void {
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((n) => row[n]!));
}

/**
 * A recorded step that can never be taken back, because an import has since filed lines with a bucket or a rule the
 * step made. The message says why, as the end of a sentence.
 */
export class StuckStep extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'StuckStep';
  }
}

const bucketHoldsLines = (db: DB, id: string): boolean => db.prepare('SELECT 1 FROM transactions WHERE bucket_id = ?').get(id) !== undefined;

/** Refuse to delete a bucket or a rule that rows still point at (see the file comment). */
function requireUnreferenced(db: DB, table: Table, id: string): void {
  if (table === 'buckets') {
    // revert() leaves a bucket that holds lines where it is, so reaching here with one is a bug.
    if (bucketHoldsLines(db, id)) throw new Error(`reebooks: bucket ${id} is being deleted while lines are in it`);
  } else if (table === 'rules') {
    if (db.prepare('SELECT 1 FROM transactions WHERE rule_id = ?').get(id) !== undefined) {
      throw new StuckStep('that rule has filed lines since, as statements came in; delete the rule instead, and its lines stay where they are');
    }
  } else {
    throw new Error(`reebooks: ${table} rows are never deleted by a step`);
  }
}

export class Step {
  readonly touched = noneTouched();
  private readonly db: DB;
  private readonly order: string[] = [];
  private readonly before = new Map<string, { table: Table; id: string; cols: Row }>();
  private readonly inserted = new Map<string, { table: Table; id: string }>();
  private readonly deleted = new Map<string, { table: Table; row: Row }>();

  constructor(db: DB) {
    this.db = db;
  }

  private first(key: string): void {
    if (!this.order.includes(key)) this.order.push(key);
  }

  update(table: Table, id: string, cols: Row): void {
    const key = `${table}:${id}`;
    if (!this.inserted.has(key)) {
      const current = readRow(this.db, table, id);
      if (current === undefined) throw new Error(`reebooks: step update on missing ${table} row ${id}`);
      let rec = this.before.get(key);
      if (rec === undefined) this.before.set(key, (rec = { table, id, cols: {} }));
      for (const c of Object.keys(cols)) if (!(c in rec.cols)) rec.cols[c] = current[c]!;
      this.first(key);
    }
    writeCols(this.db, table, id, cols);
    touch(this.touched, table, id, existingRow(this.db, table, id));
  }

  insert(table: Table, row: Row & { id: string }): void {
    const key = `${table}:${row.id}`;
    insertRow(this.db, table, row);
    this.inserted.set(key, { table, id: row.id });
    this.first(key);
    touch(this.touched, table, row.id, row);
  }

  remove(table: Table, id: string): void {
    const key = `${table}:${id}`;
    const current = readRow(this.db, table, id);
    if (current === undefined) throw new Error(`reebooks: step delete of missing ${table} row ${id}`);
    requireUnreferenced(this.db, table, id);
    this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    touch(this.touched, table, id, current);
    if (this.inserted.delete(key)) {
      this.order.splice(this.order.indexOf(key), 1);
      return;
    }
    const rec = this.before.get(key);
    this.before.delete(key);
    this.deleted.set(key, { table, row: { ...current, ...rec?.cols } });
    this.first(key);
  }

  /** What the step changed, in the order the rows were first touched. Empty when it changed nothing. */
  changes(): Change[] {
    const out: Change[] = [];
    for (const key of this.order) {
      const ins = this.inserted.get(key);
      const del = this.deleted.get(key);
      const rec = this.before.get(key);
      if (ins !== undefined) out.push({ op: 'insert', table: ins.table, row: existingRow(this.db, ins.table, ins.id) });
      else if (del !== undefined) out.push({ op: 'delete', table: del.table, row: del.row });
      else if (rec !== undefined) {
        const now = existingRow(this.db, rec.table, rec.id);
        const cols: Record<string, [Val, Val]> = {};
        for (const [c, was] of Object.entries(rec.cols)) if (now[c] !== was) cols[c] = [was, now[c]!];
        if (Object.keys(cols).length > 0) out.push({ op: 'update', table: rec.table, id: rec.id, cols });
      }
    }
    return out;
  }
}

/**
 * Take a recorded step back, working through its changes backwards (so a deleted bucket is back before its lines
 * point at it again). Returns the new step that records what this changed: empty when everything the step changed has
 * changed again since.
 */
export function revert(db: DB, changes: Change[]): Step {
  const step = new Step(db);
  for (const c of [...changes].reverse()) {
    if (c.op === 'update') {
      const current = existingRow(db, c.table, c.id);
      const back: Row = {};
      for (const [col, [before, after]] of Object.entries(c.cols)) if (current[col] === after) back[col] = before;
      if (Object.keys(back).length > 0) step.update(c.table, c.id, back);
    } else if (c.op === 'insert') {
      const id = c.row['id'] as string;
      // The account's bucket stays while lines a later import filed are in it (see the file comment).
      if (c.table === 'buckets' && bucketHoldsLines(db, id)) continue;
      step.remove(c.table, id);
    } else {
      if (c.table === 'buckets' && db.prepare('SELECT 1 FROM buckets WHERE user_id = ? AND chart_account_id = ?').get(c.row['user_id']!, c.row['chart_account_id']!) !== undefined) {
        throw new StuckStep('a rule has filed lines under that account since, as statements came in');
      }
      step.insert(c.table, c.row as Row & { id: string });
    }
  }
  return step;
}
