const express = require('express');
const db = require('../db');
const { route } = require('./helpers');
const { BILL_SITES, inList, EXCELS_MADE, PDFS_READ, EXCEL_COLUMNS, excelCounts } = require('../activity-counts');

const router = express.Router();

const DAY = 24 * 60 * 60 * 1000;

// GET /api/dashboard/stats — the caller's own bills read (TGNPDCL, PM-JAY, Coal
// India, BHEL), Excel files made (SPDCL, TG Transco, TGNPDCL pharmacy) and fills.
// Counts only: the bills themselves are never stored.
router.get('/stats', route(async (req, res) => {
  const userId = req.user.sub;
  const since = new Date(Date.now() - 30 * DAY);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const [bills, fills, recent] = await Promise.all([
    db.query(
      `SELECT ${BILL_SITES.map((s) => `COUNT(*) FILTER (WHERE details->>'site' = '${s}')::int AS ${s}`).join(',\n              ')},
              COALESCE(SUM(${PDFS_READ}), 0)::int AS pdfs,
              COALESCE(SUM((details->>'pages')::int), 0)::int AS pages,
              ${EXCEL_COLUMNS},
              COUNT(*) FILTER (WHERE created_at >= $3 AND details->>'site' IN (${inList(BILL_SITES)}))::int AS today_bills,
              COALESCE(SUM(${PDFS_READ}) FILTER (WHERE created_at >= $3), 0)::int AS today_pdfs,
              COALESCE(SUM(${EXCELS_MADE}) FILTER (WHERE created_at >= $3), 0)::int AS today_excels
         FROM audit_logs
        WHERE action = 'BILLS_READ' AND actor_user_id = $1 AND created_at >= $2`,
      [userId, since, today],
    ),
    db.query(
      `SELECT COUNT(*)::int AS fills, COALESCE(SUM(filled), 0)::int AS steps_done, COALESCE(SUM(failed), 0)::int AS steps_failed
         FROM fill_sessions WHERE user_id = $1 AND created_at >= $2`,
      [userId, since],
    ),
    db.query(
      `SELECT details->>'site' AS site, (details->>'files')::int AS files, ${PDFS_READ} AS pdfs, (details->>'pages')::int AS pages,
              ${EXCELS_MADE} AS excels, created_at
         FROM audit_logs
        WHERE action = 'BILLS_READ' AND actor_user_id = $1
        ORDER BY created_at DESC, id DESC LIMIT 8`,
      [userId],
    ),
  ]);
  const b = bills.rows[0];
  const f = fills.rows[0];
  const perSite = Object.fromEntries(BILL_SITES.map((s) => [s, b[s]]));
  res.json({
    today: { bills: b.today_bills, pdfs: b.today_pdfs, excels: b.today_excels },
    last30Days: {
      bills: { ...perSite, total: BILL_SITES.reduce((n, s) => n + b[s], 0) },
      pdfs: b.pdfs,
      pages: b.pages,
      excels: excelCounts(b),
      fills: f.fills,
      stepsDone: f.steps_done,
      stepsFailed: f.steps_failed,
    },
    recentBills: recent.rows.map((r) => ({ site: r.site, files: r.files ?? 0, pdfs: r.pdfs ?? 0, pages: r.pages ?? 0, excels: r.excels ?? 0, at: r.created_at })),
  });
}));

module.exports = router;
