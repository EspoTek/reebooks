// The owner claim link: a one-time token printed at first start. Only its hash is stored.
import type { DB } from '../db.ts';
import { hashToken, newToken } from '../crypto.ts';
import { HttpError } from '../http/errors.ts';

export const CLAIM_TTL = 24 * 60 * 60_000;

/** The one-time link that lets the first person create the owner account. Any earlier link stops working. */
export function createClaimToken(db: DB): { token: string; expiresAt: number } {
  const token = newToken('rc');
  const now = Date.now();
  db.prepare("DELETE FROM tokens WHERE kind = 'claim'").run();
  db.prepare("INSERT INTO tokens (token_hash, kind, created_at, expires_at) VALUES (?, 'claim', ?, ?)").run(hashToken(token), now, now + CLAIM_TTL);
  return { token, expiresAt: now + CLAIM_TTL };
}

/** Use up a claim token. Throws a 403 when it is unknown or expired. Call inside the owner-creating transaction. */
export function consumeClaimToken(db: DB, token: string): void {
  const row = db.prepare("SELECT expires_at FROM tokens WHERE token_hash = ? AND kind = 'claim'").get(hashToken(token)) as { expires_at: number } | undefined;
  if (row === undefined || row.expires_at <= Date.now()) {
    throw new HttpError(403, 'This setup link is not valid any more; restart the server to get a new one in its log.');
  }
  db.prepare("DELETE FROM tokens WHERE kind = 'claim'").run();
}
