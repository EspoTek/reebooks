// The shapes the API sends and takes. The web app is built from this file: every field says what it holds.
//
// Conventions everywhere:
//   - Money is integer cents: signed, positive is money in, negative is money out. Never a float.
//   - GST on a line is positive cents (the GST inside the line's amount), whatever the line's direction.
//   - Dates are 'YYYY-MM-DD' (a calendar day, no time zone). Times are milliseconds since 1970 (UTC).
//   - Ids are opaque strings. Ids of new rules are made up by the app (see ClientId in api/schemas.ts).
//   - Errors are { error: "<a sentence the owner can act on>" } with a 4xx or 5xx status.
//   - A field is null only where its comment says when.

/** How GST applies to one line: one eleventh of the amount, none, or an amount the owner typed. */
export type GstKind = 'gst' | 'none' | 'custom';
/** An account's or a rule's GST: custom GST is only ever typed on one line. */
export type DefaultGst = 'gst' | 'none';

// ───────────── the owner ─────────────

export interface User {
  id: string;
  email: string;
  name: string;
  /**
   * null when signing in asks only for the password; otherwise it also asks for a code from an authenticator app, and
   * recoveryCodesLeft is how many of the one-time recovery codes are not used yet.
   */
  twoStep: { recoveryCodesLeft: number } | null;
}

/** GET /api/auth/me: the signed-in owner, or { needsOwner: true } while the server has no owner yet (open the claim link). */
export type Me = User | { needsOwner: true };

/**
 * POST /api/auth/login: the owner, signed in; or, when the password is right and two-step sign-in is on but no code was
 * sent, { needsCode: true } with nothing signed in (send the email and password again with the code).
 */
export type LoginResult = User | { needsCode: true };

/** POST /api/auth/two-step/secret: a new secret for an authenticator app. Nothing is stored until it is confirmed. */
export interface TwoStepSecret {
  /** The secret, base32, for typing into the app by hand. */
  secret: string;
  /** The otpauth:// address to show as a QR code. */
  uri: string;
}

/** POST /api/auth/two-step: two-step sign-in is on. */
export interface TwoStepOn {
  /** The one-time recovery codes. This is the only time they are given out. */
  recoveryCodes: string[];
}

// ───────────── the books ─────────────

/** One account of the accountant's chart of accounts (imported from Xero's chart CSV). */
export interface ChartAccountView {
  id: string;
  /**
   * How many ledger history lines are coded to it, across every bank account (0 when none). With the lines the owner
   * has filed under it (its bucket's `lines`) this is how much the account is used, which orders the "most used" list
   * shown before a code is typed. It changes only when a ledger is brought in or removed (a resync follows).
   */
  historyLines: number;
  /** Xero's account code, e.g. "270"; null for bank-type accounts, which have none in Xero. */
  code: string | null;
  name: string;
  /** Xero's account type as written in the chart: "Revenue", "Direct Costs", "Expense", "Equity", "Bank"… */
  type: string;
  /** The account's default tax rate, by Xero's display name: "GST on Income", "GST on Expenses", "BAS Excluded"… */
  taxCode: string;
  description: string;
  /** Its place in the chart file, from 0. */
  position: number;
  /** The GST a line filed under it gets unless the owner changes it: 'gst' when taxCode is a "GST on …" rate, 'none' otherwise. */
  defaultGst: DefaultGst;
}

/** A bank feed connection (Up's API). The token is never sent back. */
export interface FeedView {
  /** The feed's address, e.g. https://api.up.com.au/api/v1. */
  baseUrl: string;
  /** The feed's id for the account. */
  feedAccountId: string;
  connectedAt: number;
  /** When the last sync that worked finished; null until the first one does. */
  lastSyncAt: number | null;
  /** Why the latest sync failed, as a sentence; null when the latest sync worked or none has run yet. Show it. */
  lastError: string | null;
  /** When that failure happened; null exactly when lastError is null. */
  lastErrorAt: number | null;
}

