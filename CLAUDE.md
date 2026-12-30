# THE GOSPEL

> **Avoid sensory and information overload. Do not show the user information unless it is
> directly relevant to the exact task they are doing right now.**

reebooks is reemail's idea applied to bookkeeping, and it inherits reemail's gospel whole (read
`~/git/reemail/CLAUDE.md`; reemail is the reference for every design question this file does not
answer). Every screen, default, label and line of copy is judged against it first.

- **One task per screen.** Deciding what to do next, sorting one transaction, looking through one
  bucket, looking at one transaction, writing one rule. Never two at once.
- **No scrolling list of unsorted transactions.** New transactions are sorted one at a time.
  Buckets are large squares.
- **Inside a bucket, a calm list.** Nothing opens by itself.
- **No badge soup.** A number appears only where it answers "what should I do now?".
- **Colour says where the money is going.** Every bucket has its own hue; a transaction takes on
  the hue of the bucket it is in, and while it is being put there.
- **Calm motion, calm colour, calm words.** No alarm red, no shame language.
- **Everything ends, and everything is undoable.**

# HARD RULES (the owner's, 2026-12-10)

1. **No AI suggestions. Ever.** reebooks never guesses, predicts, ranks or pre-selects a bucket,
   an account or a GST treatment from past sorting, from the accountant's old coding, from a
   model, or from any statistic. The only thing that files a transaction without the owner
   choosing is a **bank rule the owner wrote by hand**. Do not add "smart", "learned", "likely",
   "suggested" or "similar to" anything. If a feature idea needs a guess, the answer is no.
   (Why: last year the same payee was wages with one memo and stock with another, so coding by
   payee put wages in the wrong account.)
   **One list is allowed, because the owner asked for it (2026-12-10): the most used account
   codes, shown on the sorting screen before a code is typed.** It counts the lines filed under
   each account (the owner's own sorting and the ledger history), and it is the same list
   whatever transaction is on screen. Nothing in it is highlighted, and it is never narrowed,
   reordered or otherwise fitted to the line being sorted. Anything that looks at the
   transaction to decide what to show is still a suggestion, and still a no.
2. **One bank line goes into one bucket.** No splits.
3. **The accountant is never named** in the interface or in sample data. The pile for lines the
   owner cannot place is called "Not sure".
4. **No value is shown unless it is known to be right.** A total that leaves lines out says so.
   Never coerce a missing amount, date or code into a default.

# What reebooks is

Bookkeeping for a small Australian business, for an owner with an ADHD brain. Bank transactions
arrive (a CSV import, later a bank feed), and the owner sorts each into a **bucket**. A bucket is
one account of the accountant's chart, known by its code: a coloured square that appears once the
account has been used. When a period is sorted, reebooks exports a file the accountant loads into
Xero.

Decisions from the owner's interview (2026-12-10):

- **Filing is typing the account's code** (the owner, 2026-12-10, after trying "my own buckets"
  and "one bucket per chart account" and liking neither). On the sorting screen the owner types
  digits and the codes shown narrow to the ones that start that way: `2` shows the 2xx codes,
  `20` the 20x codes, and once the whole code is typed its row lights up in the account's colour
  (the owner, 2026-12-11: "so I can see the colour before I press enter") and `enter` files the
  line there. Typing alone never files anything (the owner, 2026-12-10: "Enter to confirm once
  the last number is typed"). The row lit up is always the one the owner typed in full or moved
  to with the arrows, never one reebooks chose. `/` searches and shows every code in the chart, by number or name. Nobody makes, names or edits a bucket:
  there is exactly one per chart account, and its name is the account's. An account has its
  colour from the first line it holds, whether the owner filed it, a rule did, or it came in with
  the ledger history; only an account that has never held a line is shown without one. While a code is typed, and in search, codes are listed in chart
  order. Before anything is typed, the sorting screen lists the ten most used codes, most used
  first (see HARD RULE 1 for what keeps that from being a suggestion).
- **GST on a transaction** is one of: **GST** (1/11 of the amount), **No GST**, or **Custom GST**
  (the owner types the GST dollar amount, e.g. a customs broker payment that is mostly import
  GST). The default comes from the chart's own tax rate for the account (GST when it is a
  "GST on …" rate, otherwise none); it can be changed on any one transaction.
- **Bank rules** are written by hand: text the description must contain, money in or out, an
  optional bank account, and the account code and GST to file under. A matching transaction is filed
  straight away and never comes up in sorting. A "Filed by rules" list shows what each rule did
  since the owner last looked, and any line can be pulled back out.
