// Yashoda final bill + summary bill → TG GENCO's "Hospital CC Billing App" (SAP Fiori at
// erp.tggenco.com, #MEDHOSPBILL-manage). Pure: the route loads the documents. Asked 2026-12-17,
// "same as our project flow"; the client's answers the same day:
//
//   Investigation   one row per CGHS code: Tariff Type CGHS (always), Bill No. = the summary's
//                   invoice number, Qty, OCode. The site looks the code up and works out Hosp Bill
//                   Amount itself. Doctor fees go here too, as CN002 with the visits as Qty (the
//                   bill prints no code for them).
//   Room Rent       a row per room type, from the bill's rate a day: 1,500 General Ward, 3,000
//                   Semi-Private Ward, 4,500 Private Ward; No. of Days; Bill Number = invoice number.
//   Pharmacy        Bill Number = invoice number; Hospital Amount = the summary's PHARMACY total.
//   Main page       Discharge Date and Bill Date = D.O.D (dd/mm/yyyy, as the site shows dates).
//
// The site's totals (Total Hospital Amt, Total Bill Amount) and Patient Paid are the site's own.
// Lines the site has no place for yet (ICU, implants, lines without a CGHS code) are listed for the
// person. Nothing is saved or submitted: Save All, Save and Continue, Save As Draft and Submit are
// the person's.

const { normLabel } = require('../text/labels');
const { addSummaryIssues } = require('./summary-issues');
const { joinRepeatedLines, mergeByCode, daysBetween, CGHS_CODE, ROOM, ICU, DOCTOR, PHARMACY, IMPLANT } = require('./tgnpdcl');

const round2 = (n) => Math.round(n * 100) / 100;
const sum = (list) => round2(list.reduce((s, n) => s + (n || 0), 0));
const same = (a, b) => a != null && b != null && Math.abs(a - b) < 0.011;

/** The site's room types, by the bill's rate a day (the client, 2026-12-17). Spelled as the site's list. */
const ROOM_TYPES = [
  { rate: 1500, roomType: 'General Ward' },
  { rate: 3000, roomType: 'Semi-Private Ward' },
  { rate: 4500, roomType: 'Private Ward' },
];

/** Doctor visits: the bill prints no code; TG GENCO staff enter CN002 (the client, 2026-12-17). */
const CONSULTATION_CODE = 'CN002';

/**
 * Codes the site prices by the hour while the bill counts days: CC002 "Compressed Air / Piped Oxygen per hour",
 * ₹100 an hour on the site, "2 Day(s) X 2,400.00" on the bill (first live run, IP 137373, 2026-12-17). Qty = hours.
 */
const HOURLY = new Set(['CC002']);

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
 * D.O.D and the pharmacy total are on it). → see TggencoClaim in web/projects/shared/src/api-types.ts.
 */
function buildTggencoClaim({ final, summary }) {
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
          rows.push({
            code: item.code && CGHS_CODE.test(item.code) ? item.code : CONSULTATION_CODE,
            tariff: 'CGHS',
            description: item.description,
            qty: visits,
            amountClaimed: item.amount,
            lines: 1,
            review: false,
            manual: false,
            notes: [`Doctor visits${name ? ` — ${name}` : ''}: ${visits} visit(s)${item.code ? '' : `, entered as ${CONSULTATION_CODE} (no code on the bill)`}`],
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

        // Everything else: a CGHS code on the Investigation screen.
        const code = item.code;
        const row = {
          code,
          tariff: code && CGHS_CODE.test(code) && !item.tariff ? 'CGHS' : null,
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
          row.notes.push(`${code} is the hospital's own code — no CGHS code to enter; enter it as the client says`);
        } else if (!CGHS_CODE.test(code) || item.tariff) {
          // A code the bill marks NIMS or COMM is from another tariff list, even when it looks like a CGHS code.
          row.manual = true;
          row.notes.push(item.tariff || /^[A-Z]{2}\d{3}$/.test(code)
            ? `${code}${item.tariff ? `/${item.tariff}` : ''} is not a CGHS code — TG GENCO takes CGHS codes; enter it yourself`
            : `"${item.codeRaw ?? code}" is not a tariff code — enter manually`);
        }
        if (!row.manual && HOURLY.has(code)) {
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
  const investigations = mergeByCode(rows).map((r) => ({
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
    add('warning', `${yours.length} line(s) have no CGHS code to enter — Investigation rows left for you: ${yours.map((r) => `${r.description} (${r.code ?? 'no code'})`).join('; ')}`);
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

module.exports = { buildTggencoClaim, siteDate, roomTypeOf, ROOM_TYPES, CONSULTATION_CODE };
