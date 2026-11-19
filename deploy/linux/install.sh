#!/usr/bin/env bash
# Installs FillPilot on this Linux server, or upgrades it. Run from the unpacked package folder, as root:
#   sudo ./install.sh
#
#   /opt/fillpilot                  the program (replaced on an upgrade; the one before is kept as /opt/fillpilot.old)
#   /etc/fillpilot/fillpilot.env    its settings (written once, never overwritten)
#   /var/lib/fillpilot/storage      PDFs uploaded in the dashboard's any-PDF mode (bills for the payer sites are never kept)
#   systemd service "fillpilot"     runs it as the system user "fillpilot"; starts at boot, restarts if it stops
set -euo pipefail

# Where the program goes. Another folder, to sit with the server's other projects:
#   sudo FILLPILOT_HOME=/var/www/fillpilot ./install.sh
APP="${FILLPILOT_HOME:-/opt/fillpilot}"
APP="${APP%/}"
case "$APP" in /?*) ;; *) printf 'FILLPILOT_HOME must be a full path, like /var/www/fillpilot\n' >&2; exit 1 ;; esac
CONF_DIR=/etc/fillpilot
CONF="$CONF_DIR/fillpilot.env"
DATA=/var/lib/fillpilot
SERVICE=/etc/systemd/system/fillpilot.service
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

