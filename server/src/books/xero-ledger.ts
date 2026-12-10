// The accountant's ledger: Xero's "Account Transactions" report, exported to Excel, grouped by account.
//
// The sheet starts with the report's name, the organisation, and "For the period 1 July 2025 to 30 June 2026", then
// the header row. Each account is a section: a row holding only the account's name, an Opening Balance and a
// Closing Balance row where the account carries a balance, its dated lines, and a "Total <name>" row.
//
// One bank transaction shows up several times: under the bank account it moved through (Gross is the signed amount),
// under the account it was coded to (Description is "<contact> - <line description>", Gross is the amount and GST its
// GST), and its GST again under the GST account. A transfer between two bank accounts shows under both. reebooks
// keeps the bank's view: one line per bank transaction, with the account and GST it was coded to. Manual journals are
// not bank transactions and are left out (and counted, so the import can say so).
//
// Checked against the 2025-26 ledger: 1,964 bank lines, each pairing with exactly one coded line or one transfer.
import readExcelFile from 'read-excel-file/node';
import type { ChartAccount, Ledger, LedgerBankAccount, LedgerLine } from './types.ts';
import { FormatError, gstKindOf, type Cents } from './money.ts';

const HEADER = ['Date', 'Source', 'Description', 'Reference', 'Debit', 'Credit', 'Running Balance', 'Gross', 'GST'] as const;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PERIOD = /^For the period (\d{1,2}) ([A-Z][a-z]+) (\d{4}) to (\d{1,2}) ([A-Z][a-z]+) (\d{4})$/;
const TRANSFER = /^Bank Transfer from (.+) to (.+)$/;

type Cell = string | number | boolean | Date | null;
type Source = 'Spend Money' | 'Receive Money' | 'Bank Transfer' | 'Manual Journal';

/** A dated row of the report, under the account whose section it is in. */
interface Row {
  row: number;            // the sheet row, counted from 1, for messages
  section: string;
  date: string;
  source: Source;
  description: string;
  reference: string;
  debit: Cents;
  credit: Cents;
  gross: Cents;
  gst: Cents;
}

function cents(value: Cell, where: string): Cents {
  if (typeof value !== 'number') throw new FormatError(`${where}: expected an amount and found ${JSON.stringify(value)}.`);
  const out = Math.round(value * 100);
  // The sheet stores dollars; anything that is not a whole number of cents is not money as Xero writes it.
  if (!Number.isSafeInteger(out) || Math.abs(value * 100 - out) > 1e-6) throw new FormatError(`${where}: ${value} is not an amount in dollars and cents.`);
  return out;
}

function isoDate(day: string, month: string, year: string, where: string): string {
  const m = MONTHS.indexOf(month);
  if (m === -1) throw new FormatError(`${where}: "${month}" is not a month.`);
  return `${year}-${String(m + 1).padStart(2, '0')}-${day.padStart(2, '0')}`;
}

function text(value: Cell, what: string, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new FormatError(`${where}: the ${what} is missing.`);
  return value;
}

/**
 * The bank transactions of a Xero Account Transactions report. `chart` says which of the report's accounts are bank
 * accounts (type "Bank") and which hold GST (type "GST"); every account in the report must be in it.
 */
