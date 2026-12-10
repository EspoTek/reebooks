// Boot: config, database, the live-update hub, the HTTP server, the owner claim link on first start, and the bank
// feed poll.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { createHub } from './events.ts';
import { buildApp } from './http/app.ts';
import { createClaimToken } from './auth/tokens.ts';
import { userCount } from './auth/routes.ts';
import { POLL_MS, syncAllFeeds } from './imports/feed.ts';
import type { Ctx } from './context.ts';

// src/index.ts and the bundled dist/server.mjs both sit one level below server/, so these resolve the same from either.
const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

const { version } = JSON.parse(readFileSync(here('../package.json'), 'utf8')) as { version: unknown };
if (typeof version !== 'string') throw new Error('reebooks: server/package.json has no version');

const config = loadConfig();
const db = openDb(config.dataDir);
const ctx: Ctx = { db, config, hub: createHub(), webDir: here('../../web'), fetch, version };

const app = await buildApp(ctx, {
  level: 'info',
  // The query string is left out of request logs: the owner's claim link carries a token there.
  serializers: { req: (req: { method: string; url: string }) => ({ method: req.method, url: req.url.split('?')[0] }) },
});

if (userCount(db) === 0) {
  const { token } = createClaimToken(db);
  app.log.info(`Open ${config.publicUrl}/?claim=${token} to create the owner account.`);
}

await app.listen({ host: config.host, port: config.port });

// Feeds are polled every five minutes. A failed sync is recorded on its bank account (the app shows it) and logged.
let polling: Promise<void> | null = null;
const poll = () => {
  if (polling !== null) return;
  polling = syncAllFeeds(ctx, (bankAccountId, err) => app.log.error({ err, bankAccountId }, 'feed sync failed'))
    .finally(() => { polling = null; });
};
const pollTimer = setInterval(poll, POLL_MS);
poll();

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  app.log.info(`${signal}: shutting down`);
  clearInterval(pollTimer);
  await app.close();
  if (polling !== null) await polling;
  db.close();
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
