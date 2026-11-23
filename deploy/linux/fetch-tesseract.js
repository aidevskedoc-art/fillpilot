// Puts Tesseract (the OCR that reads scanned bills on Linux) into the server package, so a server
// with no internet needs no "apt install". Run by build-linux-package.cmd and build-package.sh:
//   node deploy/linux/fetch-tesseract.js <out-dir> [ubuntu codenames...]
//
// For each Ubuntu release (default: jammy = 22.04 and noble = 24.04; or TESSERACT_UBUNTU="noble"),
// it takes Ubuntu's own packages: tesseract-ocr, its English and script data, and every library they
// need that is not part of every Ubuntu (Essential / Priority: required, e.g. libc6).
// Each file is checked against Ubuntu's published SHA-256. install.sh unpacks them into
// <program>/tesseract on the server only, so nothing on the system changes.
//
//   <out-dir>/<codename>/*.deb    the packages
//   <out-dir>/README.txt          what is in it
//   <out-dir>/<codename>/SHA256SUMS  their checksums
// Downloads are kept in release/tesseract-cache and reused while their checksums still match.
//   UBUNTU_MIRROR=https://<mirror>/ubuntu   another Ubuntu mirror (default: archive.ubuntu.com, then kernel.org's)
//
// No internet on the PC that builds the package: run this script alone on a PC that has it
// (Node.js 18+; it needs no other file): node fetch-tesseract.js tesseract
// bring the "tesseract" folder back, and build with  set TESSERACT_FROM=<that folder>  —
// the files are then checked against its SHA256SUMS and copied, nothing is downloaded.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOTS = ['tesseract-ocr', 'tesseract-ocr-eng', 'tesseract-ocr-osd'];
const COMPONENTS = ['main', 'universe'];
const MIRRORS = process.env.UBUNTU_MIRROR
  ? [process.env.UBUNTU_MIRROR.replace(/\/+$/, '')]
  : ['https://archive.ubuntu.com/ubuntu', 'https://mirrors.edge.kernel.org/ubuntu'];

const outDir = process.argv[2];
const codenames = process.argv.slice(3).length
  ? process.argv.slice(3)
  : (process.env.TESSERACT_UBUNTU || 'jammy noble').split(/[\s,]+/).filter(Boolean);
if (!outDir) {
  console.error('usage: node fetch-tesseract.js <out-dir> [ubuntu codenames...]');
  process.exit(1);
}
// In the repository: release/tesseract-cache. Run alone on another PC: next to the out folder.
const cacheRoot = fs.existsSync(path.resolve(__dirname, '..', '..', 'backend'))
  ? path.resolve(__dirname, '..', '..', 'release', 'tesseract-cache')
  : path.resolve(`${outDir}-cache`);

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** → Buffer, or null for 404. Retries network failures (downloads on hospital PCs get cut off). */
async function get(url, tries = 4) {
  for (let n = 1; ; n++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(300000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (n >= tries) throw new Error(`${url}: ${err.cause?.message || err.message}`);
    }
  }
}

/** A file whose SHA-256 is known: from the cache when it still matches, else downloaded and checked. */
async function getChecked(url, want, cacheFile) {
  if (fs.existsSync(cacheFile)) {
    const cached = fs.readFileSync(cacheFile);
    if (sha256(cached) === want) return cached;
  }
  for (let n = 1; n <= 3; n++) {
    const buf = await get(url);
    if (!buf) throw new Error(`${url}: not on the mirror (404)`);
    if (sha256(buf) === want) {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, buf);
      return buf;
    }
    console.log(`  ${path.basename(url)}: checksum did not match (download cut short?), trying again`);
  }
  throw new Error(`${url}: checksum never matched Ubuntu's`);
}

