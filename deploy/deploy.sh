#!/usr/bin/env bash
# Deploy reebooks to a Linux box over SSH: build here, copy the bundle, run it under systemd on
# 127.0.0.1:8788, reached over the box's tailnet, with a nightly copy of its database for the box's backup.
#
#   deploy/deploy.sh
#
# Which box, which address and which backup come from the site config, ~/.config/reebooks/site.env: it lives
# outside the repo and is never committed (deploy/site.env.example lists its settings). Needs passwordless sudo on the box. Safe to run again: it keeps the data and the secret key
# (/etc/reebooks/env is created once, on the box, and never sent anywhere).
set -euo pipefail

SITE_ENV="$HOME/.config/reebooks/site.env"
[ -f "$SITE_ENV" ] || { echo "$SITE_ENV is missing: copy deploy/site.env.example there and fill it in" >&2; exit 1; }
# shellcheck disable=SC1090
. "$SITE_ENV"
HOST="$REEBOOKS_DEPLOY_HOST"
PUBLIC_URL="$REEBOOKS_PUBLIC_URL"
BACKUP_SCRIPT="$REEBOOKS_BACKUP_SCRIPT"
FAILURE_UNIT="$REEBOOKS_FAILURE_UNIT"
BACKUP_CALENDAR="$REEBOOKS_BACKUP_CALENDAR"
NODE_VERSION="v26.14.0"
PORT="8788"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PUBLIC_HOST="${PUBLIC_URL#https://}"
case "$PUBLIC_HOST" in *:*) ;; *) PUBLIC_HOST="$PUBLIC_HOST:443" ;; esac   # tailscale names every address with its port

echo "[1/6] building the server bundle"
(cd "$ROOT/server" && npm run build --silent)
test -f "$ROOT/web/index.html" || { echo "web/index.html is missing: build the web app first" >&2; exit 1; }

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/app/server/dist"
cp "$ROOT/server/dist/server.mjs" "$STAGE/app/server/dist/"
cp "$ROOT/server/package.json" "$STAGE/app/server/"   # the server reports its version from it
rsync -a --exclude '.DS_Store' "$ROOT/web/" "$STAGE/app/web/"
cp "$ROOT/deploy/backup.mjs" "$STAGE/app/"
sed "s|@FAILURE_UNIT@|$FAILURE_UNIT|" "$ROOT/deploy/reebooks-backup.service.in" > "$STAGE/reebooks-backup.service"
sed "s|@BACKUP_CALENDAR@|$BACKUP_CALENDAR|" "$ROOT/deploy/reebooks-backup.timer.in" > "$STAGE/reebooks-backup.timer"
if grep -q '@[A-Z_]*@' "$STAGE/reebooks-backup.service" "$STAGE/reebooks-backup.timer"; then echo "a backup unit has an unfilled @...@" >&2; exit 1; fi

echo "[2/6] copying to $HOST"
rsync -a --delete "$STAGE/app/" "$HOST:/tmp/reebooks-app/"
scp -q "$ROOT/deploy/reebooks.service" "$STAGE/reebooks-backup.service" "$STAGE/reebooks-backup.timer" "$HOST:/tmp/"

echo "[3/6] installing on $HOST"
ssh "$HOST" "sudo NODE_VERSION='$NODE_VERSION' PORT='$PORT' PUBLIC_URL='$PUBLIC_URL' bash -s" <<'REMOTE'
set -euo pipefail

if ! id reebooks >/dev/null 2>&1; then
  echo "  creating the reebooks system user"
  useradd --system --home-dir /var/lib/reebooks --create-home --shell /usr/sbin/nologin reebooks
fi
install -d -o reebooks -g reebooks -m 700 /var/lib/reebooks

