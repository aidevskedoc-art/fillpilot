// node scripts/test-yashoda.js — Yashoda bills (image PDFs → OCR) → structured
// data → TGNPDCL claim. Needs the real bills in test-fixtures/ (gitignored)
// and Windows OCR; the pure helpers are checked everywhere.
const fs = require('fs');
const path = require('path');
const { extractDocument } = require('../src/extraction/extract');
const {
  normalizeCode, codeFamily, parseAmount, parseQuantity, parseFinalBill, parseSummaryBill, parsePharmacyBill, detectFormat, repairInvoiceNo, repairNumber, repairName,
} = require('../src/extraction/formats/yashoda');
const { buildTgnpdclClaim, buildTgnpdclPharmacy, pharmacyFromExcel } = require('../src/claims/tgnpdcl');
const { writeTgnpdclPharmacyWorkbook } = require('../src/claims/tgnpdcl-pharmacy-workbook');
const { readFirstSheet } = require('../src/claims/xlsx');
const spdcl = require('../src/claims/spdcl');
const { buildPmjayClaim } = require('../src/claims/pmjay');
const { buildCilClaim } = require('../src/claims/cil');
const { buildBhelClaim } = require('../src/claims/bhel');
const { buildNtpcClaim } = require('../src/claims/ntpc');
const { buildAliasIndex, seedAliases } = require('../src/alias-index');
const { ocrAvailable } = require('../src/ocr');
const { check, checkTrue, done } = require('./lib/check');

// OCR repairs (pure)
check('code 41A/NIMS', normalizeCode('41A/NIMS'), { code: '41A', tariff: 'NIMS', raw: '41A/NIMS', valid: true });
check('code IIA → 11A', normalizeCode('IIA/NIMS').code, '11A');
check('code RI 71 → R171', normalizeCode('RI 71/NIMS').code, 'R171');
check('code 75 IA → 751A', normalizeCode('75 IA/NIMS').code, '751A');
check('code NIMS/IIE → 11E', normalizeCode('NIMS/IIE').code, '11E');
check('COMM misreads', ['2121/COPN.', '586/corm.', '303/cou.', '586/conun.'].map((c) => normalizeCode(c).tariff), ['COMM', 'COMM', 'COMM', 'COMM']);
check('surgery code kept', normalizeCode('S5.1.17').code, 'S5.1.17');
// EHS procedure codes, printed without a mark (the client, 2026-11-11: 51.22.6 LAPAROSCOPIC CHOLECYSTECTOMY, in EHS Ax-III).
check('EHS code: dotted digits, OCR look-alikes repaired, a stray end dot dropped',
  ['51.22.6', '5I.22.6', '51 .22.6', '51.22.6.', '47.0.1.2'].map((c) => [normalizeCode(c).code, normalizeCode(c).valid, normalizeCode(c).ehs ?? false]),
  [['51.22.6', true, true], ['51.22.6', true, true], ['51.22.6', true, true], ['51.22.6', true, true], ['47.0.1.2', true, true]]);
check('EHS code: an amount or a one-dot figure is not one', ['350.00', '51.22', '83,500.00'].map((c) => normalizeCode(c).ehs ?? false), [false, false, false]);
check('PM-JAY codes: O/0 and I/1 repaired', ['CIOII', 'RIOOI', 'LBIOO', 'NIOOI', 'C1001', 'R1034'].map((c) => normalizeCode(c).code), ['CI011', 'RI001', 'LB100', 'NI001', 'CI001', 'RI034']);
check('PM-JAY codes read right are kept', ['LB025', 'CC003', 'NU116', 'EP092', 'GP009', 'PT004'].map((c) => normalizeCode(c).code), ['LB025', 'CC003', 'NU116', 'EP092', 'GP009', 'PT004']);
check('marked code keeps the NIMS repair only', [normalizeCode('N1003/NIMS').code, normalizeCode('HA006/NIMS').code], ['N1003', 'HA006']);
check('hospital\'s own code is valid as printed', normalizeCode('YSSH'), { code: 'YSSH', tariff: null, raw: 'YSSH', valid: true, own: true });
check('letters-only code that is not ours is still flagged', normalizeCode('IIA').valid, false);
check('invoice number: OCR zero → letter O', [repairInvoiceNo('IC06076856'), repairInvoiceNo('ICO6076856'), repairInvoiceNo('IC0607685')], ['ICO6076856', 'ICO6076856', 'IC0607685']);

// I ↔ 1 and O ↔ 0, both ways, by the place in each field (client report 2026-10-19: 78I/NIMS came out as 781).
check('tariff code: the letter I after the digits stays I, 781 kept as the other reading', normalizeCode('78I/NIMS'), { code: '78I', tariff: 'NIMS', raw: '78I/NIMS', valid: true, alternatives: ['781'] });
// Client report 2026-10-22: TSH 78I came out of OCR as a clean 781.
// …a NIMS code only: COMM codes are digits only (2121/COMM is never 212I — client's bill IP 133549, 2026-11-19).
check('tariff code: a clean 1 after 2–3 digits is kept, with I as the other reading (NIMS only)', ['781/NIMS', '2121/COMM', '1431/NIMS', '71/NIMS'].map((c) => [normalizeCode(c).code, normalizeCode(c).alternatives ?? null]),
  [['781', ['78I']], ['2121', null], ['1431', ['143I']], ['71', null]]);
check('tariff code: a clean 1 after a letter prefix or 4+ digits — no other reading', ['R171/NIMS', 'RI 71/NIMS', 'N1001/NIMS', '10031/NIMS', '780/NIMS'].map((c) => [normalizeCode(c).code, normalizeCode(c).alternatives ?? null]),
  [['R171', null], ['R171', null], ['N1001', null], ['10031', null], ['780', null]]);
check('tariff code: | ! l L there are a 1 or an I', ['78|/NIMS', '78!/NIMS', '78l/NIMS', '78L/NIMS'].map((c) => [normalizeCode(c).code, normalizeCode(c).alternatives]),
  [['781', ['78I']], ['781', ['78I']], ['781', ['78I']], ['781', ['78I']]]);
check('tariff code: a letter after the digits settles it — no other reading', ['41A/NIMS', 'IIA/NIMS', '75 IA/NIMS', 'NIMS/IIE', '61B /NIMS', '3057/NIMS', 'N1003/NIMS'].map((c) => normalizeCode(c).alternatives ?? null),
  [null, null, null, null, null, null, null]);
check('tariff code: O inside the digits is 0', ['4OA/NIMS', '1O96/COMM', 'HAOO6/NIMS', '2O1C/NIMS'].map((c) => normalizeCode(c).code), ['40A', '1096', 'HA006', '201C']);
check('tariff code: two-letter prefix kept', [normalizeCode('RH41/NIMS').code, normalizeCode('RH4I/NIMS').code], ['RH41', 'RH4I']);
check('tariff code: combined codes repaired part by part, no other reading', [normalizeCode('RI71+I71/NIMS').code, normalizeCode('NIOO3+I4A/NIMS').code, normalizeCode('R171+171/NIMS').alternatives ?? null],
  ['R171+171', 'N1003+14A', null]);
check('this bill\'s codes (TSH 78I among them)', ['3057/NIMS', '41A/NIMS', '423A/NIMS', '40A/NIMS', '751A/NIMS', '415A/NIMS', '14A/NIMS', '12C/NIMS', '11A/NIMS', '52A/NIMS',
  '18A/NIMS', '24A/NIMS', '78I/NIMS', '61B /NIMS', '13A/NIMS', 'N1003/NIMS', '213A/NIMS', '239A/NIMS', '215A/NIMS', '250C/NIMS', '257B/NIMS', '1096/COMM', 'R171/NIMS', 'NIMS/11E']
  .map((c) => normalizeCode(c).code),
['3057', '41A', '423A', '40A', '751A', '415A', '14A', '12C', '11A', '52A', '18A', '24A', '78I', '61B', '13A', 'N1003', '213A', '239A', '215A', '250C', '257B', '1096', 'R171', '11E']);
check('unmarked code on a NIMS bill read as a tariff code: N1003 stays, not NI003', [normalizeCode('N1003', 'nims').code, normalizeCode('N1003').code, normalizeCode('78I', 'nims').code], ['N1003', 'NI003', '78I']);
check('unmarked code with two letters first on a NIMS bill read as a package (CGHS) code: CI001 not C1001', ['MG038', 'CI001', 'LBO12', 'CIOOI'].map((c) => normalizeCode(c, 'nims').code), ['MG038', 'CI001', 'LB012', 'CI001']);
check('surgery code on a NIMS bill: I and O in the digits', [normalizeCode('S5.I.I7', 'nims').code, normalizeCode('S5.1.17', 'nims').code], ['S5.1.17', 'S5.1.17']);
check('package code: letters and digits by place, both ways', ['CIOII', 'C1O11', 'LBO37', 'CCOO8', 'L8037'].map((c) => normalizeCode(c).code), ['CI011', 'CI011', 'LB037', 'CC008', 'L8037']);
check('package codes have no other reading', ['CI011', 'RI034', 'LB025'].map((c) => normalizeCode(c).alternatives ?? null), [null, null, null]);
// The client, 2026-11-06 (IP 130007): "LB092+93+94" is three codes — the later ones printed without the letters.
check('package codes on one line: split, the short ones take the letters of the code before them', ['LB092+93+94', 'LB120+90+55+58', 'RI029+RI030', 'LBO92+93+9O', 'LB092 + 93 + 94', 'LB092+RI030+31'].map((c) => [normalizeCode(c).code, normalizeCode(c).parts]), [
  ['LB092+93+94', ['LB092', 'LB093', 'LB094']],
  ['LB120+90+55+58', ['LB120', 'LB090', 'LB055', 'LB058']],
  ['RI029+RI030', ['RI029', 'RI030']],
  ['LB092+93+90', ['LB092', 'LB093', 'LB090']],
  ['LB092+93+94', ['LB092', 'LB093', 'LB094']],
  ['LB092+RI030+31', ['LB092', 'RI030', 'RI031']],
]);
check('combined codes that are not all package codes are not split as package codes', ['R171+171', 'LB092+9A'].map((c) => normalizeCode(c).parts ?? null), [null, null]);
// The client, 2026-11-19 (IP 133549): on a NIMS / COMM line each part is a code — "N1003+14A" is N1003 and 14A,
// "N1003+02" is N1003 and N1002 (digits shorter than the first code's take its letters and leading digits).
check('tariff codes on one line: each part a code', ['N1003+14A/NIMS', 'N1003+02/NIMS', 'R171+171/NIMS', '41A+42A/NIMS', '2121+22/COMM.'].map((c) => [normalizeCode(c).code, normalizeCode(c).parts ?? null]), [
  ['N1003+14A', ['N1003', '14A']],
  ['N1003+02', ['N1003', 'N1002']],
  ['R171+171', ['R171', '171']],
  ['41A+42A', ['41A', '42A']],
  ['2121+22', ['2121', '2122']],
]);
check('a COMM code has no letter-I reading (2121/COMM is never 212I); a NIMS one keeps it', [normalizeCode('2121/COMM.').alternatives ?? null, normalizeCode('781/NIMS').alternatives ?? null], [null, ['78I']]);
check('bill kind from its codes',[codeFamily(['41A/NIMS', '78I/NIMS', 'S5.1.17', 'N1003']), codeFamily(['CIOII', 'LB025', 'YSSH', 'CC008/NIMS']), codeFamily([])], ['nims', 'package', 'package']);
check('numbers: look-alikes are digits', ['I31885', '13l885', '1318O5', '131885', '13188S'].map(repairNumber), ['131885', '131885', '131805', '131885', '13188S']);
check('names: a 1 or 0 next to a letter is I or O', ['MR. CHANDRA KANTHA RAO NET1', 'SAR1KI VEDA', 'DR. R0Y', 'A KUMAR 2', 'G V'].map(repairName),
  ['MR. CHANDRA KANTHA RAO NETI', 'SARIKI VEDA', 'DR. ROY', 'A KUMAR 2', 'G V']);
check('invoice number: letters and digits by place', ['1CO6077879', 'IC06077879', 'ICO6O77879', 'ICO6077I79', 'lCO6077879', 'ICO6077879'].map(repairInvoiceNo),
  ['ICO6077879', 'ICO6077879', 'ICO6077879', 'ICO6077179', 'ICO6077879', 'ICO6077879']);
