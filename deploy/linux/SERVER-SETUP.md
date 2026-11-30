# FillPilot server on Linux — setup guide

For hospital IT. FillPilot's server is one program on **port 4100**. It does two jobs:

- it reads the hospital's bill PDFs for the team's Chrome extension (the FillPilot side panel);
- it serves the dashboard (users, units, approved websites, team report) at `http://<server>:4100/`.

Its data is in the PostgreSQL database the team already uses. Bills are read in memory and never stored.

This package installs both jobs. The Chrome extension stays as it is; each PC only gets
the new server's address (step 6).

## 1. What you need

| | |
|---|---|
| Server | 64-bit (x86_64) Linux with systemd and glibc 2.28 or newer: Ubuntu 20.04+, Debian 11+, RHEL / Rocky / Alma 8+. Suggested: 2 CPUs, 4 GB RAM (reading scanned bills is the heavy part), 1 GB free disk. |
| Node.js | Version 20 or newer (24 recommended), installed system-wide — `node --version`. A package built on GitHub carries its own and uses that instead. A Node.js installed with nvm in someone's home folder cannot be used by the service. |
| OCR | Tesseract with English data, to read scanned bills. **On Ubuntu 22.04 or 24.04 nothing is needed:** the package brings Ubuntu's own Tesseract and `install.sh` unpacks it into the program folder (no apt, no internet, nothing else on the system changes). If the server already has Tesseract with English, that one is used. Other systems: `sudo apt install tesseract-ocr tesseract-ocr-eng` (Ubuntu/Debian) or `sudo dnf install tesseract tesseract-langpack-eng` (RHEL family, EPEL may be needed). |
| Database | The FillPilot database the current server uses. The database admin adds **this server's address** to `pg_hba.conf` for that database and user. |
| Network | This server → PostgreSQL (5432). The team's PCs → this server, TCP **4100**. |
| Package | `fillpilot-server-linux.tar.gz` — on GitHub: Actions → **Build** → the latest run → Artifacts → `fillpilot-server-linux` (the download is a .zip that holds the .tar.gz). |
| Settings | The database values (`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PGSSL`) from the current server's `backend\.env`. |

## 2. Install

```bash
tar -xzf fillpilot-server-linux.tar.gz
cd fillpilot
sudo ./install.sh                               # program, service, settings file, data folder
sudo nano /etc/fillpilot/fillpilot.env          # fill in the database values (below)
sudo systemctl start fillpilot
```

To keep FillPilot with the server's other projects (for example in `/var/www`), give the folder:
`sudo FILLPILOT_HOME=/var/www/fillpilot ./install.sh` — then read `/var/www/fillpilot` for `/opt/fillpilot` below.
Running it from that folder itself installs it in place.

`install.sh` puts everything in place and says what it did:

| Where | What |
|---|---|
| `/opt/fillpilot` | the program (server and dashboard; `node/bin/node` is the Node.js it runs on; `tesseract/tesseract` the OCR it runs, when the server has no Tesseract of its own) |
| `/etc/fillpilot/fillpilot.env` | its settings, including the database password — `root:fillpilot`, mode 640 |
| `/var/lib/fillpilot/storage` | PDFs uploaded in the dashboard's any-PDF mode (deleted after `RETENTION_DAYS`) |
| service `fillpilot` | runs as the system user `fillpilot`, starts at boot, restarts if it stops |
| `journalctl -u fillpilot` | its messages |

In `/etc/fillpilot/fillpilot.env`:

- **`PGHOST` … `PGSSL`** — copy them from the current server. `PGSSL=true` if the database requires SSL.
  A password with `#`, spaces or quotes goes in double quotes: `PGPASSWORD="…"`.
- **`JWT_SECRET`** — already filled with a random value. Copying the current server's value instead keeps everyone signed in when they move; a new value just asks them to sign in again.
- **`ADMIN_PASSWORD`** — only used when the database has no users at all. With the team's existing database, leave it empty; everyone keeps their account.
- `OCR_PROVIDER=tesseract`, `DEMO_FORMS=false` and `STORAGE_DIR=/var/lib/fillpilot/storage` are already right.

After any change to the settings: `sudo systemctl restart fillpilot`.

### HTTPS (the team's extension uses `https://192.152.21.8:4100`)

FillPilot serves HTTPS itself on port 4100 when it is given a certificate — no web server in front is needed:

```bash
sudo mkdir -p /etc/fillpilot/tls
sudo cp server.crt server.key /etc/fillpilot/tls/            # PEM files from the hospital's certificate authority
sudo chown -R root:fillpilot /etc/fillpilot/tls && sudo chmod 640 /etc/fillpilot/tls/*
```

and in `/etc/fillpilot/fillpilot.env`:

```
TLS_CERT_FILE=/etc/fillpilot/tls/server.crt
TLS_KEY_FILE=/etc/fillpilot/tls/server.key
```

- The certificate must name the address the PCs use: **IP address 192.152.21.8** in its Subject Alternative Names.
  A certificate made for a name only (no IP) is refused by Chrome at an IP address.