- **Several bank accounts**, switched from a sidebar that is not on screen until asked for. Only
  the CommBank account is set up to start. Buckets and the chart belong to the owner, not to one
  bank account.
- **One sign-in**, set up like reemail (owner claim link, password, sessions).
- **Extras in the first version:** a note on a transaction; a "Not sure" pile with the owner's
  question; any number of files of any kind attached to a transaction; GST totals per quarter.
- **Search (`s`) filters, and never ranks** (the owner asked for it, 2026-12-11). Separate
  filters each match only their own field: Description (words in the bank's text) and Amount
  (exact or a range in whole cents, with Money out or Money in) are always there, and Date,
  Account, Note or question and Bank account are added when asked for. Every filter set must
  match, and one that cannot be read stops the search rather than being left out. Results are
  every matching line in any state and bank account, newest first, at most 100. No suggestions,
  remembered searches, relevance order or totals: see HARD RULE 1 and `.dev/design/search-filters.md`.
- **Two-step sign-in and Settings are reemail's**, ported unchanged (2026-12-11): an
  authenticator-app code at sign-in, ten one-time recovery codes, and a Settings screen (`,`
  from the bank accounts panel) for the name, sign-in email, password and two-step.
- **Xero's history is brought in as it was coded** (the accountant's ledger report), as read-only
  history. The owner's own sorting starts the day after it ends.
- **Bank feed:** the owner is thinking of moving to Up. The feed client speaks Up's public API,
  and a virtual bank in this repo speaks the same API for testing. No real feed is connected.
- **Deploys happen only when the owner asks.** It runs on the owner's own box and is
  reached over Tailscale only, deployed with `deploy/deploy.sh` exactly as reemail is (first deployed
  2026-12-11). Where that is lives in `~/.config/reebooks/site.env`, never in the repo.

# Layout

