// node scripts/test-tggenco.js — the final + summary bill → TG GENCO's Hospital CC Billing App (claims/tggenco.js).
// The bills are read by the real parsers from lines laid out as IP 137373's (2026-12-17), without the patient's name.
const { check, checkTrue, done } = require('./lib/check');
const { parseFinalBill, parseSummaryBill } = require('../src/extraction/formats/yashoda');
const { buildTggencoClaim, siteDate, roomTypeOf, TARIFF_TYPES } = require('../src/claims/tggenco');
const { buildTgnpdclClaim } = require('../src/claims/tgnpdcl');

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

// Tariff Type by hospital unit (the client, 2026-12-29): CGHS at Hitech City, EHS at the other three. The panel says which.
check('Tariff Type: CGHS unless asked for EHS', [claim.tariffType, buildTggencoClaim({ final, summary, tariffType: 'EHS' }).tariffType, TARIFF_TYPES], ['CGHS', 'EHS', ['CGHS', 'EHS']]);
const ehsFinal = finalLines([
  L(780, [10, '1. ROOM RENT']),
  L(775, [50, 'ROOM RENT'], [300, '2 Day(s) X 3,000.00'], [510, '6,000.00']),
  L(770, [370, 'Sub Total...'], [510, '6,000.00']),
  L(765, [10, '2. LABORATORY']),
  L(760, [50, 'CRP'], [420, '82A/NIMS'], [510, '750.00']),
  L(757, [50, 'CRP'], [420, '82A/NIMS'], [510, '750.00']),
  L(754, [50, 'ECG'], [420, '41A/NIMS'], [510, '200.00']),
  L(751, [50, 'ECG AT BEDSIDE'], [420, '41A/COMM'], [510, '300.00']),
  L(748, [50, 'BLOOD CULTURE'], [420, 'MG038'], [510, '900.00']),
  L(745, [50, 'SPECIAL TEST'], [510, '700.00']),
  L(742, [370, 'Sub Total...'], [510, '3,600.00']),
  L(739, [10, '3. OXYGEN']),
  L(736, [50, 'OXYGEN'], [300, '2 Day(s) X 3,240.00'], [420, '2225/COMM'], [510, '6,480.00']),
  L(733, [370, 'Sub Total...'], [510, '6,480.00']),
  L(730, [10, '4. SURGERY CHARGES']),
  L(727, [50, 'LAPAROSCOPIC CHOLECYSTECTOMY'], [420, '51.22.6'], [510, '83,500.00']),
  L(724, [370, 'Sub Total...'], [510, '83,500.00']),
  L(721, [10, '5. DOCTOR FEES']),
  L(718, [50, 'DR. TEST DOCTOR'], [300, '2 Visit(s) X 350.00'], [510, '700.00']),
  L(715, [370, 'Sub Total...'], [510, '700.00']),
  L(712, [370, 'Grand Total...'], [510, '100,280.00']),
]);
const ehsSummary = summaryOf('TELANGANA POWER GENERATION CORPORATION', [
  ['ROOM RENT', '6,000.00'], ['LABORATORY', '3,600.00'], ['OXYGEN', '6,480.00'], ['SURGERY CHARGES', '83,500.00'], ['DOCTOR FEES', '700.00'],
], '100,280.00');
const ehsClaim = buildTggencoClaim({ final: ehsFinal, summary: ehsSummary, tariffType: 'EHS' });
check('EHS: NIMS, COMM and dotted codes entered as printed, oxygen by the hour; a code from two lists, a CGHS code, no code and doctor visits left for the person',
  ehsClaim.investigations.map((r) => [r.code, r.qty, r.billAmount, r.manual]), [
    ['82A', 2, 1500, false],
    ['41A', 1, 200, true],
    ['41A', 1, 300, true],
    ['MG038', 1, 900, true],
    [null, 1, 700, true],
    ['2225', 48, 6480, false],
    ['51.22.6', 1, 83500, false],
    [null, 2, 700, true],
  ]);
