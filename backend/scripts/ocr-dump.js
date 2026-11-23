// node scripts/ocr-dump.js <bill.pdf> [more.pdf ...]
//
// For tuning the bill reading on a Linux server (Tesseract). Reads each PDF
// exactly as the server does and writes <bill.pdf>.ocr.json next to it:
//   - every OCR'd page's words as Tesseract gave them (the server's own
//     settings, PSM 6), and the same page read with PSM 4 and PSM 11 to compare
//     (and with the "best" English model, when engbest.traineddata is there);
//   - how long each page took, any OCR error;
//   - what FillPilot made of it: document type, warnings, and the bill's
//     items / sections in short.
// The .json holds patient data (names, amounts): copy it only to the FillPilot
// developer's PC inside the hospital, and delete it after.
//
// Run on the server:
//   cd /var/www/fillpilot/backend && ../node/bin/node scripts/ocr-dump.js /root/bills/*.pdf
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const os = require('os');
const crypto = require('crypto');

// Capture every OCR call before the PDF reader loads (it keeps a reference to recognize).
const ocr = require('../src/ocr');
const captured = [];
const recognize = ocr.recognize;
ocr.recognize = async (png) => {
  const started = Date.now();
  const entry = { ms: 0, png };
  captured.push(entry);
  try {
    const result = await recognize(png);
    entry.result = result;
    return result;
  } catch (err) {
    entry.error = err.message;
    throw err;
  } finally {
    entry.ms = Date.now() - started;
  }
};
const { extractDocument } = require('../src/extraction/extract');
const { parseTsv } = require('../src/ocr/tesseract');

const BUNDLED = path.resolve(__dirname, '..', '..', 'tesseract', 'tesseract');
const CMD = process.env.TESSERACT_CMD || (fs.existsSync(BUNDLED) ? BUNDLED : 'tesseract');

/** Languages Tesseract has, e.g. ['eng', 'engbest', 'osd']. */
function tesseractLangs() {
  return new Promise((resolve) => {
    execFile(CMD, ['--list-langs'], { timeout: 15000 }, (err, stdout, stderr) => {
      resolve(err ? [] : String(stdout || stderr).split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean));
    });
  });
}

function tesseractWords(png, psm, lang = process.env.TESSERACT_LANG || 'eng') {
  const imagePath = path.join(os.tmpdir(), `pfa-ocr-dump-${crypto.randomUUID()}.png`);
  fs.writeFileSync(imagePath, png);
  const started = Date.now();
  return new Promise((resolve) => {
    execFile(CMD, [imagePath, 'stdout', '-l', lang, '--psm', String(psm), '--dpi', '300', '-c', 'preserve_interword_spaces=1', 'tsv'],
      { timeout: 180000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
        fs.promises.unlink(imagePath).catch(() => {});
        resolve(err ? { error: err.message.split('\n')[0], ms: Date.now() - started } : { words: parseTsv(stdout), ms: Date.now() - started });
      });
  });
}

function shortStructured(s) {
  if (!s) return null;
  const out = { keys: Object.keys(s) };
  if (Array.isArray(s.sections)) {
    out.sections = s.sections.map((sec) => ({
      name: sec.name ?? sec.title ?? null,
      total: sec.total ?? sec.subTotal ?? null,
      groups: (sec.groups || []).map((g) => ({
        name: g.name ?? g.title ?? null,
        total: g.total ?? g.subTotal ?? null,
        items: (g.items || []).map((i) => ({ description: i.description, code: i.code ?? null, codeRaw: i.codeRaw ?? null, qty: i.qty ?? null, amount: i.amount ?? null })),
      })),
    }));
  }
  for (const k of ['charges', 'checks', 'issues', 'totals', 'billTotal', 'patient']) if (s[k] !== undefined) out[k] = s[k];
  return out;
}

(async () => {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.log('Usage: node scripts/ocr-dump.js <bill.pdf> [more.pdf ...]');
    process.exit(1);
  }
  console.log(`OCR: ${await ocr.describe()}  (Tesseract command: ${CMD})`);
  // The "best" English model, if it was added as engbest.traineddata: read with it too, to compare.
  const best = (await tesseractLangs()).includes('engbest');
  console.log(best ? 'engbest found — each page is also read with it' : 'engbest not found — comparing page modes only');
  for (const file of files) {
    captured.length = 0;
    const out = { file: path.basename(file), ocr: await ocr.describe(), node: process.version, cpus: os.cpus().length };
    try {
      const started = Date.now();
      const doc = await extractDocument(fs.readFileSync(file));
      out.readMs = Date.now() - started;
      out.docType = doc.docType;
      out.warnings = doc.warnings;
      out.structured = shortStructured(doc.structured);
    } catch (err) {
      out.error = err.message;
    }
    out.pages = [];
    for (const [i, c] of captured.entries()) {
      const page = { n: i + 1, ms: c.ms, error: c.error ?? null, width: c.result?.width, height: c.result?.height, psm6: c.result?.words ?? null };
      for (const psm of [4, 11]) page[`psm${psm}`] = await tesseractWords(c.png, psm);
      if (best) page.best6 = await tesseractWords(c.png, 6, 'engbest');
      out.pages.push(page);
    }
    const target = `${file}.ocr.json`;
    fs.writeFileSync(target, JSON.stringify(out));
    const items = (out.structured?.sections || []).flatMap((s) => s.groups.flatMap((g) => g.items)).length;
    console.log(`\n${path.basename(file)}`);
    console.log(`  type: ${out.docType || 'NOT RECOGNISED'}   ${out.error ? `ERROR: ${out.error}` : `read in ${(out.readMs / 1000).toFixed(1)} s, ${items} bill items`}`);
    for (const p of out.pages) console.log(`  OCR page ${p.n}: ${p.error ? `ERROR ${p.error}` : `${p.psm6.length} words`} (${(p.ms / 1000).toFixed(1)} s)`);
    for (const w of out.warnings || []) console.log(`  warning: ${w}`);
    console.log(`  → ${target}`);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
