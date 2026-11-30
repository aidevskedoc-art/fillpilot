#!/usr/bin/env bash
# Builds the FillPilot server package for Linux: release/fillpilot-server-linux.tar.gz.
# Run on Linux (GitHub's build does, see .github/workflows/build.yml) from the repository,
# after the dashboard is built (web: npm ci && npm run build):
#   bash deploy/linux/build-package.sh
#
# The package (one folder, "fillpilot"):
#   node/bin/node              the Node.js runtime — nothing to install on the server
#   backend/                   the server: code, database schema, admin scripts, its modules for Linux
#   web/dist/dashboard/browser the built dashboard, served by the backend at http://<server>:4100/
#   tesseract/<ubuntu>/*.deb   Tesseract OCR for Ubuntu 22.04 / 24.04 — unpacked by install.sh, no apt needed
#   install.sh                 installs or upgrades it as the systemd service "fillpilot"
#   fillpilot.service          that service
#   fillpilot.env.example      the settings template (install.sh copies it to /etc/fillpilot/fillpilot.env)
#   SERVER-SETUP.md            the guide for IT
#   VERSION                    which commit it was built from
# No patient data, no settings and no passwords are in it.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
here="$root/deploy/linux"
out="$root/release/fillpilot"
dashboard="$root/web/dist/dashboard/browser"

[ -f "$dashboard/index.html" ] || { echo "Build the dashboard first: cd web && npm ci && npm run build" >&2; exit 1; }

rm -rf "$out" "$root/release/fillpilot-server-linux.tar.gz"
mkdir -p "$out/backend/scripts" "$out/web/dist/dashboard" "$out/node/bin"

# The backend: its code (with the Excel templates), the schema, and the admin scripts run on a server.
cp -r "$root/backend/src" "$root/backend/sql" "$out/backend/"
cp "$root/backend/package.json" "$root/backend/package-lock.json" "$out/backend/"
for script in reset-admin.js team-report.js allow-site.js diagnose-login.js ocr-dump.js; do
  cp "$root/backend/scripts/$script" "$out/backend/scripts/"
done
# Not used on a Linux server: Windows' OCR, and the portable no-database reader (package/).
rm -f "$out/backend/src/ocr/windows.js" "$out/backend/src/ocr/windows-ocr.ps1" "$out/backend/src/reader-server.js"
# Its modules, for Linux (the PDF renderer's native part is per system) — glibc only (Ubuntu, Debian, RHEL), not Alpine's musl.
(cd "$out/backend" && npm ci --omit=dev --no-audit --no-fund)
rm -rf "$out/backend/node_modules/@napi-rs/canvas-linux-x64-musl"

# The dashboard.
cp -r "$dashboard" "$out/web/dist/dashboard/"

# Tesseract (OCR for scanned bills) as Ubuntu's own packages, for servers with no internet:
# install.sh unpacks the set for the server's release into the program folder. TESSERACT_UBUNTU picks the releases.
node "$here/fetch-tesseract.js" "$out/tesseract"

# The Node.js runtime this was built and tested with.
node_bin="$(command -v node)"
cp "$node_bin" "$out/node/bin/node"
node_home="$(dirname "$(dirname "$(readlink -f "$node_bin")")")"
[ -f "$node_home/LICENSE" ] && cp "$node_home/LICENSE" "$out/node/LICENSE"

# Installing and running it.
cp "$here/install.sh" "$here/fillpilot.service" "$here/fillpilot.env.example" "$here/SERVER-SETUP.md" "$out/"
chmod +x "$out/install.sh" "$out/node/bin/node"
{
  echo "FillPilot server for Linux"
  echo "commit:  $(git -C "$root" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  echo "built:   $(date -u +%Y-%m-%dT%H:%MZ)"
  echo "node:    $("$out/node/bin/node" --version)"
} > "$out/VERSION"

tar -czf "$root/release/fillpilot-server-linux.tar.gz" -C "$root/release" fillpilot
echo "Built $root/release/fillpilot-server-linux.tar.gz ($(du -h "$root/release/fillpilot-server-linux.tar.gz" | cut -f1))"
