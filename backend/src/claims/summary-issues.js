// The summary bill's own reading problems, as the claim builders list them — with
// two things only both bills together can settle:
//   - summary amounts OCR could not read ("O" for 18,000.00). The summary reader says
//     what its total leaves for them (unreadableCharges); when the final bill's sections
//     of the same names add up to exactly that, the amounts are known and the doubt is
//     replaced by an info line.
//   - a summary amount that lost its first digits (6,42,066.38 read as 42,066.38), so
//     the charges fall short of the total (lostLeadCharge).
// Pure, except that a charge settled from the final bill is corrected on the summary.
const { normLabel } = require('../text/labels');

const round2 = (n) => Math.round(n * 100) / 100;
const same = (a, b) => a != null && b != null && Math.abs(a - b) < 0.011;

/** The final bill's totals by name — each group's, and each section's (all its groups). */
function finalTotalsByName(final) {
  const byName = new Map();
  const addTo = (key, amount) => key && byName.set(key, round2((byName.get(key) || 0) + (amount || 0)));
  for (const s of final?.sections || []) {
    for (const g of s.groups) {
      const amount = g.subTotal ?? round2(g.items.reduce((n, i) => n + (i.amount || 0), 0));
      const group = normLabel(g.name || s.name);
      addTo(group, amount);
      if (normLabel(s.name) !== group) addTo(normLabel(s.name), amount);
    }
  }
  return byName;
}

/**
 * The summary's charges add up to less than its total because one of them lost its first
 * digits in reading (PHARMACY 6,42,066.38 read as 42,066.38 — BHEL, IP 132061, 2026-11-19).
 * The summary alone cannot tell which charge it was; the final bill prints each one again.
 * When exactly one charge, beside the final bill's total of the same name, ends in the same
 * digits and makes up the whole gap, the final bill's figure is that charge.
 * → { charge, amount, name } or null. name: the charge's name without digits OCR left at
 * its end ("PHARMACY 6").
 */
function lostLeadCharge(final, summary) {
  const charges = summary?.categories || [];
  const gross = summary?.totals?.gross;
  if (!final || gross == null || !charges.length || charges.some((c) => c.amount == null)) return null;
  const gap = round2(gross - charges.reduce((n, c) => n + c.amount, 0));
  if (!(gap > 0)) return null;
  const byName = finalTotalsByName(final);
  const found = [];
  for (const charge of charges) {
    const bare = charge.name.replace(/(\s+[\d,.]+)+$/, '');
    for (const name of [...new Set([charge.name, bare])]) {
      const amount = byName.get(normLabel(name));
      if (amount != null && same(round2(amount - charge.amount), gap) && amount.toFixed(2).endsWith(charge.amount.toFixed(2))) {
        found.push({ charge, amount, name });
        break;
      }
    }
  }
  return found.length === 1 ? found[0] : null;
}

/**
 * → the summary's issues to list ({ level, message, page }, unchanged otherwise).
 * add(level, message, at) is the builder's own.
 */
function addSummaryIssues(add, final, summary) {
  let settled = null;
  const lost = summary?.issues?.some((i) => i.code === 'charges-sum') ? lostLeadCharge(final, summary) : null;
  if (lost) {
    const read = lost.charge.amount;
    settled = `Summary bill: ${lost.name} read as ${read.toFixed(2)} — its first digits were lost in reading; the final bill has ${lost.amount.toFixed(2)}, `
      + `which makes the charges add up to the total amount ${summary.totals.gross.toFixed(2)} — used`;
    Object.assign(lost.charge, { name: lost.name, amount: lost.amount, corrected: true });
  }
  const u = summary?.unreadableCharges;
  let confirmed = null;
  if (u) {
    const byName = finalTotalsByName(final);
    const found = u.names.map((n) => byName.get(normLabel(n)));
    const total = round2(found.reduce((n, a) => n + (a || 0), 0));
    if (found.every((a) => a != null) && same(total, u.amount)) {
      confirmed = `Summary bill: ${u.names.map((n, i) => `${n} ${found[i].toFixed(2)}`).join(', ')} — not readable on the summary, taken from the final bill; `
        + `together ${total.toFixed(2)}, exactly what the summary's total leaves for them`;
    }
  }
  for (const issue of summary?.issues || []) {
    if (confirmed && issue.code === 'unreadable-charges') {
      add('info', confirmed, { doc: 'summary', page: issue.page ?? null });
      continue;
    }
    if (settled && issue.code === 'charges-sum') {
      add('info', settled, { doc: 'summary', page: lost.charge.page ?? issue.page ?? null });
      continue;
    }
    add(issue.level, `Summary bill: ${issue.message}`, { doc: 'summary', page: issue.page ?? null });
  }
}

module.exports = { addSummaryIssues, finalTotalsByName, lostLeadCharge };
