// Yashoda summary bill → the "Bill details" of POWERGRID's PRANIT portal
// (etender.powergrid.in → Vendor Bill Tracking; the form itself is SAP's Web
// Dynpro app ZVEN_TRACK on srm.powergrid.in, inside the portal's frames).
// Pure: the route loads the documents. Asked 2026-11-30 — "like BHEL":
//
//   Admission Date   D.O.A           Discharge Date   D.O.D        (dd.mm.yyyy, as the site writes them)
//   Invoice Number   the summary bill's invoice number (ICO…)
//   Invoice Date     D.O.D's date (the user, 2026-11-30)
//   Bill lines       ONE ROW PER DOCUMENT TYPE, holding the summary's lines for it added up:
//                    Total Amount (Incl. Tax); Discount and Paid by Employee 0 (the company pays all)
//
// The staff pick the patient's request in "Medical IPD requests" themselves; the
// site shows no IP number, so the panel checks the patient's name (and age).
// E-Mail, Tax Amount and GST, Review, and everything after it stay with the
// person until the client says otherwise. Nothing is saved or submitted.

const { addSummaryIssues } = require('./summary-issues');

const round2 = (n) => Math.round(n * 100) / 100;
const sum = (list) => round2(list.reduce((s, n) => s + (n || 0), 0));
const same = (a, b) => a != null && b != null && Math.abs(a - b) < 0.011;

/** Lab, radiology and cardiology lines — Investigations (as NTPC's Charges Tests). */
const TESTS = new RegExp([
  'LABORATORY', '\\bLAB\\b', 'PATHOLOG', 'HA?EMATOLOG', 'BIO\\s*-?\\s*CHEM', 'MICRO\\s*BIOLOG', 'MOLECULAR', 'SEROLOG', 'CYTOLOG', 'IMMUNOLOG',
  'PARASITOLOG', 'GROUPING', 'INVESTIGATION', 'RADIOLOG', 'RADIOGRAPH', 'X[\\s-]?RAY', 'ULTRA\\s*SOUND', '\\bUSG\\b',
  'C\\.?T\\.?\\s*SCAN', '\\bCT\\b', '\\bMRI\\b', 'IMAGING', 'DOPPLER', 'MAMMOGRA', 'NUCLEAR\\s*MEDICINE', 'CARDIOLOGY', '\\bE\\.?C\\.?G\\b',
  '\\bECHO\\b', '\\bTMT\\b', 'HOLTER', '\\bRBS\\b', 'GLUCOMETER',
].join('|'), 'i');

/**
 * The site's Document types (its dropdown, spelled as there) and the summary lines
 * that go to each, in the order the rows go on the site. `sure: false`: suggested
 * on 2026-11-30, not yet confirmed by the client — said on the bill's checks.
 * Add a pattern here to bring more lines under a type.
 */
const DOC_TYPES = [
  { key: 'room', type: 'Total Room Charges', test: /ROOM\s*RENT|WARD\s*CHARGES|\bBED\s*CHARGES/i, sure: true },
  { key: 'ward', type: 'Total Room Charges', test: /POST\s*OPERATIVE\s*WARD|INTENSIVE|\bI?CCU\b|\bICU\b|\bHDU\b|ALPHA\s*BED/i, sure: false },
  { key: 'consultation', type: 'Consultation', test: /DOCTOR|CONSULTATION/i, sure: true },
  { key: 'pharmacy', type: 'Pharmacy', test: /PHARMACY|MEDICINE\s*CHARGES|\bDRUGS?\b/i, sure: true },
  { key: 'blood', type: 'Blood Bank Procedure', test: /TRANSFUS|\bSDP\b|BLOOD\s*BANK/i, sure: false },
  { key: 'investigations', type: 'Investigations', test: TESTS, sure: true },
  { key: 'anesthesia', type: 'Anesthesia charges', test: /ANA?E?STHE/i, sure: true },
  { key: 'ot', type: 'OT Charges', test: /OPERATION\s*THEAT(RE|ER)|\bO\.?\s*T\.?\s*CHARGES/i, sure: true },
  { key: 'surgery', type: 'Surgical Charges', test: /\bSURGERY\b|\bSURGEONS?\b/i, sure: true },
  { key: 'cathlab', type: 'Cathlab Charges', test: /CATHETERI[SZ]ATION|CATH\s*LAB/i, sure: false },
  { key: 'procedures', type: 'Procedures', test: /PROCEDURE/i, sure: true },
  { key: 'consumables', type: 'Consumables', test: /CONSUMABLE|DISPOSABLE/i, sure: true },
  { key: 'equipment', type: 'Equipment charges', test: /INSTRUMENT|EQUIPMENT/i, sure: false },
  { key: 'physio', type: 'Physiotherapy', test: /PHYSIOTHERAPY/i, sure: true },
  { key: 'package', type: 'Package Charges', test: /PACKAGE/i, sure: true },
];
/** A line that fits none of them — added up here, and named on the checks. */
const OTHERS = { key: 'others', type: 'Hospital services (others)', sure: false };
/**
 * Tried in this order: "TRANSFUSION MEDICINE" is blood bank, not a test; "SURGICAL PATHOLOGY" is a test, not
 * surgery; "BED SIDE PROCEDURE CHARGES" is a procedure, not a bed; ICU and post-operative wards are rooms.
 */
const MATCH_ORDER = ['blood', 'investigations', 'pharmacy', 'anesthesia', 'ot', 'surgery', 'cathlab', 'procedures', 'consumables',
  'equipment', 'physio', 'package', 'ward', 'room', 'consultation'].map((key) => DOC_TYPES.find((t) => t.key === key));

