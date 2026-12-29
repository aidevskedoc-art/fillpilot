// TG GENCO "Hospital CC Billing App" site profile (SAP Fiori at erp.tggenco.com, #MEDHOSPBILL-manage):
// the claim → the steps of each screen. Asked 2026-12-17; the client's answers the same day:
//
//   Investigation   (its own page) a row per code: Tariff Type, Bill No., Qty, OCode — the site looks the
//                   code up and prices it. Tariff Type goes by the hospital unit: CGHS at Hitech City, EHS at
//                   the other three (2026-12-29). Under CGHS doctor visits are CN002. Then the person presses Save All.
//   Room Rent       (dialog) Bill Number, a row per room type (No. of Days, Room Rent = days × rate), the
//                   dialog's totals checked. Then the person presses Save and Continue.
//   Pharmacy        (dialog) Bill Number and Hospital Amount. Then the person presses Save and Continue.
//   Dates           (Hospital Billing Details) Discharge Date and Bill Date = D.O.D. Then Save As Draft /
//                   Submit — the person's.
//
// FillPilot opens each screen from its button, but never closes one: Save All, Save and Continue, Cancel,
// Save As Draft and Submit are refused by the page agent whatever is asked.

import type { TggencoClaim, TggencoTariff } from '../../../web/projects/shared/src/api-types';
import type { PageAction } from '../../../web/projects/shared/src/page-contract';

/** Tariff Type on Investigation, by the hospital unit's code (the client, 2026-12-29). */
const UNIT_TARIFF: Record<string, TggencoTariff> = { HTC: 'CGHS', SMJ: 'EHS', SEC: 'EHS', MLK: 'EHS' };

/** The unit's Tariff Type; null for a sign-in without a unit (the Main Admin), who says which. */
export const tggencoTariff = (unit: string | null | undefined): TggencoTariff | null => (unit ? UNIT_TARIFF[unit] ?? null : null);

/** The app on the internet (erp.tggenco.com), or inside TG GENCO's own network (*.sap.tggenco.com). */
export function isTggencoHost(url: URL | null): boolean {
  return Boolean(url && /(^|\.)tggenco\.com$/i.test(url.hostname) && /^erp\.|\.sap\./i.test(url.hostname));
}

/** The billing app itself (not the launchpad's home or another app). */
export function isTggencoPage(url: URL | null): boolean {
  return isTggencoHost(url) && /MEDHOSPBILL/i.test(url?.hash ?? '');
}

