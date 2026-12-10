// The export for the accountant: Xero's precoded bank statement (Xero Central, "Import a precoded bank statement in
// CSV format"). Each row is one statement line with the account code and the tax rate's display name; on import Xero
// creates a spend or receive money transaction for each row and reconciles it. The accountant assigns the columns to
// Xero's fields the first time a file is imported, so the header names here are Xero's field names from that article.
//
// What the format cannot say, and what reebooks does about it:
//   - One row has one tax rate. A transaction with a Custom GST amount is written as two rows that add up to the bank
//     line (see customRows).
//   - A row needs an account code. A line with no code to give (a "Not sure" line, or one put in a chart account that
//     has no code, which in a Xero chart means another bank account, i.e. a transfer) goes in a second, plain bank
//     statement file for the accountant to code.
//
// The tax rates written are the display names of Xero's Australian defaults. The chart's own tax code is used wherever
// it fits the transaction; the others ("GST Free Expenses", "GST Free Income", "GST on Imports") are Xero's standard
// names and are for the accountant to confirm against the organisation's tax rate settings.
import type { ChartAccount, ExportLine, XeroExport } from './types.ts';
import { formatAmount, formatDmy, gstOf, requireCents, type Cents } from './money.ts';

const CODED_HEADER = ['Date', 'Amount', 'Payee', 'Description', 'Reference', 'Account Code', 'Tax Rate (Display Name)'];
const UNCODED_HEADER = ['Date', 'Amount', 'Payee', 'Description', 'Reference'];

/** Xero's account types whose GST is GST collected on sales; every other type's GST is GST paid. */
const INCOME_TYPES = new Set(['Revenue', 'Sales', 'Other Income']);

const isGstRate = (taxCode: string): boolean => taxCode.startsWith('GST on ');

/**
 * The GST a line gets when it is filed under this account and the owner sets nothing else: one eleventh when the
 * chart's own tax rate for the account is a GST rate ("GST on Expenses", "GST on Income"…), none otherwise
 * ("BAS Excluded", "GST Free Income"…). The chart is the one place that knows this, so nothing else works it out.
 */
export function defaultGstKind(account: ChartAccount): 'gst' | 'none' {
  return isGstRate(account.taxCode) ? 'gst' : 'none';
}

/** The tax rate for a line with one eleventh GST in this account. */
function gstRate(account: ChartAccount): string {
  if (isGstRate(account.taxCode)) return account.taxCode;
  return INCOME_TYPES.has(account.type) ? 'GST on Income' : 'GST on Expenses';
}

/** The tax rate for a line with no GST in this account. */
function noGstRate(account: ChartAccount): string {
  if (!isGstRate(account.taxCode)) return account.taxCode;
  return INCOME_TYPES.has(account.type) ? 'GST Free Income' : 'GST Free Expenses';
}

/**
 * What a line adds to a period's GST collected (on sales) and GST paid (on purchases), in signed cents. A refund
 * takes away from the side it belongs to: money back from a supplier lowers GST paid.
 */
export function gstEffect(account: ChartAccount, amount: Cents, gst: Cents): { collected: Cents; paid: Cents } {
  requireCents(amount, 'an amount');
  requireCents(gst, 'a GST amount');
  if (gst === 0) return { collected: 0, paid: 0 };
  if (INCOME_TYPES.has(account.type)) return { collected: amount > 0 ? gst : -gst, paid: 0 };
  return { collected: 0, paid: amount < 0 ? gst : -gst };
}

