// CommBank's transaction export (NetBank "CSV"), and fitting a new export onto the lines an account already holds.
//
// The file has no header row and four columns: DD/MM/YYYY, a signed amount, the bank's description, and the balance
// after the line. It is newest first. There are no transaction ids, so a line is identified by all four values
// together, and the balances chain: each line's balance is the one before it plus its amount. That chain is what lets
// overlapping exports be merged and a missing stretch between two exports be noticed. (Checked on 2,596 real lines
// across three exports: no break in the chain, no two identical lines.)
import { parse } from 'csv-parse/sync';
import type { BankLine, StatementPlan } from './types.ts';
import { FormatError, dollars, formatDmy, parseAmount, parseDmy, type Cents } from './money.ts';

/** A statement that cannot be fitted onto what the account already holds. The message is for the owner. */
export class StatementError extends FormatError {
  /** 'gap': lines are missing between the file and the account. 'conflict': the file disagrees with the account. */
  readonly kind: 'gap' | 'conflict';

  constructor(kind: 'gap' | 'conflict', message: string) {
    super(message);
    this.name = 'StatementError';
    this.kind = kind;
  }
}

/**
 * The lines of a CommBank CSV export, oldest first. Every line must be in the bank's exact shape and the balances
 * must chain from the first line to the last; anything else is an error naming the file and the line.
 */
export function readCommbankCsv(text: string, filename: string): BankLine[] {
  let records: { record: string[]; info: { lines: number } }[];
  try {
    // `info` gives each record's line number in the file. A record with the wrong number of fields is let through
    // here (relax_column_count) so that it is reported below in reebooks' own words.
    // (csv-parse's types describe the result without `info`; with it, each item is the record and its info.)
    records = parse(text, { bom: true, skip_empty_lines: true, relax_column_count: true, info: true }) as unknown as typeof records;
  } catch (err) {
    throw new FormatError(`${filename} could not be read as a CSV file: ${(err as Error).message}`);
  }
  if (records.length === 0) throw new FormatError(`${filename} has no transactions in it.`);

  const newestFirst = records.map(({ record, info }): BankLine => {
    const where = `${filename}, line ${info.lines}`;
    if (record.length !== 4) {
      throw new FormatError(`${where}: a CommBank export has 4 columns (date, amount, description, balance) and this line has ${record.length}.`);
    }
    const [date, amount, description, balance] = record as [string, string, string, string];
    if (description.trim() === '') throw new FormatError(`${where}: the description is blank.`);
    return { date: parseDmy(date, where), amount: parseAmount(amount, where), description, balance: parseAmount(balance, where) };
  });

  const lines = newestFirst.reverse();
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1]!;
    const line = lines[i]!;
    if (line.date < prev.date) {
      throw new FormatError(`${filename} is not newest first the whole way down: ${formatDmy(line.date)} comes above ${formatDmy(prev.date)}. A CommBank export is newest first.`);
    }
    if (line.balance !== prev.balance + line.amount) {
      throw new FormatError(
        `${filename}: the balances do not add up at ${formatDmy(line.date)} "${line.description}". ` +
        `The line before it leaves ${dollars(prev.balance)}, and ${dollars(line.amount)} should make ${dollars(prev.balance + line.amount)}, but the file says ${dollars(line.balance)}. ` +
        'The file may have been edited, or it holds more than one account.',
      );
    }
  }
  return lines;
}

/** The account's balance before the first of these lines. */
export function openingBalance(lines: BankLine[]): Cents {
  const first = lines[0];
  if (first === undefined) throw new Error('reebooks: no lines to take an opening balance from');
  return first.balance - first.amount;
}

function same(a: BankLine, b: BankLine): boolean {
  return a.date === b.date && a.amount === b.amount && a.balance === b.balance && a.description === b.description;
}