export interface BankAccountView {
  id: string;
  name: string;
  /** The order in the bank account switcher, from 0. */
  position: number;
  /** Every line the account holds, of any status (to sort, sorted, Not sure, history). */
  lines: number;
  /** Lines waiting to be sorted (status 'new'). */
  toSort: number;
  /** How many lines came from CSV statements. An account with any takes no feed. */
  csvLines: number;
  /** The feed connection; null when the account is not connected to one (then it takes CSV statements). */
  feed: FeedView | null;
  /** The last day covered by imported ledger history; null when the account has none. Lines on or before it are history. */
  historyUntil: string | null;
}

/**
 * A bucket: the coloured square of one chart account, made the first time a line is filed under that account (by the
 * owner or by a rule) and never made, named or deleted by hand. There is exactly one per account. It stays when its
 * last line leaves, so the account keeps its colour; undoing the filing that made it takes it away again. Buckets
 * belong to the owner, not to a bank account.
 */
export interface BucketView {
  id: string;
  /** The chart account it stands for; its code and name are the account's. */
  chartAccountId: string;
  /** The account's code; null for a bank-type account, which has none. */
  code: string | null;
  name: string;
  /** Its colour, as a hue in OKLCH degrees, picked when it is made as far as it can be from the other buckets' hues. */
  hue: number;
  /** The order of the squares, from 0 (buckets with no lines included). */
  position: number;
  /** The account's default GST, from the chart (as on ChartAccountView). */
  defaultGst: DefaultGst;
  /** How many lines are in it now (all bank accounts, all dates). */
  lines: number;
}

export interface RuleView {
  id: string;
  /** Its place in the rule list, from 0: the first rule that matches a line files it. */
  position: number;
  /** Texts that must all appear in the bank's description (any case) for the rule to match. At least one. */
  terms: string[];
  /** 'in' matches only money in, 'out' only money out, 'any' both. */
  direction: 'in' | 'out' | 'any';
  /** Only lines of this bank account; null for every bank account. */
  bankAccountId: string | null;
  /** The chart account it files under. */
  chartAccountId: string;
  /** The GST it gives the lines it files. */
  gstKind: DefaultGst;
  /** How many lines it has filed that are still where it put them. */
  filed: number;
  /** Of those, how many the owner has not looked at yet (they are in the Filed by rules list). */
  unseen: number;
}

/** A rule that has been deleted, as the lines it filed still name it. */
export interface DeletedRuleView {
  id: string;
  terms: string[];
  direction: 'in' | 'out' | 'any';
  bankAccountId: string | null;
  /** The chart account it filed under. */
  chartAccountId: string;
  gstKind: DefaultGst;
  deletedAt: number;
}

/** Numbers that answer "what should I do now?". */
export interface Counts {
  /** Lines filed by a rule that the owner has not looked at yet. */
  filedByRulesUnseen: number;
  /** Lines in the Not sure pile. */
  notSure: number;
}

/** How a line got where it is. */
export type How =
  /** Still to sort. */
  | { by: 'nobody' }
  /** The owner put it there (a bucket or Not sure). */
  | { by: 'hand' }
  /** A bank rule filed it. `rule` is the live rule, or the deleted rule as it was. */
  | { by: 'rule'; rule: RuleView | DeletedRuleView; ruleDeleted: boolean; seen: boolean }
  /** It is ledger history, coded by the ledger to chartAccountId. */
  | { by: 'ledger'; importId: string; chartAccountId: string };

