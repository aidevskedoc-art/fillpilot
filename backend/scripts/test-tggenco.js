// node scripts/test-tggenco.js — the final + summary bill → TG GENCO's Hospital CC Billing App (claims/tggenco.js).
// The bills are read by the real parsers from lines laid out as IP 137373's (2026-12-17), without the patient's name.
const { check, checkTrue, done } = require('./lib/check');
const { parseFinalBill, parseSummaryBill } = require('../src/extraction/formats/yashoda');
const { buildTggencoClaim, siteDate, roomTypeOf } = require('../src/claims/tggenco');

const L = (y, ...segs) => ({ y, h: 8, text: segs.map((s) => s[1]).join(' | '), segments: segs.map(([x0, text]) => ({ x0, x1: x0 + 50, text })) });

const finalLines = (rows) => parseFinalBill([{ page: 1, width: 600, lines: [
  L(800, [10, 'Name : MRS. TEST PATIENT'], [480, 'IP No: 137373']),
  ...rows,
] }]);

const final = finalLines([
  L(780, [10, '1. ROOM RENT']),
  L(775, [50, 'ROOM RENT'], [300, '3 Day(s) X 3,000.00'], [510, '9,000.00']),
  L(770, [370, 'Sub Total...'], [510, '9,000.00']),
  L(765, [10, '2. DIALYSIS']),
  L(760, [50, 'HDF MODE DIALYSIS'], [420, 'NU122'], [510, '2,500.00']),
  L(755, [50, 'HDF MODE DIALYSIS'], [420, 'NU122'], [510, '2,500.00']),
  L(750, [370, 'Sub Total...'], [510, '5,000.00']),
  L(745, [10, '3. DOCTOR FEES']),
  L(740, [50, 'RAJASEKARA CHAKRAVARTHI'], [300, '4 Visit(s) X 350.00'], [510, '1,400.00']),
  L(735, [370, 'Sub Total...'], [510, '1,400.00']),
  L(730, [10, '4. OXYGEN']),
  L(725, [50, 'OXYGEN'], [300, '2 Day(s) X 2,400.00'], [420, 'CC002'], [510, '4,800.00']),
  L(720, [370, 'Sub Total...'], [510, '4,800.00']),
  L(715, [10, '5. PHARMACY']),
  L(710, [50, 'PHARMACY'], [510, '26,423.22']),
  L(705, [370, 'Sub Total...'], [510, '26,423.22']),
  L(700, [10, '6. RBS WITH GLUCOMETER']),
  L(695, [50, 'RBS WITH GLUCOMETER'], [300, '14 Time(s) X 40.00'], [420, 'LB055'], [510, '560.00']),
  L(690, [370, 'Sub Total...'], [510, '560.00']),
  L(685, [370, 'Grand Total...'], [510, '47,183.22']),
  L(680, [370, 'Net Amount :'], [510, '47,183.00']),
]);

const summaryOf = (company, charges, total) => parseSummaryBill([{ page: 1, width: 600, lines: [
  L(820, [100, 'BILL OF SUPPLY / INVOICE NO: ICO6081788']),
  L(800, [50, 'NAME: MRS. TEST PATIENT'], [400, 'AGE / SEX: 73 Y / F']),
  L(790, [50, 'IP NO: 137373'], [400, 'YH NO: 600184193']),
  L(780, [50, `COMPANY: ${company}`], [400, 'D.O.A: 23-11-2026 18:20']),
  L(770, [400, 'D.O.D: 26-11-2026 16:44']),
  L(760, [50, 'Description of Healthcare Services']),
  ...charges.map(([name, amount], i) => L(750 - i * 10, [50, name], [500, amount])),
  L(600, [300, 'TOTAL AMOUNT:'], [500, total]),
] }]);

const summary = summaryOf('TELANGANA POWER GENERATION CORPORATION', [
  ['ROOM RENT', '9,000.00'], ['DIALYSIS', '5,000.00'], ['DOCTOR FEES', '1,400.00'], ['OXYGEN', '4,800.00'], ['PHARMACY', '26,423.22'], ['RBS WITH GLUCOMETER', '560.00'],
], '47,183.22');

check('the sample bill reads cleanly', [final.issues, final.totals.grandTotal, summary.invoiceNo, summary.patient.discharge?.date], [[], 47183.22, 'ICO6081788', '2026-11-26']);

