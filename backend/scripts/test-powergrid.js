// node scripts/test-powergrid.js — the summary bill → POWERGRID PRANIT's Bill details (claims/powergrid.js).
// Made-up patient; the lines and amounts are IP 127912's summary bill (2026-11-30), without names.
const { check, checkTrue, done } = require('./lib/check');
const { buildPowergridClaim, siteDate, lineName } = require('../src/claims/powergrid');

const summary = (categories, extra = {}) => ({
  invoiceNo: 'ICO6000001',
  patient: {
    ipNo: '100001', name: 'MRS. TEST PATIENT', age: 46, company: 'POWER GRID CORPORATION INDIA LTD',
    admission: { date: '2026-09-11', time: '14:09' }, discharge: { date: '2026-09-14', time: '16:42' },
  },
  categories: categories.map(([name, amount]) => ({ name, amount, page: 1 })),
  totals: { gross: Math.round(categories.reduce((s, [, a]) => s + (a || 0), 0) * 100) / 100 },
  issues: [],
  ...extra,
});

const bill = buildPowergridClaim({ summary: summary([
  ['ROOM RENT', 27000], ['ANAESTHESIOLOGY', 36040], ['BLOOD TRANSFUSION', 390], ['DOCTOR FEES', 7800], ['INSTRUMENT CHARGES', 14400],
  ['HAEMATOLOGY', 1020], ['CLINICAL BIOCHEMISTRY', 160], ['HISTOPATHOLOGY', 2420], ['TRANSFUSION MEDICINE', 1680],
  ['OPERATION THEATRE CHARGES', 36040], ['PHARMACY', 51686.28], ['PHYSIOTHERAPY', 400], ['POST OPERATIVE WARD', 5000],
  ['RBS WITH GLUCOMETER', 70], ['SURGERY CHARGES', 90100],
], { totals: { gross: 274206.28, gst: 1350, withGst: 275556 } }) });

check('dates and invoice as the site writes them; Invoice Date = D.O.D',
  [bill.invoiceNo, bill.admissionDate, bill.dischargeDate, bill.invoiceDate], ['ICO6000001', '11.09.2026', '14.09.2026', '14.09.2026']);
check('one row per Document type, in the site\'s order', bill.rows.map((r) => [r.documentType, r.amount, r.lines, r.confirmed]), [
  ['Total Room Charges', 32000, ['ROOM RENT', 'POST OPERATIVE WARD'], false],
  ['Consultation', 7800, ['DOCTOR FEES'], true],
  ['Pharmacy', 51686.28, ['PHARMACY'], true],
  ['Blood Bank Procedure', 2070, ['BLOOD TRANSFUSION', 'TRANSFUSION MEDICINE'], false],
  ['Investigations', 3670, ['HAEMATOLOGY', 'CLINICAL BIOCHEMISTRY', 'HISTOPATHOLOGY', 'RBS WITH GLUCOMETER'], true],
  ['Anesthesia charges', 36040, ['ANAESTHESIOLOGY'], true],
  ['OT Charges', 36040, ['OPERATION THEATRE CHARGES'], true],
  ['Surgical Charges', 90100, ['SURGERY CHARGES'], true],
  ['Equipment charges', 14400, ['INSTRUMENT CHARGES'], false],
  ['Physiotherapy', 400, ['PHYSIOTHERAPY'], true],
]);
check('the rows come to the bill\'s total', bill.totals, { billTotal: 274206.28, gst: 1350, withGst: 275556, rows: 274206.28 });
check('checks: the unconfirmed types said as info, GST as a warning', bill.checks.map((c) => [c.level, c.message.split(/ entered as | is in no row/)[0]]), [
  ['info', 'POST OPERATIVE WARD'],
  ['info', 'BLOOD TRANSFUSION, TRANSFUSION MEDICINE'],
  ['info', 'INSTRUMENT CHARGES'],
  ['warning', 'GST 1350'],
]);

const other = buildPowergridClaim({ summary: summary([
  ['SURGICAL PATHOLOGY', 500], ['BED SIDE PROCEDURE CHARGES (4,100.00 - 20.00 %)', 3280], ['CATHETERIZATION CHARGES', 1600], ['ASSISTANT SURGEON', 1000],
  ['INTENSIVE CARE UNIT', 6000], ['MEDICAL APPLIANCES', 23625], ['CONSUMABLES', 200], ['OXYGEN', 0],
], { patient: { ipNo: '1', company: 'BHARAT HEAVY ELECTRICALS LTD', admission: null, discharge: null } }) });
check('surgical pathology is a test, bed-side a procedure, catheterisation cathlab, ICU a room; ₹0 left out; no fit → Hospital services (others)',
  other.rows.map((r) => [r.documentType, r.amount, r.lines]), [
    ['Total Room Charges', 6000, ['INTENSIVE CARE UNIT']],
    ['Investigations', 500, ['SURGICAL PATHOLOGY']],
    ['Surgical Charges', 1000, ['ASSISTANT SURGEON']],
    ['Cathlab Charges', 1600, ['CATHETERIZATION CHARGES']],
    ['Procedures', 3280, ['BED SIDE PROCEDURE CHARGES']],
    ['Consumables', 200, ['CONSUMABLES']],
    ['Hospital services (others)', 23625, ['MEDICAL APPLIANCES']],
  ]);
checkTrue('another company, missing dates and the unfitted line are warnings', [
  /not POWERGRID/, /D\.O\.A not read/, /D\.O\.D not read/, /MEDICAL APPLIANCES: no Document type fits/,
].every((r) => other.checks.some((c) => c.level === 'warning' && r.test(c.message))));
check('no dates: all three left empty', [other.admissionDate, other.dischargeDate, other.invoiceDate], [null, null, null]);

const unread = buildPowergridClaim({ summary: summary([['ROOM RENT', 1000], ['PHARMACY', null]]) });
checkTrue('an unreadable amount is said and in no row', unread.rows.length === 1 && unread.checks.some((c) => /PHARMACY: amount not readable/.test(c.message)));
check('helpers', [siteDate({ date: '2026-01-05' }), siteDate(null), lineName('SDP TRANSFUSSION (1,650.00 - 20.00 %)')], ['05.01.2026', null, 'SDP TRANSFUSSION']);

done('powergrid');