check('amount Indian grouping', parseAmount('2,01,742.72'), 201742.72);
check('amount OCR i → 1', parseAmount('i, 575.00'), 1575);
check('amount unreadable', parseAmount('1,5?5.0'), null);
// IP 132061 (2026-11-19): OCR lost the decimal point of "448.00" — the gap or comma before the paise is it.
check('amount: lost decimal point', ['448 00', '448,00', '2,164 00', '6,42,066 38', '44800', '1,234'].map(parseAmount), [448, 448, 2164, 642066.38, null, null]);
check('quantity', parseQuantity('15 Time(s) x 45.00'), { qty: 15, unit: 'Time', rate: 45 });
check('quantity OCR-spoilt is not parsed (the bill reader then uses amount ÷ rate)', parseQuantity('2O Time(s) X 40.00').qty ?? null, null);
{
  // IP 133549 (2026-11-19): a long count runs into the code column, so the scan reads "X 300.00 HA006/NIMS" as one
  // piece and the code landed in the value column; "N1003+14A/NIMS" is N1003 and 14A — a TGNPDCL row for each.
  const L = (y, ...segs) => ({ y, h: 8, text: segs.map((s) => s[1]).join(' | '), segments: segs.map(([x0, text]) => ({ x0, x1: x0 + 50, text })) });
  const bill = parseFinalBill([{ page: 1, width: 600, lines: [
    L(800, [10, 'Name : MR. TEST'], [480, 'IP No: 133549']),
    L(780, [10, '1. NEBULISATION']),
    L(770, [50, 'NEBULISATION I (EACH TIME)'], [300, '86 Time(s) X 300.00 HA006/NIMS'], [510, '25,800.00']),
    L(765, [370, 'Sub Total...'], [510, '25,800.00']),
    L(760, [10, '2. RBS WITH GLUCOMETER']),
    L(755, [50, 'RBS WITH GLUCOMETER'], [300, '111 Time(s) X 45. oo NIMS/IIE'], [510, '4,995.00']),
    L(750, [370, 'Sub Total...'], [510, '4,995.00']),
    L(745, [10, '3. LABORATORY']),
    L(740, [50, 'POCT ABG ANALYSIS'], [420, 'N1003+14A/NIMS'], [510, '555.00']),
    L(735, [50, 'POCT ABG ANALYSIS'], [420, 'N1003+14A/NIMS'], [510, '555.00']),
    L(730, [370, 'Sub Total...'], [510, '1,110.00']),
    L(725, [370, 'Grand Total...'], [510, '31,905.00']),
  ] }]);
  check('code read with the rate: split off the value — HA006/NIMS, NIMS/11E; the count still read; no problems', [
    bill.sections.flatMap((s) => s.groups.flatMap((g) => g.items.map((i) => [i.code, i.tariff, i.qty, i.rate, i.amount]))), bill.issues,
  ], [[['HA006', 'NIMS', 86, 300, 25800], ['11E', 'NIMS', 111, 45, 4995], ['N1003+14A', 'NIMS', 1, null, 555], ['N1003+14A', 'NIMS', 1, null, 555]], []]);
  const rows = buildTgnpdclClaim({ final: bill }).tabs.investigations.items;
  check('tgnpdcl: HA006 and 11E filled from their codes; N1003+14A a row per code, the line shared, marked to check', rows.map((r) => [r.code, r.tariff, r.qty, r.amountClaimed, r.manual, r.review]), [
    ['HA006', 'NIMS', 86, 25800, false, false],
    ['11E', 'NIMS', 111, 4995, false, false],
    ['N1003', 'NIMS', 2, 555, false, true],
    ['14A', 'NIMS', 2, 555, false, true],
  ]);
}
{
  // A final-bill page built by hand: the count "20" read as "2O" — the units must not quietly become 1.
  const L = (y, ...segs) => ({ y, h: 8, text: segs.map((s) => s[1]).join(' | '), segments: segs.map(([x0, text]) => ({ x0, x1: x0 + 50, text })) });
  const page = (valueText) => [{ page: 1, width: 600, lines: [
    L(800, [10, 'Name : MR. TEST'], [480, 'IP No: 1']),
    L(760, [10, '1. RBS WITH GLUCOMETER']),
    L(740, [50, 'RBS WITH GLUCOMETER'], [300, valueText], [420, 'LB055'], [510, '800.00']),
    L(720, [370, 'Sub Total...'], [510, '800.00']),
    L(700, [370, 'Grand Total...'], [510, '800.00']),
  ] }];
  const spoilt = parseFinalBill(page('2O Time(s) X 40.00')).sections[0].groups[0].items[0];
  check('quantity OCR-spoilt: count = amount ÷ rate, flagged', [spoilt.qty, spoilt.issues.some((m) => /amount ÷ rate = 20/.test(m))], [20, true]);
  const unreadable = parseFinalBill(page('2O Time(s) X 4?.00')).sections[0].groups[0].items[0];
  check('quantity unreadable, no rate: 1 assumed, flagged', [unreadable.qty, unreadable.issues.some((m) => /1 assumed/.test(m))], [1, true]);

  // Somajiguda, 2026-11-12: "3 Unit(s) X 530.00 … 1,590.00" came out as qty 2.
  // qtyX: where the count starts (of 600); subTotal: the printed sub total.
  const line = (valueText, amount, { qtyX = 300, subTotal = amount, name = 'PACKED RED BLOOD CELLS' } = {}) => parseFinalBill([{ page: 1, width: 600, lines: [
    L(800, [10, 'Name : MR. TEST'], [480, 'IP No: 1']),
    L(760, [10, '1. BLOOD BANK']),
    L(740, [50, name], [qtyX, valueText], [420, 'LB012'], [510, amount]),
    L(720, [370, 'Sub Total...'], [510, subTotal]),
    L(700, [370, 'Grand Total...'], [510, subTotal]),
  ] }]).sections[0].groups[0].items[0];
  const misread = line('2 Unit(s) X 530.00', '1,590.00');
  check('count misread (2 for 3), amount agrees with the sub total: amount ÷ rate used, flagged',
    [misread.qty, misread.issues.some((m) => /read as 2, but 1590 ÷ 530 = 3/.test(m)), misread.issues.some((m) => /^2 × 530/.test(m))], [3, true, false]);
  check('count misread but the sub total disagrees: count kept, mismatch flagged', [line('2 Unit(s) X 530.00', '1,590.00', { subTotal: '1,060.00' }).qty], [2]);
  check('rate that lost a digit (53 for 530) does not turn 3 into 30', [line('3 Unit(s) X 53.00', '1,590.00').qty], [3]);
  check('half counts: 1.5 and 0.5 days, not 5', [parseQuantity('1.5 Day(s) X 3,000.00').qty, line('0.5 Day(s) X 3,000.00', '1,500.00').qty, line('1.5 Day(s) X 3,000.00', '4,500.00').qty], [1.5, 0.5, 1.5]);
  check('day count with its point lost (15 for 1.5): amount ÷ rate = 1.5', [line('15 Day(s) X 3,000.00', '4,500.00').qty], [1.5]);
  const leftCount = line('3 Unit(s) X 530.00', '1,590.00', { qtyX: 230 });
  check('count printed left of the value column: taken out of the name, not 1', [leftCount.qty, leftCount.rate, leftCount.description, leftCount.issues], [3, 530, 'PACKED RED BLOOD CELLS', []]);
  const halfLeft = line('X 530.00', '1,590.00', { name: 'PACKED RED BLOOD CELLS 3 Unit(s)' });
  check('count in the name, rate in the value column: joined', [halfLeft.qty, halfLeft.rate, halfLeft.description], [3, 530, 'PACKED RED BLOOD CELLS']);
  check('a name that only looks like a count is kept', [line('1 Time(s) X 530.00', '530.00', { name: 'BLOOD IRRADIATION (1 UNIT)' }).description], ['BLOOD IRRADIATION (1 UNIT)']);

  const ownLine = [{ page: 1, width: 600, lines: [
    L(800, [10, 'Name : MR. TEST'], [480, 'IP No: 1']),
    L(760, [10, '1. LABORATORY']),
    L(740, [50, 'BLOOD IRRADIATION (1 UNIT)'], [420, 'YSSH'], [510, '1,000.00']),
    L(720, [370, 'Sub Total...'], [510, '1,000.00']),
    L(700, [370, 'Grand Total...'], [510, '1,000.00']),
  ] }];
  const own = parseFinalBill(ownLine);
  check('own code: kept, marked, not reported as misread', [own.sections[0].groups[0].items[0].ownCode, own.issues.filter((i) => /misread/.test(i.message)).length], [true, 0]);

  // A bill the company pays in full: no PAID AMOUNT line, so nothing was paid — not "unreadable".
  const credited = parseSummaryBill([{ page: 1, width: 600, lines: [
    L(800, [100, 'BILL OF SUPPLY / INVOICE NO: IC06076856']),
    L(780, [50, 'IP NO: 1']),
    L(760, [50, 'Description of Healthcare Services']),
    L(740, [50, 'ROOM RENT'], [500, '1,500.00']),
    L(720, [300, 'TOTAL AMOUNT:'], [500, '1,500.00']),
    L(700, [300, 'TOTAL AMOUNT :'], [500, '1,500.00']),
    L(680, [200, 'CREDIT FROM COAL INDIA LTD:'], [500, '1,500.00']),
    L(660, [300, 'TOTAL:'], [500, '1,500.00']),
  ] }]);
  check('fully credited summary: invoice repaired, paid 0, no note', [credited.invoiceNo, credited.totals.paid, credited.totals.credit, credited.issues], ['ICO6076856', 0, { from: 'COAL INDIA LTD', amount: 1500 }, []]);

  // An NTPC summary bill (2026-11-13), made up: amounts after NTPC's discount ("(1,650.00 - 20.00 %) 1,320.00"), then
  // GST and "TOTAL AMOUNT + GST" — the total with GST, not a rounded total that disagrees.
  const ntpcSummary = parseSummaryBill([{ page: 1, width: 600, lines: [
    L(800, [100, 'BILL OF SUPPLY / INVOICE NO: ICO6000001']),
    L(790, [50, 'NAME: MR. TEST PATIENT'], [400, 'AGE / SEX: 60 Y / M']),
    L(780, [50, 'IP NO: 100001'], [400, 'YH NO: 1']),
    L(770, [50, 'COMPANY: NATIONAL THERMAL POWER CORPORATION'], [400, 'D.O.A: 20-10-2026 16:57']),
    L(765, [400, 'D.O.D: 03-11-2026 16:54']),
    L(760, [50, 'Description of Healthcare Services']),
    L(750, [50, 'ROOM RENT'], [500, '39,900.00']),
    L(745, [50, 'INTENSIVE CARE UNIT'], [500, '81,200.00']),
    L(740, [50, 'SDP TRANSFUSSION'], [250, '(1,650.00 - 20.00 %)'], [500, '1,320.00']),
    L(735, [50, 'DOCTOR FEES'], [500, '38,400.00']),
    L(730, [50, 'HAEMATOLOGY'], [250, '(51,369.00 - 25.00 %)'], [500, '38,526.75']),
    L(725, [50, 'PHARMACY'], [500, '2,62,267.81']),
    L(720, [50, 'SURGERY CHARGES'], [250, '(70,000.00 - 20.00 %)'], [500, '56,000.00']),
    L(710, [300, 'TOTAL AMOUNT:'], [500, '5,17,614.56']),
    L(700, [400, 'GST:'], [500, '1,995.00']),
    L(690, [250, 'TOTAL AMOUNT + GST :'], [500, '5,19,609.56']),
    L(680, [150, 'CREDIT FROM NATIONAL THERMAL POWER CORPORATION:'], [500, '5,10,107.56']),
    L(670, [350, 'PAID AMOUNT:'], [500, '9,502.00']),
    L(660, [400, 'TOTAL:'], [500, '5,19,609.56']),
  ] }]);
  check('summary with GST: GST and the total with it read; no "rounded total" error',
    [ntpcSummary.totals.gross, ntpcSummary.totals.gst, ntpcSummary.totals.withGst, ntpcSummary.totals.rounded, ntpcSummary.issues], [517614.56, 1995, 519609.56, null, []]);
  const ntpc = buildNtpcClaim({ summary: ntpcSummary });
  check('NTPC: dates, bill number, bill date = D.O.D', [ntpc.ipNo, ntpc.billNo, ntpc.admissionDateTime, ntpc.dischargeDateTime, ntpc.billDate],
    ['100001', 'ICO6000001', '20-10-2026 16:57', '03-11-2026 16:54', '03-11-2026']);
  check('NTPC: each line in its box, in the screen\'s order; ICU and SDP in Charges Others', ntpc.charges.map((c) => [c.key, c.amount, c.lines]), [
    ['room', 39900, ['ROOM RENT']],
    ['consultation', 38400, ['DOCTOR FEES']],
    ['drug', 262267.81, ['PHARMACY']],
    ['surgery', 56000, ['SURGERY CHARGES']],
    ['tests', 38526.75, ['HAEMATOLOGY']],
    ['others', 82520, ['INTENSIVE CARE UNIT', 'SDP TRANSFUSSION']],
  ]);
  // Every line of IP 133130's summary bill (2026-11-13; names and amounts only): "Anesthesia charges and so on — it is in our summary".
  const allLines = buildNtpcClaim({ summary: {
    invoiceNo: 'ICO1', totals: { gross: 948215.31 }, issues: [],
    patient: { ipNo: '1', company: 'NATIONAL THERMAL POWER CORPORATION', admission: { date: '2026-10-20', time: '16:57' }, discharge: { date: '2026-11-03', time: '16:54' } },
    categories: [
      ['ROOM RENT', 39900], ['INTENSIVE CARE UNIT', 81200], ['SDP TRANSFUSSION (1,650.00 - 20.00 %)', 1320], ['ALPHA BED (10,000.00 - 20.00 %)', 8000],
      ['ANAESTHESIOLOGY (24,500.00 - 20.00 %)', 19600], ['ASSISTANT SURGEON (24,500.00 - 20.00 %)', 19600], ['BED SIDE PROCEDURE CHARGES (4,100.00 - 20.00 %)', 3280],
      ['BLOOD TRANSFUSION (8,100.00 - 20.00 %)', 6480], ['CARDIOLOGY (5,559.00 - 25.00 %)', 4169.25], ['CATHETERIZATION CHARGES (2,000.00 - 20.00 %)', 1600],
      ['DOCTOR FEES', 38400], ['INSTRUMENT CHARGES', 21450], ['HAEMATOLOGY GROUPING (532.00 - 25.00 %)', 399], ['PARASITOLOGY (5,300.00 - 25.00 %)', 3975],
      ['TRANSFUSION MEDICINE (33,685.00 - 25.00 %)', 25263.75], ['CLINICAL BIOCHEMISTRY (97,442.00 - 25.00 %)', 73081.5], ['HAEMATOLOGY (51,369.00 - 25.00 %)', 38526.75],
      ['MOLECULAR BIOLOGY (91,764.00 - 25.00 %)', 68823], ['MICROBIOLOGY (11,779.00 - 25.00 %)', 8834.25], ['CLINICAL PATHOLOGY (513.00 - 25.00 %)', 384.75],
      ['HISTOPATHOLOGY (9,828.00 - 25.00 %)', 7371], ['SEROLOGY (11,415.00 - 25.00 %)', 8561.25], ['OPERATION THEATRE CHARGES (20,500.00 - 20.00 %)', 16400],
      ['PHARMACY', 262267.81], ['PHYSIOTHERAPY', 7266], ['PROCEDURE CHARGES (14,000.00 - 20.00 %)', 11200], ['RADIOGRAPH (5,059.00 - 25.00 %)', 3794.25],
      ['NUCLEAR MEDICINE (39,063.00 - 25.00 %)', 29297.25], ['ULTRA SOUND (18,275.00 - 25.00 %)', 13706.25], ['CT SCAN (42,095.00 - 25.00 %)', 31571.25],
      ['IMAGING (33,724.00 - 25.00 %)', 25293], ['RBS WITH GLUCOMETER (14,000.00 - 20.00 %)', 11200], ['SURGERY CHARGES (70,000.00 - 20.00 %)', 56000],
    ].map(([name, amount]) => ({ name, amount, page: 1 })),
  } });
  check('NTPC: a whole bill — anaesthesia, surgery, OT, procedures and tests in their own boxes', allLines.charges.map((c) => [c.key, c.amount, c.lines.length]), [
    ['room', 39900, 1], ['procedure', 16080, 3], ['consultation', 38400, 1], ['drug', 262267.81, 1], ['ot', 16400, 1], ['surgery', 75600, 2],
    ['anesthesia', 19600, 1], ['tests', 354251.5, 17], ['others', 125716, 6],
  ]);
  check('NTPC: what goes to Charges Others on that bill', allLines.charges.find((c) => c.key === 'others').lines,
    ['INTENSIVE CARE UNIT', 'SDP TRANSFUSSION', 'ALPHA BED', 'BLOOD TRANSFUSION', 'INSTRUMENT CHARGES', 'PHYSIOTHERAPY']);
  check('NTPC: the boxes still come to the bill\'s total', [allLines.totals.boxes, allLines.checks], [948215.31, []]);
  check('NTPC: the boxes are the bill\'s total; GST in no box is said', [ntpc.totals.boxes, ntpc.checks.map((c) => [c.level, /^GST 1995 is in no charge box/.test(c.message)])],
    [517614.56, [['warning', true]]]);
  const ntpcOther = buildNtpcClaim({
    summary: {
      invoiceNo: 'ICO1', patient: { ipNo: '1', company: 'BHARAT HEAVY ELECTRICALS LTD', admission: { date: '2026-10-01', time: null }, discharge: null },
      categories: [
        { name: 'MEDICAL APPLIANCES', amount: 5000 }, { name: 'NUCLEAR MEDICINE (39,063.00 - 25.00 %)', amount: 29297.25 }, { name: 'WARD CHARGES / ICU BED CHARGES', amount: 1000 },
      ],
      totals: { gross: 35297.25 }, issues: [],
    },
    final: { patient: { ipNo: '2' } },
  });
  check('NTPC: medical appliances are implants; nuclear medicine is a test, no drug; ICU beds are no room', ntpcOther.charges.map((c) => [c.key, c.amount, c.lines]), [
    ['implants', 5000, ['MEDICAL APPLIANCES']], ['tests', 29297.25, ['NUCLEAR MEDICINE']], ['others', 1000, ['WARD CHARGES / ICU BED CHARGES']],
  ]);
  // The same bill on two pages, as OCR read IP 133130's (2026-11-13): page 2 repeats the header in the middle of the
  // charges, TOTAL AMOUNT comes in two pieces ("5," | "17,614.56"), the credit without its lakhs (10,107.56).
  const twoPages = (totalLine) => parseSummaryBill([
    { page: 1, width: 600, lines: [
      L(800, [100, 'BILL OF SUPPLY / INVOICE NO: ICO6000001']),
      L(780, [50, 'IP NO: 100001'], [400, 'YH NO: 1']),
      L(760, [50, 'Description of Healthcare Services']),
      L(750, [50, 'ROOM RENT'], [500, '39,900.00']),
      L(745, [50, 'INTENSIVE CARE UNIT'], [500, '81,200.00']),
      L(740, [50, 'SDP TRANSFUSSION'], [250, '(1,650.00 - 20.00 %)'], [500, '1,320.00']),
      L(735, [50, 'DOCTOR FEES'], [500, '38,400.00']),
      L(730, [50, 'HAEMATOLOGY'], [250, '(51,369.00 - 25.00 %)'], [500, '38,526.75']),
      L(725, [50, 'PHARMACY'], [500, '2,62,267.81']),
    ] },
    { page: 2, width: 600, lines: [
      L(805, [50, 'GST NO: 36AABCD6598G1ZC'], [400, 'PAN NO: AABCD6598G']),
      L(800, [100, 'BILL OF SUPPLY / INVOICE NO: ICO6000001']),
      L(790, [50, 'NAME: MR. TEST PATIENT'], [400, 'AGE / SEX: 60 Y / M']),
      L(780, [50, 'IP NO: 100001'], [400, 'YH NO: 1']),
      L(775, [50, 'COMPANY: NATIONAL THERMAL POWER CORPORATION'], [400, 'D.O.A: 20-10-2026 16:57']),
      L(770, [50, 'GSTIN:'], [400, 'D.O.D: 03-11-2026 16:54']),
      L(765, [50, 'PT ADHAAR NO:'], [400, 'TOKEN No:']),
      L(760, [50, 'Description of Healthcare Services']),
      L(750, [50, 'SURGERY CHARGES'], [250, '(70,000.00 - 20.00 %)'], [500, '56,000.00']),
      totalLine,
      L(735, [400, 'GST:'], [500, '1,995.00']),
      L(730, [250, 'TOTAL AMOUNT + GST :'], [500, '5,19,609.56']),
      L(725, [150, 'CREDIT FROM NATIONAL THERMAL POWER CORPORATION:'], [500, '10,107.56']),
      L(720, [350, 'PAID AMOUNT:'], [500, '9,502.00']),
      L(715, [400, 'TOTAL:'], [500, '5,19,609.56']),
    ] },
  ]);
  const splitTotal = twoPages(L(740, [300, 'TOTAL AMOUNT:'], [470, '5,'], [500, '17,614.56']));
  check('summary on two pages: the header again on page 2 is no charge; a total in two pieces joined; the credit\'s lost lakhs put back', [
    splitTotal.categories.map((c) => c.name.split(' (')[0]), splitTotal.totals.gross, splitTotal.totals.credit, splitTotal.issues.map((i) => [i.level, i.message.split(' — ')[0]]),
  ], [
    ['ROOM RENT', 'INTENSIVE CARE UNIT', 'SDP TRANSFUSSION', 'DOCTOR FEES', 'HAEMATOLOGY', 'PHARMACY', 'SURGERY CHARGES'], 517614.56,
    { from: 'NATIONAL THERMAL POWER CORPORATION', amount: 510107.56 }, [['info', 'Credit read as 10107.56']],
  ]);
  const lost = twoPages(L(740, [300, 'TOTAL AMOUNT:'], [500, '17,614.56']));
  check('summary: a total that lost its lakhs is the charges\' sum, said', [lost.totals.gross, lost.issues.map((i) => [i.level, i.message.split(' — ')[0]])],
    [517614.56, [['info', 'Total amount read as 17614.56'], ['info', 'Credit read as 10107.56']]]);
  check('NTPC: the bill total and boxes from the repaired summary, nothing unread', [buildNtpcClaim({ summary: splitTotal }).totals.billTotal, buildNtpcClaim({ summary: splitTotal }).checks.map((c) => c.level)],
    [517614.56, ['info', 'warning']]);
  check('NTPC: another patient\'s final bill, a bill not made out to NTPC, a date without time, no D.O.D',
    [ntpcOther.admissionDateTime, ntpcOther.dischargeDateTime, ntpcOther.billDate, ntpcOther.checks.map((c) => [c.level, c.message.split(' ').slice(0, 3).join(' ')])],
    ['01-10-2026', null, null, [['error', 'The bills are'], ['warning', 'The summary bill'], ['warning', 'D.O.D not read'], ['warning', 'D.O.A has no']]]);

  // The client's bill (2026-10-19) by hand, as OCR may read it: I and 1, O and 0 swapped in every field.
  const nimsBill = parseFinalBill([{ page: 1, width: 600, lines: [
    L(800, [10, 'Name : MR. CHANDRA KANTHA RAO NET1'], [480, 'IP No: I31885']),
    L(760, [10, '1. LABORATORY']),
    L(740, [50, 'THYROID STIMULATING HORMONE (TSH)'], [420, '78I/NIMS'], [510, '300.00']),
    L(730, [50, 'VBG ELECTROLYTES'], [420, 'N1003'], [510, '450.00']),
    L(720, [50, 'CREATININE - SERUM'], [420, '14A/NIMS'], [510, '1O5.00']),
    L(710, [370, 'Sub Total...'], [510, '855.00']),
    L(700, [10, '2. DOCTOR FEES']),
    L(690, [50, 'SAR1KI VEDA SAI MAHESWARI'], [300, '1 Visit(s) X 350.00'], [510, '350.00']),
    L(680, [370, 'Sub Total...'], [510, '350.00']),
    L(670, [370, 'Grand Total...'], [510, '1,2O5.00']),
  ] }]);
  const nimsItems = nimsBill.sections.flatMap((s) => s.groups.flatMap((g) => g.items));
  check('final by hand: IP, patient name, doctor name', [nimsBill.patient, nimsItems[3].description], [{ name: 'MR. CHANDRA KANTHA RAO NETI', ipNo: '131885' }, 'SARIKI VEDA SAI MAHESWARI']);
  check('final by hand: 78I kept (781 the other reading), unmarked N1003 read as a NIMS code', nimsItems.map((i) => [i.code, i.codeAlternatives ?? null]),
    [['78I', ['781']], ['N1003', null], ['14A', null], [null, null]]);
  check('final by hand: amounts add up, no errors', [nimsBill.totals.grandTotal, nimsBill.issues.filter((i) => i.level === 'error')], [1205, []]);
  const nimsClaim = buildTgnpdclClaim({ final: nimsBill });
  check('claim by hand: 78I goes to the site with 781 as the other reading', nimsClaim.tabs.investigations.items.map((r) => [r.code, r.alternatives ?? null]),
    [['78I', ['781']], ['N1003', null], ['14A', null]]);

  const summaryRead = parseSummaryBill([{ page: 1, width: 600, lines: [
    L(800, [100, 'BILL OF SUPPLY / INVOICE NO: 1CO6O77879']),
    L(780, [50, 'NAME: MR. CHANDRA KANTHA RAO NET1'], [400, 'AGE / SEX: 5O Y / M']),
    L(770, [50, 'IP NO: I31885'], [400, 'YH NO: 4OOO29O24']),
    L(760, [50, 'CONSULTANT: Dr. SUBBA1AH CHOWDHARY G V (NEUROLOGY)'], [400, 'D.O.A: 1O-1O-2026 01:36']),
    L(750, [400, 'D.0.D: I2-1O-2026 17:36']),
    L(740, [50, 'Description of Healthcare Services']),
    L(730, [50, 'ROOM RENT'], [500, '1,500.00']),
    L(720, [300, 'TOTAL AMOUNT:'], [500, '1,500.00']),
  ] }]);
  check('summary by hand: invoice, IP, YH, age, names, dates', [summaryRead.invoiceNo, summaryRead.patient], ['ICO6077879', {
    name: 'MR. CHANDRA KANTHA RAO NETI', age: 50, gender: 'Male', ipNo: '131885', yhNo: '400029024', consultant: 'SUBBAIAH CHOWDHARY G V', consultantSpeciality: 'NEUROLOGY',
    admission: { date: '2026-10-10', time: '01:36' }, discharge: { date: '2026-10-12', time: '17:36' },
  }]);

  // The client's bill (IP 445603, 2026-11-11): a surgery charged under an EHS code with no mark —
  // a tariff row for the site, searched in EHS Ax-III, then EHS Ax-II (tgnpdcl-plan.ts).
  const ehsBill = parseFinalBill([{ page: 1, width: 600, lines: [
    L(800, [10, 'Name : MISS. BANOTHU GANGA .'], [480, 'IP No: 445603']),
    L(780, [10, '1. SURGERY CHARGES']),
    L(770, [50, 'LAPAROSCOPIC CHOLECYSTECTOMY'], [420, '51.22.6'], [510, '83,500.00']),
    L(760, [370, 'Sub Total...'], [510, '83,500.00']),
    L(750, [370, 'Grand Total...'], [510, '83,500.00']),
  ] }]);
  const ehsItem = ehsBill.sections[0]?.groups[0]?.items[0];
  check('EHS bill: code read as printed, no misread warning', [ehsItem?.description, ehsItem?.code, ehsItem?.tariff, ehsBill.issues], ['LAPAROSCOPIC CHOLECYSTECTOMY', '51.22.6', null, []]);
  check('EHS claim: a tariff row marked EHS, not left for the person', buildTgnpdclClaim({ final: ehsBill }).tabs.investigations.items.map((r) => [r.code, r.tariff, r.manual, r.qty, r.amountClaimed]),
    [['51.22.6', 'EHS', false, 1, 83500]]);
  // Surgery charges are in EHS Ax-II or Ax-III whatever the code's shape (the client, 2026-11-11).
  const surgeryBill = parseFinalBill([{ page: 1, width: 600, lines: [
    L(800, [10, 'Name : MR. TEST'], [480, 'IP No: 1']),
    L(780, [10, '1. SURGERY CHARGES']),
    L(770, [50, 'ORIF'], [420, 'S5.1.17'], [510, '62,000.00']),
    L(765, [50, 'MINOR PROCEDURE'], [420, '41A/NIMS'], [510, '300.00']),
    L(760, [370, 'Sub Total...'], [510, '62,300.00']),
    L(750, [370, 'Grand Total...'], [510, '62,300.00']),
  ] }]);
  check('EHS claim: an unmarked code of the surgery charges is EHS too; a code the bill marks keeps its own list',
    buildTgnpdclClaim({ final: surgeryBill }).tabs.investigations.items.map((r) => [r.code, r.tariff]), [['S5.1.17', 'EHS'], ['41A', 'NIMS']]);

  // Two summary amounts OCR read as "O" (IP 132231, 2026-11-11): what the total leaves for them is said once —
  // not reported as a wrong total — and the final bill's sections of those names settle them.
  const twoUnread = parseSummaryBill([{ page: 1, width: 600, lines: [
    L(800, [100, 'BILL OF SUPPLY / INVOICE NO: ICO6079718']),
    L(780, [50, 'IP NO: 1']),
    L(760, [50, 'Description of Healthcare Services']),
    L(740, [50, 'ROOM RENT'], [500, '1,500.00']),
    L(730, [50, 'CLINICAL BIOCHEMISTRY'], [500, 'O']),
    L(720, [50, 'CYTOLOGY'], [500, 'O']),
    L(700, [300, 'TOTAL AMOUNT:'], [500, '23,000.00']),
  ] }]);
  check('summary: two unreadable charges — one warning with what the total leaves, no wrong-total error',
    [twoUnread.issues.map((i) => [i.level, i.code ?? null]), twoUnread.unreadableCharges], [[['warning', 'unreadable-charges']], { names: ['CLINICAL BIOCHEMISTRY', 'CYTOLOGY'], amount: 21500 }]);
  const finalFor = (cytology) => ({
    patient: { ipNo: '1' }, issues: [], totals: { grandTotal: 19500 + cytology, netAmount: 19500 + cytology },
    sections: [
      { name: 'ROOM RENT', groups: [{ name: 'ROOM RENT', items: [], subTotal: 1500 }] },
      { name: 'LABORATORY', groups: [{ name: 'CLINICAL BIOCHEMISTRY', items: [], subTotal: 18000 }, { name: 'CYTOLOGY', items: [], subTotal: cytology }] },
    ],
  });
  const summaryChecks = (claim) => claim.checks.filter((c) => /^Summary bill/.test(c.message)).map((c) => [c.level, c.message]);
  check('claim: the final bill settles them — an info line instead of the warning', summaryChecks(buildBhelClaim({ final: finalFor(3500), summary: twoUnread })), [[
    'info', 'Summary bill: CLINICAL BIOCHEMISTRY 18000.00, CYTOLOGY 3500.00 — not readable on the summary, taken from the final bill; together 21500.00, exactly what the summary\'s total leaves for them',
  ]]);
  check('claim: the final bill disagrees — the warning stays', summaryChecks(buildBhelClaim({ final: finalFor(3000), summary: twoUnread })).map(([level]) => level), ['warning']);
  check('tgnpdcl: an unreadable summary amount is not compared as "vs summary bill null"',
    buildTgnpdclClaim({ final: finalFor(3500), summary: twoUnread }).checks.filter((c) => /vs summary bill null/.test(c.message)), []);

  // A BHEL patient's summary (IP 132061, 2026-11-19): PHARMACY 6,42,066.38 read as 42,066.38, so the charges fall
  // 6,00,000 short of the total. The summary alone cannot tell which charge it was; the final bill's PHARMACY can.
  const lakhLost = (pharmacyName) => parseSummaryBill([{ page: 1, width: 600, lines: [
    L(800, [100, 'BILL OF SUPPLY / INVOICE NO: ICO6079553']),
    L(780, [50, 'IP NO: 1']),
    L(760, [50, 'Description of Healthcare Services']),
    L(740, [50, 'ROOM RENT'], [500, '15,540.00']),
    L(730, [50, 'CLINICAL BIOCHEMISTRY'], [500, '44,128.00']),
    L(720, [50, pharmacyName], [500, '42,066.38']),
    L(700, [300, 'TOTAL AMOUNT:'], [500, '7,01,734.38']),
  ] }]);
  const lakhFinal = (pharmacy) => ({
    patient: { ipNo: '1' }, issues: [], totals: { grandTotal: 59668 + pharmacy, netAmount: Math.round(59668 + pharmacy) },
    sections: [
      { name: 'ROOM RENT', groups: [{ name: 'ROOM RENT', items: [], subTotal: 15540 }] },
      { name: 'LABORATORY', groups: [{ name: 'CLINICAL BIOCHEMISTRY', items: [], subTotal: 44128 }] },
      { name: 'PHARMACY', groups: [{ name: 'PHARMACY', items: [], subTotal: pharmacy }] },
    ],
  });
  check('summary: a charge that lost its lakhs is a wrong-total error the claim can settle', lakhLost('PHARMACY').issues.map((i) => [i.level, i.code ?? null]), [['error', 'charges-sum']]);
  const settledSummary = lakhLost('PHARMACY');
  check('claim: the final bill settles it — an info line, the summary charge corrected',
    [summaryChecks(buildBhelClaim({ final: lakhFinal(642066.38), summary: settledSummary })), settledSummary.categories.map((c) => [c.name, c.amount])], [[[
      'info', 'Summary bill: PHARMACY read as 42066.38 — its first digits were lost in reading; the final bill has 642066.38, which makes the charges add up to the total amount 701734.38 — used',
    ]], [['ROOM RENT', 15540], ['CLINICAL BIOCHEMISTRY', 44128], ['PHARMACY', 642066.38]]]);
  const leftInName = lakhLost('PHARMACY 6');
  check('claim: the lost digit left at the end of the name — the name is put right too',
    [summaryChecks(buildTgnpdclClaim({ final: lakhFinal(642066.38), summary: leftInName })).map(([level]) => level), leftInName.categories[2]], [['info'], { name: 'PHARMACY', amount: 642066.38, amountRaw: '42,066.38', page: 1, corrected: true }]);
  check('claim: the final bill does not close the gap — the error stays',
    summaryChecks(buildBhelClaim({ final: lakhFinal(542066.38), summary: lakhLost('PHARMACY') })).map(([level]) => level), ['error']);

  // The client's bill (IP 130007, 2026-11-02), its combined-code lines: each code's share is its rate on its own line of the bill.
  const combinedBill = parseFinalBill([{ page: 1, width: 600, lines: [
    L(800, [10, 'Name : MRS. TEST'], [480, 'IP No: 1']),
    L(780, [10, '1. LABORATORY']),
    L(770, [50, 'ELECTROLYTES - SERUM (SODIUM, POTASSIUM, CHLORIDE)'], [420, 'LB092+93+94'], [510, '390.00']),
    L(760, [50, 'GLUCOSE - RANDOM'], [420, 'LB055'], [510, '40.00']),
    L(750, [50, 'POCT ABG ANALYSIS'], [420, 'LB120+90+55+58'], [510, '1,440.00']),
    L(740, [50, 'POTASSIUM - SERUM'], [420, 'LB093'], [510, '120.00']),
    L(730, [50, 'SODIUM - SERUM'], [420, 'LB092'], [510, '120.00']),
    L(720, [50, 'CHLORIDES'], [420, 'LB094'], [510, '150.00']),
    L(710, [50, 'CREATININE - SERUM'], [420, 'LB058'], [510, '100.00']),
    L(700, [370, 'Sub Total...'], [510, '2,360.00']),
    L(690, [10, '2. RADIOLOGY']),
    L(680, [50, 'US DOP SINGAL LIMB ARTERIAL & VENOUS'], [420, 'RI029+RI030'], [510, '2,000.00']),
    L(670, [50, 'US NECK VENOUS DOPPLER'], [420, 'RI030'], [510, '1,000.00']),
    L(660, [370, 'Sub Total...'], [510, '3,000.00']),
    L(650, [370, 'Grand Total...'], [510, '5,360.00']),
  ] }]);
  const combinedItems = combinedBill.sections.flatMap((s) => s.groups.flatMap((g) => g.items));
  const partsOf = (start) => combinedItems.find((i) => i.description.startsWith(start)).codeParts.map((p) => [p.code, p.amount, Boolean(p.note)]);
  check('combined line: shared at the bill\'s own rates; two codes never charged alone shared equally, with a note', [partsOf('ELECTROLYTES'), partsOf('POCT'), partsOf('US DOP')], [
    [['LB092', 120, false], ['LB093', 120, false], ['LB094', 150, false]],
    [['LB120', 650, true], ['LB090', 650, true], ['LB055', 40, false], ['LB058', 100, false]],
    [['RI029', 1000, false], ['RI030', 1000, false]],
  ]);
  check('combined line: no misread warning, no problems', combinedBill.issues, []);
  const pmCombined = buildPmjayClaim({ final: combinedBill });
  check('pmjay: a combined line is a row for each code, added to that code\'s own lines', [pmCombined.procedures.map((p) => [p.code, p.units, p.amountOnBill]), pmCombined.manual], [[
    ['LB092', 2, 240], ['LB093', 2, 240], ['LB094', 2, 300], ['LB055', 2, 80], ['LB120', 1, 650], ['LB090', 1, 650], ['LB058', 2, 200], ['RI029', 1, 1000], ['RI030', 2, 2000],
  ], []]);
  check('pmjay: coded = the bill', pmCombined.totals.coded, 5360);
  const cilCombined = buildCilClaim({ final: combinedBill });
  check('cil: a combined line is a CGHS row for each code, at its share', [cilCombined.cghs.map((r) => [r.code, r.qty, r.rate, r.amount]), cilCombined.manual], [[
    ['LB092', 2, 120, 240], ['LB093', 2, 120, 240], ['LB094', 2, 150, 300], ['LB055', 2, 40, 80], ['LB120', 1, 650, 650], ['LB090', 1, 650, 650], ['LB058', 2, 100, 200],
    ['RI029', 1, 1000, 1000], ['RI030', 2, 1000, 2000],
  ], []]);
  checkTrue('cil: an unsure share is noted on its row', cilCombined.cghs.find((r) => r.code === 'LB120').notes.some((n) => /shared equally/.test(n)));

  // A check says where on the bill it is, so the panel can open the PDF there (the client, 2026-11-06).
  const paged = parseFinalBill([
    { page: 1, width: 600, lines: [L(800, [10, 'Name : MRS. TEST'], [480, 'IP No: 1']), L(780, [10, '1. LABORATORY']), L(770, [50, 'SODIUM - SERUM'], [420, 'LB092'], [510, '120.00'])] },
    { page: 2, width: 600, lines: [
      L(800, [50, 'HOLTER ANALYSIS (72 HRS)'], [420, 'CI003 (2500X3)'], [510, '7,500.00']),
      L(790, [370, 'Sub Total...'], [510, '7,700.00']),
      L(650, [370, 'Grand Total...'], [510, '7,700.00']),
    ] },
  ]);
  check('issues carry their page: the sub total and the misread code, both on page 2', paged.issues.map((i) => [i.level, i.page]), [['error', 2], ['warning', 2]]);
  check('claim checks: where on the bill, none for a check about no bill', buildCilClaim({ final: paged }).checks.map((c) => c.at ?? null), [{ doc: 'final', page: 2 }, { doc: 'final', page: 2 }, null]);

  // TGNPDCL Pharmacy tab (the client, 2026-11-06): IP 131537's pharmacy bill by hand, as printed —
  // descriptions on two lines around the Qty / Value line, no price column, the indent's C/F total alone.
  const pharmacyHead = [
    L(820, [180, 'YASHODA HEALTHCARE SERVICES LIMITED']),
    L(810, [230, 'PHARMACY DETAILS']),
    L(800, [10, 'Name : MR. D VENKATESHWARLU'], [400, 'IP No: 131537']),
    L(790, [20, 'Indent'], [80, 'Date'], [170, 'Item Description'], [345, 'Qty'], [410, 'Value'], [500, 'C/F Total']),
    L(785, [20, 'No']),
  ];
  const pharmacyLines = [
    ...pharmacyHead,
    L(780, [10, 'Item Issues >>>>>>']),
    L(775, [20, '65816'], [70, '09/10/2026']),
    L(770, [75, 'CIRCULAR STAPLER WITH TRI-STAPLE']),
    L(765, [355, '1'], [400, '35,680.00']),
    L(760, [75, '(TRIEEA28MT) (COVIDIEN MEDTRONIC)']),
    L(750, [75, 'XCEL BLADELESS TROCAR 5 X 100MM (B5LT)']),
    L(745, [355, '1'], [400, '15,042.00']),
    L(740, [75, '(ETHICON)']),
    L(730, [510, '50,722.00']),
    L(720, [400, 'TOTAL ISSUE AMOUNT: 50,722.00']),
    L(710, [450, 'NET AMOUNT: 50,722.00']),
    L(50, [10, 'Authorized Signatory'], [440, 'Page Total: 50,722.00']),
  ];
  check('pharmacy bill detected', detectFormat(pharmacyLines), 'yashoda-pharmacy-bill');
  const pharmacyBill = parsePharmacyBill([{ page: 1, width: 600, lines: pharmacyLines }]);
  check('pharmacy bill: patient, items (two-line names joined, indent date), totals, no problems', [
    pharmacyBill.patient, pharmacyBill.items.map((i) => [i.date, i.description, i.qty, i.value, i.returned]), pharmacyBill.totals, pharmacyBill.issues,
  ], [{ name: 'MR. D VENKATESHWARLU', ipNo: '131537' }, [
    ['2026-10-09', 'CIRCULAR STAPLER WITH TRI-STAPLE (TRIEEA28MT) (COVIDIEN MEDTRONIC)', 1, 35680, false],
    ['2026-10-09', 'XCEL BLADELESS TROCAR 5 X 100MM (B5LT) (ETHICON)', 1, 15042, false],
  ], { issued: 50722, returned: null, net: 50722 }, []]);
  const pharmacyFinal = {
    patient: { name: 'MR. D VENKATESHWARLU', ipNo: '131537' },
    // Written out: the item() / section() helpers are defined further down.
    sections: [{ no: 4, name: 'PHARMACY', groups: [{ name: 'PHARMACY', subTotal: 50722, items: [
      { description: 'PHARMACY', qty: 1, unit: null, rate: null, code: null, tariff: null, codeRaw: null, amount: 50722, page: 1, issues: [] },
    ] }] }],
    doctors: [], totals: { grandTotal: 50722, netAmount: 50722 }, grandTotalPage: 1, issues: [],
  };
  const pharmacyClaim = buildTgnpdclClaim({ final: pharmacyFinal, pharmacy: pharmacyBill });
  check('tgnpdcl pharmacy: rows as the team\'s Excel (≥ ₹2,000 → pouch), no errors', [
    pharmacyClaim.tabs.pharmacy.rows.map((r) => [r.date, r.name, r.rate, r.qty, r.pouch]), pharmacyClaim.checks.filter((c) => c.level === 'error'),
  ], [[
    ['2026-10-09', 'CIRCULAR STAPLER WITH TRI-STAPLE (TRIEEA28MT) (COVIDIEN MEDTRONIC)', 35680, 1, true],
    ['2026-10-09', 'XCEL BLADELESS TROCAR 5 X 100MM (B5LT) (ETHICON)', 15042, 1, true],
  ], []]);
  const upload = readFirstSheet(writeTgnpdclPharmacyWorkbook(pharmacyClaim.tabs.pharmacy.rows));
  check('tgnpdcl pharmacy: the site\'s template, filled', [upload.sheetName, upload.rows], ['Pharmacy', [
    ['Date of utilization', 'Enter the name of the item', 'Amount per item', 'Qty'],
    ['2026-10-09', 'CIRCULAR STAPLER WITH TRI-STAPLE (TRIEEA28MT) (COVIDIEN MEDTRONIC)', 35680, 1],
    ['2026-10-09', 'XCEL BLADELESS TROCAR 5 X 100MM (B5LT) (ETHICON)', 15042, 1],
  ]]);
  // The pharmacy bill alone ("Excel & PDF" tab): the same rows, no final bill needed.
  const pharmacyAlone = buildTgnpdclPharmacy(pharmacyBill);
  check('tgnpdcl pharmacy alone: the same rows and bill as in the claim, no problems', [pharmacyAlone.rows, pharmacyAlone.bill, pharmacyAlone.checks],
    [pharmacyClaim.tabs.pharmacy.rows, pharmacyClaim.tabs.pharmacy.bill, []]);
  check('tgnpdcl pharmacy: another patient\'s pharmacy bill is an error', buildTgnpdclClaim({ final: { ...pharmacyFinal, patient: { ipNo: '999' } }, pharmacy: pharmacyBill })
    .checks.filter((c) => c.level === 'error').map((c) => c.message), ['The bills are for different patients: IP 999 (final) vs IP 131537 (pharmacy)']);

  // Returns take their qty off the same item issued; one never issued is left for the person (and the total says so).
  const returns = parsePharmacyBill([{ page: 1, width: 600, lines: [
    ...pharmacyHead,
    L(780, [10, 'Item Issues >>>>>>']),
    L(775, [20, '70001'], [70, '01/10/2026']),
    L(765, [75, 'PAN 40 TAB'], [355, '10'], [400, '50.00']),
    L(755, [75, 'DOLO 650'], [355, '6'], [400, '10.00']),
    L(745, [400, 'TOTAL ISSUE AMOUNT: 60.00']),
    L(735, [10, 'Item Returns >>>>>>']),
    L(730, [20, '70002'], [70, '03/10/2026']),
    L(725, [75, 'PAN 40 TAB'], [355, '4'], [400, '20.00']),
    L(720, [75, 'SOMETHING ELSE'], [355, '1'], [400, '9.00']),
    L(715, [400, 'TOTAL RETURN AMOUNT: 29.00']),
    L(705, [450, 'NET AMOUNT: 31.00']),
  ] }]);
  const returnsClaim = buildTgnpdclClaim({ final: { ...pharmacyFinal, sections: [] }, pharmacy: returns });
  check('tgnpdcl pharmacy: returns off the item, an unknown return and the rounding said', [
    returnsClaim.tabs.pharmacy.rows.map((r) => [r.name, r.rate, r.qty, r.amount]),
    returnsClaim.checks.filter((c) => /pharmacy|paise/i.test(c.message)).map((c) => c.level),
  ], [[['PAN 40 TAB', 5, 6, 30], ['DOLO 650', 1.67, 6, 10.02]], ['warning', 'error', 'info']]);
  check('tgnpdcl pharmacy: the pharmacy bill\'s checks are said on the Pharmacy tab', returnsClaim.checks.filter((c) => /pharmacy|paise/i.test(c.message)).map((c) => c.tab ?? null),
    ['pharmacy', 'pharmacy', 'pharmacy']);
  check('tgnpdcl pharmacy alone: its checks name no tab (the "Excel & PDF" tab lists them all)', buildTgnpdclPharmacy(returns).checks.map((c) => c.tab ?? null), [null, null, null]);

  // The HIS pharmacy Excel instead of the PDF: the same rows.
  const hisRows = [
    ['PHARMACY DETAILS'],
    ['Name :', 'MR. D VENKATESHWARLU', null, null, 'IP No :', '131537'],
    ['Indent No', 'Date', 'Item Description', 'Batch', 'Expiry', 'Qty', 'Price', 'Value', 'C/F Total'],
    ['Item Issues >>>>>>'],
    ['65816', '09/10/2026', 'CIRCULAR STAPLER WITH TRI-STAPLE (TRIEEA28MT) (COVIDIEN MEDTRONIC)', 'B1', '12/2028', 1, 35680, 35680],
    [null, null, 'XCEL BLADELESS TROCAR 5 X 100MM  (B5LT) (ETHICON)', 'B2', '12/2028', 1, 15042, 15042, 50722],
    [null, null, null, null, null, null, 'TOTAL ISSUE AMOUNT: 50722.00'],
  ];
  const fromExcel = buildTgnpdclClaim({ final: pharmacyFinal, pharmacy: pharmacyFromExcel(spdcl.parsePharmacyBill(hisRows)) });
  check('tgnpdcl pharmacy: from the HIS Excel, the same rows', [fromExcel.tabs.pharmacy.rows.map((r) => [r.date, r.rate, r.qty]), fromExcel.checks.filter((c) => c.level === 'error')],
    [[['2026-10-09', 35680, 1], ['2026-10-09', 15042, 1]], []]);

  // The wide pharmacy bill layout (IP 132231, 2026-11-09): Batch No, Expiry Date and Price, read word by word as
  // OCR gives them — the item and its batch, and the expiry and qty, sit closer than a column break.
  const S = (...words) => ({ text: words.map((w) => w[2]).join(' '), x0: words[0][0], x1: words[words.length - 1][1], words: words.map(([x0, x1, text]) => ({ text, x0, x1 })) });
  const W = (y, ...segments) => ({ y, h: 9, segments, text: segments.map((s) => s.text).join(' | ') });
  const wide = parsePharmacyBill([{ page: 1, width: 920, lines: [
    W(820, S([300, 627, 'YASHODA HEALTHCARE SERVICES LIMITED'])),
    W(810, S([360, 537, 'PHARMACY DETAILS'])),
    W(800, S([45, 300, 'Name : DR SUREKHA J']), S([640, 700, 'IP No:']), S([730, 790, '132231'])),
    W(790, S([35, 80, 'Indent'], [85, 100, 'No'], [128, 165, 'Date']), S([225, 262, 'Item']), S([345, 385, 'Batch'], [390, 417, 'No']),
      S([465, 512, 'Expiry']), S([545, 567, 'Qty']), S([604, 650, 'Price']), S([710, 757, 'Value']), S([805, 835, 'C/F'], [842, 888, 'Total'])),
    W(785, S([200, 298, 'Description']), S([474, 505, 'Date'])),
    W(780, S([32, 197, 'Item Issues >>>>>>'])),
    W(775, S([32, 95, '7511550']), S([118, 197, '12/10/2026'])),
    W(770, S([118, 250, 'MEDIGRIP IV FIX'])),
    W(765, S([322, 370, '608380']), S([447, 540, '31/07/2029'], [548, 556, '1']), S([610, 650, '110.00']), S([735, 777, '110.00'])),
    W(760, S([118, 220, '4.5CM X 6CM'])),
    W(750, S([118, 178, 'SYRINGE'], [186, 222, '10ML'], [230, 310, '(NIPRO)'], [322, 392, '26G13K71']), S([447, 540, '30/06/2031'], [548, 563, '15']),
      S([610, 650, '28.13']), S([720, 777, '421.95'])),
    W(740, S([622, 890, 'TOTAL ISSUE AMOUNT:'])),
    W(735, S([800, 880, '531.95'])),
    W(730, S([32, 200, 'Item Returns >>>>>'])),
    W(725, S([32, 95, '7522235']), S([118, 197, '04/11/2026'])),
    W(720, S([170, 290, 'SYRINGE 10ML']), S([322, 392, '26G13K71']), S([447, 540, '30/06/2031'], [548, 563, '12']), S([610, 650, '28.13']), S([715, 777, '-337.56'])),
    W(715, S([170, 230, '(NIPRO)'])),
    W(705, S([622, 890, 'TOTAL RETURN AMOUNT:'])),
    W(700, S([800, 880, '-337.56'])),
    W(695, S([650, 890, 'NET AMOUNT: 194.00'])),
  ] }]);
  check('pharmacy bill, wide layout: names without batch or expiry, price, returns; two-line totals; NET rounded is no error', [
    wide.items.map((i) => [i.description, i.qty, i.price, i.value, i.returned]), wide.totals, wide.issues,
  ], [[
    ['MEDIGRIP IV FIX 4.5CM X 6CM', 1, 110, 110, false], ['SYRINGE 10ML (NIPRO)', 15, 28.13, 421.95, false], ['SYRINGE 10ML (NIPRO)', 12, 28.13, 337.56, true],
  ], { issued: 531.95, returned: 337.56, net: 194 }, []]);
  check('tgnpdcl pharmacy, wide layout: the printed price, the return off the item, no problems', [buildTgnpdclPharmacy(wide).rows.map((r) => [r.rate, r.qty]), buildTgnpdclPharmacy(wide).checks],
    [[[110, 1], [28.13, 3]], []]);

  // A BHEL patient's final bill (IP 132231, 2026-11-09): E codes, "3435(1000-30%)" (base rate less 30%), and lab
  // lines dated in front of the name — the name's next lines sit right of the date, not to be taken for the stamp.
  check('BHEL codes: E codes and base rate less discount', ['E-1530', 'E-I53O', '1417(1063-30%', '3435(1000-30%)'].map((c) => {
    const r = normalizeCode(c);
    return [r.code, r.valid, r.baseRate ?? null, r.discountPct ?? null];
  }), [['E-1530', true, null, null], ['E-1530', true, null, null], ['1417', true, 1063, 30], ['3435', true, 1000, 30]]);
  // IP 132061 (2026-11-19): an A code, codes joined by "+", and a discount the column cut off.
  check('BHEL codes: A codes, combined codes, discount cut off', ['A-170', 'E-1530+1381', 'E-1530+E-138I', '950+951(30000', '950+951(30000-30%)', '926(2000-30%'].map((c) => {
    const r = normalizeCode(c);
    return [r.code, r.valid, r.baseRate ?? null, r.discountPct ?? null];
  }), [['A-170', true, null, null], ['E-1530+1381', true, null, null], ['E-1530+E-1381', true, null, null], ['950+951', true, 30000, null], ['950+951', true, 30000, 30], ['926', true, 2000, 30]]);
  const bhelBill = parseFinalBill([{ page: 1, width: 595, lines: [
    L(810, [80, 'Name : DR SUREKHA J'], [420, 'IP No: 132231']),
    L(790, [10, '1. LABORATORY']),
    L(785, [10, 'HAEMATOLOGY']),
    L(780, [24, '12/10/2026'], [120, 'ACTIVATED PARTIAL']),
    L(775, [120, 'THROMOBOPLASTIN TIME'], [396, 'E-354'], [511, '315.00']),
    L(771, [120, '(APTT)']),
    L(764, [24, '13/10/2026'], [120, 'CELL COUNT - CSF'], [396, '1417(1063-30%'], [511, '744.00']),
    L(758, [322, 'Sub Total...'], [511, '1,059.00']),
    L(752, [322, 'Grand Total...'], [511, '1,059.00']),
  ] }]);
  check('BHEL final bill: dates off the names, names whole, codes, no problems', [
    bhelBill.sections.flatMap((s) => s.groups.flatMap((g) => g.items.map((i) => [i.date, i.description, i.code, i.baseRate ?? null, i.amount]))), bhelBill.issues,
  ], [[
    ['2026-10-12', 'ACTIVATED PARTIAL THROMOBOPLASTIN TIME (APTT)', 'E-354', null, 315], ['2026-10-13', 'CELL COUNT - CSF', '1417', 1063, 744],
  ], []]);
  // IP 132061 (2026-11-19): CRP "448.00" read as "448 00", a combined code with its discount cut off, an A code.
  const bhel132061 = parseFinalBill([{ page: 1, width: 595, lines: [
    L(810, [80, 'Name : MR. TEST'], [420, 'IP No: 132061']),
    L(790, [10, '1. BED SIDE PROCEDURE CHARGES']),
    L(780, [50, 'PERCUTANEOUS TRACHEOSTOMY'], [396, '950+951(30000'], [511, '21,000.00']),
    L(775, [322, 'Sub Total...'], [511, '21,000.00']),
    L(770, [10, '2. LABORATORY']),
    L(765, [10, 'CLINICAL BIOCHEMISTRY']),
    L(760, [50, 'C REACTIVE PROTEIN ( CRP)'], [396, 'E-1134'], [511, '448 00']),
    L(755, [50, 'C REACTIVE PROTEIN ( CRP)'], [396, 'E-1134'], [511, '448 00']),
    L(750, [50, 'COMPLETE HAEMOGRAM'], [396, 'E-1530+1381'], [511, '329.00']),
    L(745, [322, 'Sub Total...'], [511, '1,225.00']),
    L(740, [10, '3. SURGERY CHARGES']),
    L(735, [50, 'Left Trochanteric and'], [396, 'A-170'], [511, '10,270.00']),
    L(730, [322, 'Sub Total...'], [511, '10,270.00']),
    L(725, [322, 'Grand Total...'], [511, '32,495.00']),
  ] }]);
  check('BHEL final bill IP 132061: amounts without their point, A / combined / cut-off codes — no problems', [
    bhel132061.sections.flatMap((s) => s.groups.flatMap((g) => g.items.map((i) => [i.code, i.amount]))), bhel132061.issues,
  ], [[['950+951', 21000], ['E-1134', 448], ['E-1134', 448], ['E-1530+1381', 329], ['A-170', 10270]], []]);
}

