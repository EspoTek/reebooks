// A scenario is a script of bank transactions with the moments they happen: when each one appears, and when it
// settles (perhaps at another amount) or disappears. The bank's clock moves through those moments only when told to,
// so tests and demos see exactly the same thing every run. Everything here is pure: no sockets, no timers.
import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** RFC 3339 with an explicit offset, the way Up writes its date-times ("2026-11-28T04:00:00+11:00"). */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([+-]\d{2}:\d{2})$/;
const dateTime = z.string().regex(DATE_TIME, 'expected a date-time like 2026-09-21T09:14:00+10:00');
const cents = z.number().int().refine(Number.isSafeInteger, 'expected whole cents');
const money = z.object({ currencyCode: z.string().length(3), value: z.string(), valueInBaseUnits: cents });

const transaction = z.object({
  id: z.string().min(1),
  createdAt: dateTime,
  rawText: z.string().nullable(),
  description: z.string().min(1),
  message: z.string().nullable(),
  transactionType: z.string().nullable(),
  /** Cents in AUD, as the transaction first appears (its held amount when it starts out held). */
  amount: cents,
  foreignAmount: money.nullable(),
  card: z
    .object({
      method: z.enum(['BAR_CODE', 'OCR', 'CARD_PIN', 'CARD_DETAILS', 'CARD_ON_FILE', 'ECOMMERCE', 'MAGNETIC_STRIPE', 'CONTACTLESS']),
      cardNumberSuffix: z.string().nullable(),
    })
    .nullable(),
  /** When and at what amount it settles. Settling at createdAt means it was never held. */
  settles: z.object({ at: dateTime, amount: cents }).nullable(),
  /** When a held transaction disappears without settling (a released pre-authorisation). */
  vanishesAt: dateTime.nullable(),
});

const scenarioSchema = z.object({
  /** The bearer token the bank accepts. */
  token: z.string().min(1),
  customer: z.object({ id: z.string().min(1), displayName: z.string().min(1) }),
  account: z.object({
    id: z.string().min(1),
    displayName: z.string().min(1),
    accountType: z.enum(['SAVER', 'TRANSACTIONAL', 'HOME_LOAN']),
    ownershipType: z.enum(['INDIVIDUAL', 'JOINT']),
    createdAt: dateTime,
    /** Cents in the account before the first scripted transaction. */
    openingBalance: cents,
  }),
  /** Where the bank's clock starts: before the first transaction appears. */
  start: dateTime,
  transactions: z.array(transaction),
});

export type ScenarioTransaction = z.infer<typeof transaction>;
export type Scenario = z.infer<typeof scenarioSchema>;

/** A scenario from parsed JSON, checked: every field present, and the story of each transaction possible. */
export function parseScenario(json: unknown, where: string): Scenario {
  const parsed = scenarioSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`${where}: not a scenario. ${issues}`);
  }
  const s = parsed.data;
  const ids = new Set<string>();
  const start = ms(s.start);
  for (const [i, t] of s.transactions.entries()) {
    const at = `${where}: transactions[${i}] (${t.id})`;
    if (ids.has(t.id)) throw new Error(`${at}: the id is used twice.`);
    ids.add(t.id);
    if (ms(t.createdAt) <= start) throw new Error(`${at}: appears at ${t.createdAt}, not after the start ${s.start}.`);
    if ((t.settles === null) === (t.vanishesAt === null)) throw new Error(`${at}: needs exactly one of settles and vanishesAt.`);
    if (t.settles !== null && ms(t.settles.at) < ms(t.createdAt)) throw new Error(`${at}: settles before it appears.`);
    if (t.vanishesAt !== null && ms(t.vanishesAt) <= ms(t.createdAt)) throw new Error(`${at}: disappears before it appears.`);
    if (t.foreignAmount !== null && t.card === null) throw new Error(`${at}: a foreign amount needs a card.`);
  }
  return s;
}

export function loadScenario(path: string): Scenario {
  return parseScenario(JSON.parse(readFileSync(path, 'utf8')), path);
}

/** Milliseconds since the epoch for one of the scenario's date-times. */
export function ms(dateTime: string): number {
  const t = Date.parse(dateTime);
  if (Number.isNaN(t)) throw new Error(`virtual bank: "${dateTime}" is not a date-time.`);
  return t;
}

/** Every moment something happens, in order, each written as the scenario wrote it. */
export function moments(s: Scenario): string[] {
  const byMs = new Map<number, string>();
  for (const t of s.transactions) {
    for (const at of [t.createdAt, t.settles?.at ?? null, t.vanishesAt]) if (at !== null && !byMs.has(ms(at))) byMs.set(ms(at), at);
  }
  return [...byMs.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
}

/** Where one transaction stands at a moment. */
export type TxState = 'not yet' | 'held' | 'settled' | 'gone';

export function txState(t: ScenarioTransaction, now: number): TxState {
  if (ms(t.createdAt) > now) return 'not yet';
  if (t.vanishesAt !== null && ms(t.vanishesAt) <= now) return 'gone';
  if (t.settles !== null && ms(t.settles.at) <= now) return 'settled';
  return 'held';
}

/** Whether the transaction ever sits in HELD: it disappears, or it settles after it appears. */
export function everHeld(t: ScenarioTransaction): boolean {
  return t.settles === null || ms(t.settles.at) > ms(t.createdAt);
}

/** The AUD amount the bank shows for a transaction at a moment: the settled amount once it has settled. */
export function amountAt(t: ScenarioTransaction, now: number): number {
  return txState(t, now) === 'settled' && t.settles !== null ? t.settles.amount : t.amount;
}

/** How many transactions the bank shows at a moment, and how many of those are held and settled. */
export function counts(s: Scenario, now: number): { visible: number; held: number; settled: number } {
  let held = 0;
  let settled = 0;
  for (const t of s.transactions) {
    const st = txState(t, now);
    if (st === 'held') held++;
    if (st === 'settled') settled++;
  }
  return { visible: held + settled, held, settled };
}

/** The available balance at a moment: the opening balance plus every transaction showing, held ones included. */
export function balanceAt(s: Scenario, now: number): number {
  let total = s.account.openingBalance;
  for (const t of s.transactions) {
    const st = txState(t, now);
    if (st === 'held' || st === 'settled') total += amountAt(t, now);
  }
  return total;
}
