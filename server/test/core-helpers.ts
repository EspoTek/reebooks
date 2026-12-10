// Shared by the core-*.test.ts files: an app on an in-memory database, signed in as its owner, with helpers for the
// requests the web app makes. Every person, shop and amount in here is invented.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { openMemoryDb, type DB } from '../src/db.ts';
import { filesDir, type Config } from '../src/config.ts';
import type { Ctx } from '../src/context.ts';
import { createHub } from '../src/events.ts';
import { buildApp } from '../src/http/app.ts';
import { createClaimToken } from '../src/auth/tokens.ts';
import { formatAmount } from '../src/books/money.ts';
import type { Action, ServerEvent, StateSnapshot } from '../src/types.ts';
import { mkdirSync } from 'node:fs';

export const PUBLIC_URL = 'http://reebooks.test';
export const fixture = (name: string): Buffer => readFileSync(new URL(`fixtures/${name}`, import.meta.url));

export interface TestApp {
  app: FastifyInstance;
  ctx: Ctx;
  db: DB;
}

export async function makeApp(fetchImpl: typeof fetch = async () => { throw new Error('test: no network'); }): Promise<TestApp> {
  const db = openMemoryDb();
  const dataDir = mkdtempSync(join(tmpdir(), 'reebooks-data-'));
  mkdirSync(filesDir(dataDir));
  const config: Config = { dataDir, secretKey: randomBytes(32), host: '127.0.0.1', port: 0, publicUrl: PUBLIC_URL };
  const webDir = mkdtempSync(join(tmpdir(), 'reebooks-web-'));
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>reebooks</title>');
  const ctx: Ctx = { db, config, hub: createHub(), webDir, fetch: fetchImpl, version: '0.0.0-test' };
  const app = await buildApp(ctx, false);
  return { app, ctx, db };
}

export function sessionCookie(res: LightMyRequestResponse): string {
  const c = res.cookies.find((x) => x.name === 'reebooks_session');
  if (c === undefined) throw new Error(`no session cookie in response ${res.statusCode}: ${res.body}`);
  return `reebooks_session=${c.value}`;
}

/** Claim the server as its owner. Returns the session cookie header and the user id. */
export async function owner(t: TestApp): Promise<{ cookie: string; userId: string }> {
  const { token } = createClaimToken(t.db);
  const res = await t.app.inject({
    method: 'POST', url: '/api/auth/owner', headers: { origin: PUBLIC_URL },
    payload: { claim: token, name: 'Sam Owner', email: 'sam@example.test', password: 'correct horse battery' },
  });
  if (res.statusCode !== 200) throw new Error(`owner claim failed: ${res.body}`);
  return { cookie: sessionCookie(res), userId: res.json().id };
}

/** A same-origin request as the web app makes it. */
export function call(t: TestApp, cookie: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  return t.app.inject({ method, url, headers: { cookie, origin: PUBLIC_URL }, ...(payload === undefined ? {} : { payload }) });
}

/** A multipart upload: files (field, filename, content type, body) and text fields. */
export function upload(t: TestApp, cookie: string, url: string, files: { field: string; filename: string; type: string; body: Buffer | string }[], fields: Record<string, string> = {}) {
  const boundary = `----reebooks${randomUUID()}`;
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const f of files) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.filename}"\r\nContent-Type: ${f.type}\r\n\r\n`));
    parts.push(Buffer.isBuffer(f.body) ? f.body : Buffer.from(f.body));
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return t.app.inject({
    method: 'POST', url, payload: Buffer.concat(parts),
    headers: { cookie, origin: PUBLIC_URL, 'content-type': `multipart/form-data; boundary=${boundary}` },
  });
}

/** One invented bank line: date YYYY-MM-DD, signed cents, the bank's text. */
export type Line = [date: string, amount: number, description: string];

/** A CommBank CSV statement of these lines (given oldest first), in the bank's exact shape: newest first, no header, signed amounts and balances. */
export function commbankCsv(opening: number, lines: Line[]): string {
  let balance = opening;
  const rows = lines.map(([date, amount, description]) => {
    balance += amount;
    const signed = (c: number) => (c < 0 ? formatAmount(c) : `+${formatAmount(c)}`);
    return `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)},"${signed(amount)}","${description}","${signed(balance)}"`;
  });
  return rows.reverse().join('\n') + '\n';
}

export interface World {
  t: TestApp;
  cookie: string;
  userId: string;
  /** The chart account id by name. */
  account: (name: string) => string;
  bankId: string;
  act: (label: string, ...actions: Action[]) => Promise<ServerEvent[]>;
  actFails: (status: number, ...actions: Action[]) => Promise<string>;
  undo: () => Promise<{ undone: string }>;
  redo: () => Promise<{ redone: string }>;
  state: () => Promise<StateSnapshot>;
  importCsv: (text: string, filename?: string) => Promise<LightMyRequestResponse>;
  /** The line's row by its bank text. */
  line: (description: string) => Record<string, unknown>;
  lineId: (description: string) => string;
}

/** An owner with the sample chart and one empty bank account, "Everyday". */
export async function world(fetchImpl?: typeof fetch): Promise<World> {
  const t = await makeApp(fetchImpl);
  const { cookie, userId } = await owner(t);
  const chart = await upload(t, cookie, '/api/imports/chart', [{ field: 'file', filename: 'chart.csv', type: 'text/csv', body: fixture('xero-chart-sample.csv') }]);
  assert.equal(chart.statusCode, 200, chart.body);
  const bank = await call(t, cookie, 'POST', '/api/bank-accounts', { name: 'Everyday' });
  assert.equal(bank.statusCode, 200, bank.body);
  const account = (name: string) => {
    const r = t.db.prepare('SELECT id FROM chart_accounts WHERE name = ?').get(name) as { id: string } | undefined;
    if (r === undefined) throw new Error(`no chart account ${name}`);
    return r.id;
  };
  const act = async (label: string, ...actions: Action[]) => {
    const res = await call(t, cookie, 'POST', '/api/actions', { label, place: { screen: 'test' }, actions });
    assert.equal(res.statusCode, 200, res.body);
    return res.json().events as ServerEvent[];
  };
  const actFails = async (status: number, ...actions: Action[]) => {
    const res = await call(t, cookie, 'POST', '/api/actions', { label: 'should fail', place: {}, actions });
    assert.equal(res.statusCode, status, res.body);
    return res.json().error as string;
  };
  const undo = async () => {
    const res = await call(t, cookie, 'POST', '/api/undo');
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  };
  const redo = async () => {
    const res = await call(t, cookie, 'POST', '/api/redo');
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  };
  const state = async () => (await call(t, cookie, 'GET', '/api/state')).json() as StateSnapshot;
  const bankId = bank.json().id as string;
  const importCsv = (text: string, filename = 'statement.csv') =>
    upload(t, cookie, `/api/bank-accounts/${bankId}/imports/csv`, [{ field: 'file', filename, type: 'text/csv', body: text }]);
  const line = (description: string) => {
    const r = t.db.prepare('SELECT * FROM transactions WHERE description = ?').get(description);
    if (r === undefined) throw new Error(`no line ${description}`);
    return r as Record<string, unknown>;
  };
  return { t, cookie, userId, account, bankId, act, actFails, undo, redo, state, importCsv, line, lineId: (d) => line(d)['id'] as string };
}

export const pick = (r: Record<string, unknown>, ...cols: string[]) => Object.fromEntries(cols.map((c) => [c, r[c]]));