// Claim rules on hand-made bills (pure — no PDFs, no OCR, no patient data)
const item = (description, qty, rate, amount) => ({ description, qty, unit: null, rate, code: null, tariff: null, codeRaw: null, amount, page: 1, issues: [] });
const section = (name, groups) => ({ no: null, name, groups: groups.map(([g, items, subTotal]) => ({ name: g, items, subTotal })) });
const finalBill = (sections, grandTotal) => ({ patient: { ipNo: '1' }, sections, doctors: [], totals: { grandTotal, netAmount: null }, issues: [] });
const summaryBill = (categories, gross) => ({ invoiceNo: 'T1', patient: { ipNo: '1' }, categories, totals: { gross, paid: 0 }, issues: [] });
const errorsOf = (claim) => claim.checks.filter((c) => c.level === 'error').map((c) => c.message);

const consult = buildTgnpdclClaim({ final: finalBill([
  section('DOCTOR VISIT CHARGES', [['DOCTOR VISIT CHARGES', [item('DR. A KUMAR', 2, 500, 1000)], 1000]]),
  section('CROSS CONSULTATION CHARGES', [['CROSS CONSULTATION CHARGES', [item('DR. B RAO', 1, 800, 800)], 800]]),
], 1800) });
check('claim: doctors from every doctor/consultation section', consult.tabs.room.doctors.map((d) => [d.name, d.days]), [['A KUMAR', 2], ['B RAO', 1]]);
check('claim: consultation rows not lost to investigations', consult.tabs.investigations.items.length, 0);