// ---- Debian version order (dpkg's verrevcmp) ----
function order(c) {
  if (!c) return 0;
  if (c === '~') return -1;
  if (c >= '0' && c <= '9') return 0;
  if (/[A-Za-z]/.test(c)) return c.charCodeAt(0);
  return c.charCodeAt(0) + 256;
}
const isDigit = (c) => c !== undefined && c >= '0' && c <= '9';
function verrevcmp(a, b) {
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    while ((i < a.length && !isDigit(a[i])) || (j < b.length && !isDigit(b[j]))) {
      const ac = order(a[i]);
      const bc = order(b[j]);
      if (ac !== bc) return ac - bc;
      i++;
      j++;
    }
    while (a[i] === '0') i++;
    while (b[j] === '0') j++;
    let firstDiff = 0;
    while (isDigit(a[i]) && isDigit(b[j])) {
      if (!firstDiff) firstDiff = a.charCodeAt(i) - b.charCodeAt(j);
      i++;
      j++;
    }
    if (isDigit(a[i])) return 1;
    if (isDigit(b[j])) return -1;
    if (firstDiff) return firstDiff;
  }
  return 0;
}
function splitVersion(v) {
  const m = /^(\d+):(.*)$/.exec(v);
  const rest = m ? m[2] : v;
  const k = rest.lastIndexOf('-');
  return { epoch: m ? Number(m[1]) : 0, up: k < 0 ? rest : rest.slice(0, k), rev: k < 0 ? '' : rest.slice(k + 1) };
}
function compareVersions(a, b) {
  const x = splitVersion(a);
  const y = splitVersion(b);
  return x.epoch - y.epoch || verrevcmp(x.up, y.up) || verrevcmp(x.rev, y.rev);
}

// ---- Ubuntu's index files ----
const FIELDS = new Set(['Package', 'Version', 'Architecture', 'Priority', 'Essential', 'Depends', 'Pre-Depends', 'Provides', 'Filename', 'Size', 'SHA256']);

function parsePackages(text, into) {
  for (const stanza of text.split(/\n\n+/)) {
    const p = {};
    let last = null;
    for (const line of stanza.split('\n')) {
      if (/^\s/.test(line)) {
        if (last && FIELDS.has(last)) p[last] += ` ${line.trim()}`;
        continue;
      }
      const m = /^([A-Za-z0-9-]+):\s*(.*)$/.exec(line);
      if (!m) continue;
      last = m[1];
      if (FIELDS.has(last)) p[last] = m[2];
    }
    if (!p.Package || !p.Filename || !p.SHA256) continue;
    if (p.Architecture !== 'amd64' && p.Architecture !== 'all') continue;
    const had = into.get(p.Package);
    if (!had || compareVersions(p.Version, had.Version) > 0) into.set(p.Package, p);
  }
}

/** InRelease's SHA256 list → Map(path → hash). */
function releaseHashes(text) {
  const hashes = new Map();
  let inSha = false;
  for (const line of text.split('\n')) {
    if (/^SHA256:/.test(line)) { inSha = true; continue; }
    if (inSha && /^\s/.test(line)) {
      const [hash, , file] = line.trim().split(/\s+/);
      hashes.set(file, hash);
    } else if (inSha) {
      inSha = false;
    }
  }
  return hashes;
}

async function loadIndex(code) {
  const pkgs = new Map();
  let mirror = null;
  for (const suite of [code, `${code}-updates`, `${code}-security`]) {
    let inRelease = null;
    let reached = false;
    for (const m of mirror ? [mirror] : MIRRORS) {
      try {
        inRelease = await get(`${m}/dists/${suite}/InRelease`);
        mirror = m;
        reached = true;
        break;
      } catch (err) {
        console.log(`  ${m} did not answer (${err.message.split(': ').pop()})`);
      }
    }
    if (!reached) throw new Error(`no Ubuntu mirror could be reached for ${suite} — set UBUNTU_MIRROR=https://<mirror>/ubuntu`);
    if (!inRelease) {
      if (suite === code) throw new Error(`"${code}" is not an Ubuntu release on ${mirror}`);
      continue;
    }
    const hashes = releaseHashes(inRelease.toString('utf8'));
    for (const comp of COMPONENTS) {
      const rel = `${comp}/binary-amd64/Packages.gz`;
      const want = hashes.get(rel);
      if (!want) continue;
      const gz = await getChecked(`${mirror}/dists/${suite}/${rel}`, want, path.join(cacheRoot, code, 'index', `${suite}_${comp}_Packages.gz`));
      parsePackages(zlib.gunzipSync(gz).toString('utf8'), pkgs);
      console.log(`  read ${suite}/${comp}`);
    }
  }
  return { pkgs, mirror };
}

const isBase = (p) => p.Essential === 'yes' || p.Priority === 'required';
const cleanName = (s) => s.replace(/\(.*?\)|\[.*?\]|<.*?>/g, '').trim().replace(/:[a-z0-9]+$/, '');

