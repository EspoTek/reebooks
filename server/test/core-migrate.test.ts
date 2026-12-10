// Schema migrations: a database at an older version opens at the newest with its rows intact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate, runMigration } from '../src/db.ts';
import { userView } from '../src/auth/routes.ts';

test('a version-1 database (before two-step sign-in) migrates with its owner, sessions and books intact', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('BEGIN');
  runMigration(db, MIGRATIONS[0]!);
  db.exec('PRAGMA user_version = 1');
  db.exec('COMMIT');
  db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u1', 'sam@example.test', 'Sam Owner', 'scrypt$1$1$1$x$y', 1)").run();
  db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES ('s1', 'u1', 1, 9e12, 'test')").run();
  db.prepare("INSERT INTO bank_accounts (id, user_id, name, position, created_at) VALUES ('b1', 'u1', 'Everyday', 0, 1)").run();

  migrate(db);

  assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, MIGRATIONS.length);
  assert.deepEqual({ ...db.prepare('SELECT id, email, name, totp_secret, totp_last_step FROM users').get() },
    { id: 'u1', email: 'sam@example.test', name: 'Sam Owner', totp_secret: null, totp_last_step: null });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n, 1);
  assert.equal((db.prepare("SELECT name FROM bank_accounts WHERE id = 'b1'").get() as { name: string }).name, 'Everyday');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM recovery_codes').get() as { n: number }).n, 0);
  assert.deepEqual(userView(db, 'u1'), { id: 'u1', email: 'sam@example.test', name: 'Sam Owner', twoStep: null }, 'two-step sign-in starts off');
});