const ward = buildTgnpdclClaim({ final: finalBill([section('ROOM RENT', [['ROOM RENT', [item('GENERAL WARD', 3, null, 6000)], 6000]])], 6000) });
check('claim: ward rate = amount ÷ days when no rate is read', ward.tabs.room.wards.map((w) => [w.ratePerDay, w.days]), [[2000, 3]]);
checkTrue('claim: derived ward rate flagged', ward.checks.some((c) => /rate per day not readable/.test(c.message)));

const split = buildTgnpdclClaim({
  final: finalBill([
    section('PHARMACY', [['PHARMACY', [item('ISSUES 1', 1, null, 100)], 100], [null, [item('ISSUES 2', 1, null, 50)], 50]]),
    section('INVESTIGATIONS', [['HAEMATOLOGY', [item('CBP', 1, null, 100)], 100], ['BIOCHEMISTRY', [item('LFT', 1, null, 200)], 200]]),
  ], 450),
  summary: summaryBill([{ name: 'PHARMACY', amount: 150 }, { name: 'INVESTIGATIONS', amount: 300 }], 450),
});
check('claim: summary line vs all groups of that name / section', errorsOf(split), []);
checkTrue('claim: section-level summary line found', !split.checks.some((c) => /INVESTIGATIONS.*not found/.test(c.message)));

