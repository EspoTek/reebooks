// The Up feed client against the virtual bank over real HTTP on an ephemeral port, and against the spec's own
// example transactions (server/test/fixtures/up/spec-transactions.json).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { UpError, UpResponseError, upAccounts, upSync, type FeedLine } from '../src/feed/up.ts';
import { step, type Bank } from '../../virtual-bank/api.ts';
import { loadScenario, parseScenario, txState, type Scenario } from '../../virtual-bank/scenario.ts';
import { startVirtualBank, type RunningBank } from '../../virtual-bank/server.ts';

const SHOP = new URL('../../virtual-bank/scenarios/shop.json', import.meta.url).pathname;
const SPEC_EXAMPLES = new URL('./fixtures/up/spec-transactions.json', import.meta.url);

async function withBank(scenario: Scenario, fn: (b: RunningBank) => Promise<void>): Promise<void> {
  const running = await startVirtualBank({ scenario, port: 0 });
  try {
    await fn(running);
  } finally {
    await running.close();
  }
}

function sync(b: RunningBank, cursor: string | null, f: typeof fetch = fetch) {
  return upSync({ baseUrl: b.baseUrl, token: b.token, accountId: b.bank.scenario.account.id, cursor, fetch: f });
}

/** fetch that counts the requests it passes on. */
function counting(): { fetch: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  return { urls, fetch: (input, init) => (urls.push(String(input)), fetch(input, init)) };
}

/** Step the bank through its whole script, syncing every `every` steps with the cursor carried over. */
async function runThrough(b: RunningBank, every: number): Promise<{ seen: Map<string, FeedLine>; syncs: number }> {
  const bank: Bank = b.bank;
  const seen = new Map<string, FeedLine>();
  let cursor: string | null = null;
  let syncs = 0;
  let steps = 0;
  let more = true;
  while (more) {
    more = step(bank);
    steps++;
    if (more && steps % every !== 0) continue;
    const res = await sync(b, cursor);
    syncs++;
    const now = Date.parse(bank.now);
    for (const line of res.lines) {
      const t = bank.scenario.transactions.find((x) => x.id === line.providerId);
      assert.ok(t !== undefined, `unknown id ${line.providerId}`);
      assert.equal(txState(t, now), 'settled', `${line.description} handed over at ${bank.now} while not settled`);
      assert.equal(line.amount, t.settles?.amount, `${line.description} at its settled amount`);
      const before = seen.get(line.providerId);
      if (before !== undefined) assert.deepEqual(line, before, 'a line seen again is the same line');
      seen.set(line.providerId, line);
    }
    for (let i = 1; i < res.lines.length; i++) {
      assert.ok((res.lines[i - 1]?.date ?? '') <= (res.lines[i]?.date ?? ''), 'oldest first');
    }
    cursor = res.cursor;
  }
  return { seen, syncs };
}

test('a full run of the shop scenario ends with exactly the settled transactions, each once', async () => {
  const scenario = loadScenario(SHOP);
  const settledIds = scenario.transactions.filter((t) => t.settles !== null).map((t) => t.id).sort();
  for (const every of [1, 3, 7]) {
    await withBank(loadScenario(SHOP), async (b) => {
      const { seen, syncs } = await runThrough(b, every);
      assert.deepEqual([...seen.keys()].sort(), settledIds, `syncing every ${every} steps (${syncs} syncs): none missed, none extra`);
    });
  }
});

