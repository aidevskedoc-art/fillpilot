// OCR through the Tesseract command-line program — for servers that are not
// Windows (Ubuntu: `sudo apt install tesseract-ocr`). Local only. The page
// image is written to a temp file for the program and deleted straight
// after — it contains patient data.
//
// Each page is read twice, because Tesseract's page modes fail in opposite ways on Yashoda's
// bills (measured on real bills against the Windows engine, 2026-11-23):
//   PSM 11 (sparse text)  the main reading: codes, wrapped rows and sub totals come out right,
//                         but it loses tiny marks — the count "1", the "X", a decimal point.
//   PSM 4 (one column)    keeps those marks but garbles rows whose name wraps onto two lines
//                         and misreads letters in codes (415A as 4153).
// mergeReads() keeps the PSM 11 words and takes only those marks from PSM 4.
// Tesseract's confidence is not used to drop words: it scores correct codes in this font
// ("423A", "/NIMS") at 0, so a threshold deleted them from the bill.
//
//   TESSERACT_CMD   the program (default: <program>/tesseract/tesseract — the Tesseract the
//                   Linux package brings, which install.sh sets up when the server has none —
//                   else "tesseract" from the PATH)
//   TESSERACT_LANG  language data to use (default "eng")
//   TESSERACT_PSM   one page mode only, instead of the two readings above (for testing)

const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BUNDLED = path.resolve(__dirname, '..', '..', '..', 'tesseract', 'tesseract');
const CMD = process.env.TESSERACT_CMD || (fs.existsSync(BUNDLED) ? BUNDLED : 'tesseract');
const NOT_INSTALLED = 'Tesseract is not installed on this server — run the FillPilot package\'s install.sh again (it sets up the Tesseract inside it), or: sudo apt install tesseract-ocr tesseract-ocr-eng';
const LANG = process.env.TESSERACT_LANG || 'eng';
const PSM = process.env.TESSERACT_PSM || null;
const TIMEOUT_MS = 120000;

/**
 * Tesseract's TSV → words. One row per element; level 5 is a word:
 * level page block par line word left top width height conf text
 */
function parseTsv(tsv) {
  const words = [];
  const lines = new Map();
  for (const row of tsv.split(/\r?\n/).slice(1)) {
    const c = row.split('\t');
    if (c.length < 12 || c[0] !== '5') continue;
    const text = c.slice(11).join('\t').trim();
    if (!text) continue;
    const lineKey = `${c[1]}.${c[2]}.${c[3]}.${c[4]}`;
    if (!lines.has(lineKey)) lines.set(lineKey, lines.size + 1);
    words.push({ t: text, x: Number(c[6]), y: Number(c[7]), w: Number(c[8]), h: Number(c[9]), line: lines.get(lineKey) });
  }
  return words;
}

/** Width and height from a PNG's header (IHDR is always the first chunk). */
function pngSize(png) {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

const sameRow = (a, b) => Math.abs((a.y + a.h / 2) - (b.y + b.h / 2)) <= 0.6 * Math.min(a.h, b.h);
const pitch = (w) => w.w / Math.max(w.t.length, 1);
const digitsOf = (text) => text.replace(/\D/g, '');
function overlaps(a, b) {
  const across = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const down = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return across > 0 && down > 0 && across * down >= 0.3 * Math.min(a.w * a.h, b.w * b.h);
}

/**
 * sparse (PSM 11) + block (PSM 4) → the sparse words, with what only the block reading kept:
 *   - a number PSM 11 split at its lost point ("13,500" "00"), when PSM 4 read those same digits
 *     as one amount ("13,500.00");
 *   - the count before a unit and the X after it ("1 Time(s) X 75.00").
 * Nothing else comes from PSM 4, so its garbled rows and misread codes stay out.
 */
function mergeReads(sparse, block) {
  let words = sparse.map((w) => ({ ...w }));
  for (const b of block) {
    if (!/^\d[\d,]*\.\d{2}$/.test(b.t)) continue;
    // PSM 4's box can be far too big (a ruled line above the first row stretches it), so the box
    // only has to hold the pieces, and the joined word keeps the pieces' own position.
    const parts = words
      .filter((w) => /^[\d,.]+$/.test(w.t) && w.x >= b.x - 4 && w.x + w.w <= b.x + b.w + 4
        && w.y + w.h / 2 >= b.y && w.y + w.h / 2 <= b.y + b.h)
      .sort((p, q) => p.x - q.x);
    if (parts.length < 2 || digitsOf(parts.map((p) => p.t).join('')) !== digitsOf(b.t)) continue;
    const end = parts[parts.length - 1];
    const whole = { ...parts[0], t: b.t, w: end.x + end.w - parts[0].x, h: Math.max(...parts.map((p) => p.h)) };
    words = words.filter((w) => !parts.includes(w)).concat(whole);
  }
  const added = [];
  for (const b of block) {
    if (words.some((w) => overlaps(w, b))) continue;
    const near = 2 * Math.max(pitch(b), 1);
    let unit = null;
    if (/^\d{1,4}$/.test(b.t)) {
      unit = words.find((w) => /^[A-Za-z]+\(s\)/.test(w.t) && sameRow(w, b) && w.x > b.x
        && w.x - (b.x + b.w) <= Math.max(near, 2 * pitch(w)));
    } else if (/^[xX×]$/.test(b.t)) {
      unit = words.find((w) => /\(s\)$/.test(w.t) && sameRow(w, b) && b.x > w.x
        && b.x - (w.x + w.w) <= 2 * pitch(w));
    }
    if (unit) added.push({ ...b, line: unit.line });
  }
  return words.concat(added);
}

/** One reading of the image in the given page mode → words. */
function readPage(imagePath, psm) {
  return new Promise((resolve, reject) => {
    execFile(
      CMD,
      [imagePath, 'stdout', '-l', LANG, '--psm', String(psm), '--dpi', '300', '-c', 'preserve_interword_spaces=1', 'tsv'],
      // Two readings run side by side: one thread each, so they do not fight over the CPU.
      { timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, OMP_THREAD_LIMIT: process.env.OMP_THREAD_LIMIT || '1' } },
      (err, stdout) => {
        if (err) {
          reject(new Error(err.code === 'ENOENT'
            ? NOT_INSTALLED
            : `Tesseract failed: ${err.message.split('\n')[0]}`));
          return;
        }
        resolve(parseTsv(stdout));
      },
    );
  });
}

/** png: Buffer → { width, height, words: [{ t, x, y, w, h, line }] } in image pixels. */
async function recognizePng(png) {
  const imagePath = path.join(os.tmpdir(), `pfa-ocr-${crypto.randomUUID()}.png`);
  fs.writeFileSync(imagePath, png);
  try {
    if (PSM) return { ...pngSize(png), words: await readPage(imagePath, PSM) };
    // The second reading only adds marks: if it fails, the main one still stands.
    const [sparse, block] = await Promise.all([readPage(imagePath, 11), readPage(imagePath, 4).catch(() => [])]);
    return { ...pngSize(png), words: mergeReads(sparse, block) };
  } finally {
    fs.promises.unlink(imagePath).catch(() => {});
  }
}

/** → the version line, or throws the same "not installed" message recognizePng gives. */
function version() {
  return new Promise((resolve, reject) => {
    execFile(CMD, ['--version'], { timeout: 15000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(err.code === 'ENOENT' ? NOT_INSTALLED : err.message));
      else resolve(String(stdout || stderr).split(/\r?\n/)[0]);
    });
  });
}

module.exports = { recognizePng, parseTsv, mergeReads, version };
