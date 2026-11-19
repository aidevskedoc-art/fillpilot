// node scripts/test-excel-count.js — counting the Excel files FillPilot makes (pure: no database).
// An Excel counts once per set of files: the panel sends the same files again when a date or the
// tariff is changed (SPDCL, TG Transco), which is the same Excel made over.
const { excelTracker } = require('../src/excel-made');
const { excelCounts } = require('../src/activity-counts');
const { check, done } = require('./lib/check');

let clock = 0;
const isNew = excelTracker({ keepMs: 1000, now: () => clock });
const final = Buffer.from('final bill');
const pharmacy = Buffer.from('pharmacy bill');

check('first Excel from a set of files counts', isNew(1, 'spdcl', [final, pharmacy]), true);
check('the same files again (a date changed) do not', isNew(1, 'spdcl', [final, pharmacy]), false);
check('the same files in the other order do not either', isNew(1, 'spdcl', [pharmacy, final]), false);
check('other files (another patient) count', isNew(1, 'spdcl', [Buffer.from('another final'), pharmacy]), true);
check('the same files for another site count', isNew(1, 'tgtransco', [final, pharmacy]), true);
check('the same files by another person count', isNew(2, 'spdcl', [final, pharmacy]), true);
clock = 900;
check('made again within the window: still the same Excel', isNew(1, 'spdcl', [final, pharmacy]), false);
clock = 1800;
check('each remake keeps the window open', isNew(1, 'spdcl', [final, pharmacy]), false);
clock = 3000;
check('long after the last make: counts again', isNew(1, 'spdcl', [final, pharmacy]), true);

check('counts per kind from a database row', excelCounts({ excel_spdcl: 3, excel_tgtransco: 2, excel_tgnpdcl_pharmacy: 1 }),
  { spdcl: 3, tgtransco: 2, tgnpdclPharmacy: 1, total: 6 });
check('no row: zeros', excelCounts(undefined), { spdcl: 0, tgtransco: 0, tgnpdclPharmacy: 0, total: 0 });

done('excel-count');