const claim = buildTggencoClaim({ final, summary });
check('invoice and dates: Bill No. = invoice number, Discharge and Bill Date = D.O.D', [claim.ipNo, claim.invoiceNo, claim.dischargeDate, claim.billDate],
  ['137373', 'ICO6081788', '26/11/2026', '26/11/2026']);
check('Investigation: a row per CGHS code in the bill\'s order — dialysis\'s two lines one row, doctor visits as CN002',
  claim.investigations.map((r) => [r.code, r.qty, r.billAmount, r.manual]), [
    ['NU122', 2, 5000, false],
    ['CN002', 4, 1400, false],
    ['CC002', 48, 4800, false],
    ['LB055', 14, 560, false],
  ]);
check('Room Rent: 3 days at 3,000 is Semi-Private Ward', claim.rooms.map((r) => [r.roomType, r.days, r.ratePerDay, r.amount, r.review]), [['Semi-Private Ward', 3, 3000, 9000, false]]);
check('Pharmacy: the summary\'s PHARMACY', claim.pharmacy, { amount: 26423.22, from: 'summary' });
check('nothing left out; all of the bill is entered', [claim.leftOut, claim.totals.left, claim.totals.rooms, claim.totals.roomDays], [[], 0, 9000, 3]);
check('no checks on a clean pair of bills', claim.checks, []);

// Another company, a ward rate the site has no type for, an ICU day, a line without a code and a NIMS code.
const odd = finalLines([
  L(780, [10, '1. ROOM RENT']),
  L(775, [50, 'ROOM RENT'], [300, '1 Day(s) X 1,500.00'], [510, '1,500.00']),
  L(772, [50, 'ROOM RENT'], [300, '1 Day(s) X 1,500.00'], [510, '1,500.00']),
  L(770, [50, 'DELUXE ROOM'], [300, '1 Day(s) X 6,000.00'], [510, '6,000.00']),
  L(768, [370, 'Sub Total...'], [510, '9,000.00']),
  L(765, [10, '2. ICU CHARGES']),
  L(760, [50, 'ICU CHARGES'], [300, '1 Day(s) X 5,000.00'], [510, '5,000.00']),
  L(755, [370, 'Sub Total...'], [510, '5,000.00']),
  L(750, [10, '3. LABORATORY']),
  L(745, [50, 'SPECIAL TEST'], [510, '700.00']),
  L(740, [50, 'CRP'], [420, '82A/NIMS'], [510, '300.00']),
  L(737, [50, 'RBS'], [420, 'LB055/NIMS'], [510, '40.00']),
  L(735, [370, 'Sub Total...'], [510, '1,040.00']),
  L(730, [370, 'Grand Total...'], [510, '15,040.00']),
]);
const oddClaim = buildTggencoClaim({ final: odd, summary: summaryOf('BHARAT HEAVY ELECTRICALS LTD', [['ROOM RENT', '9,000.00'], ['ICU CHARGES', '5,000.00'], ['LABORATORY', '1,040.00']], '15,040.00') });
check('rooms: two General Ward days one row; 6,000 a day has no type', oddClaim.rooms.map((r) => [r.roomType, r.days, r.ratePerDay, r.review]), [
  ['General Ward', 2, 1500, false],
  [null, 1, 6000, true],
]);
check('no code, a NIMS code, and a CGHS-looking code marked NIMS: rows left for the person', oddClaim.investigations.map((r) => [r.code, r.manual]), [[null, true], ['82A', true], ['LB055', true]]);
check('ICU is left out, with why', oddClaim.leftOut.map((l) => [l.name, l.amount]), [['ICU CHARGES', 5000]]);
checkTrue('warnings: another company, the room type, the lines without a CGHS code, ICU', [
  /not TG GENCO/, /fits none of the site's room types/, /no CGHS code to enter/, /ICU CHARGES 5000: ICU/,
].every((r) => oddClaim.checks.some((c) => c.level === 'warning' && r.test(c.message))));
check('no pharmacy on the bill: none to enter', oddClaim.pharmacy, null);

const noSummary = buildTggencoClaim({ final });
check('no summary: no invoice or dates; pharmacy from the final bill', [noSummary.invoiceNo, noSummary.dischargeDate, noSummary.pharmacy],
  [null, null, { amount: 26423.22, from: 'final' }]);
checkTrue('no summary: said', noSummary.checks.some((c) => c.level === 'warning' && /No summary bill selected/.test(c.message)));

check('helpers', [siteDate({ date: '2026-01-05' }), siteDate(null), roomTypeOf(4500), roomTypeOf(4000)], ['05/01/2026', null, 'Private Ward', null]);

done('tggenco');