say() { printf '\n== %s\n' "$*"; }
fail() { printf '\nInstall stopped: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "run it as root:  sudo ./install.sh"
[ -f "$here/backend/src/server.js" ] || fail "run it from the unpacked FillPilot package folder"
command -v systemctl >/dev/null || fail "this server has no systemd (systemctl) — see SERVER-SETUP.md, 'Without systemd'"

# Node.js: the package's own (node/bin/node), else the server's. The service runs as the user "fillpilot",
# which cannot reach a Node.js installed in someone's home folder (nvm).
if [ -f "$here/node/bin/node" ] && [ ! -L "$here/node/bin/node" ]; then
  node_bin="$here/node/bin/node"
  bundled=1
else
  node_bin="$(readlink -f "$(command -v node || true)" 2>/dev/null || true)"
  bundled=0
  [ -n "$node_bin" ] && [ -x "$node_bin" ] || fail "Node.js is not installed on this server (version 20 or newer is needed)"
  case "$node_bin" in
    /home/*|/root/*) fail "Node.js is installed in a home folder ($node_bin) — the service cannot use it. Install Node.js 20+ system-wide (e.g. from NodeSource or the distribution) and run this again" ;;
  esac
fi
node_version="$("$node_bin" --version 2>/dev/null || true)"
[ -n "$node_version" ] || fail "Node.js ($node_bin) does not run here — it needs 64-bit (x86_64) Linux with glibc 2.28 or newer"
node_major="${node_version#v}"; node_major="${node_major%%.*}"
[ "$node_major" -ge 20 ] 2>/dev/null || fail "Node.js $node_version is too old — FillPilot needs version 20 or newer (24 is what it is built and tested with)"

say "System user 'fillpilot'"
if id fillpilot >/dev/null 2>&1; then
  echo "already there"
else
  nologin="$(command -v nologin || echo /sbin/nologin)"
  useradd --system --home-dir "$DATA" --no-create-home --shell "$nologin" fillpilot
  echo "created"
fi

say "Program -> $APP"
systemctl stop fillpilot 2>/dev/null || true
if [ "$here" != "$APP" ]; then
  rm -rf "$APP.new"
  mkdir -p "$APP.new"
  cp -a "$here/." "$APP.new/"
  if [ -d "$APP" ]; then
    rm -rf "$APP.old"
    mv "$APP" "$APP.old"
    # The packed extension, if one was put here for the team's Chrome (Group Policy), is not in the package: keep it.
    [ -d "$APP.old/backend/extension-release" ] && cp -a "$APP.old/backend/extension-release" "$APP.new/backend/"
    echo "the one before is kept as $APP.old"
  fi
  mv "$APP.new" "$APP"
fi
chown -R root:root "$APP"
chmod 755 "$APP/install.sh"
if [ "$bundled" -eq 1 ]; then
  chmod 755 "$APP/node/bin/node"
  echo "Node.js $node_version (in the package)"
else
  # The service, the admin scripts and the guide all use $APP/node/bin/node: it points at the server's Node.js.
  mkdir -p "$APP/node/bin"
  ln -sfn "$node_bin" "$APP/node/bin/node"
  echo "Node.js $node_version (the server's own: $node_bin)"
fi
# The Team report script saves its CSV files here.
mkdir -p "$APP/backend/reports"
chown fillpilot:fillpilot "$APP/backend/reports"
cat "$APP/VERSION" 2>/dev/null || true

say "Settings -> $CONF"
mkdir -p "$CONF_DIR"
new_settings=0
if [ -f "$CONF" ]; then
  echo "kept as they are"
else
  cp "$APP/fillpilot.env.example" "$CONF"
  secret="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"   # 64 hex characters
  sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$secret|" "$CONF"
  new_settings=1
  echo "written from the template, with a new random JWT_SECRET"
fi
chown root:fillpilot "$CONF"
chmod 640 "$CONF"
# The server reads its settings from backend/.env: that is this file.
ln -sfn "$CONF" "$APP/backend/.env"

say "Data -> $DATA"
mkdir -p "$DATA/storage"
chown -R fillpilot:fillpilot "$DATA"
chmod 750 "$DATA"

say "OCR (reading scanned bills)"
ocr_ok=1
# (Outputs are read whole, never cut short, so no pipe ends early under "pipefail".)
if ! command -v tesseract >/dev/null; then
  ocr_ok=0
  echo "WARNING: Tesseract is not installed — scanned bills cannot be read."
  echo "  Ubuntu/Debian: sudo apt install tesseract-ocr tesseract-ocr-eng"
  echo "  RHEL/Rocky/Alma: sudo dnf install tesseract tesseract-langpack-eng   (EPEL may be needed)"
else
  langs="$(tesseract --list-langs 2>&1 || true)"
  if printf '%s\n' "$langs" | grep -x eng >/dev/null; then
    tesseract --version 2>&1 | sed -n 1p || true
  else
    ocr_ok=0
    echo "WARNING: Tesseract has no English language data (eng)."
    echo "  Ubuntu/Debian: sudo apt install tesseract-ocr-eng    RHEL: sudo dnf install tesseract-langpack-eng"
  fi
fi

say "Service 'fillpilot'"
# The service file names /opt/fillpilot: written for the folder actually used.
sed "s|/opt/fillpilot|$APP|g" "$APP/fillpilot.service" > "$SERVICE"
echo "program folder: $APP"
systemctl daemon-reload
systemctl enable fillpilot >/dev/null 2>&1
echo "installed; starts at boot"

port="$(sed -n 's/^PORT=\([0-9]*\).*/\1/p' "$CONF" | tail -n 1)"
port="${port:-4100}"

if [ "$new_settings" -eq 1 ]; then
  say "Next"
  echo "1. Fill in the database and the first Admin in $CONF  (sudo nano $CONF)"
  echo "2. sudo systemctl start fillpilot"
  echo "3. Check it: sudo journalctl -u fillpilot -n 30   and   http://<this server>:$port/api/health"
  exit 0
fi

say "Starting"
systemctl start fillpilot
for _ in $(seq 1 30); do
  if "$APP/node/bin/node" -e "fetch('http://127.0.0.1:$port/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" 2>/dev/null; then
    echo "FillPilot is running: http://$(hostname -I 2>/dev/null | awk '{print $1}'):$port/"
    [ "$ocr_ok" -eq 1 ] || echo "(but install Tesseract before reading bills — see above)"
    exit 0
  fi
  sleep 1
done
echo "It did not answer within 30 seconds. What it said:"
journalctl -u fillpilot -n 30 --no-pager || true
exit 1