export interface TransactionView {
  id: string;
  bankAccountId: string;
  date: string;
  /** Signed cents. */
  amount: number;
  /** The bank's own text. For a history line: the ledger's contact, then " - " and its detail when it has one. */
  description: string;
  /** The account's balance after this line, from the bank's CSV; null for feed and history lines (they carry none). */
  balance: number | null;
  source: 'csv' | 'feed' | 'ledger';
  /** The ledger's reference, for history lines ('' when it had none); null for every other line. */
  reference: string | null;
  /**
   * 'new': to sort. 'bucket': sorted into bucketId. 'unsure': in the Not sure pile with question. 'history': ledger
   * history, read-only, coded to chartAccountId.
   */
  status: 'new' | 'bucket' | 'unsure' | 'history';
  /** The bucket it is in (for its colour); null unless status is 'bucket'. */
  bucketId: string | null;
  /** The chart account it is coded to: its bucket's account when status is 'bucket', the ledger's when 'history'; null otherwise. */
  chartAccountId: string | null;
  /** Its GST treatment; null when status is 'new' or 'unsure' (it has none until it is sorted). */
  gstKind: GstKind | null;
  /** The GST inside the amount, positive cents; null exactly when gstKind is null. */
  gst: number | null;
  /** The owner's note; '' when there is none. */
  note: string;
  /** The owner's question; null unless status is 'unsure' ('' when they asked none). */
  question: string | null;
  /** When it was kicked to the end of the sorting queue; null when it was not (only a 'new' line can be kicked). */
  kickedAt: number | null;
  /** The rule that filed it while it is where that rule put it; null when no rule filed it (or the owner moved it since). */
  ruleId: string | null;
  /** The owner has looked at that rule filing (it has left the Filed by rules list); false when ruleId is null. */
  ruleSeen: boolean;
  /** True when the owner pulled it out of a rule's filing: rules never file it again. */
  rulesExempt: boolean;
  /** How many files are attached. */
  attachmentCount: number;
}

/** A file attached to a transaction, served at GET /api/attachments/:id. */
export interface AttachmentView {
  id: string;
  transactionId: string;
  name: string;
  contentType: string;
  /** Bytes. */
  size: number;
  createdAt: number;
  /** Its link shows it in the browser (a PDF, PNG, JPEG, GIF or WebP image, plain text); anything else downloads. */
  opens: boolean;
}

/** GET /api/transactions/:id: one line with its files and how it got where it is. */
export interface TransactionDetail extends TransactionView {
  attachments: AttachmentView[];
  how: How;
}

// ───────────── the app's start ─────────────

/** GET /api/state: everything the app needs to start. Live changes then arrive as ServerEvents on GET /api/events. */
export interface StateSnapshot {
  user: User;
  bankAccounts: BankAccountView[];
  buckets: BucketView[];
  /** The whole chart, in file order. Empty until a chart is imported. */
  chart: ChartAccountView[];
  /** The live rules in order. */
  rules: RuleView[];
  counts: Counts;
  /** What undo would take back now; null when there is nothing to undo. */
  undoLabel: string | null;
  /** What redo would do again now; null when there is nothing to redo. */
  redoLabel: string | null;
  serverTime: number;
}

/**
 * Live updates, one per "data:" line on GET /api/events. The first is always 'resync': fetch GET /api/state then,
 * and again whenever another 'resync' arrives. The lists in 'bankAccounts', 'buckets', 'chart' and 'rules' are whole
 * (replace what you hold). 'transactions' names lines that changed: fetch again whatever you show of them.
 */
export type ServerEvent =
  | { type: 'resync' }
  | { type: 'bankAccounts'; bankAccounts: BankAccountView[] }
  | { type: 'buckets'; buckets: BucketView[] }
  | { type: 'chart'; chart: ChartAccountView[] }
  | { type: 'rules'; rules: RuleView[] }
  | { type: 'counts'; counts: Counts }
  | { type: 'transactions'; ids: string[] }
  | { type: 'undo'; label: string | null; redoLabel: string | null };

/** What POST /api/actions, /api/undo and /api/redo answer with: the same events every client receives on GET /api/events. */
export interface Changes {
  events: ServerEvent[];
}

/** POST /api/undo: what was taken back, the place the app was on when the step was taken, and the events. */
export interface UndoResult extends Changes {
  /** The step's label (with a note added when everything it changed had changed again since, so nothing was put back). */
  undone: string;
  place: Record<string, unknown>;
}

/** POST /api/redo: the same for redo. */
export interface RedoResult extends Changes {
  redone: string;
  place: Record<string, unknown>;
}

/** What a route that only does something answers with (sign out, delete a bank account, remove a ledger import). */
export interface Ok {
  ok: true;
}

// ───────────── sorting: actions, applied in a batch as one undo step (POST /api/actions) ─────────────

/** The GST to give a line: one eleventh of its amount, none, or a dollar amount the owner typed (cents, more than 0, no more than the line). */
export type GstChoice = { kind: 'gst' } | { kind: 'none' } | { kind: 'custom'; cents: number };