/** Which of the app's pages the address shows: a patient's Hospital Billing Details, its Investigation page, or the list. */
export function tggencoScreen(url: URL | null): 'main' | 'investigation' | 'list' {
  const hash = decodeURIComponent(url?.hash ?? '');
  if (/\/Investigation\//i.test(hash)) return 'investigation';
  if (/\/View\d*\/\d+/i.test(hash)) return 'main';
  return 'list';
}

/** The credit card number in the address ("…/View3/49010000014370") — the same on a patient's every page. */
export function tggencoCard(url: URL | null): string | null {
  const m = /\/(?:View\d*|Investigation)\/(\d{6,})/i.exec(decodeURIComponent(url?.hash ?? ''));
  return m ? m[1] : null;
}

const TITLES = new Set(['MR', 'MRS', 'MS', 'MISS', 'DR', 'MASTER', 'BABY', 'SMT', 'SRI', 'SHRI', 'KUM', 'KUMARI']);

/** "MRS. SAKKUBAI ALLAVULA" → ["SAKKUBAI", "ALLAVULA"]: words, no titles, any case. */
const nameWords = (name: string) => name.toUpperCase().replace(/[^A-Z]+/g, ' ').trim().split(' ').filter((w) => w && !TITLES.has(w));

/** The same word, or one letter apart in a long one — "SAKUBAI" / "SAKKUBAI", as names are spelled in English. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** Every word of `from` is in `to` — a whole word, or an initial ("A") standing for one of its words. */
function wordsIn(from: string[], to: string[]): boolean {
  const left = [...to];
  for (const w of [...from].sort((x, y) => y.length - x.length)) {
    const k = w.length === 1 ? left.findIndex((t) => t.startsWith(w)) : left.findIndex((t) => t.length > 1 && sameWord(t, w));
    if (k < 0) return false;
    left.splice(k, 1);
  }
  return true;
}

/**
 * The bill's name and the site's are one person's, however each writes it (TG GENCO, 2026-12-17: the site has
 * "A Sakkubai", the bill "MRS. SAKKUBAI ALLAVULA"): no titles, any case, an initial for a word, a word left out on
 * one side, one letter's spelling difference — but at least one whole word the same.
 */
export function sameTggencoName(bill: string | null | undefined, site: string | null | undefined): boolean {
  const a = nameWords(bill ?? '');
  const b = nameWords(site ?? '');
  if (!a.length || !b.length) return true;
  const shared = a.some((w) => w.length > 1 && b.some((v) => v.length > 1 && sameWord(w, v)));
  return shared && (wordsIn(b, a) || wordsIn(a, b));
}

/** Captions and hint texts this profile relies on — located in the page outline saved when a step fails. */
export const TGGENCO_PROBES = [
  'Inpatient\\s*No', 'Patient\\s*Name', 'Credit\\s*Card\\s*No', 'Discharge\\s*Date', 'Bill\\s*Date', 'Total\\s*Bill\\s*Amount', 'Patient\\s*Paid',
  'Investigation', 'Room\\s*Rent', 'Pharmacy', 'Others', 'Add\\s*Row', 'Save\\s*All', 'Tariff\\s*Type', 'Bill\\s*No', 'Qty', 'OCode',
  'Injury\\s*Description', 'Hosp\\s*Bill\\s*Amount', 'Room\\s*Type', 'No\\.?\\s*of\\s*Days', 'Bill\\s*Number', 'Hospital\\s*Amount', 'Total\\s*Room\\s*Rent',
];

const BILL_NUMBER = '^\\s*(Enter\\s*)?Bill\\s*Number\\s*:?\\s*\\*?\\s*$';
const HOSPITAL_AMOUNT = '^\\s*(Enter\\s*)?Hospital\\s*Amount\\s*:?\\s*\\*?\\s*$';
const DISCHARGE_DATE = '^\\s*(Select\\s*)?Discharge\\s*Date\\s*:?\\s*\\*?\\s*$';
const BILL_DATE = '^\\s*(Select\\s*)?Bill\\s*Date\\s*:?\\s*\\*?\\s*$';

export type TggencoStep = 'investigation' | 'room' | 'pharmacy' | 'dates';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** The steps of one screen. An empty list: nothing on the bill for it. */
export function buildTggencoActions(claim: TggencoClaim, step: TggencoStep): PageAction[] {
  const actions: PageAction[] = [];
  switch (step) {
    case 'investigation': {
      const rows = claim.investigations.filter((r) => !r.manual && r.code);
      if (!rows.length) return [];
      actions.push({ type: 'tgOpen', screen: 'investigation', label: 'Open Investigation' });
      for (const r of rows) {
        actions.push({ type: 'tgInvestigationRow', tariffType: claim.tariffType, code: r.code!, qty: r.qty, billNo: claim.invoiceNo, billAmount: r.billAmount, label: `${claim.tariffType} ${r.code} × ${r.qty}` });
      }
      return actions;
    }
    case 'room': {
      const rooms = claim.rooms.filter((r) => r.roomType).slice(0, 4);
      if (!rooms.length) return [];
      actions.push({ type: 'tgOpen', screen: 'room', label: 'Open Room Rent' });
      if (claim.invoiceNo) actions.push({ type: 'tgField', field: BILL_NUMBER, value: claim.invoiceNo, scope: 'dialog', label: `Bill Number = ${claim.invoiceNo}` });
      // Room Rent is the row's total (days × rate): the site adds the column up as typed (first live run, 2026-12-17).
      for (const r of rooms) {
        const rent = Math.round((r.amount ?? r.days * r.ratePerDay) * 100) / 100;
        actions.push({ type: 'tgRoomRow', roomType: r.roomType!, days: r.days, rent, label: `${r.roomType}: ${r.days} day(s), Room Rent ${rupees(rent)}` });
      }
      const typed = rooms.reduce((s, r) => s + (r.amount ?? r.days * r.ratePerDay), 0);
      actions.push({ type: 'tgCheckRoomTotal', days: rooms.reduce((s, r) => s + r.days, 0), total: Math.round(typed * 100) / 100, label: 'Room Rent totals check' });
      return actions;
    }
    case 'pharmacy': {
      if (!claim.pharmacy) return [];
      actions.push({ type: 'tgOpen', screen: 'pharmacy', label: 'Open Pharmacy' });
      if (claim.invoiceNo) actions.push({ type: 'tgField', field: BILL_NUMBER, value: claim.invoiceNo, scope: 'dialog', label: `Bill Number = ${claim.invoiceNo}` });
      actions.push({ type: 'tgField', field: HOSPITAL_AMOUNT, value: String(claim.pharmacy.amount), scope: 'dialog', label: `Hospital Amount = ${rupees(claim.pharmacy.amount)}` });
      return actions;
    }
    case 'dates': {
      if (!claim.dischargeDate && !claim.billDate) return [];
      actions.push({ type: 'tgOpen', screen: 'main', label: 'Hospital Billing Details' });
      if (claim.dischargeDate) actions.push({ type: 'tgField', field: DISCHARGE_DATE, value: claim.dischargeDate, scope: 'page', label: `Discharge Date = ${claim.dischargeDate}` });
      if (claim.billDate) actions.push({ type: 'tgField', field: BILL_DATE, value: claim.billDate, scope: 'page', label: `Bill Date = ${claim.billDate}` });
      return actions;
    }
    default:
      return actions;
  }
}

/** What a step was, without anything from the bill. */
export function tggencoAuditLabel(action: PageAction): string {
  switch (action.type) {
    case 'tgField': return action.label.split(' = ')[0];
    case 'tgInvestigationRow': return 'Investigation row';
    case 'tgRoomRow': return `Room Rent: ${action.roomType}`;
    default: return action.label;
  }
}
