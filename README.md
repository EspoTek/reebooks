# reebooks

Bookkeeping for ADHD brains, built the way [reemail](https://github.com/EspoTek/reemail) is.

One rule: **do not show the user information unless it is directly relevant to the exact task
they are doing right now.**

- Bank transactions come in from a CommBank CSV (a bank feed that speaks Up's API is built and
  tested against a pretend bank; no real feed is connected).
- Each transaction is sorted on a screen of its own by typing the account's code from the
  accountant's chart. The codes shown narrow as you type, the whole code lights up in its
  account's colour, and `enter` files the line there.
- Every transaction is GST, No GST or Custom GST (you type the GST dollar amount).
- Bank rules you write by hand file matching transactions for you. Nothing else ever chooses an
  account: reebooks makes no suggestions.
- Notes, files of any kind attached to a transaction, a "Not sure" pile with your question, GST
  totals per quarter, and undo and redo for every sorting step.
- An export your accountant loads into Xero (a precoded bank statement CSV).

reebooks is a self-hosted server plus apps. The server holds your bank accounts and all your
sorting, and serves the web app. The web app and the desktop apps (macOS, Windows, Linux) all
connect to it, so sorting done on one machine shows on every other one. All amounts are whole cents.

## Layout

| Path | What |
| --- | --- |
| `server/` | The server: TypeScript on Node 26, SQLite (one file), Fastify. REST API at `/api` (OpenAPI at `/api/openapi.json`), the web app at `/`. |
| `server/src/books/` | The bookkeeping core as pure functions: money and GST, the CommBank CSV reader, the Xero chart and ledger readers, the Xero statement writer. |
| `web/` | The web app (reemail's "Ink" design). Plain HTML, CSS and JS served by the server. |
| `virtual-bank/` | A pretend bank that serves Up's API from a script of transactions, for tests and demos. |
| `desktop/` | Electron apps for macOS, Windows and Linux. See [`desktop/README.md`](desktop/README.md). |
| `deploy/` | Deploys the server to a Linux box over SSH, reached over its tailnet. |
| `packaging/update-server/`, `tools/` | The desktop apps' update server and the one-off setup for it and for macOS signing. See [`desktop/README.md`](desktop/README.md). |

## Run the server locally

```
npm install
mkdir -p .dev
printf 'REEBOOKS_DATA_DIR=%s\nREEBOOKS_SECRET_KEY=%s\nREEBOOKS_HOST=127.0.0.1\nREEBOOKS_PORT=8401\nREEBOOKS_PUBLIC_URL=http://127.0.0.1:8401\n' \
  "$PWD/.dev/data" "$(openssl rand -base64 32)" > .dev/env      # once; .dev/ is gitignored
npm run dev
```

On first start the server logs a one-time link (`?claim=...`) that creates the owner account.
Every setting is required; the server refuses to start without one. Keep `REEBOOKS_SECRET_KEY`
safe: it decrypts the stored bank feed tokens.

`npm test` and `npm run typecheck` run the server's tests. Tests that need the owner's real bank
and ledger files read them from `.dev/real/` and are skipped by name when that folder is absent.

## Deploy

```
deploy/deploy.sh
```

Where it deploys to comes from the site config, `~/.config/reebooks/site.env`. It lives outside
the repo and is never committed; copy `deploy/site.env.example` there and fill it in.

It builds the bundle, installs Node and the app under `/opt/reebooks`, keeps data in
`/var/lib/reebooks`, creates `/etc/reebooks/env` with a secret key generated on the box (once),
and runs it as the `reebooks` systemd service on 127.0.0.1:8788. Running it again updates the
app and keeps the data.

Every night (at `REEBOOKS_BACKUP_CALENDAR`) `reebooks-backup.timer` writes a checked copy of the
database to `/var/lib/reebooks/backup/nightly.sqlite`, and each deploy writes
`before-deploy.sqlite` just before the new version's migrations run. The box's own backup
(`REEBOOKS_BACKUP_SCRIPT`) must carry `/var/lib/reebooks/backup`, `/var/lib/reebooks/files` (the
files attached to transactions) and `/etc/reebooks/env` (the key to the stored bank feed tokens)
off the box; that script is the box's, set up by hand, and the deploy checks it includes all
three. A failed copy starts the box's own failure notice (`REEBOOKS_FAILURE_UNIT`).

It is reached over Tailscale only, by the machines on the box's tailnet. That is set up once by
hand on the box: `tailscale serve --bg --https=443 http://127.0.0.1:8788`, or another port in
place of 443, which then goes in `REEBOOKS_PUBLIC_URL` too (`https://<box>.example.ts.net:<port>`).
The deploy checks it, so run it from a machine on the tailnet. `REEBOOKS_PUBLIC_URL` is also written
to the server's own config: the server only accepts sign-ins from that address.