test('the late settler, the changed amount, the vanishing hold, dates and descriptions', async () => {
  const s = loadScenario(SHOP);
  const byDesc = (d: string, msg: string | null = null) => {
    const t = s.transactions.find((x) => x.description === d && (msg === null || x.message === msg));
    assert.ok(t !== undefined, d);
    return t;
  };
  await withBank(s, async (b) => {
    const { seen } = await runThrough(b, 1);
    const line = (id: string) => {
      const l = seen.get(id);
      assert.ok(l !== undefined, `line ${id}`);
      return l;
    };
    // Held for six days across the daylight-saving change, through dozens of syncs, then settled.
    const storage = line(byDesc('Bolt Self Storage').id);
    assert.deepEqual([storage.date, storage.amount], ['2026-10-05', -12900]);
    // A fuel pre-authorisation held at $100.00 that settled at $63.40.
    const fuel = s.transactions.filter((t) => t.description === 'Fuel Stop').map((t) => line(t.id));
    assert.deepEqual(fuel.map((l) => l.amount), [-6340, -7190]);
    // A van-hire bond that was held and then released never reaches the books.
    const bond = s.transactions.find((t) => t.vanishesAt !== null);
    assert.ok(bond !== undefined && !seen.has(bond.id));
    // A payout at 00:40 local time on 7 October (13:40 UTC on the 6th) is dated the 7th, as the bank states it.
    const payout = s.transactions.find((t) => t.createdAt === '2026-10-07T00:40:00+11:00');
    assert.ok(payout !== undefined);
    assert.equal(line(payout.id).date, '2026-10-07');
    // Descriptions: name, then the bank's raw text when it adds anything, then the payment message.
    assert.equal(line(byDesc('Lucy Tran', 'Wages wk ending 27 Sep').id).description, 'Lucy Tran · Wages wk ending 27 Sep');
    assert.equal(line(byDesc('Lucy Tran', 'Bought 3x GameCube controllers').id).description, 'Lucy Tran · Bought 3x GameCube controllers');
    assert.equal(line(byDesc('Bolt Self Storage').id).description, 'Bolt Self Storage · BOLT SELF STORAGE PRESTON');
    assert.equal(line(byDesc('Citypower Energy').id).description, 'Citypower Energy');
    const foreign = s.transactions.find((t) => t.foreignAmount !== null && t.amount < 0);
    assert.ok(foreign !== undefined);
    assert.equal(line(foreign.id).amount, foreign.settles?.amount, 'a foreign purchase comes through in AUD cents');
  });
});

test('paging: every page is followed and nothing is lost or repeated', async () => {
  const shop = JSON.parse(readFileSync(SHOP, 'utf8')) as Scenario;
  const template = shop.transactions[1];
  assert.ok(template !== undefined);
  const transactions = Array.from({ length: 250 }, (_, i) => {
    const at = new Date(Date.parse('2026-09-21T09:00:00+10:00') + i * 60_000).toISOString().replace('.000Z', '+00:00');
    return { ...template, id: `tx-${String(i).padStart(3, '0')}`, createdAt: at, message: `line ${i}`, amount: -(i + 1), settles: { at, amount: -(i + 1) } };
  });
  const scenario = parseScenario({ ...shop, transactions }, 'paging scenario');
  await withBank(scenario, async (b) => {
    while (step(b.bank));
    const c = counting();
    const res = await sync(b, null, c.fetch);
    assert.equal(c.urls.length, 3, '100 + 100 + 50');
    assert.deepEqual(res.lines.map((l) => l.providerId), transactions.map((t) => t.id), 'all 250, oldest first');
    // A later sync starts from the newest seen and only fetches what is new.
    const again = await sync(b, res.cursor, c.fetch);
    assert.deepEqual(again.lines.map((l) => l.providerId), ['tx-249']);
  });
});

test('accounts: id, name, type, ownership and the available balance in cents', async () => {
  await withBank(loadScenario(SHOP), async (b) => {
    const s = b.bank.scenario;
    const before = await upAccounts({ baseUrl: b.baseUrl, token: b.token, fetch });
    assert.deepEqual(before, [{ id: s.account.id, name: 'Shop account', type: 'TRANSACTIONAL', ownership: 'INDIVIDUAL', balance: s.account.openingBalance }]);
    step(b.bank); // a held coffee comes off the available balance
    const after = await upAccounts({ baseUrl: b.baseUrl, token: b.token, fetch });
    assert.equal(after[0]?.balance, s.account.openingBalance - 520);
  });
});

test('a wrong token is an error that says so', async () => {
  await withBank(loadScenario(SHOP), async (b) => {
    const err = await upAccounts({ baseUrl: b.baseUrl, token: 'up:demo:wrong', fetch }).then(
      () => assert.fail('expected a rejection'),
      (e: unknown) => e,
    );
    assert.ok(err instanceof UpError);
    assert.equal(err.status, 401);
    assert.match(err.message, /HTTP 401\. Not Authorized: The request was not authenticated/);
    await assert.rejects(upSync({ baseUrl: b.baseUrl, token: 'nope', accountId: b.bank.scenario.account.id, cursor: null, fetch }), /HTTP 401/);
  });
});

