// Money and GST. Money is integer cents everywhere: never a float, never a loosely parsed string. Amounts are signed
// (positive is money in); GST is stored as positive cents.

/** An amount of money in whole cents. */
export type Cents = number;

/** How GST applies to one transaction. 'custom' is an amount the owner typed (e.g. a payment that is mostly import GST). */
export type GstKind = 'gst' | 'none' | 'custom';

/** A file or value that is not in the shape reebooks expects. The message names where, in words the owner can act on. */
export class FormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormatError';
  }
}

const AMOUNT = /^([+-]?)(\d+)\.(\d{2})$/;

/**
 * Cents from an amount written with exactly two decimals and an optional sign, e.g. "-2280.00", "+113.11", "35.00".
 * Anything else (a thousands separator, a currency symbol, one decimal, blank) is an error: `where` says where it was
 * found.
 */
export function parseAmount(text: string, where: string): Cents {
  const m = AMOUNT.exec(text);
  if (m === null) throw new FormatError(`${where}: "${text}" is not an amount like -30.00.`);
  const cents = Number(m[2]) * 100 + Number(m[3]);
  if (!Number.isSafeInteger(cents)) throw new FormatError(`${where}: "${text}" is too large an amount.`);
  return m[1] === '-' ? -cents : cents;
}

/** "-30.00", "1650.57": two decimals, a minus for money out, no plus, no thousands separator, no currency symbol. */
export function formatAmount(cents: Cents): string {
  requireCents(cents, 'an amount to format');
  const abs = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** "$1,650.57", "-$30.00": an amount for a person to read, in the sentences reebooks writes. Never for a file. */
export function dollars(cents: Cents): string {
  requireCents(cents, 'an amount to show');
  const abs = Math.abs(cents);
  const whole = Math.trunc(abs / 100).toLocaleString('en-AU');
  return `${cents < 0 ? '-' : ''}$${whole}.${String(abs % 100).padStart(2, '0')}`;
}

export function requireCents(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new Error(`reebooks: ${what} is ${value}, not whole cents`);
}

/**
 * The GST inside a GST-inclusive amount: one eleventh, to the nearest cent, as positive cents. A cent amount divided
 * by 11 never lands exactly on half a cent (11 is odd), so there is no tie to break. Checked against all 1,621 GST
 * lines of the accountant's 2025-26 ledger (server/test/books-ledger.real.test.ts).
 */
export function gstOf(amount: Cents): Cents {
  requireCents(amount, 'an amount to take GST from');
  return Math.round(Math.abs(amount) / 11);
}

/**
 * The GST of a transaction, as positive cents: one eleventh for 'gst', nothing for 'none', and for 'custom' the
 * amount the owner gave, which must be more than nothing and no more than the transaction itself.
 */
export function gstFor(kind: GstKind, amount: Cents, custom: Cents | null): Cents {
  if (kind === 'gst') return gstOf(amount);
  if (kind === 'none') return 0;
  if (custom === null) throw new Error('reebooks: custom GST needs an amount');
  requireCents(custom, 'a custom GST amount');
  if (custom <= 0 || custom > Math.abs(amount)) {
    throw new FormatError(`Custom GST has to be more than $0.00 and no more than the transaction's ${formatAmount(Math.abs(amount))}.`);
  }
  return custom;
}

/** Which kind a stored GST amount is, for lines that arrive already coded (the accountant's ledger). */
export function gstKindOf(amount: Cents, gst: Cents): GstKind {
  if (gst === 0) return 'none';
  return gst === gstOf(amount) ? 'gst' : 'custom';
}

const DATE_DMY = /^(\d{2})\/(\d{2})\/(\d{4})$/;

/** 'YYYY-MM-DD' from 'DD/MM/YYYY'. The date must be a real one. */
export function parseDmy(text: string, where: string): string {
  const m = DATE_DMY.exec(text);
  if (m === null) throw new FormatError(`${where}: "${text}" is not a date like 31/12/2026.`);
  return realDate(`${m[3]}-${m[2]}-${m[1]}`, where);
}

/** The same 'YYYY-MM-DD' back when it names a real day; an error otherwise. */
export function realDate(iso: string, where: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) {
    throw new FormatError(`${where}: ${iso} is not a real date.`);
  }
  return iso;
}

/** 'DD/MM/YYYY' from 'YYYY-MM-DD', the date format Xero's imports take. */
export function formatDmy(iso: string): string {
  realDate(iso, 'a date to format');
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}