/** The bill is made out to POWERGRID ("POWER GRID CORPORATION INDIA LTD"). */
const POWERGRID_COMPANY = /POWER\s*GRID|\bPGCIL\b/i;

/** "SDP TRANSFUSSION (1,650.00 - 20.00 %)" → "SDP TRANSFUSSION": a discount the line shows is not its name. */
const lineName = (name) => String(name || '').replace(/\(\s*[\d,.\s]+-\s*[\d,.\s]+%?\s*\)/g, ' ').replace(/\s+/g, ' ').trim();

/** { date: "2026-09-11" } → "11.09.2026", as the site's date boxes show it. */
function siteDate(when) {
  if (!when?.date) return null;
  const [y, m, d] = when.date.split('-');
  return `${d}.${m}.${y}`;
}

const typeOf = (name) => MATCH_ORDER.find((t) => t.test.test(name)) ?? OTHERS;

/**
 * summary: structured yashoda-summary-bill (required). final: yashoda-final-bill (optional,
 * only checked to be the same patient's). → see PowergridClaim in web/projects/shared/src/api-types.ts.
 */
function buildPowergridClaim({ summary, final }) {
  const checks = [];
  // at: { doc: 'final' | 'summary', page } — where on the bill; the panel opens the PDF there.
  const add = (level, message, at) => checks.push({ level, message, ...(at ? { at } : {}) });
  const first = { doc: 'summary', page: 1 };

  addSummaryIssues(add, final, summary);
  if (final && final.patient?.ipNo && summary.patient?.ipNo && final.patient.ipNo !== summary.patient.ipNo) {
    add('error', `The bills are for different patients: IP ${final.patient.ipNo} (final) vs IP ${summary.patient.ipNo} (summary)`);
  }
  const company = summary.patient?.company;
  if (company && !POWERGRID_COMPANY.test(company)) {
    add('warning', `The summary bill is made out to "${company}", not POWERGRID — check this is the right bill`, first);
  }

  const invoiceNo = summary.invoiceNo ?? null;
  const admissionDate = siteDate(summary.patient?.admission);
  const dischargeDate = siteDate(summary.patient?.discharge);
  if (!invoiceNo) add('warning', 'Invoice number not read from the summary bill — Invoice Number is left for you', first);
  if (!admissionDate) add('warning', 'D.O.A not read from the summary bill — the admission date is left for you', first);
  if (!dischargeDate) add('warning', 'D.O.D not read from the summary bill — the discharge date and Invoice Date are left for you', first);

  // Each line of the summary goes to its Document type; the types keep the order of DOC_TYPES.
  const parts = new Map();
  for (const c of summary.categories || []) {
    if (c.amount == null) continue; // unreadable: said below
    if (c.amount === 0) continue; // nothing to enter for a line the bill charges nothing for
    const name = lineName(c.name);
    const t = typeOf(name);
    const key = t.type; // "ward" lines join the room row: one row per Document type
    if (!parts.has(key)) parts.set(key, { type: t.type, lines: [], unsure: [] });
    const p = parts.get(key);
    p.lines.push({ name, amount: c.amount });
    if (!t.sure) p.unsure.push(name);
  }
  const order = [...new Set([...DOC_TYPES.map((t) => t.type), OTHERS.type])];
  const rows = order
    .filter((type) => parts.has(type))
    .map((type) => {
      const p = parts.get(type);
      return { documentType: type, amount: sum(p.lines.map((l) => l.amount)), lines: p.lines.map((l) => l.name), unsure: p.unsure };
    })
    .filter((r) => r.amount !== 0);
  if (!rows.length) add('warning', 'No charges read from the summary bill — the bill lines are left for you', first);

  for (const r of rows.filter((x) => x.unsure.length)) {
    add(r.documentType === OTHERS.type ? 'warning' : 'info',
      r.documentType === OTHERS.type
        ? `${r.unsure.join(', ')}: no Document type fits — entered as "${OTHERS.type}"; check with the client`
        : `${r.unsure.join(', ')} entered as "${r.documentType}" — not yet confirmed by the client`,
      first);
  }

  const unread = (summary.categories || []).filter((c) => c.amount == null);
  if (unread.length) {
    add('warning', `${unread.map((c) => lineName(c.name)).join(', ')}: amount not readable — in no row; enter it yourself`, { doc: 'summary', page: unread[0].page ?? 1 });
  }

  const rowsTotal = sum(rows.map((r) => r.amount));
  const gross = summary.totals?.gross ?? null;
  if (gross != null && !unread.length && !same(rowsTotal, gross)) {
    add('warning', `The rows add up to ${rowsTotal}, the summary bill's total amount is ${gross} — check the rows against the bill`, first);
  }
  const gst = summary.totals?.gst ?? null;
  if (gst) {
    add('warning', `GST ${gst} is in no row (the client has not said where it goes — Tax Amount?): the rows come to ${rowsTotal}, the bill with GST to ${summary.totals.withGst ?? round2(rowsTotal + gst)}`, first);
  }

  return {
    patient: { ...(final?.patient || {}), ...(summary.patient || {}) },
    ipNo: summary.patient?.ipNo ?? final?.patient?.ipNo ?? null,
    invoiceNo,
    admissionDate,
    dischargeDate,
    invoiceDate: dischargeDate,
    rows: rows.map(({ unsure, ...r }) => ({ ...r, confirmed: unsure.length === 0 })),
    totals: { billTotal: gross, gst, withGst: summary.totals?.withGst ?? null, rows: rowsTotal },
    checks,
  };
}

module.exports = { buildPowergridClaim, DOC_TYPES, OTHERS, lineName, siteDate };