test('a malformed response is an error naming the field', async () => {
  await withBank(loadScenario(SHOP), async (b) => {
    for (let i = 0; i < 20; i++) step(b.bank);
    /** fetch that hands back the bank's answer with one field removed. */
    const without = (mutate: (body: { data: { attributes: Record<string, unknown> }[] }) => void): typeof fetch => async (input, init) => {
      const r = await fetch(input, init);
      const body = (await r.json()) as { data: { attributes: Record<string, unknown> }[] };
      mutate(body);
      return new Response(JSON.stringify(body), { status: r.status, headers: r.headers });
    };
    await assert.rejects(
      sync(b, null, without((body) => delete body.data[2]?.attributes.createdAt)),
      (e: unknown) => e instanceof UpResponseError && /data\[2\]\.attributes\.createdAt/.test(e.message),
    );
    await assert.rejects(
      sync(b, null, without((body) => ((body.data[0] as { attributes: { amount: object } }).attributes.amount = { currencyCode: 'AUD', value: '-5.20', valueInBaseUnits: '-520' }))),
      /data\[0\]\.attributes\.amount\.valueInBaseUnits/,
    );
    await assert.rejects(
      upAccounts({ baseUrl: b.baseUrl, token: b.token, fetch: without((body) => delete (body.data[0] as unknown as { attributes: Record<string, unknown> }).attributes.balance) }),
      /data\[0\]\.attributes\.balance/,
    );
  });
});

test('a next link off the API root is refused rather than sent the token', async () => {
  await withBank(loadScenario(SHOP), async (b) => {
    for (let i = 0; i < 20; i++) step(b.bank);
    const elsewhere: typeof fetch = async (input, init) => {
      const r = await fetch(input, init);
      const body = (await r.json()) as { links: { next: string | null } };
      body.links.next = 'https://example.com/api/v1/accounts/x/transactions';
      return new Response(JSON.stringify(body), { status: r.status, headers: r.headers });
    };
    await assert.rejects(sync(b, null, elsewhere), /links\.next "https:\/\/example\.com.*" is not under/);
  });
});

test("the spec's own example transactions: held left out, dates as the bank states them, texts combined", async () => {
  const body = readFileSync(SPEC_EXAMPLES, 'utf8');
  const urls: string[] = [];
  const fake: typeof fetch = async (input) => {
    urls.push(String(input));
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const res = await upSync({ baseUrl: 'https://api.up.com.au/api/v1', token: 't', accountId: 'acc', cursor: null, fetch: fake });
  assert.deepEqual(res.lines, [
    // Settled 2026-11-28T04:00:00+11:00, which is still the 27th in UTC: the bank's own date is kept.
    { providerId: '5832dbcd-3d69-451a-99ca-2c2eec8a1538', date: '2026-11-28', amount: -10792, description: 'Warung Bebek Bengil · WARUNG BEBEK, UBUD INDONES' },
    { providerId: '2bb615fa-d366-43e9-a91d-928968c15497', date: '2026-11-30', amount: -5998, description: 'David Taylor · Money for the pizzas last night.' },
  ]);
  // The Spotify charge is still held, so the cursor stays on its createdAt and the next sync asks from a second before.
  assert.deepEqual(JSON.parse(res.cursor), { since: '2026-11-28T06:31:08+11:00' });
  assert.equal(urls[0], 'https://api.up.com.au/api/v1/accounts/acc/transactions?page%5Bsize%5D=100');
  await upSync({ baseUrl: 'https://api.up.com.au/api/v1', token: 't', accountId: 'acc', cursor: res.cursor, fetch: fake });
  assert.equal(new URL(urls[1] ?? '').searchParams.get('filter[since]'), '2026-11-27T19:31:07Z');
  assert.match(urls[1] ?? '', /filter%5Bsince%5D=2026-11-27T19%3A31%3A07Z/);
});

test('an empty account gives a cursor that starts from the beginning next time', async () => {
  const shop = JSON.parse(readFileSync(SHOP, 'utf8')) as Scenario;
  await withBank(parseScenario({ ...shop, transactions: [] }, 'empty'), async (b) => {
    const res = await sync(b, null);
    assert.deepEqual(res.lines, []);
    assert.deepEqual(JSON.parse(res.cursor), { since: null });
    assert.deepEqual((await sync(b, res.cursor)).lines, []);
  });
  await assert.rejects(upSync({ baseUrl: 'http://x/api/v1', token: 't', accountId: 'a', cursor: '{"since":"yesterday"}', fetch }), /is not one upSync wrote/);
});