if [ "$(/opt/reebooks/node/bin/node --version 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  echo "  installing Node $NODE_VERSION"
  tmp="$(mktemp -d)"
  base="https://nodejs.org/dist/$NODE_VERSION"
  file="node-$NODE_VERSION-linux-x64.tar.xz"
  curl -fsSL "$base/$file" -o "$tmp/$file"
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
  rm -rf /opt/reebooks/node.new && mkdir -p /opt/reebooks/node.new
  tar -xJf "$tmp/$file" -C /opt/reebooks/node.new --strip-components=1
  rm -rf /opt/reebooks/node && mv /opt/reebooks/node.new /opt/reebooks/node
  rm -rf "$tmp"
fi

rm -rf /opt/reebooks/app.new && cp -R /tmp/reebooks-app /opt/reebooks/app.new
# Root's, and readable by the reebooks user whatever umask the bundle was built under.
chown -R root:root /opt/reebooks/app.new && chmod -R u=rwX,go=rX /opt/reebooks/app.new
rm -rf /opt/reebooks/app.old && { [ -d /opt/reebooks/app ] && mv /opt/reebooks/app /opt/reebooks/app.old || true; }
mv /opt/reebooks/app.new /opt/reebooks/app

if [ ! -f /etc/reebooks/env ]; then
  echo "  creating /etc/reebooks/env with a new secret key (it never leaves this box)"
  install -d -m 750 -o root -g reebooks /etc/reebooks
  umask 027
  printf 'REEBOOKS_DATA_DIR=/var/lib/reebooks\nREEBOOKS_SECRET_KEY=%s\nREEBOOKS_HOST=127.0.0.1\nREEBOOKS_PORT=%s\nREEBOOKS_PUBLIC_URL=%s\n' \
    "$(openssl rand -base64 32)" "$PORT" "$PUBLIC_URL" > /etc/reebooks/env
  chown root:reebooks /etc/reebooks/env && chmod 640 /etc/reebooks/env
fi
grep -qx "REEBOOKS_PUBLIC_URL=$PUBLIC_URL" /etc/reebooks/env || { echo "/etc/reebooks/env has a different REEBOOKS_PUBLIC_URL; fix it by hand" >&2; exit 1; }

# A copy of the database as it is before the new version's migrations run (kept until the next deploy).
if [ -f /var/lib/reebooks/reebooks.sqlite ]; then
  runuser -u reebooks -- env REEBOOKS_DATA_DIR=/var/lib/reebooks /opt/reebooks/node/bin/node /opt/reebooks/app/backup.mjs before-deploy
fi

install -m 644 /tmp/reebooks.service /tmp/reebooks-backup.service /tmp/reebooks-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --quiet reebooks
systemctl enable --quiet --now reebooks-backup.timer
systemctl restart reebooks
REMOTE

echo "[4/6] waiting for reebooks to answer on $HOST"
ssh "$HOST" 'for i in $(seq 1 30); do curl -fsS -o /dev/null http://127.0.0.1:'"$PORT"'/api/openapi.json && { echo "  up"; exit 0; }; sleep 1; done; echo "  reebooks did not start; last log lines:" >&2; sudo journalctl -u reebooks -n 40 --no-pager >&2; exit 1'

echo "[5/6] checking tailscale serve sends $PUBLIC_URL to reebooks"
# It is set up once by hand on the box: tailscale serve --bg --https=<the port in $PUBLIC_URL> http://127.0.0.1:$PORT. See README.
ssh "$HOST" "tailscale serve status --json" | node -e '
  const [host, proxy] = process.argv.slice(1);
  const web = JSON.parse(require("node:fs").readFileSync(0, "utf8")).Web ?? {};   // absent when nothing is served
  const found = web[host]?.Handlers["/"]?.Proxy;
  if (found !== proxy) { console.error(`tailscale serve sends ${host} to ${found ?? "nothing"}, not ${proxy} (see README)`); process.exit(1); }
' "$PUBLIC_HOST" "http://127.0.0.1:$PORT"
curl -fsS -o /dev/null "$PUBLIC_URL/api/openapi.json" || { echo "$PUBLIC_URL does not answer (is this machine on the tailnet?)" >&2; exit 1; }
echo "  live at $PUBLIC_URL"

echo "[6/6] checking the box's backup carries the database copies, the attached files and the key off the box"
# The box's own backup ($BACKUP_SCRIPT, set up by hand) must include /var/lib/reebooks/backup (the nightly and
# before-deploy copies of the database), /var/lib/reebooks/files (the files attached to transactions, each written
# once and never changed) and /etc/reebooks/env (the key to the stored bank feed tokens).
for path in /var/lib/reebooks/backup /var/lib/reebooks/files /etc/reebooks/env; do
  ssh "$HOST" "sudo grep -q '$path' '$BACKUP_SCRIPT'" \
    || { echo "the box's backup ($BACKUP_SCRIPT) does not include $path (see README)" >&2; exit 1; }
done
ssh "$HOST" "sudo test -f /var/lib/reebooks/backup/nightly.sqlite" || ssh "$HOST" "sudo systemctl start reebooks-backup.service"
echo "  backed up nightly"

if ssh "$HOST" "sudo journalctl -u reebooks -n 200 --no-pager" | grep -q 'claim='; then
  echo
  echo "No owner yet. The one-time owner link is in the server log on $HOST:"
  echo "  ssh $HOST 'sudo journalctl -u reebooks -n 200 --no-pager | grep claim= | tail -1'"
fi
