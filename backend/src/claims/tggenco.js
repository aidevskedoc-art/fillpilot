// Yashoda final bill + summary bill → TG GENCO's "Hospital CC Billing App" (SAP Fiori at
// erp.tggenco.com, #MEDHOSPBILL-manage). Pure: the route loads the documents. Asked 2026-12-17,
// "same as our project flow"; the client's answers the same day:
//
//   Investigation   one row per code: Tariff Type, Bill No. = the summary's invoice number, Qty,
//                   OCode. The site looks the code up and works out Hosp Bill Amount itself.
//                   Tariff Type goes by the hospital unit (the client, 2026-12-29): CGHS at Hitech
//                   City; EHS at Somajiguda, Secunderabad and Malakpet. The panel says which. EHS codes
//                   are read by TGNPDCL's rules (the client, 2026-12-31): oxygen printed without a code
//                   is 2225, and a line under several codes ("N1003+14A/NIMS") is a row for each.
//                   Doctor fees go here too: under CGHS as CN002 with the visits as Qty (the bill
//                   prints no code for them); under EHS the client has given no code yet, so
//                   they are left for the person.
//   Room Rent       a row per room type, from the bill's rate a day: 1,500 General Ward, 3,000
//                   Semi-Private Ward, 4,500 Private Ward; No. of Days; Bill Number = invoice number.
//   Pharmacy        Bill Number = invoice number; Hospital Amount = the summary's PHARMACY total.
//   Main page       Discharge Date and Bill Date = D.O.D (dd/mm/yyyy, as the site shows dates).
//
// The site's totals (Total Hospital Amt, Total Bill Amount) and Patient Paid are the site's own.
// Lines the site has no place for yet (ICU, implants, lines without a code of the unit's Tariff Type)
// are listed for the person. Nothing is saved or submitted: Save All, Save and Continue, Save As Draft and Submit are
// the person's.

const { normLabel } = require('../text/labels');
const { addSummaryIssues } = require('./summary-issues');
const {
  joinRepeatedLines, mergeByCode, daysBetween, isTariffCode, CODES_WHEN_MISSING, CGHS_CODE, EHS_CODE, SURGERY, ROOM, ICU, DOCTOR, PHARMACY, IMPLANT,
} = require('./tgnpdcl');

const round2 = (n) => Math.round(n * 100) / 100;
const sum = (list) => round2(list.reduce((s, n) => s + (n || 0), 0));
const same = (a, b) => a != null && b != null && Math.abs(a - b) < 0.011;

/** The site's room types, by the bill's rate a day (the client, 2026-12-17). Spelled as the site's list. */
const ROOM_TYPES = [
  { rate: 1500, roomType: 'General Ward' },
  { rate: 3000, roomType: 'Semi-Private Ward' },
  { rate: 4500, roomType: 'Private Ward' },
];

/** The Tariff Types FillPilot enters on Investigation; CGHS unless the panel asks for another. */
const TARIFF_TYPES = ['CGHS', 'EHS'];

/** Doctor visits: the bill prints no code; TG GENCO staff enter CN002 — a CGHS code (the client, 2026-12-17). */
const CONSULTATION_CODE = 'CN002';

/**
 * Codes the site prices by the hour while the bill counts days: CC002 "Compressed Air / Piped Oxygen per hour",
 * ₹100 an hour on the site, "2 Day(s) X 2,400.00" on the bill (first live run, IP 137373, 2026-12-17). Qty = hours.
 * Oxygen of the COMM list, 2225, is an hourly rate as well (₹135; see tgnpdcl.js). Key: code|list.
 */
const HOURLY = new Set(['CC002|CGHS', '2225|COMM']);

/**
 * The code is one to enter under this Tariff Type. CGHS: a CGHS code without another list's mark. EHS: any
 * other clean code — the bills' NIMS and COMM codes are EHS lists (Ax-V and Ax-VI, confirmed with the hospital
 * for TGNPDCL), and so are the dotted procedure codes and the surgery charges' codes.
 */
