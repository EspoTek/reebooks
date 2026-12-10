// Request shapes, written once in zod. Routes validate with the JSON Schema derived from them (and publish it in the
// OpenAPI document). The shapes the API sends are in src/types.ts.
import { z } from 'zod';

/** JSON Schema (draft 7, as Fastify's ajv expects) for a zod schema. */
export function jsonSchema(schema: z.ZodType, io: 'input' | 'output' = 'input'): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { target: 'draft-7', io });
  return rest;
}

/** Ids the app makes up for new rules, so it can show them before the server answers. */
export const ClientId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)
  .describe('A new id made up by the app: 8 to 64 letters, digits, "-" or "_" (a UUID works).');
export const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('A day, YYYY-MM-DD.');
const Id = z.string().min(1).max(128);
const Cents = z.number().int().describe('Whole cents.');

export const IdParam = z.strictObject({ id: Id });

export const ErrorSchema = z.object({ error: z.string().describe('What went wrong, as a sentence to show the owner.') });
/** A CommBank statement refused: the sentence, and on a 409 which refusal it is. */
export const CsvErrorSchema = ErrorSchema.extend({
  kind: z.enum(['gap', 'conflict']).optional().describe('On a 409 for a file that would leave a gap, or that disagrees with the lines held: which of the two.'),
});

// ───── auth ─────

export const OwnerBody = z.strictObject({
  claim: z.string().min(1).max(200).describe('The token from the setup link the server printed at first start.'),
  name: z.string().min(1).max(200),
  email: z.email().max(320),
  password: z.string().min(8).max(1024),
});
const Code = z.string().min(1).max(40).describe('A 6-digit code from the authenticator app, or one of the recovery codes (each works once).');
export const LoginBody = z.strictObject({
  email: z.string().min(1).max(320),
  password: z.string().min(1).max(1024),
  code: Code.optional().describe('Only for a login with two-step sign-in on: send the email and password again with the code, after the first answer asked for one.'),
});
const CurrentPassword = z.string().min(1).max(1024).describe('The password the owner signs in with now: every change to the login asks for it.');
export const TwoStepOnBody = z.strictObject({
  currentPassword: CurrentPassword,
  secret: z.string().min(1).max(64).describe('The secret from POST /api/auth/two-step/secret, as it came.'),
  code: z.string().min(1).max(40).describe('A 6-digit code the app shows for that secret now.'),
});
export const TwoStepOffBody = z.strictObject({ currentPassword: CurrentPassword, code: Code });
export const PasswordBody = z.strictObject({ currentPassword: CurrentPassword, newPassword: z.string().min(8).max(1024) });
export const ProfileBody = z.strictObject({
  currentPassword: CurrentPassword,
  name: z.string().min(1).max(200),
  email: z.email().max(320).describe('The email address the owner signs in with.'),
});

// ───── sorting ─────

export const GstChoice = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('gst') }),
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('custom'), cents: Cents.describe('The GST the owner typed, in cents: more than 0 and no more than the line.') }),
]);
const DefaultGst = z.enum(['gst', 'none']);
const Direction = z.enum(['in', 'out', 'any']);
const Terms = z.array(z.string().min(1).max(200)).min(1).max(10)
  .describe('Texts that must all appear in the description (any case).');
const RuleFields = {
  terms: Terms,
  direction: Direction,
  bankAccountId: Id.nullable().describe('Only lines of this bank account; null for every bank account.'),
  chartAccountId: Id.describe('The chart account it files under.'),
  gstKind: DefaultGst,
};
const Position = z.number().int().min(0).max(10_000);

export const Action = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('sort'), transactionId: Id, chartAccountId: Id.describe('The chart account to file it under (its bucket is made when it has none).'),
    gst: GstChoice.nullable().describe('null: the account\'s default GST, from the chart.'),
  }),
  z.strictObject({ type: z.literal('setGst'), transactionId: Id, gst: GstChoice }),
  z.strictObject({ type: z.literal('unsort'), transactionId: Id }),
  z.strictObject({ type: z.literal('notSure'), transactionId: Id, question: z.string().max(2000) }),
  z.strictObject({ type: z.literal('kick'), transactionId: Id }),
  z.strictObject({ type: z.literal('setNote'), transactionId: Id, note: z.string().max(5000) }),
  z.strictObject({ type: z.literal('moveBucket'), bucketId: Id, position: Position }),
  z.strictObject({ type: z.literal('addRule'), id: ClientId, ...RuleFields }),
  z.strictObject({ type: z.literal('editRule'), ruleId: Id, ...RuleFields }),
  z.strictObject({ type: z.literal('moveRule'), ruleId: Id, position: Position }),
  z.strictObject({ type: z.literal('deleteRule'), ruleId: Id }),
  z.strictObject({ type: z.literal('seeFilings'), transactionIds: z.array(Id).min(1).max(10_000) }),
  z.strictObject({ type: z.literal('deleteAttachment'), attachmentId: Id }),
]);

export const ActionsBody = z.strictObject({
  label: z.string().min(1).max(120).describe('What undo will say it takes back, e.g. "Filed Officeworks in 270 Purchases".'),
  place: z.record(z.string(), z.unknown())
    .describe('Where the app was when the step was taken (at most 1 KB of JSON). Stored with the step and given back by undo and redo; the server never looks inside.'),
  actions: z.array(Action).min(1).max(500),
});

export const RulePreviewBody = z.strictObject({
  terms: Terms,
  direction: Direction,
  bankAccountId: Id.nullable(),
  ruleId: Id.nullable().describe('The rule being edited (it is previewed in its place in the list); null for a new rule (previewed last).'),
});

// ───── bank accounts and feeds ─────

export const BankAccountName = z.string().min(1).max(80);
export const NewBankAccountBody = z.strictObject({ name: BankAccountName });
export const BankAccountPatch = z.strictObject({
  name: BankAccountName.optional(),
  position: Position.optional().describe('Move it to this place in the switcher (0..n-1); the others close up.'),
});
export const FeedBody = z.strictObject({
  baseUrl: z.url().max(500).describe('The feed\'s address, e.g. https://api.up.com.au/api/v1 (no trailing slash).'),
  token: z.string().min(1).max(2000).describe('The personal access token. Stored encrypted and never sent back.'),
  feedAccountId: z.string().min(1).max(200).describe('The feed\'s id for the account, from GET /api/feed/accounts.'),
});
export const FeedAccountsBody = FeedBody.omit({ feedAccountId: true });

// ───── reads ─────

export const DateRangeQuery = z.strictObject({ from: Ymd, to: Ymd });
export const HistoryQuery = z.strictObject({ from: Ymd, to: Ymd, bankAccountId: Id.optional().describe('Only this bank account\'s history.') });
export const GstQuery = z.strictObject({ year: z.string().regex(/^\d{4}$/).describe('The calendar year the financial year ends in: 2026 is 1 July 2025 to 30 June 2026.') });
export const ExportBody = z.strictObject({ bankAccountId: Id, from: Ymd, to: Ymd });
export const DownloadQuery = z.strictObject({ download: z.literal('1').optional().describe('Download the file even when the browser could show it.') });

// ───── imports ─────

export const LedgerMapping = z.record(z.string(), z.discriminatedUnion('to', [
  z.strictObject({ to: z.literal('existing'), bankAccountId: Id }),
  z.strictObject({ to: z.literal('new'), name: BankAccountName }),
  z.strictObject({ to: z.literal('leave') }),
])).describe('For every bank account in the ledger, by its ledger name: bring its lines into an existing bank account, a new one, or leave them out.');
