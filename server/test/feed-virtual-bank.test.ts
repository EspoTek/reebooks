// The virtual bank against Up's published spec: every body it sends validates against the matching schema in
// .dev/real/up/openapi.json, at every moment of the shop scenario. Also the scenario logic and the /control/ clock.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Ajv, type ValidateFunction } from 'ajv';
import { clockStatus, handleApi, newBank, step, type Bank, type Reply } from '../../virtual-bank/api.ts';
import { loadScenario, moments, parseScenario, txState } from '../../virtual-bank/scenario.ts';
import { startVirtualBank } from '../../virtual-bank/server.ts';

const SPEC_PATH = new URL('../../.dev/real/up/openapi.json', import.meta.url);
const SHOP = new URL('../../virtual-bank/scenarios/shop.json', import.meta.url).pathname;
const NEEDS_SPEC = existsSync(SPEC_PATH) ? false : "skipped: needs Up's spec at .dev/real/up/openapi.json, which is not on this machine";
const BASE = 'http://127.0.0.1:1/api/v1';

// ------------------------------------------------------------------------------------------------------------------
// Up's schemas as Ajv validators. The spec is OpenAPI 3.0, whose `nullable: true` is not JSON Schema, so it is turned
// into a null alternative. Every object that lists its properties is also closed (additionalProperties: false), so a
// field the virtual bank invents or misspells fails here instead of passing as an extra.

function toJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toJsonSchema);
  if (node === null || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'nullable' || k === 'example' || k.startsWith('x-')) continue;
    if (k === '$ref' && typeof v === 'string') {
      out[k] = v.replace('#/components/schemas/', 'up#/$defs/');
      continue;
    }
    out[k] = k === 'properties' ? Object.fromEntries(Object.entries(v as object).map(([p, s]) => [p, toJsonSchema(s)])) : toJsonSchema(v);
  }
  if (out.type === 'object' && out.properties !== undefined && out.additionalProperties === undefined) out.additionalProperties = false;
  if ((node as { nullable?: unknown }).nullable === true) return { anyOf: [out, { type: 'null' }] };
  return out;
}

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function validators(): (name: string) => ValidateFunction {
  const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as { components: { schemas: Record<string, unknown> } };
  const ajv = new Ajv({ allErrors: true, strict: true });
  ajv.addFormat('date-time', (s: string) => RFC3339.test(s) && !Number.isNaN(Date.parse(s)));
  ajv.addFormat('date', /^\d{4}-\d{2}-\d{2}$/);
  ajv.addFormat('uri', (s: string) => URL.canParse(s));
  ajv.addFormat('int64', { type: 'number', validate: (n: number) => Number.isSafeInteger(n) });
  ajv.addFormat('float', { type: 'number', validate: () => true });
  ajv.addSchema({ $id: 'up', $defs: toJsonSchema(spec.components.schemas) });
  return (name) => {
    const v = ajv.getSchema(`up#/$defs/${name}`);
    if (v === undefined) throw new Error(`openapi.json has no schema ${name}`);
    return v;
  };
}

function assertValid(v: ValidateFunction, body: unknown, what: string): void {
  if (!v(body)) assert.fail(`${what} does not match Up's schema: ${JSON.stringify(v.errors, null, 1)}`);
}

function get(bank: Bank, url: string, authorization: string | null = `Bearer ${bank.scenario.token}`): Reply {
  const u = new URL(url, `${BASE}/`);
  assert.ok(u.pathname.startsWith('/api/v1'), url);
  return handleApi(bank, 'GET', u.pathname.slice('/api/v1'.length), u.searchParams, authorization ?? undefined);
}

/** Every page of a list, following links.next; also walks one page back through links.prev to check it. */
function allPages(bank: Bank, firstUrl: string, check: (body: unknown, what: string) => void): { id: string }[] {
  const rows: { id: string }[] = [];
  let url: string | null = firstUrl;
  let pageNo = 0;
  while (url !== null) {
    const r = get(bank, url);
    assert.equal(r.status, 200, `${url}: ${JSON.stringify(r.body)}`);
    check(r.body, `${firstUrl} page ${pageNo}`);
    const body = r.body as { data: { id: string }[]; links: { prev: string | null; next: string | null } };
    if (body.links.prev !== null) {
      const back = get(bank, body.links.prev);
      check(back.body, `${firstUrl} page ${pageNo} prev`);
      const prevIds = (back.body as { data: { id: string }[] }).data.map((d) => d.id);
      assert.deepEqual(prevIds, rows.slice(-prevIds.length).map((d) => d.id), 'links.prev leads back to the previous page');
    }
    rows.push(...body.data);
    url = body.links.next;
    pageNo++;
  }
  return rows;
}