/** Whether `incoming` laid over `existing` from index `at` agrees with it on every line they share. */
function agrees(existing: BankLine[], at: number, incoming: BankLine[], from: number): boolean {
  const shared = Math.min(existing.length - at, incoming.length - from);
  for (let k = 0; k < shared; k++) if (!same(existing[at + k]!, incoming[from + k]!)) return false;
  return true;
}

function conflict(existing: BankLine[], incoming: BankLine[]): StatementError {
  return new StatementError(
    'conflict',
    `This file covers ${formatDmy(incoming[0]!.date)} to ${formatDmy(incoming.at(-1)!.date)}, dates this account already has lines for ` +
    `(${formatDmy(existing[0]!.date)} to ${formatDmy(existing.at(-1)!.date)}), but its lines do not match the ones already here. ` +
    'It may be an export from a different bank account.',
  );
}

/**
 * How a statement fits onto the lines an account already holds (both oldest first, both with balances that chain).
 * Lines the account already holds are counted and left alone; the rest go before or after. A file that shares no
 * line with the account must pick up exactly where the account stops (or stop exactly where it starts), going by
 * the balances; otherwise lines are missing in between and that is a 'gap' error saying which dates to export.
 *
 * One thing this cannot see: missing lines that add up to exactly nothing leave the balances chaining.
 */
export function planStatementImport(existing: BankLine[], incoming: BankLine[]): StatementPlan {
  if (incoming.length === 0) throw new Error('reebooks: planStatementImport needs at least one incoming line');
  if (existing.length === 0) return { before: [], after: incoming, alreadyHeld: 0 };
  const first = incoming[0]!;
  const last = incoming.at(-1)!;
  const held = { first: existing[0]!, last: existing.at(-1)! };

  // The file starts on a line the account holds: it overlaps the account's later part, and may run on past its end.
  const starts: number[] = [];
  existing.forEach((line, i) => { if (same(line, first)) starts.push(i); });
  if (starts.length > 0) {
    const at = starts.find((i) => agrees(existing, i, incoming, 0));
    if (at === undefined) throw conflict(existing, incoming);
    const shared = Math.min(existing.length - at, incoming.length);
    return { before: [], after: incoming.slice(shared), alreadyHeld: shared };
  }

  // The account's first line is somewhere in the file: the file starts earlier, and may also run on past the end.
  const joins: number[] = [];
  incoming.forEach((line, j) => { if (same(line, held.first)) joins.push(j); });
  if (joins.length > 0) {
    const from = joins.find((j) => agrees(existing, 0, incoming, j));
    if (from === undefined) throw conflict(existing, incoming);
    const shared = Math.min(existing.length, incoming.length - from);
    return { before: incoming.slice(0, from), after: incoming.slice(from + shared), alreadyHeld: shared };
  }

  // No line in common. It must follow straight on, or lead straight in, by the balances.
  if (first.date >= held.last.date) {
    if (openingBalance(incoming) === held.last.balance) return { before: [], after: incoming, alreadyHeld: 0 };
    throw new StatementError(
      'gap',
      `This account is up to date to ${formatDmy(held.last.date)}, with a balance of ${dollars(held.last.balance)}. ` +
      `This file starts on ${formatDmy(first.date)} from a balance of ${dollars(openingBalance(incoming))}, so the transactions in between are missing. ` +
      `Export from CommBank again starting on ${formatDmy(held.last.date)} and bring that file in.`,
    );
  }
  if (last.date <= held.first.date) {
    if (openingBalance(existing) === last.balance) return { before: incoming, after: [], alreadyHeld: 0 };
    throw new StatementError(
      'gap',
      `This account starts on ${formatDmy(held.first.date)} from a balance of ${dollars(openingBalance(existing))}. ` +
      `This file ends on ${formatDmy(last.date)} with a balance of ${dollars(last.balance)}, so the transactions in between are missing. ` +
      `Export from CommBank again ending on ${formatDmy(held.first.date)} and bring that file in.`,
    );
  }
  throw conflict(existing, incoming);
}
