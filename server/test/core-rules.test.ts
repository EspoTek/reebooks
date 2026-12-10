// Bank rules: written by hand, run on arrival and when a rule changes, never on lines the owner sorted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, commbankCsv, pick, world, type Line } from './core-helpers.ts';
import type { FiledByRules, RulePreview } from '../src/types.ts';

const AUGUST: Line[] = [
  ['2026-08-03', -4400, 'OFFICEWORKS 0123 EXAMPLEVILLE'],
  ['2026-08-04', 110000, 'Direct Credit 123456 EBAY COMMERCE AU'],
  ['2026-08-05', -1999, 'EBAY AU FEES Card xx1234'],
  ['2026-08-06', 52000, 'Direct Credit 123456 EBAY COMMERCE AU'],
];
const SEPTEMBER: Line[] = [
  ['2026-09-01', 80000, 'Direct Credit 123456 EBAY COMMERCE AU'],
  ['2026-09-02', -4400, 'OFFICEWORKS 0123 EXAMPLEVILLE'],
];
const augEnd = 100_000 + AUGUST.reduce((s, l) => s + l[1], 0);

async function setup() {
  const w = await world();
  assert.equal((await w.importCsv(commbankCsv(100_000, AUGUST))).statusCode, 200);
  const sales = w.account('Sales');
  const stock = w.account('Purchases');
  const ebay = { terms: ['ebay', 'direct credit'], direction: 'in' as const, bankAccountId: null, chartAccountId: sales, gstKind: 'gst' as const };
  return { w, sales, stock, ebay };
}

/** The id of a chart account's bucket. */
const bucketOf = (w: Awaited<ReturnType<typeof setup>>['w'], chartAccountId: string) =>
  (w.t.db.prepare('SELECT id FROM buckets WHERE chart_account_id = ?').get(chartAccountId) as { id: string }).id;

const lines = (w: Awaited<ReturnType<typeof setup>>['w'], description: string) =>
  w.t.db.prepare('SELECT * FROM transactions WHERE description = ? ORDER BY date').all(description) as Record<string, unknown>[];

test('a rule files under its chart account: a preview counts what it would file, and saving it files those lines (making the account\'s bucket) in the same undo step', async () => {
  const { w, sales, ebay } = await setup();
  const preview = (await call(w.t, w.cookie, 'POST', '/api/rules/preview', { ...pick(ebay, 'terms', 'direction', 'bankAccountId'), ruleId: null })).json() as RulePreview;
  assert.equal(preview.count, 2, 'both eBay payouts, not the eBay fee (money out)');
  assert.deepEqual(preview.first.map((t) => t.amount), [110000, 52000]);

  await w.act('Rule for eBay', { type: 'addRule', id: 'rule-ebay-0001', ...ebay });
  const bucket = bucketOf(w, sales);
  for (const l of lines(w, 'Direct Credit 123456 EBAY COMMERCE AU')) {
    assert.deepEqual(pick(l, 'status', 'bucket_id', 'gst_kind', 'rule_id', 'rule_seen'), { status: 'bucket', bucket_id: bucket, gst_kind: 'gst', rule_id: 'rule-ebay-0001', rule_seen: 0 });
  }
  assert.equal(w.line('EBAY AU FEES Card xx1234')['status'], 'new');
  const s = await w.state();
  assert.equal(s.counts.filedByRulesUnseen, 2);
  assert.deepEqual(pick(s.rules[0]! as unknown as Record<string, unknown>, 'terms', 'chartAccountId', 'filed', 'unseen'), { terms: ['ebay', 'direct credit'], chartAccountId: sales, filed: 2, unseen: 2 });
  assert.deepEqual(s.buckets.map((b) => [b.code, b.lines]), [['230', 2]]);

  await w.undo();
  assert.ok(lines(w, 'Direct Credit 123456 EBAY COMMERCE AU').every((l) => l['status'] === 'new'), 'undo takes the rule and its filings back together');
  const after = await w.state();
  assert.equal(after.rules.length, 0);
  assert.deepEqual(after.buckets, [], 'and the bucket the rule made');
  const unknown = await w.actFails(404, { type: 'addRule', id: 'rule-ebay-0002', ...ebay, chartAccountId: 'nope' });
  assert.equal(unknown, 'There is no chart account with id nope.');
});

