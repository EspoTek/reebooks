// Feed wiring against the virtual bank in this repo, which speaks Up's API: connect, sync, dedupe, rules on arrival,
// and a failure recorded on the account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { call, commbankCsv, world } from './core-helpers.ts';
import { loadScenario, counts, ms } from '../../virtual-bank/scenario.ts';
import { startVirtualBank } from '../../virtual-bank/server.ts';
import { step } from '../../virtual-bank/api.ts';
import type { BankAccountView } from '../src/types.ts';

const SHOP = fileURLToPath(new URL('../../virtual-bank/scenarios/shop.json', import.meta.url));

test('a bank account connected to the virtual bank syncs its settled lines once each, through the rules', async (t) => {
  const scenario = loadScenario(SHOP);
  const bank = await startVirtualBank({ scenario, port: 0 });
  t.after(() => bank.close().catch(() => undefined));
  const w = await world(fetch);
  const feedBody = { baseUrl: bank.baseUrl, token: bank.token, feedAccountId: scenario.account.id };

  const offered = await call(w.t, w.cookie, 'POST', '/api/feed/accounts', { baseUrl: bank.baseUrl, token: bank.token });
  assert.equal(offered.statusCode, 200, offered.body);
  assert.equal(offered.json()[0].id, scenario.account.id);
  const wrong = await call(w.t, w.cookie, 'POST', '/api/feed/accounts', { baseUrl: bank.baseUrl, token: 'up:wrong' });
  assert.equal(wrong.statusCode, 502);

  await w.act('Rule', { type: 'addRule', id: 'rule-coffee-01', terms: ['coffee'], direction: 'out', bankAccountId: null, chartAccountId: w.account('Purchases'), gstKind: 'gst' });
  const connected = await call(w.t, w.cookie, 'POST', `/api/bank-accounts/${w.bankId}/feed`, { ...feedBody, feedAccountId: 'not-an-account' });
  assert.equal(connected.statusCode, 422);
  const ok = await call(w.t, w.cookie, 'POST', `/api/bank-accounts/${w.bankId}/feed`, feedBody);
  assert.equal(ok.statusCode, 200, ok.body);
  const view = ok.json() as BankAccountView;
  assert.equal(view.feed!.lastError, null);
  assert.equal(view.feed!.feedAccountId, scenario.account.id);
  assert.equal(JSON.stringify(view).includes(bank.token), false, 'the token is never sent back');

  while (step(bank.bank));
  const sync = async () => {
    const res = await call(w.t, w.cookie, 'POST', `/api/bank-accounts/${w.bankId}/feed/sync`);
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  };
  await sync();
  const settled = counts(scenario, ms(bank.bank.now)).settled;
  const held = w.t.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE source = 'feed'").get()!['n'];
  assert.equal(held, settled);
  const again = await sync();
  assert.equal(again.added, 0, 'a second sync adds nothing');
  assert.equal(w.t.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE source = 'feed'").get()!['n'], settled, 'lines the feed sends again are recognised by their feed id');
  const filed = w.t.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE rule_id = 'rule-coffee-01'").get()!['n'] as number;
  assert.ok(filed > 0, 'the coffee rule filed the coffees as they arrived');

  const csv = await w.importCsv(commbankCsv(0, [['2026-08-01', 100, 'x']]));
  assert.equal(csv.statusCode, 409);

  await bank.close();
  const failed = await call(w.t, w.cookie, 'POST', `/api/bank-accounts/${w.bankId}/feed/sync`);
  assert.equal(failed.statusCode, 502);
  assert.match(failed.json().error, /^The feed sync failed: /);
  const after = (await w.state()).bankAccounts[0]!;
  assert.match(after.feed!.lastError!, /^The last sync with the feed failed: /);
  assert.equal(typeof after.feed!.lastErrorAt, 'number');

  const off = await call(w.t, w.cookie, 'DELETE', `/api/bank-accounts/${w.bankId}/feed`);
  assert.equal(off.json().feed, null);
  assert.equal(w.t.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE source = 'feed'").get()!['n'], settled, 'its lines stay');
});

test('an account holding CSV lines takes no feed', async () => {
  const w = await world(async () => { throw new Error('the feed is never asked'); });
  await w.importCsv(commbankCsv(0, [['2026-08-01', 100, 'x']]));
  const res = await call(w.t, w.cookie, 'POST', `/api/bank-accounts/${w.bankId}/feed`, { baseUrl: 'https://feed.test/api/v1', token: 't', feedAccountId: 'a' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error, 'Everyday holds 1 lines from CSV statements, so it cannot also take a feed. Add a new bank account for the feed.');
});
