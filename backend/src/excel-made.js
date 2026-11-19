// An Excel file FillPilot makes (SPDCL, TG Transco, TGNPDCL's pharmacy Excel) is counted once
// per set of files. The panel sends the same files again when a date or the tariff is changed
// — the same Excel made over — and staff may drop the same bills twice. To tell, the server
// remembers a fingerprint (SHA-256) of each set of files for a few hours, in memory only: never
// the files, their names or anything read from them, and all of it gone when the server restarts.
const crypto = require('crypto');

const KEEP_MS = 4 * 60 * 60 * 1000;

/**
 * → isNew(who, site, buffers): true the first time `who` makes `site`'s Excel from these files
 * (in any order) within keepMs of the last time; false when it is the same Excel made again.
 */
function excelTracker({ keepMs = KEEP_MS, now = () => Date.now() } = {}) {
  const seen = new Map();
  return function isNew(who, site, buffers) {
    const t = now();
    for (const [key, at] of seen) if (t - at > keepMs) seen.delete(key);
    const prints = buffers.map((b) => crypto.createHash('sha256').update(b).digest('hex')).sort();
    const key = crypto.createHash('sha256').update(`${who}|${site}|${prints.join('|')}`).digest('hex');
    const fresh = !seen.has(key);
    seen.set(key, t);
    return fresh;
  };
}

module.exports = { excelTracker };