| Path | What |
| --- | --- |
| `server/` | TypeScript on Node 26 (`--experimental-strip-types`, no build step in dev), SQLite (`node:sqlite`, one file), Fastify, zod. Same shape as `~/git/reemail/server`. |
| `server/src/books/` | The bookkeeping core, as pure functions with no database or HTTP: money and GST, the CommBank CSV reader, the Xero chart and ledger readers, the Xero statement writer. Held to the highest bar: a subtle mistake here is a wrong tax return. |
| `server/src/feed/` | The bank feed client (Up's API). |
| `virtual-bank/` | A pretend bank that serves Up's API from a script of transactions, for tests and demos. |
| `web/` | The web app: reemail's Ink design. Plain HTML, CSS and JS served by the server, no build step. |
| `deploy/` | Deploys the server to a Linux box over SSH (`deploy.sh`), with its systemd unit and the nightly database copy. Same shape as `~/git/reemail/deploy`. |
| `desktop/` | Electron apps for macOS, Windows and Linux, each a window onto the owner's own server, with their self-updater. Same shape as `~/git/reemail/desktop`; see `desktop/README.md`. |
| `.github/workflows/build.yml` | CI that builds, signs and releases the desktop apps and publishes master builds to the update server. |
| `packaging/update-server/` | The update server's half of the updater: its nginx snippet, and the script and units that join the parts CI uploads. Installed by `tools/setup_update_server.sh`. |
| `tools/` | One-off setup run from the owner's Mac: the update server (`setup_update_server.sh`), macOS signing secrets (`setup_macos_signing.sh`), and the disk images' notarisation, which CI runs (`notarize_dmg.sh`). |
| `.dev/` | Local data, gitignored. `.dev/real/` holds the owner's real bank and ledger files. |

Follow reemail for everything structural: every setting required with no defaults
(`server/src/config.ts`), sorting changes recorded as undoable steps (`state/step.ts`,
`state/history.ts`), live updates over one SSE stream, `index.html` versioning in `http/web.ts`.

# The desktop contract level

`desktop/src/compat.json` holds one number that both the server (`GET /api/compat`) and the
desktop apps are built with. A desktop app opens a server only when the two match, and otherwise
refuses and says which side to update (an older app offers its update). **Bump it on any change
that breaks a desktop app already out there, or that a desktop app needs a newer server for**, and
add a line below in the same commit. A server without `/api/compat` counts as level 0.

| Level | Date | What broke |
| --- | --- | --- |
| 1 | 2026-12-11 | First level: `GET /api/compat` exists. |

# Money

- Money is **integer cents** everywhere in code and in the database. Never a float, never a
  string that is parsed loosely. Amounts are signed: positive is money in.
- GST on a line is stored as positive cents. For **GST** it is the amount divided by 11, rounded
  to the nearest cent (checked against 1,621 GST lines in the accountant's ledger).
- Parsing is strict: an amount, date or code that is not exactly the expected shape is an error
  naming the file and line, never a best effort.

# The outside formats (each confirmed from a real file or the publisher's own documentation)

**CommBank CSV** (`.dev/real/commbank/`): no header row. Four columns:
`DD/MM/YYYY,"<signed amount>","<description>","<signed balance>"`, newest first. Amounts always
carry a sign and two decimals. There are no transaction ids, so a line is identified by date,
amount, description and balance together, and the balances chain
(`balance = previous balance + amount`). Exports overlap and can leave gaps; the importer merges
overlaps and reports a gap instead of hiding it.

**Xero chart of accounts CSV** (`.dev/real/xero/ChartOfAccounts.csv`): header
`*Code,Report Code,*Name,Reporting Name,*Type,*Tax Code,Description,Dashboard,Expense Claims,Enable Payments,Balance`,
CRLF line ends. Bank-type accounts have **no code**. `*Tax Code` holds Xero's tax rate display
name (`GST on Income`, `GST on Expenses`, `GST Free Income`, `BAS Excluded`).

**Xero "Account Transactions" report, xlsx** (`.dev/real/xero/`): a general ledger grouped by
account. Row 1 the report name, row 2 the organisation, row 3 `For the period <d Month yyyy> to
<d Month yyyy>`, then the header `Date, Source, Description, Reference, Debit, Credit, Running
Balance, Gross, GST`. Each account is a section: a row with only the account name, optional
`Opening Balance` and `Closing Balance` rows, dated lines, and a `Total <name>` row. One bank
transaction appears under its bank account, under the account it was coded to (with `Gross` and
`GST`), and its GST again under `Provision for GST`. `Source` is `Spend Money`, `Receive Money`,
`Bank Transfer` or `Manual Journal`. `Description` is Xero's contact name, not the bank's text.

**Xero precoded bank statement CSV** (what reebooks exports; from Xero Central, "Import a
precoded bank statement in CSV format"): one row per statement line. Required: `Date`
(DD/MM/YYYY), `Amount` (one column, money out negative, no currency symbol, no thousands
separator), `Account code` (the code only), `Tax Rate (Display Name)`. Optional: `Payee`,
`Description`, `Reference`, `Cheque number`, `Tracking1`, `Tracking2`, `Transaction Type`,
`Analysis code`. Xero creates a spend or receive money transaction for each row and reconciles
it. A row missing a required field comes in as a bare statement line. One row carries one tax
rate, so a Custom GST transaction is written as two rows that add up to the bank line.

**Up API** (`.dev/real/up/openapi.json`, from `github.com/up-banking/api`): JSON:API over HTTPS
with a bearer token. `GET /accounts`, `GET /accounts/{id}/transactions` (cursor pages via
`links.next`, `filter[since]`, `filter[status]`). A transaction has `status` `HELD` or `SETTLED`,
`rawText`, `description`, `message`, `amount.valueInBaseUnits` (signed cents), `createdAt`,
`settledAt`. Account `ownershipType` is `INDIVIDUAL` or `JOINT` only.

# Real money data on disk

`.dev/` holds the owner's real bank statements and the accountant's ledger: staff names and pay,
customers' names, suppliers, balances.

- It is gitignored. Never commit it, never paste it into a commit message, PR, issue or any
  outside service, and never publish a page or screenshot that shows it.
- Tests that need the real files read them from `.dev/real/` and are skipped by name when that
  folder is absent (say so in the test output; never fake a pass).
- Fixtures that are committed live in `server/test/fixtures/`. They are real lines with the
  shape kept exactly (quoting, signs, spacing, `Value Date:` suffixes, `Card xx1234`) and the
  people, references and amounts replaced with invented ones. Say in the fixture which real file
  it was cut from, by file name only.
- The repo is public (since 2026-12-11, so that GitHub builds the macOS app). It carries no
  one's hosts, addresses, accounts or paths, and no figure, name or line from the owner's books:
  those stay in `.dev/` and in `~/.config/reebooks/`. A reason or example in a tracked file is
  written without the real amount.

# Working rules

- Commit and push only when the owner asks.
- Copy follows the owner's rule against two-beat staccato lines ("Real fruit. Flat out."): write
  one natural sentence instead.
- A long-running command prints progress as it goes.