// PM-JAY Treatment Plan: one row per code, units = times charged; the rest is manual.
const coded = (description, code, qty, amount) => ({ ...item(description, qty, null, amount), code });

// IP 129009 (2026-10-27): the summary prints CARDIOLOGY twice, once per group; PTCA carries the CGHS code CP001.
const twice = buildTgnpdclClaim({
  final: finalBill([section('CARDIOLOGY', [['CARDIOLOGY', [{ ...coded('E C G', '3055', 1, 75), tariff: 'NIMS' }], 75], [null, [coded('P T C A', 'CP001', 1, 111550)], 111550]])], 111625),
  summary: summaryBill([{ name: 'CARDIOLOGY', amount: 75 }, { name: 'CARDIOLOGY', amount: 111550 }], 111625),
});
check('claim: a name printed twice on the summary is compared added up', errorsOf(twice), []);
check('claim: CP001 among NIMS codes goes to CGHS', twice.tabs.investigations.items.map((r) => [r.code, r.tariff]), [['3055', 'NIMS'], ['CP001', 'CGHS']]);
const pmjay = buildPmjayClaim({ final: finalBill([
  section('LABORATORY', [['HAEMATOLOGY', [coded('HAEMOGRAM', 'LB012', 1, 300), coded('HAEMOGRAM', 'LB012', 1, 300), coded('COMPLETE HAEMOGRAM', 'LB012', 1, 300)], 900]]),
  section('RBS WITH GLUCOMETER', [['RBS WITH GLUCOMETER', [coded('RBS WITH GLUCOMETER', 'LB055', 20, 800), coded('RBS WITH GLUCOMETER', 'LB055', 5, 200)], 1000]]),
  section('DOCTOR FEES', [['DOCTOR FEES', [item('A KUMAR', 1, 350, 350), item('A KUMAR', 1, 350, 350)], 700]]),
  section('RADIOLOGY', [['RADIOGRAPH', [coded('RADIOGRAPH RT HIP', 'R171+171', 1, 450)], 450]]),
], 3050) });
check('pmjay: one row per code, units = times charged', pmjay.procedures.map((p) => [p.code, p.units, p.lines]), [['LB012', 3, 3], ['LB055', 25, 2]]);
check('pmjay: same code, other wording noted', pmjay.procedures[0].notes, ['Same code on the bill for: HAEMOGRAM; COMPLETE HAEMOGRAM']);
check('pmjay: uncoded and combined lines left for the person', pmjay.manual.map((m) => [m.description, m.count, m.amount, m.reason]),
  [['A KUMAR', 2, 700, 'No code on the bill'], ['RADIOGRAPH RT HIP', 1, 450, 'Combined code R171+171']]);