/** One CSV field, quoted when it has to be (RFC 4180). */
function field(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function csv(header: string[], rows: string[][]): string {
  return [header, ...rows].map((r) => r.map(field).join(',')).join('\r\n') + '\r\n';
}

/** The chart's one GST account, which import GST is coded to. */
function gstAccountCode(chart: ChartAccount[]): string {
  const found = chart.filter((a) => a.type === 'GST');
  if (found.length !== 1) throw new Error(`reebooks: the chart has ${found.length} accounts of type GST; a Custom GST line above one eleventh needs exactly one`);
  const code = found[0]!.code;
  if (code === null) throw new Error(`reebooks: the chart's GST account ${found[0]!.name} has no code`);
  return code;
}

/**
 * The two rows of a Custom GST transaction, as [signed amount, account code, tax rate].
 *
 * When the GST is at most one eleventh, part of the payment carried GST and part did not (a mixed invoice): the part
 * with GST is eleven times the GST, at the GST rate, and the rest is at the no-GST rate, both in the line's account.
 *
 * When the GST is more than one eleventh, it cannot be GST on the price paid: it is GST paid on its own, as customs
 * charges it on imported goods. That amount goes to the chart's GST account at Xero's zero-rated "GST on Imports"
 * (which is how Xero reports import GST at 1B), and the rest goes to the line's account with no GST.
 */
function customRows(line: ExportLine, account: ChartAccount, code: string, chart: ChartAccount[]): [Cents, string, string][] {
  const sign = line.amount < 0 ? -1 : 1;
  const total = Math.abs(line.amount);
  if (line.gst * 11 <= total) {
    const taxed = line.gst * 11;
    const rows: [Cents, string, string][] = [[sign * taxed, code, gstRate(account)]];
    if (total > taxed) rows.push([sign * (total - taxed), code, noGstRate(account)]);
    return rows;
  }
  const rows: [Cents, string, string][] = [[sign * line.gst, gstAccountCode(chart), 'GST on Imports']];
  if (total > line.gst) rows.push([sign * (total - line.gst), code, noGstRate(account)]);
  return rows;
}

/**
 * The files for the accountant's Xero from sorted lines (oldest first): the precoded statement, and a plain statement
 * of the lines that cannot be precoded. Every line given ends up in exactly one of the two.
 */
export function xeroExport(lines: ExportLine[], chart: ChartAccount[]): XeroExport {
  const coded: string[][] = [];
  const uncoded: string[][] = [];
  let customGstTransactions = 0;

  for (const line of lines) {
    requireCents(line.amount, 'a transaction amount');
    requireCents(line.gst, 'a GST amount');
    if (line.amount === 0) throw new Error(`reebooks: the transaction "${line.description}" on ${line.date} is for nothing, which a bank statement cannot hold`);
    const date = formatDmy(line.date);
    const amount = formatAmount(line.amount);

    const noted = (lead: string): string => (line.note === '' ? lead : `${lead} (${line.note})`);
    if (line.account === null) {
      uncoded.push([date, amount, '', line.description, noted(line.question === '' ? 'Not sure' : `Not sure: ${line.question}`)]);
      continue;
    }
    const code = line.account.code;
    if (code === null) {
      // In a Xero chart only bank accounts have no code: this is money moved to or from another of the owner's accounts.
      uncoded.push([date, amount, '', line.description, noted(`Transfer, ${line.account.name}`)]);
      continue;
    }

    // A custom amount that happens to be exactly one eleventh is an ordinary GST line, and is written as one.
    if (line.gstKind === 'custom' && line.gst !== gstOf(line.amount)) {
      if (line.gst <= 0 || line.gst > Math.abs(line.amount)) throw new Error(`reebooks: custom GST of ${line.gst} cents on a transaction of ${line.amount} cents`);
      customGstTransactions++;
      const marker = `Custom GST ${formatAmount(line.gst)} of ${formatAmount(Math.abs(line.amount))}`;
      const reference = line.note === '' ? marker : `${line.note} (${marker})`;
      for (const [part, partCode, rate] of customRows(line, line.account, code, chart)) {
        coded.push([date, formatAmount(part), '', line.description, reference, partCode, rate]);
      }
      continue;
    }
    if (line.gstKind === 'none' && line.gst !== 0) throw new Error(`reebooks: a no-GST line carries ${line.gst} cents of GST`);
    if (line.gstKind !== 'none' && line.gst !== gstOf(line.amount)) throw new Error(`reebooks: a GST line of ${line.amount} cents carries ${line.gst} cents of GST, not one eleventh`);
    coded.push([date, amount, '', line.description, line.note, code, line.gstKind === 'none' ? noGstRate(line.account) : gstRate(line.account)]);
  }

  return {
    codedCsv: coded.length === 0 ? '' : csv(CODED_HEADER, coded),
    codedRows: coded.length,
    uncodedCsv: uncoded.length === 0 ? '' : csv(UNCODED_HEADER, uncoded),
    uncodedRows: uncoded.length,
    customGstTransactions,
  };
}
