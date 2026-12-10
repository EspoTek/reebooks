// The accountant's chart of accounts, as Xero exports it (Accounting > Chart of accounts > Export): a CSV whose
// header marks Xero's required columns with an asterisk. Bank-type accounts have no code.
import { parse } from 'csv-parse/sync';
import type { ChartAccount } from './types.ts';
import { FormatError } from './money.ts';

const COLUMNS = { code: '*Code', name: '*Name', type: '*Type', taxCode: '*Tax Code', description: 'Description' } as const;

/** Every account in a Xero chart of accounts export, in the file's order. */
export function readXeroChart(text: string, filename: string): ChartAccount[] {
  let records: { record: Record<string, string>; info: { lines: number } }[];
  try {
    records = parse(text, { bom: true, columns: true, skip_empty_lines: true, info: true });
  } catch (err) {
    throw new FormatError(`${filename} could not be read as a CSV file: ${(err as Error).message}`);
  }
  if (records.length === 0) throw new FormatError(`${filename} has no accounts in it.`);

  const header = Object.keys(records[0]!.record);
  const missing = Object.values(COLUMNS).filter((c) => !header.includes(c));
  if (missing.length > 0) {
    throw new FormatError(`${filename} is not a Xero chart of accounts export: it has no ${missing.map((c) => `"${c}"`).join(', ')} column.`);
  }

  const seen = new Map<string, number>();
  return records.map(({ record, info }): ChartAccount => {
    const where = `${filename}, line ${info.lines}`;
    const field = (column: string): string => record[column]!.trim();
    const name = field(COLUMNS.name);
    const type = field(COLUMNS.type);
    const taxCode = field(COLUMNS.taxCode);
    if (name === '') throw new FormatError(`${where}: the account has no name.`);
    if (type === '') throw new FormatError(`${where}: the account ${name} has no type.`);
    if (taxCode === '') throw new FormatError(`${where}: the account ${name} has no tax code.`);
    const earlier = seen.get(name);
    if (earlier !== undefined) throw new FormatError(`${where}: the account ${name} is also on line ${earlier}. Account names have to be different.`);
    seen.set(name, info.lines);
    const code = field(COLUMNS.code);
    return { code: code === '' ? null : code, name, type, taxCode, description: field(COLUMNS.description) };
  });
}