test('the spec own example responses pass the converted schemas (checks the validator itself)', { skip: NEEDS_SPEC }, () => {
  const v = validators();
  const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as { paths: Record<string, { get: { responses: Record<string, { 'x-up:example': { response: unknown } }> } }> };
  const cases: [string, string, string][] = [
    ['/util/ping', '200', 'PingResponse'],
    ['/util/ping', '401', 'ErrorResponse'],
    ['/accounts', '200', 'ListAccountsResponse'],
    ['/accounts/{id}', '200', 'GetAccountResponse'],
    ['/accounts/{accountId}/transactions', '200', 'ListTransactionsResponse'],
    ['/transactions/{id}', '200', 'GetTransactionResponse'],
    ['/transactions', '200', 'ListTransactionsResponse'],
  ];
  for (const [path, status, schema] of cases) {
    const example = spec.paths[path]?.get.responses[status]?.['x-up:example'].response;
    assertValid(v(schema), example, `the spec's example for ${path} ${status}`);
  }
  // And the validator does reject: a transaction without createdAt.
  const broken = structuredClone(spec.paths['/transactions/{id}']?.get.responses['200']?.['x-up:example'].response) as { data: { attributes: Record<string, unknown> } };
  delete broken.data.attributes.createdAt;
  assert.equal(v('GetTransactionResponse')(broken), false);
});

test('every virtual bank response matches Up schemas at every moment of the shop scenario', { skip: NEEDS_SPEC }, () => {
  const v = validators();
  const bank = newBank(loadScenario(SHOP), BASE);
  const accountId = bank.scenario.account.id;
  let checked = 0;
  const check = (name: string) => (body: unknown, what: string) => {
    assertValid(v(name), body, what);
    checked++;
  };
  do {
    const at = `at ${bank.now}`;
    const ping = get(bank, `${BASE}/util/ping`);
    assert.equal(ping.status, 200);
    check('PingResponse')(ping.body, `ping ${at}`);

    const accounts = allPages(bank, `${BASE}/accounts`, check('ListAccountsResponse'));
    assert.deepEqual(accounts.map((a) => a.id), [accountId]);
    const account = get(bank, `${BASE}/accounts/${accountId}`);
    check('GetAccountResponse')(account.body, `account ${at}`);

    const txUrl = `${BASE}/accounts/${accountId}/transactions`;
    const all = allPages(bank, `${txUrl}?page[size]=7`, check('ListTransactionsResponse'));
    assert.equal(all.length, clockStatus(bank).visible, `every visible transaction listed once ${at}`);
    assert.equal(new Set(all.map((t) => t.id)).size, all.length, `no transaction on two pages ${at}`);
    const held = allPages(bank, `${txUrl}?filter[status]=HELD`, check('ListTransactionsResponse'));
    const settled = allPages(bank, `${txUrl}?filter[status]=SETTLED&page[size]=100`, check('ListTransactionsResponse'));
    assert.equal(held.length, clockStatus(bank).held);
    assert.equal(settled.length, clockStatus(bank).settled);
    for (const t of all) check('GetTransactionResponse')(get(bank, `${BASE}/transactions/${t.id}`).body, `transaction ${t.id} ${at}`);
  } while (step(bank));
  assert.ok(checked > 2000, `checked ${checked} bodies`);
});

test('error bodies match the spec: 401 is the spec own body, 404 and 400 use its error envelope', { skip: NEEDS_SPEC }, () => {
  const v = validators();
  const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as { paths: Record<string, { get: { responses: Record<string, { 'x-up:example': { response: unknown } }> } }> };
  const bank = newBank(loadScenario(SHOP), BASE);
  step(bank);

  for (const token of [null, 'Bearer up:demo:wrong', bank.scenario.token]) {
    const r = get(bank, `${BASE}/util/ping`, token);
    assert.equal(r.status, 401);
    assert.deepEqual(r.body, spec.paths['/util/ping']?.get.responses['401']?.['x-up:example'].response);
  }
  const cases: [string, number][] = [
    [`${BASE}/accounts/no-such-account`, 404],
    [`${BASE}/accounts/no-such-account/transactions`, 404],
    [`${BASE}/transactions/no-such-transaction`, 404],
    [`${BASE}/transactions/${bank.scenario.transactions[40]?.id}`, 404], // not created yet
    [`${BASE}/categories`, 404],
    [`${BASE}/accounts/${bank.scenario.account.id}/transactions?filter[status]=PENDING`, 400],
    [`${BASE}/accounts/${bank.scenario.account.id}/transactions?filter[since]=2026-09-21`, 400],
    [`${BASE}/accounts/${bank.scenario.account.id}/transactions?filter[category]=good-life`, 400],
    [`${BASE}/accounts/${bank.scenario.account.id}/transactions?page[size]=101`, 400],
    [`${BASE}/accounts/${bank.scenario.account.id}/transactions?page[after]=bm9wZQ==`, 400],
  ];
  for (const [url, status] of cases) {
    const r = get(bank, url);
    assert.equal(r.status, status, url);
    assertValid(v('ErrorResponse'), r.body, url);
  }
});

