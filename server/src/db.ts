// The database: one SQLite file. The schema below is the contract between the server modules.
//
// Money is integer cents, signed, positive is money in; GST is positive cents. Dates are 'YYYY-MM-DD' text.
//
// Ownership of writes:
//   state/ (sorting, as undoable steps)  buckets (and rules filing lines on arrival), rules, the sorting columns of transactions (status, bucket_id,
//                                        gst_kind, gst, note, question, kicked_at, rule_id, rule_seen, rules_exempt),
//                                        attachments.deleted_at, history
//   books/import.ts and feed sync        chart_accounts, transactions (new lines, rules filing them on arrival, and
//                                        ledger history), bank_accounts.history_until, imports
//   api/ and auth/                       users, sessions, tokens, recovery_codes, bank_accounts, attachments (upload), exports
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

export type DB = DatabaseSync;

/** One step of the schema: SQL, or a function for a step that needs code (it runs in the same transaction). */
export type Migration = string | ((db: DB) => void);

export const MIGRATIONS: Migration[] = [
  `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );

  -- Browser sign-ins (cookie). Only the token hash is stored.
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    user_agent TEXT NOT NULL
  );

  -- The one-time owner setup link printed at first start. Only the token hash is stored.
  CREATE TABLE tokens (
    token_hash TEXT PRIMARY KEY,
    kind       TEXT NOT NULL CHECK (kind IN ('claim')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  -- The accountant's chart of accounts, from Xero's chart CSV. Bank-type accounts have no code. position: file order.
  CREATE TABLE chart_accounts (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code        TEXT,
    name        TEXT NOT NULL,
    type        TEXT NOT NULL,
    tax_code    TEXT NOT NULL,
    description TEXT NOT NULL,
    position    INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    UNIQUE (user_id, name)
  );

  -- A bank account the owner's money moves through. A feed connection is all four feed_ columns or none of them.
  -- history_until: the last day covered by imported ledger history (lines on or before it come only from the ledger).
  CREATE TABLE bank_accounts (
    id                TEXT PRIMARY KEY,
    user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    position          INTEGER NOT NULL,
    created_at        INTEGER NOT NULL,
    feed_base_url     TEXT,
    feed_token_enc    TEXT,                  -- encrypted with the server key (crypto.ts encryptSecret)
    feed_account_id   TEXT,
    feed_connected_at INTEGER,
    feed_cursor       TEXT,                  -- what the feed client gave back after the last sync; NULL before the first
    feed_last_sync_at INTEGER,               -- the last sync that worked
    feed_last_error   TEXT,                  -- why the last sync failed; NULL once one works
    feed_last_error_at INTEGER,
    history_until     TEXT,
    UNIQUE (user_id, name),
    CHECK ((feed_base_url IS NULL) = (feed_token_enc IS NULL) AND (feed_base_url IS NULL) = (feed_account_id IS NULL)
           AND (feed_base_url IS NULL) = (feed_connected_at IS NULL))
  );

  -- A bucket: the coloured square of one chart account, exactly one per account, made the first time a line is filed
  -- under the account. Its name, code and default GST are the account's. It stays when its last line leaves (so the
  -- hue stays the account's); undoing the step that made it removes it. Belongs to the owner, not to a bank account.
  -- position orders the squares 0..n-1.
  CREATE TABLE buckets (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chart_account_id TEXT NOT NULL REFERENCES chart_accounts(id),
    hue              INTEGER NOT NULL CHECK (hue >= 0 AND hue < 360),
    position         INTEGER NOT NULL,
    created_at       INTEGER NOT NULL,
    UNIQUE (user_id, chart_account_id)
  );

  -- Bank rules, written by hand. terms_json: JSON array of texts that must all appear in the description (any case).
  -- A deleted rule is kept (deleted_at) so the lines it filed can still say which rule it was. position orders the
  -- live rules 0..n-1; the first match wins.
  CREATE TABLE rules (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position         INTEGER NOT NULL,
    terms_json       TEXT NOT NULL,
    direction        TEXT NOT NULL CHECK (direction IN ('in', 'out', 'any')),
    bank_account_id  TEXT REFERENCES bank_accounts(id),
    chart_account_id TEXT NOT NULL REFERENCES chart_accounts(id),
    gst_kind         TEXT NOT NULL CHECK (gst_kind IN ('gst', 'none')),
    created_at       INTEGER NOT NULL,
    deleted_at       INTEGER
  );

  -- What was imported: a chart, a bank statement CSV into one bank account, or one bank account's lines from a ledger.
  -- removed_at: a ledger import taken out again (its lines are deleted).
  CREATE TABLE imports (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL CHECK (kind IN ('chart', 'csv', 'ledger')),
    filename        TEXT NOT NULL,
    bank_account_id TEXT REFERENCES bank_accounts(id) ON DELETE CASCADE,
    lines           INTEGER NOT NULL,        -- lines added (chart: accounts in the file)
    period_from     TEXT,                    -- csv: the file's first and last dates; ledger: the report's first day, and the
    period_to       TEXT,                    --   date of this bank account's last line in it (where its history ends)
    ledger_account  TEXT,                    -- ledger: the ledger's name for the bank account
    opening         INTEGER,                 -- ledger: the bank account's balance before the period, and after it
    closing         INTEGER,
    left_out_json   TEXT,                    -- ledger: JSON array of the ledger's bank accounts left out of the same file
    created_at      INTEGER NOT NULL,
    removed_at      INTEGER,
    CHECK ((kind = 'chart') = (bank_account_id IS NULL)),
    CHECK ((kind = 'ledger') = (left_out_json IS NOT NULL)),
    CHECK ((kind = 'ledger') = (ledger_account IS NOT NULL AND opening IS NOT NULL AND closing IS NOT NULL))
  );

  -- One bank line. seq orders an account's lines that share a date, oldest first (lines sort by date, then seq).
  -- source: 'csv' (balance set, import_id the import), 'feed' (provider_id the feed's id), 'ledger' (history, import_id
  -- the ledger import, chart_account_id where the ledger coded it, reference kept).
  -- status: 'new' (to sort), 'bucket' (sorted, by hand or by a rule), 'unsure' (Not sure, with question), 'history'.
  CREATE TABLE transactions (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bank_account_id  TEXT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
    date             TEXT NOT NULL,
    amount           INTEGER NOT NULL,
    description      TEXT NOT NULL,
    balance          INTEGER,
    seq              INTEGER NOT NULL,
    source           TEXT NOT NULL CHECK (source IN ('csv', 'feed', 'ledger')),
    import_id        TEXT REFERENCES imports(id),
    provider_id      TEXT,
    reference        TEXT,
    chart_account_id TEXT REFERENCES chart_accounts(id),
    status           TEXT NOT NULL CHECK (status IN ('new', 'bucket', 'unsure', 'history')),
    bucket_id        TEXT REFERENCES buckets(id),
    gst_kind         TEXT CHECK (gst_kind IN ('gst', 'none', 'custom')),
    gst              INTEGER CHECK (gst >= 0),
    note             TEXT NOT NULL,
    question         TEXT,
    kicked_at        INTEGER,
    rule_id          TEXT REFERENCES rules(id),
    rule_seen        INTEGER NOT NULL CHECK (rule_seen IN (0, 1)),
    rules_exempt     INTEGER NOT NULL CHECK (rules_exempt IN (0, 1)),
    created_at       INTEGER NOT NULL,
    CHECK ((source = 'csv') = (balance IS NOT NULL)),
    CHECK ((source = 'feed') = (provider_id IS NOT NULL)),
    CHECK ((source = 'feed') = (import_id IS NULL)),
    CHECK ((source = 'ledger') = (status = 'history')),
    CHECK ((status = 'history') = (chart_account_id IS NOT NULL)),
    CHECK ((status = 'history') = (reference IS NOT NULL)),
    CHECK ((status = 'bucket') = (bucket_id IS NOT NULL)),
    CHECK ((status IN ('bucket', 'history')) = (gst_kind IS NOT NULL AND gst IS NOT NULL)),
    CHECK ((status = 'unsure') = (question IS NOT NULL)),
    CHECK (rule_id IS NULL OR status = 'bucket'),
    CHECK (kicked_at IS NULL OR status = 'new')
  );
  CREATE INDEX transactions_account ON transactions (bank_account_id, status, date, seq);
  CREATE INDEX transactions_user_status ON transactions (user_id, status, date);
  CREATE INDEX transactions_bucket ON transactions (bucket_id, date);
  CREATE INDEX transactions_rule ON transactions (rule_id);
  CREATE UNIQUE INDEX transactions_provider ON transactions (bank_account_id, provider_id) WHERE provider_id IS NOT NULL;

  -- Files attached to a transaction; the file itself is <dataDir>/files/<id>. Deleting one sets deleted_at (so undo
  -- can bring it back) and keeps the file.
  CREATE TABLE attachments (
    id             TEXT PRIMARY KEY,
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    transaction_id TEXT NOT NULL REFERENCES transactions(id),
    name           TEXT NOT NULL,
    content_type   TEXT NOT NULL,
    size           INTEGER NOT NULL,
    created_at     INTEGER NOT NULL,
    deleted_at     INTEGER
  );
  CREATE INDEX attachments_transaction ON attachments (transaction_id);

  -- Each export for the accountant.
  CREATE TABLE exports (
    id                TEXT PRIMARY KEY,
    user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bank_account_id   TEXT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
    date_from         TEXT NOT NULL,
    date_to           TEXT NOT NULL,
    coded_rows        INTEGER NOT NULL,
    uncoded_rows      INTEGER NOT NULL,
    transactions      INTEGER NOT NULL,
    history_left_out  INTEGER NOT NULL,
    created_at        INTEGER NOT NULL
  );

  -- The undo and redo lists (src/state/history.ts). changes_json: what the step changed (src/state/step.ts);
  -- place_json: where the app was when the step was taken, stored for the app and never read here.
  CREATE TABLE history (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    list         TEXT NOT NULL CHECK (list IN ('undo', 'redo')),
    label        TEXT NOT NULL,
    place_json   TEXT NOT NULL,
    changes_json TEXT NOT NULL,
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX history_user ON history (user_id, list, id);
  `,

  // 2 (2026-12-11, ported from reemail): optional two-step sign-in with an authenticator app (auth/twostep.ts).
  `
  ALTER TABLE users ADD COLUMN totp_secret TEXT;        -- the app's secret, encrypted with the server key; NULL: two-step sign-in is off
  ALTER TABLE users ADD COLUMN totp_last_step INTEGER;  -- the 30-second step of the last code accepted, so a code works once
  -- One-time recovery codes for when the phone is lost. Only the hash is kept. A used code stays, with used_at set, so
  -- typing it again can be told apart from a mistyped one.
  CREATE TABLE recovery_codes (
    code_hash TEXT PRIMARY KEY,
    user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    used_at   INTEGER
  );
  `,
];

/** Run one migration (inside the caller's transaction). */
export function runMigration(db: DB, m: Migration): void {
  if (typeof m === 'string') db.exec(m);
  else m(db);
}

export const DB_FILE = 'reebooks.sqlite';

export function openDb(dataDir: string): DB {
  const db = new DatabaseSync(join(dataDir, DB_FILE));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

/** An in-memory database with the full schema, for tests. */
export function openMemoryDb(): DB {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

export function migrate(db: DB): void {
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (version > MIGRATIONS.length) throw new Error(`reebooks: the database is at schema version ${version}, newer than this server knows (${MIGRATIONS.length})`);
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    runMigration(db, MIGRATIONS[v]!);
    db.exec(`PRAGMA user_version = ${v + 1}`);
    db.exec('COMMIT');
  }
}

/** Run fn in a transaction. node:sqlite is synchronous, so fn must be too. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
