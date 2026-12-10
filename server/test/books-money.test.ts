import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FormatError, dollars, formatAmount, formatDmy, gstFor, gstKindOf, gstOf, parseAmount, parseDmy } from '../src/books/money.ts';

test('an amount in a sentence is written for a person to read', () => {
  assert.equal(dollars(364449), '$3,644.49');
  assert.equal(dollars(-35000), '-$350.00');
  assert.equal(dollars(123456789), '$1,234,567.89');
  assert.equal(dollars(5), '$0.05');
  assert.equal(dollars(0), '$0.00');
});

test('an amount is read only in the exact shape a bank writes it', () => {
  assert.equal(parseAmount('-2280.00', 'here'), -228000);
  assert.equal(parseAmount('+113.11', 'here'), 11311);
  assert.equal(parseAmount('35.00', 'here'), 3500);
  assert.equal(parseAmount('-0.34', 'here'), -34);
  for (const bad of ['', '12', '12.5', '1,234.00', '$12.00', '12.000', ' 12.00', '12.00 ', '--1.00', '1e3', 'NaN']) {
    assert.throws(() => parseAmount(bad, 'file.csv, line 3'), (err: unknown) => err instanceof FormatError && err.message.startsWith('file.csv, line 3'), bad);
  }
});

test('an amount is written the way Xero takes it', () => {
  assert.equal(formatAmount(-3000), '-30.00');
  assert.equal(formatAmount(165057), '1650.57');
  assert.equal(formatAmount(5), '0.05');
  assert.equal(formatAmount(-34), '-0.34');
  assert.equal(formatAmount(0), '0.00');
  assert.throws(() => formatAmount(12.5));
});

test('GST is one eleventh to the nearest cent, as the accountant\'s ledger has it', () => {
  // Gross and GST pairs as they appear in the 2025-26 ledger.
  for (const [gross, gst] of [[3500, 318], [37000, 3364], [270000, 24545], [750091, 68190], [1900, 173], [100000, 9091], [1000, 91]] as const) {
    assert.equal(gstOf(gross), gst);
    assert.equal(gstOf(-gross), gst, 'money out carries the same GST, as a positive amount');
  }
  assert.equal(gstOf(0), 0);
});

test('the GST of a transaction follows its kind', () => {
  assert.equal(gstFor('gst', -11000, null), 1000);
  assert.equal(gstFor('none', -11000, null), 0);
  assert.equal(gstFor('custom', -116000, 101000), 101000);
  assert.equal(gstFor('custom', -116000, 116000), 116000, 'all of a payment can be GST');
  assert.throws(() => gstFor('custom', -116000, 116001), FormatError);
  assert.throws(() => gstFor('custom', -116000, 0), FormatError);
  assert.throws(() => gstFor('custom', -116000, -5), FormatError);
  assert.throws(() => gstFor('custom', -116000, null), /needs an amount/);
});

test('a GST amount that arrives already worked out is recognised', () => {
  assert.equal(gstKindOf(-3500, 318), 'gst');
  assert.equal(gstKindOf(-3500, 0), 'none');
  assert.equal(gstKindOf(-116000, 101000), 'custom');
});

test('dates are real days, read as DD/MM/YYYY', () => {
  assert.equal(parseDmy('03/12/2026', 'here'), '2026-12-03');
  assert.equal(parseDmy('29/02/2028', 'here'), '2028-02-29');
  assert.equal(formatDmy('2026-12-03'), '03/12/2026');
  for (const bad of ['31/02/2026', '3/12/2026', '2026-12-03', '12/13/2026', '00/01/2026', '']) {
    assert.throws(() => parseDmy(bad, 'here'), FormatError, bad);
  }
});