/** Every package the roots need, apart from what every Ubuntu has. */
function resolve(pkgs) {
  const providers = new Map();
  for (const p of pkgs.values()) {
    for (const name of (p.Provides || '').split(',').map(cleanName).filter(Boolean)) {
      if (!providers.has(name)) providers.set(name, []);
      providers.get(name).push(p);
    }
  }
  const candidates = (name) => (pkgs.has(name) ? [pkgs.get(name)] : []).concat(providers.get(name) || []);
  const wanted = new Map();
  const missing = [];
  const queue = [...ROOTS];
  while (queue.length) {
    const name = queue.shift();
    if (wanted.has(name)) continue;
    const p = pkgs.get(name);
    if (!p) { missing.push(name); continue; }
    wanted.set(name, p);
    for (const field of ['Pre-Depends', 'Depends']) {
      for (const group of (p[field] || '').split(',').map((g) => g.trim()).filter(Boolean)) {
        const alts = group.split('|').map(cleanName).filter(Boolean);
        const options = alts.flatMap(candidates);
        if (options.some(isBase)) continue;
        const pick = options[0];
        if (!pick) missing.push(`${group} (needed by ${name})`);
        else if (!wanted.has(pick.Package)) queue.push(pick.Package);
      }
    }
  }
  if (missing.length) throw new Error(`not found in Ubuntu's lists: ${missing.join('; ')}`);
  return [...wanted.values()].sort((a, b) => a.Package.localeCompare(b.Package));
}

/** TESSERACT_FROM: a folder this script made on another PC → checked and copied to outDir. */
function copyFrom(from) {
  const sets = fs.existsSync(from) ? fs.readdirSync(from).filter((d) => fs.existsSync(path.join(from, d, 'SHA256SUMS'))) : [];
  if (!sets.length) throw new Error(`${from} is not a folder made by fetch-tesseract.js (no <codename>/SHA256SUMS in it)`);
  for (const code of sets) {
    const lines = fs.readFileSync(path.join(from, code, 'SHA256SUMS'), 'utf8').split('\n').filter(Boolean);
    for (const line of lines) {
      const [hash, file] = line.split(/\s+/);
      const full = path.join(from, code, file);
      if (!fs.existsSync(full)) throw new Error(`${code}/${file} is missing — copy the whole folder again`);
      if (sha256(fs.readFileSync(full)) !== hash) throw new Error(`${code}/${file} is damaged (checksum differs) — copy it again`);
    }
    console.log(`  ${code}: ${lines.length} packages, checksums match`);
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.cpSync(from, outDir, { recursive: true });
  console.log(`Tesseract for Ubuntu ${sets.join(', ')} copied from ${from}`);
}

async function main() {
  if (process.env.TESSERACT_FROM) return copyFrom(path.resolve(process.env.TESSERACT_FROM));
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const readme = [
    'Tesseract OCR for the FillPilot server (reads scanned bills), from Ubuntu\'s own packages.',
    'install.sh unpacks the set for this server\'s Ubuntu release into <program>/tesseract/root and',
    'writes <program>/tesseract/tesseract, which FillPilot runs. The system itself is not changed.',
    'A server with its own Tesseract (apt install tesseract-ocr tesseract-ocr-eng) uses that instead.',
    '',
  ];
  for (const code of codenames) {
    console.log(`Tesseract for Ubuntu ${code}:`);
    const { pkgs, mirror } = await loadIndex(code);
    const list = resolve(pkgs);
    const dir = path.join(outDir, code);
    fs.mkdirSync(dir, { recursive: true });
    let bytes = 0;
    const sums = [];
    for (const p of list) {
      const file = path.basename(p.Filename);
      const buf = await getChecked(`${mirror}/${p.Filename}`, p.SHA256, path.join(cacheRoot, code, 'debs', file));
      fs.writeFileSync(path.join(dir, file), buf);
      sums.push(`${p.SHA256}  ${file}`);
      bytes += buf.length;
    }
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${sums.join('\n')}\n`);
    const tess = list.find((p) => p.Package === 'tesseract-ocr');
    console.log(`  ${list.length} packages, ${(bytes / 1048576).toFixed(1)} MB (tesseract-ocr ${tess.Version})`);
    readme.push(`${code}: tesseract-ocr ${tess.Version}, ${list.length} packages from ${mirror}`);
    for (const p of list) readme.push(`  ${p.Package} ${p.Version}`);
    readme.push('');
  }
  fs.writeFileSync(path.join(outDir, 'README.txt'), readme.join('\n'));
  console.log(`Tesseract packages in ${outDir}`);
}

main().catch((err) => {
  console.error(`Could not fetch Tesseract: ${err.message}`);
  process.exit(1);
});