test('rules file lines as they arrive; the owner looks at them, pulls one out, and it stays out', async () => {
  const { w, ebay } = await setup();
  await w.act('Rule for eBay', { type: 'addRule', id: 'rule-ebay-0001', ...ebay });
  await w.act('Looked', { type: 'seeFilings', transactionIds: lines(w, 'Direct Credit 123456 EBAY COMMERCE AU').map((l) => l['id'] as string) });
  const res = await w.importCsv(commbankCsv(augEnd, SEPTEMBER));
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().filedByRules, 1);
  const filed = (await call(w.t, w.cookie, 'GET', '/api/filed-by-rules')).json() as FiledByRules;
  assert.equal(filed.rules.length, 1);
  assert.deepEqual(filed.rules[0]!.lines.map((t) => [t.date, t.amount]), [['2026-09-01', 80000]]);

  const september = filed.rules[0]!.lines[0]!.id;
  const detail = (await call(w.t, w.cookie, 'GET', `/api/transactions/${september}`)).json();
  assert.equal(detail.how.by, 'rule');
  assert.equal(detail.how.rule.id, 'rule-ebay-0001');
  await w.act('Not a sale', { type: 'unsort', transactionId: september });
  assert.deepEqual(pick(w.t.db.prepare('SELECT * FROM transactions WHERE id = ?').get(september) as Record<string, unknown>, 'status', 'rules_exempt', 'rule_id'),
    { status: 'new', rules_exempt: 1, rule_id: null });
  // Editing a rule runs every rule again on lines to sort, but never on a line pulled out of a filing.
  await w.act('Edit', { type: 'editRule', ruleId: 'rule-ebay-0001', ...ebay, terms: ['ebay'] });
  assert.equal((w.t.db.prepare('SELECT status FROM transactions WHERE id = ?').get(september) as { status: string }).status, 'new');
  const preview = (await call(w.t, w.cookie, 'POST', '/api/rules/preview', { terms: ['ebay'], direction: 'in', bankAccountId: null, ruleId: 'rule-ebay-0001' })).json() as RulePreview;
  assert.equal(preview.count, 0, 'the exempt line is not counted');
});

test('the first matching rule wins, and rules never touch a line the owner sorted', async () => {
  const { w, sales, stock, ebay } = await setup();
  const fee = w.lineId('EBAY AU FEES Card xx1234');
  await w.act('Fee to stock by hand', { type: 'sort', transactionId: fee, chartAccountId: stock, gst: { kind: 'none' } });
  await w.act('Two rules',
    { type: 'addRule', id: 'rule-any-ebay-1', terms: ['EBAY'], direction: 'any', bankAccountId: null, chartAccountId: stock, gstKind: 'none' },
    { type: 'addRule', id: 'rule-ebay-0001', ...ebay });
  assert.deepEqual(pick(w.line('EBAY AU FEES Card xx1234'), 'bucket_id', 'gst_kind', 'rule_id'), { bucket_id: bucketOf(w, stock), gst_kind: 'none', rule_id: null });
  assert.ok(lines(w, 'Direct Credit 123456 EBAY COMMERCE AU').every((l) => l['rule_id'] === 'rule-any-ebay-1'), 'the earlier rule took them');
  await w.act('Move', { type: 'moveRule', ruleId: 'rule-ebay-0001', position: 0 });
  assert.deepEqual((await w.state()).rules.map((r) => r.id), ['rule-ebay-0001', 'rule-any-ebay-1']);
  assert.equal(sales.length > 0, true);
});

test('a deleted rule leaves its lines and is still named, with the account it filed under', async () => {
  const { w, sales, ebay } = await setup();
  await w.act('Rule', { type: 'addRule', id: 'rule-ebay-0001', ...ebay });
  await w.act('Delete rule', { type: 'deleteRule', ruleId: 'rule-ebay-0001' });
  assert.ok(lines(w, 'Direct Credit 123456 EBAY COMMERCE AU').every((l) => l['bucket_id'] === bucketOf(w, sales) && l['rule_id'] === 'rule-ebay-0001'));
  const filed = (await call(w.t, w.cookie, 'GET', '/api/filed-by-rules')).json() as FiledByRules;
  assert.equal(filed.rules[0]!.ruleDeleted, true);
  assert.equal(filed.rules[0]!.rule.chartAccountId, sales);
  assert.equal(filed.rules[0]!.lines[0]!.chartAccountId, sales);
});

