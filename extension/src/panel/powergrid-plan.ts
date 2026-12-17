// POWERGRID PRANIT portal (etender.powergrid.in → Vendor Bill Tracking) site profile: the claim →
// the "Bill details" actions. The form is SAP's Web Dynpro app ZVEN_TRACK on srm.powergrid.in,
// inside the portal's frames (page structure, 2026-11-30): its boxes have generated ids and sit
// beside captions ("Admission Date :"), so they are found by caption; Document type is SAP's own
// dropdown; each change goes to SAP's server and redraws the page, so every step waits for that.
//
// Filled: Admission Date, Discharge Date, Invoice Number, Invoice Date, and one bill line per
// Document type (Total Amount, Discount 0, Paid by Employee 0). Left alone: E-Mail, Tax Amount,
// Review and everything after it — FillPilot never presses Review, Save or Submit.

import type { PowergridClaim } from '../../../web/projects/shared/src/api-types';
import type { PageAction } from '../../../web/projects/shared/src/page-contract';

/** The portal's host and the host of its SAP form (the frame the steps run in). */
export const POWERGRID_PORTAL = 'etender.powergrid.in';
export const POWERGRID_FORM = 'srm.powergrid.in';

/** Vendor Bill Tracking, in the portal or opened on SAP's own address. */
export function isPowergridPage(url: URL | null): boolean {
  return Boolean(url && /(^|\.)(etender|srm)\.powergrid\.in$/i.test(url.hostname));
}

const ADMISSION = '^\\s*Admission\\s*Date\\s*:?\\s*$';
const DISCHARGE = '^\\s*Discharge\\s*Date\\s*:?\\s*$';
const INVOICE_NO = '^\\s*Invoice\\s*Number\\s*:?\\s*$';
const INVOICE_DATE = '^\\s*Invoice\\s*Date\\s*:?\\s*$';

/** Captions this profile relies on — located in the page outline saved when a step fails. */
export const POWERGRID_PROBES = [
  'Admission\\s*Date', 'Discharge\\s*Date', 'Invoice\\s*Number', 'Invoice\\s*Amount', 'Invoice\\s*Date', 'E-Mail', 'Patient\\s*Name',
  'Patient\\s*Age', 'Request\\s*ID', 'Document\\s*type', 'Total\\s*Amount', 'Discount\\s*in\\s*Amount', 'Paid\\s*by\\s*Employee', 'Tax\\s*Amount',
  'Add\\s*line', 'Review', 'Bill\\s*details',
];

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** "MRS. CH V SOUDHAMINI" and "Ch V Soudhamini" are the same patient: no title, no spaces, any case. */
export const patientKey = (name: string | null | undefined) =>
  (name ?? '').toUpperCase().replace(/^(MR|MRS|MS|MISS|DR|MASTER|BABY|SMT|SRI|SHRI|B\/O)\.?\s+/, '').replace(/[^A-Z]+/g, '');

export function buildPowergridActions(claim: PowergridClaim): PageAction[] {
  const actions: PageAction[] = [];
  if (claim.admissionDate) actions.push({ type: 'setSapField', field: ADMISSION, value: claim.admissionDate, label: `Admission Date = ${claim.admissionDate}` });
  if (claim.dischargeDate) actions.push({ type: 'setSapField', field: DISCHARGE, value: claim.dischargeDate, label: `Discharge Date = ${claim.dischargeDate}` });
  if (claim.invoiceNo) actions.push({ type: 'setSapField', field: INVOICE_NO, value: claim.invoiceNo, label: `Invoice Number = ${claim.invoiceNo}` });
  if (claim.invoiceDate) actions.push({ type: 'setSapField', field: INVOICE_DATE, value: claim.invoiceDate, label: `Invoice Date = ${claim.invoiceDate}` });
  for (const r of claim.rows) {
    actions.push({ type: 'addSapRow', documentType: r.documentType, amount: r.amount, label: `${r.documentType} = ${rupees(r.amount)}` });
  }
  if (claim.rows.length) actions.push({ type: 'checkSapTotal', rowsTotal: claim.totals.rows, label: 'Invoice Amount check' });
  return actions;
}

/** What a step was, without anything from the bill. */
export function powergridAuditLabel(action: PageAction): string {
  if (action.type === 'setSapField') return action.label.split(' = ')[0];
  if (action.type === 'addSapRow') return `Bill line: ${action.documentType}`;
  return action.label;
}