// Coal India Bill Details: a row per service with a CIL code, own codes as Unlisted Procedures.
const ownCoded = (description, qty, amount) => ({ ...coded(description, 'YSSH', qty, amount), ownCode: true });
// The client's Coal India example bill (IP 130708, 2026-10-19), line for line.
const cil = buildCilClaim({
  final: finalBill([
    section('ROOM RENT', [['ROOM RENT', [item('ROOM RENT', 1, 1500, 1500)], 1500]]),
    section('SDP TRANSFUSSION', [['SDP TRANSFUSSION', [coded('SDP TRANSFUSION', 'CC008', 1, 3000)], 3000]]),
    section('BLOOD TRANSFUSION', [['BLOOD TRANSFUSION', [coded('BLOOD COMPONENT TRANSFUSION', 'CC008', 1, 3500)], 3500]]),
    section('DOCTOR FEES', [['DOCTOR FEES', [item('A KUMAR', 1, 350, 350)], 350]]),
    section('LABORATORY', [['TRANSFUSION MEDICINE', [
      coded('BLOOD ISSUE', 'LB037', 1, 200), ownCoded('BLOOD IRRADIATION (1 UNIT)', 1, 1000), ownCoded('BLOOD IRRADIATION (1 UNIT)', 1, 1000), coded('LDPRBC', 'BC002', 1, 2550),
      coded('SINGLE DONOR PLATELETS IN PLATELET ADDITIVE SOLUTION', 'BC006', 1, 11000),
    ], 15750]]),
    section('PHARMACY', [['PHARMACY', [item('PHARMACY', 1, null, 2688.65)], 2688.65]]),
  ], 26788.65),
  summary: { invoiceNo: 'ICO1', patient: { ipNo: '1', company: 'COAL INDIA LTD', discharge: { date: '2026-10-01', time: '19:35' } }, categories: [], totals: { gross: 26788.65, paid: 0 }, issues: [] },
});
check('cil: one CGHS row per code — CC008 for two services is quantity 2', cil.cghs.map((r) => [r.code, r.qty, r.rate, r.amount]), [['CC008', 2, 3250, 6500], ['LB037', 1, 200, 200]]);
check('cil: the services of a code go in Remarks', cil.cghs[0].description, 'SDP TRANSFUSION; BLOOD COMPONENT TRANSFUSION');
check('cil: Unlisted rows — room rent, identical own-code lines as one row, BC002, BC006', cil.unlisted.map((r) => [r.code, r.description, r.qty, r.rate, r.amount]), [
  ['ROOM RENT', 'ROOM RENT', 1, 1500, 1500],
  ['YSSH', 'BLOOD IRRADIATION (1 UNIT)', 2, 1000, 2000],
  ['BC002', 'LDPRBC', 1, 2550, 2550],
  ['BC006', 'SINGLE DONOR PLATELETS IN PLATELET ADDITIVE SOLUTION', 1, 11000, 11000],
]);
check('cil: room rent still reminded for Room Details; doctor fees left for the person', [cil.room, cil.manual.map((m) => [m.description, m.amount]), cil.totals.manual], [{ days: 1, amount: 1500 }, [['A KUMAR', 350]], 350]);
check('cil: no Unlisted row has Remarks empty (the site does not take it) — room rent ROOM RENT, the others their name', cil.unlisted.map((r) => [r.code, r.remarks ?? null]), [
  ['ROOM RENT', 'ROOM RENT'],
  ['YSSH', 'BLOOD IRRADIATION (1 UNIT)'],
  ['BC002', 'LDPRBC'],
  ['BC006', 'SINGLE DONOR PLATELETS IN PLATELET ADDITIVE SOLUTION'],
]);
check('cil: CGHS + Unlisted + left for the person + pharmacy = the bill, nothing twice', [cil.totals.cghs, cil.totals.unlisted, cil.totals.manual, cil.pharmacy,
  Math.round((cil.totals.cghs + cil.totals.unlisted + cil.totals.manual + cil.pharmacy) * 100) / 100], [6700, 17050, 350, 2688.65, 26788.65]);
{
  // BC006 like BC002, the same BC code twice is one row; room rent over several days at its rate per day.
  const more = buildCilClaim({ final: finalBill([
    section('ROOM RENT', [['ROOM RENT', [item('GENERAL WARD', 3, 1500, 4500)], 4500]]),
    section('BLOOD TRANSFUSION', [['BLOOD TRANSFUSION', [coded('SDP', 'BC006', 1, 11000), coded('SDP', 'BC006', 1, 11000), coded('PLATELETS', 'BC003', 1, 900)], 22900]]),
  ], 27400) });
  check('cil: BC006 to Unlisted (two lines, one row), BC003 not on the list stays CGHS, room days × rate',
    [more.unlisted.map((r) => [r.code, r.description, r.qty, r.rate, r.amount]), more.cghs.map((r) => r.code), more.manual.length],
    [[['ROOM RENT', 'GENERAL WARD', 3, 1500, 4500], ['BC006', 'SDP', 2, 11000, 22000]], ['BC003'], 0]);

  // The client's example bill (2026-10-19): room rent 2 days × 4,500 and two YSSH lines to Unlisted; ICU and doctors stay manual.
  const example = buildCilClaim({ final: finalBill([
    section('ROOM RENT', [['ROOM RENT', [item('ROOM RENT', 2, 4500, 9000)], 9000]]),
    section('INTENSIVE CARE UNIT', [['INTENSIVE CARE UNIT', [item('ICCU-II-22 BED CHARGE', 1, 6000, 6000)], 6000]]),
    section('WARD CHARGES', [['WARD CHARGES', [item('ICU BED CHARGES', 1, 6000, 6000)], 6000]]),
    section('BED SIDE PROCEDURE CHARGES', [['BED SIDE PROCEDURE CHARGES', [ownCoded('MID LINE CATHETERIZATION (INCL. PROFESSIONAL CHARGES)', 1, 15000)], 15000]]),
    section('CARDIOLOGY', [['CARDIOLOGY', [ownCoded('I V U S', 1, 60000)], 60000]]),
    section('DOCTOR FEES', [['DOCTOR FEES', [item('GOPI KRISHNA RAYIDI', 4, 350, 1400)], 1400]]),
  ], 97400) });
  check('cil example: room rent and YSSH lines are Unlisted rows', example.unlisted.map((r) => [r.code, r.description, r.qty, r.rate, r.amount]), [
    ['ROOM RENT', 'ROOM RENT', 2, 4500, 9000],
    ['YSSH', 'MID LINE CATHETERIZATION (INCL. PROFESSIONAL CHARGES)', 1, 15000, 15000],
    ['YSSH', 'I V U S', 1, 60000, 60000],
  ]);
  check('cil example: ICU (however it is worded) and doctor fees left for the person', [example.manual.map((m) => [m.description, m.amount, m.reason]), example.room], [[
    ['ICCU-II-22 BED CHARGE', 6000, 'ICU — enter it on the site yourself'],
    ['ICU BED CHARGES', 6000, 'ICU — enter it on the site yourself'],
    ['GOPI KRISHNA RAYIDI', 1400, 'Doctor fees have no code — enter them on the site yourself'],
  ], { days: 2, amount: 9000 }]);
}
check('cil: bill number, bill date = discharge, pharmacy', [cil.hospitalBillNumber, cil.billDate, cil.pharmacy], ['ICO1', '01-10-2026', 2688.65]);
check('cil: no problems on a matching pair', cil.checks, []);