checkTrue('EHS: what is left is said as EHS, and doctor visits are never entered as CN002', ehsClaim.checks.some((c) => /5 line\(s\) have no EHS code to enter/.test(c.message))
  && !ehsClaim.investigations.some((r) => r.code === 'CN002')
  && ehsClaim.investigations.at(-1).notes.some((n) => /EHS code for doctor visits has not been given/.test(n)));
check('EHS: rooms as before; left = what the person enters', [ehsClaim.rooms.map((r) => [r.roomType, r.days]), ehsClaim.totals.left], [[['Semi-Private Ward', 2]], 2800]);
check('the same bill for CGHS: only its CGHS code and the doctor visits', buildTggencoClaim({ final: ehsFinal, summary: ehsSummary }).investigations.filter((r) => !r.manual).map((r) => [r.code, r.qty]),
  [['MG038', 1], ['CN002', 2]]);

// EHS codes by TGNPDCL's rules (the client, 2026-12-31): oxygen without a code is 2225 in hours; "N1003+14A/NIMS" is a row per code.
const asTgnpdcl = finalLines([
  L(780, [10, '1. LABORATORY']),
  L(775, [50, 'APTT'], [300, '3 Time(s) X 270.00'], [420, '41A/NIMS'], [510, '810.00']),
  L(770, [50, 'POCT ABG ANALYSIS'], [420, 'N1003+14A/NIMS'], [510, '555.00']),
  L(765, [50, 'POCT ABG ANALYSIS'], [420, 'N1003+14A/NIMS'], [510, '555.00']),
  L(760, [370, 'Sub Total...'], [510, '1,920.00']),
  L(755, [10, '2. OXYGEN']),
  L(750, [50, 'OXYGEN'], [300, '2 Day(s) X 3,240.00'], [510, '6,480.00']),
  L(745, [370, 'Sub Total...'], [510, '6,480.00']),
  L(740, [370, 'Grand Total...'], [510, '8,400.00']),
]);
const asTgnpdclEhs = buildTggencoClaim({ final: asTgnpdcl, tariffType: 'EHS' });
const tgnpdclRows = buildTgnpdclClaim({ final: asTgnpdcl }).tabs.investigations.items;
check('EHS as on TGNPDCL: oxygen without a code is 2225 by the hour, a combined code a row per code marked to check',
  asTgnpdclEhs.investigations.map((r) => [r.code, r.qty, r.manual, r.review]),
  [['41A', 3, false, false], ['N1003', 2, false, true], ['14A', 2, false, true], ['2225', 48, false, false]]);
const codeRow = (code, qty, amount) => `${code} x ${qty} = ${amount}`;
check('EHS: the same codes, quantities and amounts as TGNPDCL enters, and nothing left over',
  [asTgnpdclEhs.investigations.map((r) => codeRow(r.code, r.qty, r.billAmount)), asTgnpdclEhs.totals.left],
  [tgnpdclRows.map((r) => codeRow(r.code, r.qty, r.amountClaimed)), 0]);
check('CGHS is not touched by it: oxygen without a code and a combined code are left for the person',
  buildTggencoClaim({ final: asTgnpdcl }).investigations.map((r) => [r.code, r.manual]), [['41A', true], ['N1003+14A', true], [null, true]]);

const noSummary = buildTggencoClaim({ final });
check('no summary: no invoice or dates; pharmacy from the final bill', [noSummary.invoiceNo, noSummary.dischargeDate, noSummary.pharmacy],
  [null, null, { amount: 26423.22, from: 'final' }]);
checkTrue('no summary: said', noSummary.checks.some((c) => c.level === 'warning' && /No summary bill selected/.test(c.message)));

check('helpers', [siteDate({ date: '2026-01-05' }), siteDate(null), roomTypeOf(4500), roomTypeOf(4000)], ['05/01/2026', null, 'Private Ward', null]);

done('tggenco');