export async function readXeroLedger(file: Buffer, filename: string, chart: ChartAccount[]): Promise<Ledger> {
  let sheets: { sheet: string; data: Cell[][] }[];
  try {
    sheets = await readExcelFile(file);
  } catch (err) {
    throw new FormatError(`${filename} could not be read as an Excel file: ${(err as Error).message}`);
  }
  if (sheets.length !== 1) throw new FormatError(`${filename} has ${sheets.length} sheets. Xero's Account Transactions report has one.`);
  const sheet = sheets[0]!.data;

  // The top of the sheet.
  const organisation = text(sheet[1]?.[0] ?? null, 'organisation name', `${filename}, row 2`);
  const period = PERIOD.exec(text(sheet[2]?.[0] ?? null, 'report period', `${filename}, row 3`));
  if (period === null) throw new FormatError(`${filename}, row 3: expected "For the period 1 July 2025 to 30 June 2026" and found "${String(sheet[2]![0])}".`);
  const from = isoDate(period[1]!, period[2]!, period[3]!, `${filename}, row 3`);
  const to = isoDate(period[4]!, period[5]!, period[6]!, `${filename}, row 3`);
  const headerAt = sheet.findIndex((r) => r[0] === 'Date');
  if (headerAt === -1) throw new FormatError(`${filename} has no header row starting with "Date", so it is not Xero's Account Transactions report.`);
  const header = sheet[headerAt]!.map((c) => (c === null ? '' : String(c)));
  if (header.length !== HEADER.length || HEADER.some((h, i) => header[i] !== h)) {
    throw new FormatError(
      `${filename} is laid out differently from the Account Transactions report reebooks reads. ` +
      `Its columns are ${header.join(', ')} and they need to be ${HEADER.join(', ')}. In Xero, run Account Transactions for all accounts with the standard columns.`,
    );
  }

  // The sections.
  const byName = new Map(chart.map((a) => [a.name, a]));
  const rows: Row[] = [];
  const balances = new Map<string, { opening?: Cents; closing?: Cents }>();
  const sections: string[] = [];
  let section: string | null = null;
  sheet.forEach((r, i) => {
    if (i <= headerAt || r.every((c) => c === null)) return;
    const where = `${filename}, row ${i + 1}`;
    const head = r[0] ?? null;
    if (head instanceof Date) {
      if (section === null) throw new FormatError(`${where}: a transaction comes before any account name.`);
      const source = text(r[1] ?? null, 'source', where);
      if (source !== 'Spend Money' && source !== 'Receive Money' && source !== 'Bank Transfer' && source !== 'Manual Journal') {
        throw new FormatError(`${where}: "${source}" is a kind of entry reebooks does not know (it reads Spend Money, Receive Money, Bank Transfer and Manual Journal).`);
      }
      const reference = r[3] ?? null;
      if (reference !== null && typeof reference !== 'string') throw new FormatError(`${where}: the reference is not text.`);
      rows.push({
        row: i + 1, section, date: head.toISOString().slice(0, 10), source,
        description: text(r[2] ?? null, 'description', where), reference: reference ?? '',
        debit: cents(r[4] ?? null, where), credit: cents(r[5] ?? null, where), gross: cents(r[7] ?? null, where), gst: Math.abs(cents(r[8] ?? null, where)),
      });
      return;
    }
    if (typeof head !== 'string') throw new FormatError(`${where}: expected a date or an account name and found ${JSON.stringify(head)}.`);
    const isHeading = r.slice(1).every((c) => c === null);
    if (isHeading) {
      section = head;
      sections.push(head);
      return;
    }
    if (head === 'Opening Balance' || head === 'Closing Balance') {
      if (section === null) throw new FormatError(`${where}: a balance comes before any account name.`);
      const entry = balances.get(section) ?? {};
      // A debit balance is money in the account.
      entry[head === 'Opening Balance' ? 'opening' : 'closing'] = cents(r[4] ?? null, where) - cents(r[5] ?? null, where);
      balances.set(section, entry);
      return;
    }
    if (head.startsWith('Total')) return;
    throw new FormatError(`${where}: "${head}" is not a row reebooks expects in this report.`);
  });

  const unknown = sections.filter((s) => !byName.has(s));
  if (unknown.length > 0) {
    throw new FormatError(`${filename} has accounts that are not in your chart of accounts: ${unknown.join(', ')}. Bring in the chart that goes with this ledger first.`);
  }
  const isBank = (name: string): boolean => byName.get(name)!.type === 'Bank';
  const isGst = (name: string): boolean => byName.get(name)!.type === 'GST';
  const bankNames = sections.filter(isBank);

  // The coded side of every bank transaction, waiting to be claimed by its bank line.
  const coded = new Map<string, Row[]>();
  const key = (r: Row): string => `${r.date}|${r.source}|${Math.abs(r.gross)}`;
  let manualJournalLines = 0;
  for (const r of rows) {
    if (isBank(r.section) || isGst(r.section)) continue;
    if (r.source === 'Manual Journal') {
      manualJournalLines++;
      continue;
    }
    const list = coded.get(key(r));
    if (list === undefined) coded.set(key(r), [r]);
    else list.push(r);
  }

  const lines: LedgerLine[] = [];
  const count = new Map<string, number>();
  const sum = new Map<string, Cents>();
  for (const r of rows) {
    if (!isBank(r.section)) continue;
    const where = `${filename}, row ${r.row}`;
    if (r.source === 'Manual Journal') throw new FormatError(`${where}: a manual journal is posted to the bank account ${r.section}, which reebooks cannot bring in as a bank transaction.`);
    const amount = r.debit - r.credit;
    if (amount !== r.gross) throw new FormatError(`${where}: the debit and credit make ${amount} cents but Gross says ${r.gross}.`);
    count.set(r.section, (count.get(r.section) ?? 0) + 1);
    sum.set(r.section, (sum.get(r.section) ?? 0) + amount);

    if (r.source === 'Bank Transfer') {
      const other = transferOtherSide(r, bankNames, where);
      lines.push({ date: r.date, bankAccount: r.section, amount, contact: r.description, detail: '', reference: r.reference, source: r.source, account: other, gst: 0, gstKind: 'none' });
      continue;
    }

    // Its coded line: same day, same kind, same amount, described as the contact or "<contact> - <something>".
    const candidates = coded.get(key(r)) ?? [];
    const fits = (c: Row): boolean => c.description === r.description || c.description.startsWith(`${r.description} - `);
    let at = candidates.findIndex((c) => fits(c) && c.reference === r.reference);
    if (at === -1) at = candidates.findIndex(fits);
    if (at === -1) {
      throw new FormatError(
        `${where}: ${r.description} on ${r.date} for ${amount / 100} under ${r.section} has no matching line under any other account. ` +
        'It may be split across several accounts, which reebooks does not read yet.',
      );
    }
    const [match] = candidates.splice(at, 1) as [Row];
    const detail = match.description === r.description ? '' : match.description.slice(r.description.length + 3);
    lines.push({
      date: r.date, bankAccount: r.section, amount, contact: r.description, detail, reference: r.reference, source: r.source,
      account: match.section, gst: match.gst, gstKind: gstKindOf(amount, match.gst),
    });
  }

  const unclaimed = [...coded.values()].flat();
  if (unclaimed.length > 0) {
    const first = unclaimed[0]!;
    throw new FormatError(
      `${filename}, row ${first.row}: ${first.description} on ${first.date} under ${first.section} does not belong to any bank transaction in the file ` +
      `(and ${unclaimed.length - 1} more like it). The report may not include every bank account.`,
    );
  }

  const bankAccounts = bankNames.map((name): LedgerBankAccount => {
    const b = balances.get(name);
    if (b?.opening === undefined || b.closing === undefined) throw new FormatError(`${filename}: the bank account ${name} has no opening or closing balance in the report.`);
    const moved = sum.get(name) ?? 0;
    if (b.opening + moved !== b.closing) {
      throw new FormatError(`${filename}: ${name} opens at ${b.opening / 100} and its lines add up to ${moved / 100}, which does not make its closing balance of ${b.closing / 100}.`);
    }
    const dates = lines.filter((l) => l.bankAccount === name).map((l) => l.date).sort();
    return { name, opening: b.opening, closing: b.closing, lines: count.get(name) ?? 0, lastLine: dates.at(-1) ?? null };
  });

  return { organisation, from, to, bankAccounts, lines, leftOut: { manualJournalLines } };
}

/** The bank account on the other side of "Bank Transfer from A to B", for the line under one of them. */
function transferOtherSide(r: Row, bankNames: string[], where: string): string {
  const m = TRANSFER.exec(r.description);
  if (m === null) throw new FormatError(`${where}: a bank transfer described as "${r.description}", not "Bank Transfer from A to B".`);
  // Account names can themselves contain " to ", so the two names are found by trying the bank accounts in the report.
  const pairs = bankNames.flatMap((a) => bankNames.filter((b) => b !== a && r.description === `Bank Transfer from ${a} to ${b}`).map((b) => [a, b] as const));
  if (pairs.length !== 1) throw new FormatError(`${where}: "${r.description}" is a transfer to or from a bank account that is not in the report.`);
  const [fromName, toName] = pairs[0]!;
  if (r.section !== fromName && r.section !== toName) throw new FormatError(`${where}: "${r.description}" is listed under ${r.section}, which is neither side of it.`);
  const incoming = r.section === toName;
  if (incoming !== (r.debit - r.credit > 0)) throw new FormatError(`${where}: "${r.description}" under ${r.section} moves money the wrong way for that transfer.`);
  return incoming ? fromName : toName;
}