const fitsTariff = (code, mark, tariffType) => (tariffType === 'CGHS'
  ? CGHS_CODE.test(code) && !mark
  : isTariffCode(code) && (Boolean(mark) || !CGHS_CODE.test(code)));

/** The bill is made out to TG GENCO ("TELANGANA POWER GENERATION CORPORATION LIMITED"). */
const TGGENCO_COMPANY = /TELANGANA\s*POWER\s*GENERATION|\bT[GS]\s*-?\s*GENCO\b/i;

/** { date: "2026-11-26" } → "26/11/2026", as the site's date boxes show it. */
function siteDate(when) {
  if (!when?.date) return null;
  const [y, m, d] = when.date.split('-');
  return `${d}/${m}/${y}`;
}

const roomTypeOf = (rate) => ROOM_TYPES.find((t) => same(t.rate, rate))?.roomType ?? null;

/**
 * final: structured yashoda-final-bill (required). summary: yashoda-summary-bill (the invoice number,
 * D.O.D and the pharmacy total are on it). tariffType: the unit's, one of TARIFF_TYPES.
 * → see TggencoClaim in web/projects/shared/src/api-types.ts.
 */
function buildTggencoClaim({ final, summary, tariffType = 'CGHS' }) {
  const checks = [];
  // at: { doc: 'final' | 'summary', page } — where on the bill; the panel opens the PDF there.
  const add = (level, message, at) => checks.push({ level, message, ...(at ? { at } : {}) });
  const first = { doc: 'summary', page: 1 };

  for (const issue of final.issues || []) add(issue.level, `Final bill: ${issue.message}`, { doc: 'final', page: issue.page ?? null });
  addSummaryIssues(add, final, summary);
  if (summary && final.patient?.ipNo && summary.patient?.ipNo && final.patient.ipNo !== summary.patient.ipNo) {
    add('error', `The bills are for different patients: IP ${final.patient.ipNo} (final) vs IP ${summary.patient.ipNo} (summary)`);
  }
  if (summary && !same(final.totals.grandTotal, summary.totals?.gross)) {
    add('error', `Grand total differs: final bill ${final.totals.grandTotal} vs summary bill ${summary.totals?.gross}`, { doc: 'final', page: final.grandTotalPage ?? null });
  }
  const company = summary?.patient?.company;
  if (company && !TGGENCO_COMPANY.test(company)) {
    add('warning', `The summary bill is made out to "${company}", not TG GENCO — check these are the right bills`, first);
  }

  const invoiceNo = summary?.invoiceNo ?? null;
  const dischargeDate = siteDate(summary?.patient?.discharge);
  if (!summary) {
    add('warning', 'No summary bill selected — the invoice number (Bill No.), D.O.D (Discharge and Bill Date) and the pharmacy total are on it');
  } else {
    if (!invoiceNo) add('warning', 'Invoice number not read from the summary bill — Bill No. is left empty everywhere; type it yourself', first);
    if (!dischargeDate) add('warning', 'D.O.D not read from the summary bill — Discharge Date and Bill Date are left for you', first);
  }

  const rows = [];
  const rooms = [];
  const leftOut = [];
  const pharmacyFinal = [];
  for (const section of final.sections) {
    for (const g of section.groups) {
      const label = `${section.name} ${g.name || ''}`;
      for (const item of g.items) {
        const at = { doc: 'final', page: item.page ?? null };
        const where = g.name && g.name !== section.name ? `${section.name} / ${g.name}` : section.name;
        for (const message of item.issues || []) add('warning', `Final bill: ${item.description || g.name}: ${message}`, at);

        if (DOCTOR.test(section.name)) {
          // A visit count the bill prints ("4 Visit(s) X 350.00"); a line without one is one visit.
          const visits = item.qty || 1;
          const name = String(item.description || '').replace(/^DR\.?\s*/i, '').trim();
          const said = `Doctor visits${name ? ` — ${name}` : ''}: ${visits} visit(s)`;
          if (tariffType !== 'CGHS') {
            const known = Boolean(item.code) && fitsTariff(item.code, item.tariff, tariffType);
            rows.push({
              code: item.code ?? null,
              tariff: known ? item.tariff ?? null : null,
              description: item.description,
              qty: visits,
              amountClaimed: item.amount,
              lines: 1,
              review: !known,
              manual: !known,
              notes: [known ? said : `${said} — the ${tariffType} code for doctor visits has not been given; enter them yourself`],
            });
            continue;
          }
          rows.push({
            code: item.code && CGHS_CODE.test(item.code) ? item.code : CONSULTATION_CODE,
            tariff: 'CGHS',
            description: item.description,
            qty: visits,
            amountClaimed: item.amount,
            lines: 1,
            review: false,
            manual: false,
            notes: [`${said}${item.code ? '' : `, entered as ${CONSULTATION_CODE} (no code on the bill)`}`],
          });
          continue;
        }
        if (ICU.test(label)) {
          leftOut.push({ name: item.description || where, amount: item.amount, why: 'ICU: the site\'s Room Rent has General, Semi-Private and Private Ward only — enter it as the client says' });
          continue;
        }
        if (ROOM.test(label) && !/ALPHA/i.test(label)) {
          const days = item.qty || 1;
          if (item.rate == null && item.amount == null) {
            leftOut.push({ name: item.description || where, amount: null, why: 'Room rent: neither the rate nor the amount could be read' });
            continue;
          }
          const ratePerDay = item.rate ?? round2(item.amount / days);
          const roomType = roomTypeOf(ratePerDay);
          const notes = [];
          if (item.rate == null && days > 1) notes.push(`Rate a day not readable — worked out as ${item.amount} ÷ ${days} day(s) = ${ratePerDay}`);
          if (!roomType) notes.push(`₹${ratePerDay} a day is none of the site's room types (1,500 General, 3,000 Semi-Private, 4,500 Private Ward) — choose the room type yourself`);
          // One row per room type: two stays in the same type are one row with their days added up.
          const prev = roomType ? rooms.find((r) => r.roomType === roomType && same(r.ratePerDay, ratePerDay)) : null;
          if (prev) {
            prev.days = round2(prev.days + days);
            prev.amount = round2((prev.amount || 0) + (item.amount || 0));
            prev.notes.push(`${item.description || 'Room rent'}: ${days} more day(s) at the same rate`);
          } else {
            rooms.push({ roomType, ratePerDay, days, amount: item.amount, review: !roomType || item.rate == null, notes });
          }
          continue;
        }
        if (PHARMACY.test(label)) {
          pharmacyFinal.push(item.amount);
          continue;
        }
        if (IMPLANT.test(label)) {
          leftOut.push({ name: item.description || where, amount: item.amount, why: 'Implants: the client has not said where they go on the site' });
          continue;
        }

        // Everything else: a code of the unit's Tariff Type on the Investigation screen.
        const ehs = tariffType === 'EHS';
        // One line under several codes ("N1003+14A/NIMS"): a row for each, at its share of the line, marked to check (as on TGNPDCL).
        if (ehs && !item.ownCode && item.codeParts?.length && item.codeParts.every((p) => p.amount != null && fitsTariff(p.code, item.tariff, tariffType))) {
          const names = item.codeParts.map((p) => p.code).join(' and ');
          for (const part of item.codeParts) {
            rows.push({
              code: part.code,
              tariff: item.tariff ?? null,
              description: item.description,
              qty: item.qty || 1,
              amountClaimed: part.amount,
              lines: 1,
              review: true,
              manual: false,
              notes: [`${item.code} on the bill is one line for ${names} — entered as ${part.code}: ${part.amount} of the line's ${item.amount}`, ...(part.note ? [part.note] : [])],
            });
          }
          continue;
        }
        // No code printed, but the client gave an EHS one for this item (oxygen → 2225/COMM, as on TGNPDCL).
        const given = ehs && !item.code ? CODES_WHEN_MISSING.find((c) => c.test.test(`${label} ${item.description}`)) : null;
        const code = given ? given.code : item.code;
        const mark = given ? given.tariff : item.tariff;
        const fits = Boolean(code) && fitsTariff(code, mark, tariffType);
        // The list the code is from: its mark on the bill, else as its shape or its section tells (as on TGNPDCL).
        const ofEhs = EHS_CODE.test(code || '') || SURGERY.test(label);
        const row = {
          code,
          tariff: !fits ? null : tariffType === 'CGHS' ? 'CGHS' : mark ?? (ofEhs ? 'EHS' : null),
          description: item.description,
          qty: item.qty || 1,
          amountClaimed: item.amount,
          lines: 1,
          review: Boolean(item.issues?.length),
          manual: false,
          notes: [],
          ...(item.codeAlternatives ? { alternatives: item.codeAlternatives } : {}),
        };
        if (!code) {
          row.manual = true;
          row.notes.push('No tariff code on the bill — pick the tariff item manually');
        } else if (item.codeParts?.length || code.includes('+')) {
          row.manual = true;
          row.notes.push(`${code} on the bill is one line for ${(item.codeParts?.map((p) => p.code) ?? code.split('+')).join(' and ')} — enter them yourself`);
        } else if (item.ownCode) {
          row.manual = true;
          row.notes.push(`${code} is the hospital's own code — no ${tariffType} code to enter; enter it as the client says`);
        } else if (!fits) {
          // Under CGHS, a code the bill marks NIMS or COMM is from another tariff list, even when it looks like a CGHS code.
          row.manual = true;
          row.notes.push(item.tariff || /^[A-Z]{2}\d{3}$/.test(code)
            ? `${code}${item.tariff ? `/${item.tariff}` : ''} is not ${tariffType === 'EHS' ? 'an EHS' : 'a CGHS'} code — this unit enters ${tariffType} codes; enter it yourself`
            : `"${item.codeRaw ?? code}" is not a tariff code — enter manually`);
        }
        if (given) row.notes.push(`No code on the bill — ${given.code}, the client's code for ${given.item}`);
        if (!row.manual && HOURLY.has(`${code}|${row.tariff}`)) {
          if (/^day/i.test(item.unit || '')) {
            row.qty = round2(item.qty * 24);
            row.notes.push(`${item.qty} day(s) on the bill = ${row.qty} hour(s): the site prices ${code} by the hour`);
          } else if (!/^h(ou)?rs?/i.test(item.unit || '')) {
            row.review = true;
            row.notes.push(`The site prices ${code} by the hour, but the bill gives no days — ${row.qty} entered; check the hours`);
          }
        }
        if (row.alternatives) {
          row.review = true;
          row.notes.push(`The code may also read as ${row.alternatives.join(' or ')} — check it on the bill`);
        }
        rows.push(row);
      }
    }
  }

  // A line whose code the scan spoilt joins the same item's other lines; then one site row per code.
  joinRepeatedLines(rows);
  const merged = mergeByCode(rows);
  // The site's row has the OCode alone: a code on the bill from two lists (82A/NIMS and 82A/COMM) is two items there.
  const lists = new Map();
  for (const r of merged) if (r.code && !r.manual) lists.set(r.code, [...(lists.get(r.code) || []), r.tariff || 'no mark']);
  for (const r of merged) {
    if (r.manual || (lists.get(r.code)?.length || 0) < 2) continue;
    r.manual = true;
    r.notes.push(`${r.code} is on the bill from more than one list (${lists.get(r.code).join(', ')}) — enter these rows yourself`);
  }
  const investigations = merged.map((r) => ({
    code: r.code ?? null,
    qty: r.qty,
    description: r.description,
    billAmount: r.amountClaimed ?? null,
    lines: r.lines,
    review: Boolean(r.review || r.manual),
    manual: Boolean(r.manual),
    notes: r.notes,
  }));
  const toEnter = investigations.filter((r) => !r.manual);
  const yours = investigations.filter((r) => r.manual);
  if (yours.length) {
    add('warning', `${yours.length} line(s) have no ${tariffType} code to enter — Investigation rows left for you: ${yours.map((r) => `${r.description} (${r.code ?? 'no code'})`).join('; ')}`);
  }
  for (const r of toEnter.filter((x) => !Number.isInteger(x.qty))) {
    add('warning', `${r.code}: quantity ${r.qty} on the bill is not a whole number — check what the site takes`);
  }

  // Pharmacy: the summary's PHARMACY line (the client, 2026-12-17), else the final bill's.
  const summaryPharmacy = (summary?.categories || []).filter((c) => PHARMACY.test(c.name));
  const fromSummary = summaryPharmacy.length && summaryPharmacy.every((c) => c.amount != null) ? sum(summaryPharmacy.map((c) => c.amount)) : null;
  const fromFinal = pharmacyFinal.length ? sum(pharmacyFinal) : null;
  if (fromSummary != null && fromFinal != null && !same(fromSummary, fromFinal)) {
    add('error', `Pharmacy differs: summary bill ${fromSummary} vs final bill ${fromFinal} — check the bills before filling Pharmacy`, first);
  }
  if (summaryPharmacy.length && fromSummary == null) add('warning', 'The summary bill\'s PHARMACY amount is not readable — the final bill\'s is used', first);
  const pharmacyAmount = fromSummary ?? fromFinal;
  const pharmacy = pharmacyAmount ? { amount: pharmacyAmount, from: fromSummary != null ? 'summary' : 'final' } : null;

  // Rooms against the stay.
  const unknownRooms = rooms.filter((r) => !r.roomType);
  if (unknownRooms.length) {
    add('warning', `Room rent at ${unknownRooms.map((r) => `₹${r.ratePerDay}`).join(', ')} a day fits none of the site's room types — that row is left for you`);
  }
  if (rooms.length > 4) add('warning', `${rooms.length} room rows, and the site's Room Rent has 4 — enter the rest yourself`);
  const roomDays = round2(rooms.reduce((s, r) => s + r.days, 0));
  const stayDays = daysBetween(summary?.patient?.admission?.date, summary?.patient?.discharge?.date);
  const icuLeft = leftOut.some((l) => /^ICU/.test(l.why));
  if (stayDays != null && rooms.length && !icuLeft && roomDays !== stayDays) {
    add('warning', `Room rent is charged for ${roomDays} day(s) but the stay was ${stayDays} day(s) (admission to discharge) — check the room rows`);
  }
  for (const l of leftOut) add('warning', `${l.name}${l.amount != null ? ` ${l.amount}` : ''}: ${l.why}`);

  const roomsTotal = sum(rooms.map((r) => r.amount));
  const entered = round2(sum(toEnter.map((r) => r.billAmount)) + sum(rooms.filter((r) => r.roomType).map((r) => r.amount)) + (pharmacy?.amount || 0));
  return {
    patient: { ...(final.patient || {}), ...(summary?.patient || {}) },
    ipNo: summary?.patient?.ipNo ?? final.patient?.ipNo ?? null,
    invoiceNo,
    dischargeDate,
    billDate: dischargeDate,
    tariffType,
    investigations,
    rooms,
    pharmacy,
    leftOut,
    totals: {
      billTotal: final.totals.grandTotal,
      netAmount: final.totals.netAmount ?? summary?.totals?.rounded ?? null,
      investigations: sum(toEnter.map((r) => r.billAmount)),
      rooms: roomsTotal,
      roomDays,
      pharmacy: pharmacy?.amount ?? null,
      left: round2((final.totals.grandTotal || 0) - entered),
    },
    checks,
  };
}

module.exports = { buildTggencoClaim, siteDate, roomTypeOf, TARIFF_TYPES, ROOM_TYPES, CONSULTATION_CODE };
