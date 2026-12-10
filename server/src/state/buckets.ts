// A chart account's bucket, which is what gives the account its colour: there is exactly one per account, made the
// first time the account holds a line. That is when the owner files one under it (inside the sorting step, so undo
// takes it away again), when a rule does as lines arrive, or when ledger history coded to it is brought in (both
// outside any step). Nobody makes, names or deletes one by hand.
import type { DB } from '../db.ts';
import { newId } from '../crypto.ts';
import { huesInUse, pickHue } from './hues.ts';
import type { Row } from './step.ts';

/** How a new bucket row is written: through the undo step, or straight to the table. */
export type InsertBucket = (row: Row & { id: string }) => void;

/** Write a bucket row straight to the table, for lines filed by rules as they arrive (not an undo step). */
export const insertBucketNow = (db: DB): InsertBucket => (row) => {
  const names = Object.keys(row);
  db.prepare(`INSERT INTO buckets (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((n) => row[n]!));
};

/** The id of the chart account's bucket, made with a hue picked for it, after the other squares, when it has none. */
export function accountBucket(db: DB, userId: string, chartAccountId: string, insert: InsertBucket): string {
  const found = db.prepare('SELECT id FROM buckets WHERE user_id = ? AND chart_account_id = ?').get(userId, chartAccountId) as { id: string } | undefined;
  if (found !== undefined) return found.id;
  const { next } = db.prepare('SELECT COALESCE(MAX(position) + 1, 0) AS next FROM buckets WHERE user_id = ?').get(userId) as { next: number };
  const id = newId();
  insert({ id, user_id: userId, chart_account_id: chartAccountId, hue: pickHue(huesInUse(db, userId)), position: next, created_at: Date.now() });
  return id;
}