- The certificate must be **trusted on every team PC**: signed by a certificate authority already in the PCs'
  Windows certificate store (the hospital's own, pushed by Group Policy), or that authority added to it. Otherwise
  Chrome shows "Not secure" for the dashboard and the extension cannot reach the server at all — it says
  "Cannot reach the server".
- If the certificate has a chain (intermediate certificates), put the server certificate first, then the intermediates, in `server.crt`.

If IT already puts a web server (nginx, Apache) with the certificate in front on port 4100, leave the two settings
empty and run FillPilot on another port behind it (`PORT=4101`, `HOST=127.0.0.1`).

## 3. Open port 4100

Allow the team's PCs, for example:

```bash
sudo ufw allow from 192.152.23.0/24 to any port 4100 proto tcp            # Ubuntu (ufw)
sudo firewall-cmd --permanent --add-port=4100/tcp && sudo firewall-cmd --reload   # RHEL (firewalld)
```

Use the hospital's own address ranges. A network firewall between the PCs and the server needs the same rule.

## 4. Check it

```bash
systemctl status fillpilot --no-pager
curl http://localhost:4100/api/health                 # {"status":"ok"}   (with HTTPS: curl -k https://localhost:4100/api/health)
sudo journalctl -u fillpilot -n 30 --no-pager         # "FillPilot backend listening on https://…", no errors
```

From a team PC, open `https://192.152.21.8:4100/` in Chrome: the dashboard's sign-in page, with **no** certificate
warning (a warning means the PC does not trust the certificate — the extension will not connect). Sign in with an
existing FillPilot account.

## 5. Test bill reading before the team moves

The current server runs on Windows and reads scanned bills with Windows' built-in OCR. On Linux,
Tesseract reads them instead, and FillPilot's bill reading was tuned on the Windows engine. Tesseract
makes different reading mistakes, so **check it on real bills before the team relies on it**:

1. On one PC, point the FillPilot panel at the new server: the gear icon → **Change** →
   `http://<server>:4100` → Save, then sign in.
2. Read 5–10 patients' bills that were already done on the current server — for each site the team
   uses (TGNPDCL, BHEL, Coal India, PM-JAY, NTPC).
3. Compare with the current server: the same rows and amounts, and no more red or orange checks than before.

The SPDCL and TG Transco Excel files come from the HIS Excel exports, which need no OCR, so they come out the same.

If the new server reads bills worse, keep the team on the current server and send the
FillPilot developer screenshots of the checks with the patient's IP number. The reading can be tuned for Tesseract.

## 6. Move the team

- **Extension:** the new build already uses `https://192.152.21.8:4100`. A PC with an older build: the FillPilot
  panel's gear icon → **Change** → `https://192.152.21.8:4100` → Save.
- **Dashboard:** admins use `https://192.152.21.8:4100/` from now on.
- Keep the current server running for a few days, so anyone not yet moved can still work.

## 7. Day to day

```bash
sudo systemctl status fillpilot          # running?
sudo systemctl restart fillpilot         # after a settings change
sudo journalctl -u fillpilot -f          # follow its messages
```

Admin tasks, from `/opt/fillpilot/backend` (they read the same settings):

```bash
cd /opt/fillpilot/backend
sudo -u fillpilot ../node/bin/node scripts/reset-admin.js                         # Admin locked out: back to ADMIN_USERNAME / ADMIN_PASSWORD
sudo -u fillpilot ../node/bin/node scripts/team-report.js 2026-11-01 2026-11-30   # Team report as CSV, in /opt/fillpilot/backend/reports
```

## 8. Upgrade

Unpack the new package and run its `install.sh` again:

```bash
tar -xzf fillpilot-server-linux.tar.gz && cd fillpilot && sudo ./install.sh
```

The settings and the data are kept. The version before is kept as `/opt/fillpilot.old`; to go back to it:

```bash
sudo systemctl stop fillpilot
sudo rm -rf /opt/fillpilot && sudo mv /opt/fillpilot.old /opt/fillpilot
sudo systemctl start fillpilot
```

## 9. When it does not start

`sudo journalctl -u fillpilot -n 50 --no-pager` says why:

| Message | Fix |
|---|---|
| `JWT_SECRET env var must be set …` | `JWT_SECRET` in the settings: 32 characters or more. |
| `no pg_hba.conf entry for host "<this server>"` | The database admin allows this server's address (section 1). |
| `password authentication failed` | `PGUSER` / `PGPASSWORD`. |
| `connect ETIMEDOUT` / `ECONNREFUSED` (port 5432) | `PGHOST` / `PGPORT`, or a firewall between this server and the database. |
| `… does not support SSL` / `… requires SSL` | `PGSSL=false` / `PGSSL=true`. |
| `Port 4100 is in use by another program` | Free the port, or set `PORT` (then the team's address changes too). |
| The panel says `Tesseract is not installed on this server` | Run the package's `sudo ./install.sh` again and read its **OCR** part: it says which Tesseract it set up, or why the bundled one does not fit this server (another Ubuntu release, not amd64). Or install Tesseract with English data (section 1). Then restart. |

## 10. Backups and removal

- Back up the **database** (the database admin's usual backups) and `/etc/fillpilot/fillpilot.env`.
  The program itself is the package — nothing else on this server needs a backup.
- To remove FillPilot:
  ```bash
  sudo systemctl disable --now fillpilot
  sudo rm -rf /etc/systemd/system/fillpilot.service /opt/fillpilot /opt/fillpilot.old /etc/fillpilot /var/lib/fillpilot
  sudo systemctl daemon-reload && sudo userdel fillpilot
  ```

### Without systemd

`install.sh` needs systemd. Elsewhere, unpack the package to `/opt/fillpilot`, write the settings to
`/opt/fillpilot/backend/.env` (from `fillpilot.env.example`), and run
`cd /opt/fillpilot/backend && ../node/bin/node src/server.js` under the server's own process supervisor.