export interface RuleFields {
  /** At least one text; each is trimmed and must not be blank. */
  terms: string[];
  direction: 'in' | 'out' | 'any';
  /** null for every bank account. */
  bankAccountId: string | null;
  /** The chart account it files under. */
  chartAccountId: string;
  gstKind: DefaultGst;
}

/**
 * Every action on a history line is refused (400) with a sentence saying why. Actions that change nothing make no
 * undo step.
 */
export type Action =
  /**
   * File a line under a chart account, into the account's bucket, which is made in the same step (with a hue picked
   * for it, last in order) when the account has none. gst null: the account's default. A line in Not sure leaves it
   * (its question goes).
   */
  | { type: 'sort'; transactionId: string; chartAccountId: string; gst: GstChoice | null }
  /** Change the GST of a line that is in a bucket. */
  | { type: 'setGst'; transactionId: string; gst: GstChoice }
  /** Back to the sorting queue. A line a rule filed is then exempt from rules, so no rule files it again. */
  | { type: 'unsort'; transactionId: string }
  /** Into the Not sure pile with the owner's question ('' for none). Takes it out of a bucket. */
  | { type: 'notSure'; transactionId: string; question: string }
  /** To the end of the sorting queue. Only a 'new' line. */
  | { type: 'kick'; transactionId: string }
  /** The owner's note ('' removes it). */
  | { type: 'setNote'; transactionId: string; note: string }
  /** Move a square to position (0..n-1, counting every bucket, empty ones too); the others close up. */
  | { type: 'moveBucket'; bucketId: string; position: number }
  /**
   * A new rule, last in the list. It and every other rule then run on every line still to sort, in the same step
   * (making the bucket of an account a rule files under when it has none).
   */
  | ({ type: 'addRule'; id: string } & RuleFields)
  /** Change a rule. Every rule then runs on every line still to sort; lines it filed before stay where they are. */
  | ({ type: 'editRule'; ruleId: string } & RuleFields)
  | { type: 'moveRule'; ruleId: string; position: number }
  /** Its lines stay where they are. */
  | { type: 'deleteRule'; ruleId: string }
  /** The owner has looked at these lines' rule filings: they leave the Filed by rules list. */
  | { type: 'seeFilings'; transactionIds: string[] }
  /** Remove a file from a line; undo brings it back. */
  | { type: 'deleteAttachment'; attachmentId: string };

// ───────────── focused reads ─────────────

/** GET /api/bank-accounts/:id/next: the line to sort now. */
export interface NextToSort {
  /** The oldest line still to sort (kicked lines come after the rest, in the order they were kicked); null when none is left. */
  transaction: TransactionView | null;
  /** How many lines of this bank account are still to sort, this one included. */
  left: number;
}

/** Sums over a list of lines. */
export interface Totals {
  /** How many lines. */
  lines: number;
  /** The sum of their amounts, signed cents. */
  amount: number;
  /** The sum of their GST, signed like the amounts: GST on money in counts up, GST on money out counts down. */
  gst: number;
}

/** GET /api/buckets/:id/lines: the lines in one bucket between two dates (both included), oldest first. */
export interface BucketLines {
  bucketId: string;
  from: string;
  to: string;
  lines: TransactionView[];
  totals: Totals;
}

/** One rule and the lines it filed that the owner has not looked at, oldest first. */
export interface RuleFilings {
  rule: RuleView | DeletedRuleView;
  ruleDeleted: boolean;
  lines: TransactionView[];
}

/** GET /api/filed-by-rules: what rules filed since the owner last looked, grouped by rule in rule order (deleted rules last). */
export interface FiledByRules {
  rules: RuleFilings[];
}

/** GET /api/not-sure: the Not sure pile, oldest first. */
export interface NotSurePile {
  lines: TransactionView[];
}

/** One chart account's history lines. */
export interface HistoryAccount {
  chartAccountId: string;
  lines: TransactionView[];
  totals: Totals;
}

