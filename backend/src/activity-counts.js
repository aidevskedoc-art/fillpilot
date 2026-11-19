// How the activity log's BILLS_READ entries (routes/claims.routes.js, logRead) are counted —
// the same way on the Dashboard (routes/dashboard.routes.js) and in the Team report
// (team-report.js). Counts only: the entries hold no patient details.

/** The sites a patient's bills are read for, to fill the website (one final + summary bill = 1 bill). */
const BILL_SITES = ['tgnpdcl', 'pmjay', 'cil', 'bhel'];

const inList = (sites) => sites.map((s) => `'${s}'`).join(', ');

/**
 * SQL: the Excel files FillPilot made for one entry (details.excels — counted once per set of
 * files, see excel-made.js). Entries logged before 19-11-2026 carry no count: one for each
 * SPDCL, TG Transco and pharmacy-Excel read, which also counts the same file made again after
 * a date or tariff change.
 */
const EXCELS_MADE = `COALESCE((details->>'excels')::int, CASE WHEN details->>'site' IN ('spdcl', 'tgtransco', 'tgnpdcl-pharmacy') THEN 1 ELSE 0 END)`;

/**
 * SQL: the PDFs one entry read. An entry with no pages read no PDF — SPDCL and TG Transco
 * read the HIS Excel exports, the pharmacy Excel mode may too.
 */
const PDFS_READ = `CASE WHEN COALESCE((details->>'pages')::int, 0) > 0 THEN COALESCE((details->>'files')::int, 0) ELSE 0 END`;

/** SQL select columns: the Excel files made, per kind. TGNPDCL's pharmacy Excel comes with its bills or alone. */
const EXCEL_COLUMNS = [
  `COALESCE(SUM(${EXCELS_MADE}) FILTER (WHERE details->>'site' = 'spdcl'), 0)::int AS excel_spdcl`,
  `COALESCE(SUM(${EXCELS_MADE}) FILTER (WHERE details->>'site' = 'tgtransco'), 0)::int AS excel_tgtransco`,
  `COALESCE(SUM(${EXCELS_MADE}) FILTER (WHERE details->>'site' IN ('tgnpdcl', 'tgnpdcl-pharmacy')), 0)::int AS excel_tgnpdcl_pharmacy`,
].join(',\n              ');

/** A row's excel_* columns → { spdcl, tgtransco, tgnpdclPharmacy, total }. */
function excelCounts(row) {
  const spdcl = row?.excel_spdcl || 0;
  const tgtransco = row?.excel_tgtransco || 0;
  const tgnpdclPharmacy = row?.excel_tgnpdcl_pharmacy || 0;
  return { spdcl, tgtransco, tgnpdclPharmacy, total: spdcl + tgtransco + tgnpdclPharmacy };
}

module.exports = { BILL_SITES, inList, EXCELS_MADE, PDFS_READ, EXCEL_COLUMNS, excelCounts };