test('a bucket a statement has filed lines in since stays when undo takes back the filing that made it', async () => {
  const w = await world();
  assert.equal((await w.importCsv(commbankCsv(100_000, [AUGUST[0]!]))).statusCode, 200);
  const sales = w.account('Sales');
  await w.act('Rule', { type: 'addRule', id: 'rule-ebay-0001', terms: ['ebay'], direction: 'in', bankAccountId: null, chartAccountId: sales, gstKind: 'gst' });
  assert.deepEqual((await w.state()).buckets, [], 'the rule filed nothing yet, so no bucket');
  await w.act('By hand', { type: 'sort', transactionId: w.lineId('OFFICEWORKS 0123 EXAMPLEVILLE'), chartAccountId: sales, gst: null });
  const bucket = bucketOf(w, sales);
  assert.equal((await w.importCsv(commbankCsv(100_000 - 4400, SEPTEMBER))).statusCode, 200);
  assert.equal(w.line('Direct Credit 123456 EBAY COMMERCE AU')['bucket_id'], bucket, 'the rule filed into the same bucket as it arrived');

  assert.equal((await w.undo()).undone, 'By hand');
  assert.equal(w.line('OFFICEWORKS 0123 EXAMPLEVILLE')['status'], 'new');
  assert.deepEqual((await w.state()).buckets.map((b) => [b.id, b.lines]), [[bucket, 1]], 'the bucket stays with the line the rule filed');
  await w.redo();
  assert.equal(w.line('OFFICEWORKS 0123 EXAMPLEVILLE')['bucket_id'], bucket);
});

test('redo cannot put back a bucket when a statement has made the account a new one since', async () => {
  const w = await world();
  assert.equal((await w.importCsv(commbankCsv(100_000, [AUGUST[0]!]))).statusCode, 200);
  const sales = w.account('Sales');
  await w.act('Rule', { type: 'addRule', id: 'rule-ebay-0001', terms: ['ebay'], direction: 'in', bankAccountId: null, chartAccountId: sales, gstKind: 'gst' });
  await w.act('By hand', { type: 'sort', transactionId: w.lineId('OFFICEWORKS 0123 EXAMPLEVILLE'), chartAccountId: sales, gst: null });
  await w.undo();
  assert.deepEqual((await w.state()).buckets, []);
  assert.equal((await w.importCsv(commbankCsv(100_000 - 4400, SEPTEMBER))).statusCode, 200);
  const made = (await w.state()).buckets;
  assert.equal(made.length, 1, 'the arriving line made the account a bucket');
  const res = await call(w.t, w.cookie, 'POST', '/api/redo');
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error, 'Redo cannot take back "By hand", because a rule has filed lines under that account since, as statements came in. It has left the redo list, so redo now goes on to the step before it.');
  assert.equal(w.line('OFFICEWORKS 0123 EXAMPLEVILLE')['status'], 'new', 'nothing was done again');
  assert.deepEqual((await w.state()).buckets.map((b) => b.id), [made[0]!.id]);
});

test('undo cannot take away a rule that has filed lines from an import since', async () => {
  const { w, ebay } = await setup();
  await w.act('Rule', { type: 'addRule', id: 'rule-ebay-0001', ...ebay });
  assert.equal((await w.importCsv(commbankCsv(augEnd, SEPTEMBER))).statusCode, 200);
  const res = await call(w.t, w.cookie, 'POST', '/api/undo');
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error, 'Undo cannot take back "Rule", because that rule has filed lines since, as statements came in; delete the rule instead, and its lines stay where they are. It has left the undo list, so undo now goes on to the step before it.');
  const s = await w.state();
  assert.equal(s.rules.length, 1, 'nothing was taken back');
  assert.equal(s.undoLabel, null, 'the stuck step left the list');
});