// BHEL Upload Bill (KareXpert, the client 2026-11-09): one row per Service Type with the bill's total for it,
// whole rupees, the client's Remarks; the sections that fit none of the types are ONE "Other Unlisted Item"
// row — their total, their names in Remarks (the client 2026-11-11).
{
  const final = finalBill([
    section('ROOM RENT', [['ROOM RENT', [item('ROOM RENT', 11, 3531.82, 38850)], 38850]]),
    section('DOCTOR FEES', [['DOCTOR FEES', [item('SUREKHA J', 1, 15625, 15625)], 15625]]),
    section('CARDIOLOGY', [['CARDIOLOGY', [item('ECG', 1, 150, 150)], 150]]),
    section('SURGERY', [['SURGERY CHARGES', [item('ORIF', 1, 63201, 63201)], 63201]]),
    section('PHARMACY', [['PHARMACY', [item('PHARMACY', 1, null, 194068.61)], 194068.61]]),
    section('RADIOLOGY', [['CT SCAN', [item('CT CHEST', 1, 20000, 20000)], 20000], ['RADIOGRAPH', [item('CHEST PA', 1, 4113, 4113)], 4113]]),
    section('LABORATORY', [
      ['HAEMATOLOGY', [item('HAEMOGRAM', 1, 30000, 30000)], 30000], ['SURGICAL PATHOLOGY', [item('BIOPSY', 1, 10000, 10000)], 10000],
      ['TRANSFUSION MEDICINE', [item('BLOOD IRRADIATION', 1, 5000, 5000)], 5000],
    ]),
    section('RBS WITH GLUCOMETER', [['RBS WITH GLUCOMETER', [item('RBS WITH GLUCOMETER', 11, 30, 330)], 330]]),
    section('BLOOD TRANSFUSION', [['BLOOD TRANSFUSION', [item('BLOOD COMPONENT TRANSFUSION', 1, 3500, 3500)], 3500]]),
    section('INTENSIVE CARE UNIT', [['INTENSIVE CARE UNIT', [item('ICU BED CHARGES', 1, 6000, 6000)], 6000]]),
    section('OXYGEN', [['OXYGEN', [item('OXYGEN', 1, 3240, 3240)], 3240]]),
  ], 394077.61);
  final.totals.netAmount = 394078;
  const summary = {
    invoiceNo: 'ICO6079718',
    patient: { ipNo: '1', company: 'BHEL RCPURAM', admission: { date: '2026-10-12', time: '18:24' }, discharge: { date: '2026-11-04', time: '16:38' } },
    categories: [], totals: { gross: 394077.61, rounded: 394078, paid: 0 }, issues: [],
  };
  const bhel = buildBhelClaim({ final, summary });
  check('bhel: Patient Details — IP, invoice, D.O.A, D.O.D twice, as the site writes dates',
    [bhel.visitId, bhel.billNo, bhel.visitDateTime, bhel.dischargeDateTime, bhel.billDateTime],
    ['1', 'ICO6079718', '12/10/2026 18:24', '04/11/2026 16:38', '04/11/2026 16:38']);
  check('bhel: one row per Service Type, in the client\'s order, whole rupees, the client\'s Remarks', bhel.rows.map((r) => [r.serviceType, r.qty, r.amount, r.remarks]), [
    ['Room Rent', 1, 38850, 'ROOM RENT'],
    ['IP Consultation', 1, 15625, 'DOCTOR CONSULTATIONS'],
    ['Cardiology BHEL', 1, 150, 'ECG'],
    ['Surgery', 1, 63201, 'SURGERY CHARGES'],
    ['Pharmacy', 1, 194069, 'IP PHARMACY + MEDICAL APPLIANCES'],
    ['Radiology BHEL', 1, 24113, 'RADIOLOGY INVESTIGATIONS'],
    ['Pathology BHEL', 1, 45330, 'LAB INVESTIGATIONS'],
    ['Other Unlisted Item', 1, 12740, 'BLOOD TRANSFUSION, INTENSIVE CARE UNIT, OXYGEN'],
  ]);
  check('bhel: a lab section\'s groups (surgical pathology, transfusion medicine) and RBS are all Pathology', bhel.rows.find((r) => r.serviceType === 'Pathology BHEL').sections,
    ['LABORATORY / HAEMATOLOGY', 'LABORATORY / SURGICAL PATHOLOGY', 'LABORATORY / TRANSFUSION MEDICINE', 'RBS WITH GLUCOMETER']);
  check('bhel: the Other Unlisted Item row holds every unlisted section', bhel.rows[7].sections, ['BLOOD TRANSFUSION', 'INTENSIVE CARE UNIT', 'OXYGEN']);
  check('bhel: nothing left for the person', bhel.manual, []);
  check('bhel: totals and no problems', [bhel.totals, bhel.checks], [{ billTotal: 394077.61, netAmount: 394078, rows: 394078, manual: 0 }, []]);

  // ICU bed charges under a ward section are not Room Rent; each unlisted group is named; a ₹0 one is left out.
  const ward = buildBhelClaim({ final: finalBill([
    section('WARD CHARGES', [['WARD CHARGES', [item('GENERAL WARD', 2, 1500, 3000)], 3000], ['ICU BED CHARGES', [item('ICU BED', 1, 6000, 6000)], 6000]]),
    section('PROCEDURES', [['BED SIDE PROCEDURE', [item('CENTRAL LINE', 1, 5000, 5000)], 5000], ['DRESSING', [item('DRESSING', 1, 0, 0)], 0]]),
  ], 14000) });
  check('bhel: ward → Room Rent; ICU and the unlisted group → one Other Unlisted Item row; ₹0 left out',
    [ward.rows.map((r) => [r.serviceType, r.amount, r.remarks]), ward.checks.map((c) => c.message)],
    [[['Room Rent', 3000, 'ROOM RENT'], ['Other Unlisted Item', 11000, 'ICU BED CHARGES, BED SIDE PROCEDURE']],
      ['No summary bill selected — Bill No and the dates are on it, so they are left for you', 'DRESSING is ₹0 on the bill — left out of Other Unlisted Item']]);
  check('bhel: no unlisted section — no Other Unlisted Item row', buildBhelClaim({ final: finalBill([section('ROOM RENT', [['ROOM RENT', [item('ROOM RENT', 1, 900, 900)], 900]])], 900) }).rows.map((r) => r.serviceType), ['Room Rent']);

  // Without the summary bill: no Bill No or dates, said; another company is said; rounding each row is said.
  const lone = buildBhelClaim({ final: { ...finalBill([
    section('ROOM RENT', [['ROOM RENT', [item('ROOM RENT', 1, 100.4, 100.4)], 100.4]]),
    section('INVESTIGATIONS', [['2D ECHO', [item('2D ECHO', 1, 200.4, 200.4)], 200.4]]),
  ], 300.8), totals: { grandTotal: 300.8, netAmount: 301 } } });
  check('bhel: no summary — Bill No and dates empty; a section named by its group (2D ECHO) still found; rounding said',
    [lone.billNo, lone.visitDateTime, lone.rows.map((r) => [r.serviceType, r.amount]), lone.checks.map((c) => c.message)],
    [null, null, [['Room Rent', 100], ['Cardiology BHEL', 200]], [
      'No summary bill selected — Bill No and the dates are on it, so they are left for you',
      'Rounding each row to whole rupees makes the rows ₹1 less than the bill\'s 301',
    ]]);
  checkTrue('bhel: another company flagged', buildBhelClaim({ final: finalBill([], 0), summary: { ...summary, patient: { ...summary.patient, company: 'COAL INDIA LTD' }, totals: { gross: 0 } } })
    .checks.some((c) => /not BHEL/.test(c.message)));
}
// TGNPDCL: the hospital's own code is in no tariff list — kept apart, one row per item.
const ownTg = buildTgnpdclClaim({ final: finalBill([
  section('BED SIDE PROCEDURE CHARGES', [['BED SIDE PROCEDURE CHARGES', [ownCoded('MID LINE CATHETERIZATION', 1, 15000), coded('ARTERIAL LINE PROCEDURE', '584', 1, 833)], 15833]]),
  section('CARDIOLOGY', [['CARDIOLOGY', [ownCoded('I V U S', 1, 60000)], 60000]]),
], 75833) });
check('tgnpdcl: own codes kept apart, one row per item', ownTg.tabs.investigations.ownItems.map((r) => [r.code, r.description, r.qty, r.rate, r.amountClaimed]),
  [['YSSH', 'MID LINE CATHETERIZATION', 1, 15000, 15000], ['YSSH', 'I V U S', 1, 60000, 60000]]);
check('tgnpdcl: own codes are not tariff rows', ownTg.tabs.investigations.items.map((r) => r.code), ['584']);
// 781 and 78I both printed on one bill: two items, so neither is the other's alternative reading.
const bothReadings = buildTgnpdclClaim({ final: finalBill([section('LABORATORY', [['BIOCHEMISTRY', [
  { ...coded('TSH', '78I', 1, 300), tariff: 'NIMS', codeAlternatives: ['781'] },
  { ...coded('OTHER TEST', '781', 1, 450), tariff: 'NIMS', codeAlternatives: ['78I'] },
  { ...coded('CHEST X-RAY', 'R171', 1, 225), tariff: 'NIMS', codeAlternatives: ['R17I'] },
], 975]])], 975) });
check('tgnpdcl: a reading that is another line\'s code is dropped', bothReadings.tabs.investigations.items.map((r) => [r.code, r.alternatives ?? null]),
  [['78I', null], ['781', null], ['R171', ['R17I']]]);
// A CGHS code among NIMS codes (MG038 on IP 126175, 2026-10-27): marked CGHS for the site's "CGHS(2025)-Tier I".
// A mark printed on the bill wins; an unmarked code that is not CGHS gets no mark.
const cghsTg = buildTgnpdclClaim({ final: finalBill([section('PROCEDURE CHARGES', [['PROCEDURE CHARGES', [
  coded('EMBOLIZATION-PERIPHERAL (COMPLEX)', 'MG038', 1, 49450),
  { ...coded('HAEMOGRAM', '423A', 1, 225), tariff: 'NIMS' },
  { ...coded('BLOOD COMPONENT TRANSFUSION', 'CC008', 1, 3500), tariff: 'NIMS' },
  coded('VBG ELECTROLYTES', 'N1003', 1, 450),
], 53625]])], 53625) });
check('tgnpdcl: unmarked CGHS code marked CGHS, printed marks kept', cghsTg.tabs.investigations.items.map((r) => [r.code, r.tariff, r.manual]),
  [['MG038', 'CGHS', false], ['423A', 'NIMS', false], ['CC008', 'NIMS', false], ['N1003', null, false]]);
// Oxygen printed without a code gets the client's 2225/COMM (2026-11-09); a code printed on the line is kept.
// 2225 is ₹135 an hour on the site, the bill counts days ("1 Day(s) X 3,240.00"): 4 days = 96 hours.
const oxygenTg = buildTgnpdclClaim({ final: finalBill([section('OXYGEN', [['OXYGEN', [
  { ...item('OXYGEN', 4, 3240, 12960), unit: 'Day' }, { ...coded('OXYGEN', '584', 1, 900), tariff: 'COMM', unit: 'Day' },
], 13860]])], 13860) });
check('tgnpdcl: oxygen without a code → 2225/COMM in hours (4 days = 96); a printed code kept', oxygenTg.tabs.investigations.items.map((r) => [r.code, r.tariff, r.qty, r.amountClaimed, r.manual]),
  [['2225', 'COMM', 96, 12960, false], ['584', 'COMM', 1, 900, false]]);
// Somajiguda, 2026-11-12: one item on 3 lines, 2 entered — the third line's code came out spoilt.
const prbc = (code, tariff) => ({ ...coded('PACKED RED BLOOD CELLS', code, 1, 530), tariff });
const threeLines = (third, extra = []) => buildTgnpdclClaim({ final: finalBill([section('BLOOD BANK', [['BLOOD BANK', [prbc('41A', 'NIMS'), prbc('41A', 'NIMS'), third, ...extra], 1590]])], 1590) })
  .tabs.investigations.items.map((r) => [r.code, r.tariff, r.qty, r.amountClaimed, r.manual, r.review]);
check('tgnpdcl: a line without its mark joins the same code\'s lines (not typed over them on the site)', threeLines(prbc('41A', null)), [['41A', 'NIMS', 3, 1590, false, true]]);
check('tgnpdcl: a line whose code is not a code joins the same item at the same rate', threeLines(prbc('4?A', null)), [['41A', 'NIMS', 3, 1590, false, true]]);
check('tgnpdcl: a line with no code joins the same item at the same rate', threeLines(prbc(null, null)), [['41A', 'NIMS', 3, 1590, false, true]]);
check('tgnpdcl: same name at another rate is not joined', threeLines({ ...coded('PACKED RED BLOOD CELLS', null, 1, 600), tariff: null }),
  [['41A', 'NIMS', 2, 1060, false, false], [null, null, 1, 600, true, true]]);
check('tgnpdcl: the same item under two codes — a line without a code is left for the person',
  threeLines(prbc(null, null), [{ ...coded('PACKED RED BLOOD CELLS', '584', 1, 530), tariff: 'COMM' }]),
  [['41A', 'NIMS', 2, 1060, false, false], [null, null, 1, 530, true, true], ['584', 'COMM', 1, 530, false, false]]);

// Where each check is said (the client, 2026-11-13: the list of red and amber lines confused the staff):
// a line's own problem goes with its item, in the tab it is entered on (the panel's "To review" card);
// a check about the whole bill stays in the list at the top (no tab).
const misreadNote = 'Quantity read as 2, but 1590 ÷ 530 = 3 and the sub total agrees — 3 used; check it on the bill';
const placed = buildTgnpdclClaim({ final: { ...finalBill([
  section('ROOM RENT', [['ROOM RENT', [item('GENERAL WARD', 3, null, 6000)], 6000]]),
  section('DOCTOR VISIT CHARGES', [['DOCTOR VISIT CHARGES', [{ ...item('DR. A KUMAR', 2, 500, 1000), issues: ['Quantity "Z" unreadable — worked out as amount ÷ rate = 2'] }], 1000]]),
  section('BLOOD BANK', [['BLOOD BANK', [
    { ...coded('HAEMOGRAM', '423A', 1, 225), tariff: 'NIMS' },
    { ...coded('PACKED RED BLOOD CELLS', '41A', 3, 1590), tariff: 'NIMS', rate: 530, issues: [misreadNote] },
    { ...coded('PACKED RED BLOOD CELLS', '41A', 1, 530), tariff: 'NIMS' },
  ], 2345]]),
  section('PHARMACY', [['PHARMACY', [item('PHARMACY', 1, null, 800)], 800]]),
], 10145), issues: [
  { level: 'error', message: 'Sections add up to 1.00 but the grand total reads 2.00', page: 1 },
  // The reader lists each line's problems too (item: true); the claim says them with the item instead.
  { level: 'warning', message: `PACKED RED BLOOD CELLS: ${misreadNote}`, page: 1, item: true },
] } });
check('tgnpdcl checks: each with its tab and item — ward, doctor, the merged row, pharmacy; the bill-wide ones without',
  placed.checks.map((c) => [c.level, c.tab ?? null, c.item ?? null]), [
    ['error', null, null],
    ['warning', 'room', { list: 'wards', index: 0 }],
    ['warning', 'room', { list: 'doctors', index: 0 }],
    ['warning', 'investigations', { list: 'items', index: 1 }],
    ['warning', 'pharmacy', { list: 'pharmacy' }],
    ['warning', null, null],
  ]);
check('tgnpdcl checks: a line\'s problem said once, with the line\'s name and page',
  placed.checks.filter((c) => c.message.includes(misreadNote)).map((c) => [c.message, c.at]),
  [[`Final bill: PACKED RED BLOOD CELLS: ${misreadNote}`, { doc: 'final', page: 1 }]]);
const ownPlaced = buildTgnpdclClaim({ final: finalBill([
  section('OTHER CHARGES', [['OTHER CHARGES', [{ ...coded('DIET CONSULTATION', 'YSSH12', 1, 300), ownCode: true, issues: ['Code "YSSH12" may be misread'] }], 300]]),
  section('IMPLANTS', [['IMPLANTS', [item('CORONARY STENT', 1, null, 50000)], 50000]]),
], 50300) });
check('tgnpdcl checks: the hospital\'s own code, no room rent, implants',
  ownPlaced.checks.map((c) => [c.tab ?? null, c.item ?? null]),
  [['investigations', { list: 'ownItems', index: 0 }], ['room', null], ['investigations', { list: 'implants' }], [null, null]]);

checkTrue('cil: other company flagged', buildCilClaim({ final: finalBill([], 0), summary: { invoiceNo: 'X', patient: { company: 'NORTHERN POWER' }, categories: [], totals: { gross: 0 }, issues: [] } })
  .checks.some((c) => /not Coal India/.test(c.message)));

const FIXTURES = path.join(__dirname, '..', 'test-fixtures');
const finalPdf = path.join(FIXTURES, 'bills', 'case-01', 'yashoda-final-bill.pdf');
const summaryPdf = path.join(FIXTURES, 'bills', 'case-01', 'yashoda-summary-bill.pdf');