/** GET /api/history: ledger history between two dates (both included), by the chart account the ledger coded it to (chart order). */
export interface HistoryByAccount {
  from: string;
  to: string;
  /** Only this bank account's history; null for every bank account. */
  bankAccountId: string | null;
  accounts: HistoryAccount[];
}

/** GET /api/search: the owner's lines where every word asked for matches, newest first. */
export interface TransactionSearch {
  /** The matching lines, newest first (date, then the order within a day), at most `limit` of them. */
  lines: TransactionView[];
  /** True when more lines match than `lines` holds; how many more is not counted. */
  hasMore: boolean;
  /** The most lines one search returns. */
  limit: number;
}

/** POST /api/rules/preview: what saving a rule would file now. */
export interface RulePreview {
  /** How many lines still to sort it would file (lines an earlier rule would take, and lines pulled out of a filing, are not counted). */
  count: number;
  /** The first of them, oldest first (at most 10). */
  first: TransactionView[];
}

// ───────────── GST ─────────────

export interface GstQuarter {
  /** 1 to 4: July–September, October–December, January–March, April–June. */
  quarter: 1 | 2 | 3 | 4;
  from: string;
  to: string;
  /** GST collected on sales and other income (cents, from sorted and history lines). */
  collected: number;
  /** GST paid on purchases and expenses (cents). */
  paid: number;
  /** collected minus paid: positive is owed to the tax office, negative is a refund. */
  net: number;
  /** How many lines these totals are made of (sorted into a bucket, or history), so a quarter with none is told apart from one whose GST comes to $0.00. */
  counted: number;
  /** Lines in the quarter still to sort: their GST is not in these totals. */
  leftOutNew: number;
  /** Lines in the quarter in the Not sure pile: their GST is not in these totals. */
  leftOutNotSure: number;
  /**
   * The ledger's bank accounts that were left out when ledger history covering part of this quarter was brought in, by
   * their ledger names, in alphabetical order. Their sales and purchases are in the accountant's ledger but not in
   * these totals: say so. Empty when nothing was left out.
   */
  ledgerAccountsLeftOut: string[];
}

/** GET /api/gst?year=2026: GST per quarter of one Australian financial year, across every bank account. */
export interface GstYear {
  /** The calendar year the financial year ends in: 2026 is 1 July 2025 to 30 June 2026. */
  year: number;
  quarters: GstQuarter[];
}

// ───────────── imports ─────────────

/** POST /api/imports/chart. */
export interface ChartImportResult {
  /** Accounts that were not in the chart before. */
  added: number;
  /** Accounts already in the chart, updated from the file by name. */
  updated: number;
  /** Accounts that are not in the file and were removed (only ones no bucket, rule or history line points at). */
  removed: number;
  chart: ChartAccountView[];
}

/** The ledger's closing balance against the balance the file starts from, so the app can say whether they agree. */
export interface BalanceCheck {
  /** The last day of the ledger history. */
  ledgerTo: string;
  /** The ledger's closing balance of this bank account. */
  ledgerClosing: number;
  /** The first day of the file not covered by history. */
  fileFrom: string;
  /** The balance before that day's first line, from the file. */
  fileOpening: number;
  /** ledgerClosing equals fileOpening. A difference is shown, never hidden, and never blocks the import. */
  agrees: boolean;
}

/**
 * POST /api/bank-accounts/:id/imports/csv. A file that would leave a gap, or that disagrees with the lines held, is refused
 * with 409 and { error: "<the sentence>", kind: 'gap' | 'conflict' } so the app can say which it is; nothing is imported.
 */
export interface CsvImportResult {
  importId: string;
  /** Lines added to the account. */
  added: number;
  /** Lines of the file the account already held (an overlapping export). */
  alreadyHeld: number;
  /** Lines dated on or before the account's ledger history ends, left out. */
  coveredByHistory: number;
  /** Of the added lines, how many rules filed straight away. */
  filedByRules: number;
  /** The file's first and last dates. */
  fileFrom: string;
  fileTo: string;
  /** The ledger history's closing balance against the file; null when the account has no ledger history or every line was covered by it. */
  balanceCheck: BalanceCheck | null;
}

