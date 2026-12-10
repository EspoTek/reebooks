// The shapes the bookkeeping core hands to the rest of the server. Everything here is plain data: no database rows,
// no HTTP. Dates are 'YYYY-MM-DD'; money is integer cents, signed, positive is money in; GST is positive cents.
import type { Cents, GstKind } from './money.ts';

// ---------------------------------------------------------------------------------------------------------------
// Bank statement lines (commbank.ts)

/** One line of a bank statement, as the bank wrote it. */
export interface BankLine {
  date: string;
  amount: Cents;
  /** The bank's own text, untouched. */
  description: string;
  /** The account's balance after this line. */
  balance: Cents;
}

/** What importing a statement into an account that already holds lines would do (planStatementImport). */
export interface StatementPlan {
  /** Lines older than everything the account holds, oldest first: they go before the existing lines. */
  before: BankLine[];
  /** Lines newer than everything the account holds, oldest first: they go after the existing lines. */
  after: BankLine[];
  /** How many of the file's lines the account already holds (an overlapping export). */
  alreadyHeld: number;
}

// ---------------------------------------------------------------------------------------------------------------
// The accountant's chart of accounts (xero-chart.ts)

export interface ChartAccount {
  /** Xero's account code, e.g. "270". Bank-type accounts in a Xero chart have none. */
  code: string | null;
  name: string;
  /** Xero's account type, as written: "Bank", "Revenue", "Other Income", "Expense", "Direct Costs", "Equity", "GST"… */
  type: string;
  /** The account's default tax rate, by Xero's display name: "GST on Expenses", "BAS Excluded"… */
  taxCode: string;
  description: string;
}

// ---------------------------------------------------------------------------------------------------------------
// The accountant's ledger report (xero-ledger.ts)

/** One bank transaction as the accountant coded it. */
export interface LedgerLine {
  date: string;
  /** The ledger's name for the bank account the money moved through, e.g. "Cash at Bank". */
  bankAccount: string;
  amount: Cents;
  /** Xero's contact, e.g. "eBay". This is not the bank's text. */
  contact: string;
  /** The line's own description, e.g. "eBay Payout"; '' when the ledger gave none. */
  detail: string;
  reference: string;
  source: 'Spend Money' | 'Receive Money' | 'Bank Transfer';
  /** The name of the account it was coded to. For a Bank Transfer, the bank account on the other side. */
  account: string;
  gst: Cents;
  gstKind: GstKind;
}

export interface LedgerBankAccount {
  name: string;
  /** The balance before the first line of the period, and after the last. */
  opening: Cents;
  closing: Cents;
  lines: number;
  /**
   * The date of its last bank transaction in the report; null when it has none. History ends here, not at the end of
   * the report's period: a report run "to today" says nothing about the days after the last line that was coded.
   */
  lastLine: string | null;
}

export interface Ledger {
  organisation: string;
  /** The period the report covers, both ends included. */
  from: string;
  to: string;
  bankAccounts: LedgerBankAccount[];
  /** Every bank transaction, oldest first within each bank account, in the ledger's order. */
  lines: LedgerLine[];
  /** Ledger entries that are not bank transactions, which reebooks leaves out: say so wherever the import is reported. */
  leftOut: { manualJournalLines: number };
}

// ---------------------------------------------------------------------------------------------------------------
// The export for the accountant's Xero (xero-statement.ts)

/** A sorted transaction, with what the export needs to know about where it was put. */
export interface ExportLine {
  date: string;
  amount: Cents;
  /** The bank's text. */
  description: string;
  /** The owner's note, '' when there is none. */
  note: string;
  /** Where it was put: the chart account, or null for a "Not sure" line (its question is in `question`). */
  account: ChartAccount | null;
  question: string;
  gstKind: GstKind;
  gst: Cents;
}

export interface XeroExport {
  /** Xero's precoded bank statement: every row carries an account code and a tax rate. '' when `codedRows` is 0. */
  codedCsv: string;
  codedRows: number;
  /**
   * A plain bank statement for the lines Xero's precoded format cannot code: "Not sure" lines, and lines put in a
   * chart account that has no code (the other bank accounts, i.e. transfers). '' when `uncodedRows` is 0.
   */
  uncodedCsv: string;
  uncodedRows: number;
  /** How many transactions were written as two rows because their GST is a custom amount. */
  customGstTransactions: number;
}