(async () => {
  if (!ocrAvailable() || !fs.existsSync(finalPdf) || !fs.existsSync(summaryPdf)) {
    console.log('SKIP  real-bill checks (need Windows OCR and test-fixtures/bills/case-01/yashoda-*-bill.pdf)');
    return done('yashoda');
  }
  const aliasIndex = buildAliasIndex(seedAliases());
  const finalDoc = await extractDocument(fs.readFileSync(finalPdf), aliasIndex);
  const summaryDoc = await extractDocument(fs.readFileSync(summaryPdf), aliasIndex);
  const f = finalDoc.structured;
  const s = summaryDoc.structured;

  check('final: detected', finalDoc.docType, 'yashoda-final-bill');
  check('final: patient', f.patient, { name: 'MR. JEEVAN REDDY PODDUTURI', ipNo: '125681' });
  check('final: 11 sections', f.sections.length, 11);
  const items = f.sections.flatMap((x) => x.groups.flatMap((g) => g.items));
  check('final: 35 items', items.length, 35);
  const find = (re) => items.find((i) => re.test(i.description));
  check('final: blood grouping code', [find(/BLOOD GROUPING/).code, find(/BLOOD GROUPING/).amount], ['751A', 90]);
  check('final: glucose random code', find(/GLUCOSE RANDOM/).code, '11A');
  check('final: chest x-ray code', find(/CHEST PA/).code, 'R171');
  check('final: RBS qty × rate', [find(/^RBS/).qty, find(/^RBS/).rate, find(/^RBS/).code, find(/^RBS/).amount], [15, 45, '11E', 675]);
  check('final: alpha bed', [find(/ALPHA BED/).code, find(/ALPHA BED/).tariff, find(/ALPHA BED/).amount], ['2121', 'COMM', 1575]);
  check('final: multi-line description', find(/THROMOBOPLASTIN/).description, 'ACTIVATED PARTIAL THROMOBOPLASTIN TIME (APTT)');
  check('final: surgery', [find(/ORIF/).code, find(/ORIF/).amount], ['S5.1.17', 62000]);
  check('final: doctors', f.doctors.map((d) => [d.name, d.visits]), [
    ['BHARATH VIJAY PUROHIT', 1], ['HARISH C. R.', 2], ['RAJASEKARA CHAKRAVARTHI', 2], ['SUBBAIAH CHOWDHARY G V', 2], ['SUDARSHAN REDDY L', 2],
  ]);
  check('final: totals', [f.totals.grandTotal, f.totals.netAmount], [201742.72, 201743]);
  check('final: no errors', f.issues.filter((i) => i.level === 'error'), []);

  check('summary: detected', summaryDoc.docType, 'yashoda-summary-bill');
  check('summary: invoice', s.invoiceNo, 'ICO6073794');
  check('summary: patient', [s.patient.ipNo, s.patient.age, s.patient.gender, s.patient.consultant, s.patient.consultantSpeciality], ['125681', 77, 'Male', 'HARISH C. R.', 'ORTHOPAEDIC SURGERY']);
  check('summary: company (two lines)', s.patient.company, 'NORTHERN POWER DISTRIBUTION COMPANY OF T.G. LTD');
  check('summary: stay', [s.patient.admission, s.patient.discharge], [{ date: '2026-08-25', time: '22:49' }, { date: '2026-08-29', time: '12:22' }]);
  check('summary: 19 charge lines', s.categories.length, 19);
  check('summary: totals', [s.totals.gross, s.totals.rounded, s.totals.credit.amount, s.totals.paid, s.totals.total], [201742.72, 201743, 131743, 70000, 201743]);
  check('summary: no errors', s.issues.filter((i) => i.level === 'error'), []);

  const claim = buildTgnpdclClaim({ final: f, summary: s });
  check('claim: wards', claim.tabs.room.wards.map((w) => [w.ratePerDay, w.days]), [[3000, 1]]);
  check('claim: 5 doctors', claim.tabs.room.numberOfDoctors, 5);
  check('claim: consultant gets speciality', claim.tabs.room.doctors[1].name, 'HARISH C. R. (ORTHOPAEDIC SURGERY)');
  check('claim: 27 investigation rows', claim.tabs.investigations.items.length, 27);
  check('claim: implants total', claim.tabs.investigations.implants.amount, 109069);
  check('claim: pharmacy total', claim.tabs.pharmacy.total, 6432.72);
  check('claim: summary tab', claim.tabs.summary, { employeePaid: 70000, concession: 0, hospitalBillNumber: 'ICO6073794' });
  check('claim: bills agree (no errors)', claim.checks.filter((c) => c.level === 'error'), []);
  checkTrue('claim: room days vs stay flagged', claim.checks.some((c) => /stay was 4 day/.test(c.message)), JSON.stringify(claim.checks));
  check('claim: totals', [claim.totals.billTotal, claim.totals.filledByExtension + claim.totals.leftForManualEntry], [201742.72, 201742.72]);

  // Bill 2: 9 pages, stamp on every page, ICU, many repeated tests, combined codes.
  const final2 = path.join(FIXTURES, 'bills', 'case-02', 'yashoda-final-bill-2.pdf');
  const summary2 = path.join(FIXTURES, 'bills', 'case-02', 'yashoda-summary-bill-2.pdf');
  if (fs.existsSync(final2) && fs.existsSync(summary2)) {
    const f2 = (await extractDocument(fs.readFileSync(final2), aliasIndex)).structured;
    const s2 = (await extractDocument(fs.readFileSync(summary2), aliasIndex)).structured;
    const groups2 = f2.sections.flatMap((x) => x.groups);
    const items2 = groups2.flatMap((g) => g.items);
    check('bill 2: patient', f2.patient, { name: 'MR. RAGHUPATHI SIDDAM', ipNo: '126175' });
    check('bill 2: 17 sections', f2.sections.length, 17);
    check('bill 2: every group adds up', groups2.filter((g) => Math.abs(g.items.reduce((a, i) => a + i.amount, 0) - g.subTotal) > 0.011).map((g) => g.name), []);
    check('bill 2: totals', [f2.totals.grandTotal, f2.totals.netAmount], [661743.84, 661744]);
    check('bill 2: final no errors', f2.issues.filter((i) => i.level === 'error'), []);
    check('bill 2: stamp kept out of descriptions', items2.filter((i) => /YASHODA/.test(i.description)).length, 0);
    check('bill 2: bracket continuation', items2.find((i) => i.code === '12C').description, 'ELECTROLYTES SERUM (SODIUM, POTASSIUM, CHLORIDE)');
    check('bill 2: summary', [s2.invoiceNo, s2.patient.ipNo, s2.patient.company, s2.totals.credit.amount, s2.totals.paid, s2.totals.total],
      ['ICO6075292', '126175', 'NORTHERN POWER DISTRIBUTION COMPANY OF T.G. LTD', 630900, 30844, 661744]);
    check('bill 2: summary no errors', s2.issues.filter((i) => i.level === 'error'), []);

    const c2 = buildTgnpdclClaim({ final: f2, summary: s2 });
    const row = (code) => c2.tabs.investigations.items.find((r) => r.code === code);
    check('bill 2: ICU + ward', [c2.tabs.room.icuDays, c2.tabs.room.wards.map((w) => [w.ratePerDay, w.days])], [9, [[2000, 8]]]);
    check('bill 2: room days exclude ICU', c2.tabs.room.roomDays, 8);
    check('bill 2: 8 doctors', c2.tabs.room.doctors.map((d) => d.name).filter((n) => /NIKHIL|NAVEEN/.test(n)), ['NIKHIL H R', 'NAVEEN POLAVARAPU (GASTROENTEROLOGY)']);
    check('bill 2: repeated tests merged', [row('423A').qty, row('423A').amountClaimed, row('245').qty, row('245').amountClaimed], [18, 4050, 20, 10060]);
    // N1003+14A and 73A+14A are two codes each since 2026-11-19: a row per code, marked to check, not left for staff.
    check('bill 2: manual rows', c2.tabs.investigations.items.filter((r) => r.manual).map((r) => r.code), [null, '50PERHOUR']);
    check('bill 2: combined codes became their own rows', ['N1003', '73A', '14A'].map((code) => [code, Boolean(row(code)), row(code)?.manual, row(code)?.review]),
      [['N1003', true, false, true], ['73A', true, false, true], ['14A', true, false, true]]);
    const combined2 = items2.filter((i) => i.codeParts?.length);
    check('bill 2: each combined line is shared out in full', combined2.filter((i) => Math.abs(i.codeParts.reduce((n, p) => n + p.amount, 0) - i.amount) > 0.01).length, 0);
    check('bill 2: combined lines found', combined2.length > 0, true);
    check('bill 2: summary tab', c2.tabs.summary, { employeePaid: 30844, concession: 0, hospitalBillNumber: 'ICO6075292' });
    check('bill 2: claim has no errors', c2.checks.filter((x) => x.level === 'error'), []);
    check('bill 2: stay = room + ICU (no warning)', c2.checks.some((x) => /stay was/.test(x.message)), false);
  } else {
    console.log('SKIP  bill 2 checks (test-fixtures/bills/case-02/yashoda-*-bill-2.pdf missing)');
  }

  // Bill 3: a PM-JAY patient — unmarked package codes (CI011, RI034), header read as "Name ." by OCR.
  const final3 = path.join(FIXTURES, 'bills', 'case-03-pmjay', 'final-bill.pdf');
  if (fs.existsSync(final3)) {
    const f3 = (await extractDocument(fs.readFileSync(final3), aliasIndex)).structured;
    const items3 = f3.sections.flatMap((x) => x.groups.flatMap((g) => g.items));
    const p3 = buildPmjayClaim({ final: f3 });
    const units = (code) => p3.procedures.find((p) => p.code === code)?.units;
    check('bill 3: IP from an OCR\'d "Name ." header', f3.patient.ipNo, '119719');
    check('bill 3: header kept out of descriptions', items3.filter((i) => /\bName\s*[:.;]/i.test(i.description)).length, 0);
    check('bill 3: 55 procedure rows', p3.procedures.length, 55);
    check('bill 3: codes repaired', ['CI011', 'RI001', 'CI001', 'LB100', 'LB001', 'NI001', 'RI034'].every((c) => units(c) != null), true);
    check('bill 3: units', ['LB012', 'LB120', 'LB055', 'CC003', 'RI034', 'CI011'].map(units), [16, 26, 204, 15, 20, 2]);
  } else {
    console.log('SKIP  bill 3 checks (test-fixtures/bills/case-03-pmjay/final-bill.pdf missing)');
  }

  // Bill 4: a Coal India patient — CIL codes, the hospital's own code YSSH, paid in full by the company.
  const final4 = path.join(FIXTURES, 'bills', 'case-04-cil', 'final-bill.pdf');
  const summary4 = path.join(FIXTURES, 'bills', 'case-04-cil', 'summary-bill.pdf');
  if (fs.existsSync(final4) && fs.existsSync(summary4)) {
    const f4 = (await extractDocument(fs.readFileSync(final4), aliasIndex)).structured;
    const s4 = (await extractDocument(fs.readFileSync(summary4), aliasIndex)).structured;
    const c4 = buildCilClaim({ final: f4, summary: s4 });
    check('bill 4: totals', [f4.totals.grandTotal, f4.totals.netAmount], [26788.65, 26789]);
    check('bill 4: summary', [s4.invoiceNo, s4.totals.credit?.amount, s4.totals.paid], ['ICO6076856', 26789, 0]);
    check('bill 4: CGHS rows', c4.cghs.map((r) => [r.code, r.qty, r.amount]), [['CC008', 2, 6500], ['LB037', 1, 200]]);
    check('bill 4: Unlisted rows', c4.unlisted.map((r) => [r.code, r.amount]).sort(), [['BC002', 2550], ['BC006', 11000], ['ROOM RENT', 1500], ['YSSH', 2000]]);
    check('bill 4: left for the person', c4.manual.map((m) => m.amount), [350]);
    check('bill 4: bill date, pharmacy', [c4.billDate, c4.pharmacy], ['01-10-2026', 2688.65]);
    check('bill 4: claim has no errors', c4.checks.filter((x) => x.level === 'error'), []);
  } else {
    console.log('SKIP  bill 4 checks (test-fixtures/bills/case-04-cil/*-bill.pdf missing)');
  }

  // Bill 5: a TGNPDCL patient with the hospital's own code YSSH, paid in full by the company.
  const final5 = path.join(FIXTURES, 'bills', 'case-05-tgnpdcl-yssh', 'final-bill.pdf');
  const summary5 = path.join(FIXTURES, 'bills', 'case-05-tgnpdcl-yssh', 'summary-bill.pdf');
  if (fs.existsSync(final5) && fs.existsSync(summary5)) {
    const f5 = (await extractDocument(fs.readFileSync(final5), aliasIndex)).structured;
    const s5 = (await extractDocument(fs.readFileSync(summary5), aliasIndex)).structured;
    const c5 = buildTgnpdclClaim({ final: f5, summary: s5 });
    check('bill 5: totals', [f5.totals.grandTotal, f5.totals.netAmount], [299874.99, 299875]);
    check('bill 5: summary (no paid line → paid 0)', [s5.invoiceNo, s5.totals.paid, c5.tabs.summary.employeePaid], ['ICO6076230', 0, 0]);
    // This bill's code column starts at 0.656 of the page width — left of where the others put it.
    const row5 = (code) => c5.tabs.investigations.items.find((r) => r.code === code);
    check('bill 5: codes read', ['584', '2251', '3057', '3055', '82A', '11E', '751A'].map((c) => Boolean(row5(c))), [true, true, true, true, true, true, true]);
    check('bill 5: tariff marks and merged ECGs', [row5('584').tariff, row5('3057').tariff, row5('3055').qty, row5('3055').amountClaimed], ['COMM', 'NIMS', 4, 300]);
    check('bill 5: no quantity mistaken for a code', f5.sections.flatMap((s) => s.groups.flatMap((g) => g.items)).filter((i) => i.issues.some((m) => /could not be read — 1 assumed/.test(m))).map((i) => i.description), []);
    check('bill 5: own-code rows', c5.tabs.investigations.ownItems.map((r) => [r.code, r.qty, r.amountClaimed]), [['YSSH', 1, 15000], ['YSSH', 1, 60000]]);
    check('bill 5: no YSSH among the tariff rows', c5.tabs.investigations.items.filter((r) => r.code === 'YSSH').length, 0);
  } else {
    console.log('SKIP  bill 5 checks (test-fixtures/bills/case-05-tgnpdcl-yssh/*-bill.pdf missing)');
  }
  done('yashoda');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