/** One bank account in a ledger file. */
export interface LedgerBankAccountView {
  /** The ledger's name for it, e.g. "Cash at Bank". */
  name: string;
  /** How many bank transactions it holds in the period. */
  lines: number;
  /** The balance before the period, and after it. */
  opening: number;
  closing: number;
  /**
   * The date of its last bank transaction in the report; null when it has none (it then cannot be brought in). History
   * brought in from it ends on this day, not at the end of the report's period: bank lines after it are the owner's to sort.
   */
  lastLine: string | null;
}

/** POST /api/imports/ledger/preview: what a ledger file holds, nothing stored. */
export interface LedgerPreview {
  organisation: string;
  /** The report's period, both days included. */
  from: string;
  to: string;
  bankAccounts: LedgerBankAccountView[];
  /** Ledger entries that are not bank transactions, which are not brought in. Say so. */
  leftOut: { manualJournalLines: number };
}

/** What to do with one of the ledger's bank accounts (POST /api/imports/ledger, field "mapping"). */
export type LedgerMappingChoice =
  | { to: 'existing'; bankAccountId: string }
  | { to: 'new'; name: string }
  | { to: 'leave' };

export interface LedgerImportResult {
  organisation: string;
  from: string;
  to: string;
  /** One for each ledger bank account brought in. */
  imported: {
    ledgerAccount: string; bankAccountId: string; importId: string; lines: number; opening: number; closing: number;
    /** The day this account's history ends: the date of the ledger's last line for it. It is the account's historyUntil now. */
    historyTo: string;
  }[];
  /** The ledger bank accounts left out, by name. */
  leftOutAccounts: string[];
  leftOut: { manualJournalLines: number };
}

/** GET /api/imports: what has been imported, newest first. */
export interface ImportView {
  id: string;
  kind: 'chart' | 'csv' | 'ledger';
  filename: string;
  /** null for a chart. */
  bankAccountId: string | null;
  /** Lines added (for a chart, accounts in the file). */
  lines: number;
  /** csv: the file's first and last dates; ledger: the report's first day and the date of the account's last line (where its history ends); null for a chart. */
  from: string | null;
  to: string | null;
  /** ledger only (null otherwise): the ledger's name for the bank account, and its balance before and after the period. */
  ledgerAccount: string | null;
  opening: number | null;
  closing: number | null;
  createdAt: number;
  /** When a ledger import was removed again; null while it is in. */
  removedAt: number | null;
}

// ───────────── bank feeds ─────────────

/** POST /api/feed/accounts: one account a feed offers for a token. */
export interface FeedAccountView {
  /** The feed's id for the account: send it as feedAccountId to connect. */
  id: string;
  name: string;
  /** The feed's account type as it sends it, e.g. TRANSACTIONAL or SAVER. */
  type: string;
  /** INDIVIDUAL or JOINT, as the feed sends it. */
  ownership: string;
  /** The available balance, cents. */
  balance: number;
}

/** POST /api/bank-accounts/:id/feed/sync: what one sync did. */
export interface FeedSyncResult {
  /** Lines added. */
  added: number;
  /** Lines the feed sent again that the account already held. */
  alreadyHeld: number;
  /** Lines dated on or before the account's ledger history ends, left out. */
  coveredByHistory: number;
  /** Of the added lines, how many rules filed straight away. */
  filedByRules: number;
}

// ───────────── export for the accountant ─────────────

/** POST /api/exports. */
export interface ExportResult {
  bankAccountId: string;
  from: string;
  to: string;
  /** Lines written (sorted and Not sure). */
  transactions: number;
  /** History lines in the range, left out because they are in Xero already. */
  historyLeftOut: number;
  /** Xero's precoded bank statement CSV; '' when codedRows is 0. */
  codedCsv: string;
  codedRows: number;
  codedFilename: string;
  /** A plain bank statement CSV for lines that cannot be precoded (Not sure lines, and lines in a chart account with no code); '' when uncodedRows is 0. */
  uncodedCsv: string;
  uncodedRows: number;
  uncodedFilename: string;
  /** Transactions written as two rows because their GST is a custom amount. */
  customGstTransactions: number;
}