// ------------------------------------------------------------------------------------------------------------------
// Scenario logic (no spec needed)

test('the shop scenario tells the stories the feed client has to survive', () => {
  const s = loadScenario(SHOP);
  assert.ok(s.transactions.length >= 55 && s.transactions.length <= 70, `${s.transactions.length} transactions`);
  const end = Date.parse(moments(s).at(-1) ?? '');
  const changes = s.transactions.filter((t) => t.settles !== null && t.settles.amount !== t.amount);
  const vanishes = s.transactions.filter((t) => t.vanishesAt !== null);
  assert.ok(changes.length >= 1, 'one settles at another amount');
  assert.ok(vanishes.length >= 1, 'one disappears');
  assert.ok(s.transactions.some((t) => t.foreignAmount !== null && t.amount < 0), 'a foreign-currency purchase');
  assert.ok(s.transactions.some((t) => t.card !== null && t.amount > 0), 'a refund');
  assert.ok(s.transactions.some((t) => t.card === null && t.message !== null && t.amount < 0), 'a transfer out with a message');
  assert.ok(s.transactions.some((t) => t.card === null && t.message !== null && t.amount > 0), 'a transfer in with a message');
  assert.ok(s.transactions.some((t) => t.card === null && t.message === null && t.rawText !== null && t.amount > 0), 'a direct credit payout');
  for (const t of s.transactions) assert.ok(['settled', 'gone'].includes(txState(t, end)), `${t.id} ends settled or gone`);
});

test('a scenario that cannot happen is refused, naming the transaction', () => {
  const s = JSON.parse(readFileSync(SHOP, 'utf8')) as { transactions: Record<string, unknown>[] };
  const first = s.transactions[0];
  assert.ok(first !== undefined);
  first.vanishesAt = '2026-09-23T00:00:00+10:00';
  assert.throws(() => parseScenario(s, 'shop.json'), /transactions\[0\].*exactly one of settles and vanishesAt/);
  delete first.vanishesAt;
  assert.throws(() => parseScenario(s, 'shop.json'), /transactions\.0\.vanishesAt/);
});

test('filter[since] is strictly after and filter[until] is up to and including', () => {
  const bank = newBank(loadScenario(SHOP), BASE);
  while (step(bank));
  const t = bank.scenario.transactions[5];
  assert.ok(t !== undefined);
  const list = (q: string) => (get(bank, `${BASE}/accounts/${bank.scenario.account.id}/transactions?page[size]=100&${q}`).body as { data: { id: string }[] }).data.map((d) => d.id);
  const enc = encodeURIComponent(t.createdAt);
  assert.ok(!list(`filter[since]=${enc}`).includes(t.id));
  assert.ok(list(`filter[until]=${enc}`).includes(t.id));
});

test('the clock moves through /control/ over HTTP', async () => {
  const running = await startVirtualBank({ scenario: loadScenario(SHOP), port: 0 });
  try {
    const status = async (method: string, path: string) => {
      const r = await fetch(`${running.controlUrl}${path}`, { method });
      return { http: r.status, body: (await r.json()) as { now: string; visible: number; held: number; settled: number; next: string | null } };
    };
    const start = await status('GET', '/status');
    assert.deepEqual([start.body.visible, start.body.held, start.body.settled], [0, 0, 0]);
    const one = await status('POST', '/step');
    assert.equal(one.body.now, start.body.next);
    assert.deepEqual([one.body.visible, one.body.held, one.body.settled], [1, 1, 0]);

    const to = '2026-10-05T12:00:00+11:00';
    const later = await status('POST', `/advance?to=${encodeURIComponent(to)}`);
    assert.equal(later.http, 200);
    assert.equal(later.body.now, to);
    assert.equal(later.body.visible, later.body.held + later.body.settled);
    assert.equal((await status('POST', `/advance?to=${encodeURIComponent('2026-09-30T12:00:00+10:00')}`)).http, 400, 'time does not go back');
    assert.equal((await status('POST', '/advance?to=2026-10-06T12:00:00+11:00')).http, 400, 'an unencoded + arrives as a space and is refused');

    const ping = await fetch(`${running.baseUrl}/util/ping`, { headers: { Authorization: `Bearer ${running.token}` } });
    assert.equal(ping.status, 200);
    while ((await status('POST', '/step')).http === 200);
    const end = await status('GET', '/status');
    assert.equal(end.body.next, null);
    assert.equal(end.body.held, 0);
  } finally {
    await running.close();
  }
});
