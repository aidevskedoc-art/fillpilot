// POWERGRID mode (PRANIT portal, etender.powergrid.in → Vendor Bill Tracking): choose the patient's
// Yashoda summary bill, check the request open in "Bill details" is that patient (the site shows
// no IP number: the name, and the age, are compared), then fill it — the dates, the invoice, and
// one bill line per Document type. The form is SAP's, on srm.powergrid.in inside the portal's
// frames: every step runs in that frame. FillPilot never presses Review, Save or Submit.
//
// Like the other bill modes, the bill is read on the server and handed back,
// and lives in this browser session (bill-session.ts) only until it is cleared.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import type { PowergridClaim } from '../../../web/projects/shared/src/api-types';
import type { ActionResult, PageAction, PageIdentity, PageOutline } from '../../../web/projects/shared/src/page-contract';
import { api, messageOf } from './api';
import { powergridSession } from './bill-session';
import { BillChecks, ResultLine, useBillPdfs } from './CheckList';
import { BoltIcon, CheckIcon, ShieldIcon, StopIcon, UploadIcon } from './Icons';
import { ActiveTab, bridge } from './page-bridge';
import { POWERGRID_FORM, POWERGRID_PROBES, buildPowergridActions, patientKey, powergridAuditLabel } from './powergrid-plan';

const KIND: Record<string, string> = {
  'yashoda-summary-bill': 'summary bill',
  'yashoda-final-bill': 'final bill (only checked)',
  'yashoda-pharmacy-bill': 'pharmacy bill (not needed here)',
};

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const rupees = (n: number | null | undefined) => (n == null ? '—' : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

/** The layout saved with a failed fill, without the request list's cells — they carry the patients' names. */
const withoutNames = (outline: PageOutline | null): PageOutline | null =>
  outline && { ...outline, inner: outline.inner?.map((f) => ({ ...f, outline: { ...f.outline, clickables: [] } })) };

export function PowergridView({ tab, onError }: { tab: ActiveTab; onError: (message: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [claim, setClaim] = useState<PowergridClaim | null>(null);
  const [reading, setReading] = useState<number | null>(null);
  const [over, setOver] = useState(false);
  /** The SAP form's frame in this tab, and the patient it shows; undefined while looking. */
  const [frameId, setFrameId] = useState<number | null | undefined>(undefined);
  const [identity, setIdentity] = useState<PageIdentity | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [results, setResults] = useState<ActionResult[] | null>(null);
  const [running, setRunning] = useState(false);
  const [ended, setEnded] = useState('');
  const [showChecks, setShowChecks] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const [copied, setCopied] = useState('');
  /** How many steps this fill runs — fixed at the start, for the progress bar. */
  const [total, setTotal] = useState(0);
  const stopRequested = useRef(false);
  /** The PDFs just read — a check opens the bill at its page. */
  const pdfs = useBillPdfs();

  useEffect(() => {
    powergridSession.load().then(setClaim).catch(() => undefined);
  }, []);

  /** Finds the SAP form's frame and reads the patient in its Bill details. */
  async function look(): Promise<{ frame: number | null; who: PageIdentity | null }> {
    const frame = await bridge.frameOf(tab.tabId, POWERGRID_FORM).catch(() => null);
    const who = frame == null ? null : await bridge.readIdentity(tab.tabId, frame).catch(() => null);
    setFrameId(frame);
    setIdentity(who);
    return { frame, who };
  }

  // The patient shown in Bill details — asked again whenever the page changes (the person picks another request).
  const pageKey = `${tab.tabId} ${tab.url?.href ?? ''}`;
  useEffect(() => {
    setConfirmed(false);
    if (!claim) return;
    look();
  }, [claim, pageKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const actions = useMemo(() => (claim ? buildPowergridActions(claim) : []), [claim]);
  const billName = claim?.patient.name ?? null;
  const pageName = identity?.patientName ?? null;
  const nameMismatch = Boolean(billName && pageName && patientKey(billName) !== patientKey(pageName));
  const nameMatch = Boolean(billName && pageName && !nameMismatch);
  const billAge = claim?.patient.age != null ? String(claim.patient.age) : null;
  const pageAge = identity?.patientAge ?? null;
  const ageMismatch = Boolean(billAge && pageAge && billAge !== pageAge);
  const canFill = Boolean(claim) && frameId != null && !nameMismatch && (nameMatch || confirmed);

  async function read(list: FileList | null) {
    const files = Array.from(list ?? []).filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (!files.length) {
      if (list?.length) setNote('Choose the summary bill PDF.');
      return;
    }
    if (reading !== null || running) return;
    setNote('');
    setReading(0);
    const started = Date.now();
    const timer = window.setInterval(() => setReading(Math.round((Date.now() - started) / 1000)), 1000);
    try {
      const fresh = await api.readPowergridBills(files);
      await powergridSession.save(fresh);
      pdfs.hold(files, fresh.documents);
      setClaim(fresh);
      setResults(null);
      setEnded('');
      setConfirmed(false);
      setNote(fresh.documents.filter((d) => d.error).map((d) => `${d.fileName}: ${d.error}`).join(' '));
    } catch (err) {
      onError(messageOf(err));
    } finally {
      window.clearInterval(timer);
      setReading(null);
      if (input.current) input.current.value = '';
    }
  }

  async function clear() {
    await powergridSession.clear().catch(() => undefined);
    pdfs.release();
    setClaim(null);
    setResults(null);
    setEnded('');
    setConfirmed(false);
    setNote('The bill has been cleared from this browser.');
  }

  /** Runs the steps one at a time in the SAP form's frame, so each shows as it is done and Stop takes effect between them. */
  async function fill() {
    if (running || !claim) return;
    // The person may have opened another request since: the same patient before anything is typed.
    const { frame, who } = await look();
    if (frame == null) {
      onError('The Bill details are not reachable — open the patient\'s request on the site, and if this stays, press Enable for POWERGRID again.');
      return;
    }
    if (billName && who?.patientName && patientKey(billName) !== patientKey(who.patientName)) {
      onError(`The site now shows ${who.patientName}, but the loaded bill is for ${billName}. Nothing was filled.`);
      return;
    }
    const list = buildPowergridActions(claim);
    stopRequested.current = false;
    setTotal(list.length);
    setRunning(true);
    setEnded('');
    const done: ActionResult[] = [];
    setResults([]);
    let why = '';
    try {
      for (let i = 0; i < list.length; i++) {
        if (stopRequested.current) {
          why = `Stopped by you after ${done.length} of ${list.length}. Press Fill again to carry on — lines already there are not added twice.`;
          break;
        }
        let result: ActionResult | undefined;
        try {
          [result] = await bridge.runActions(tab.tabId, [list[i]], frame);
        } catch {
          result = undefined;
        }
        if (!result) {
          why = 'The page did not answer — it may have reloaded. Open the patient\'s request again and press Fill again.';
          break;
        }
        done.push({ ...result, index: i });
        setResults([...done]);
        if (result.stopped) {
          why = 'Stopped: the page is not as expected (see the message above). Its layout has been saved for the developer.';
          break;
        }
      }
    } catch (err) {
      onError(messageOf(err));
    } finally {
      setEnded(why);
      setRunning(false);
      await recordAudit(list, done);
    }
  }

  /** Activity log: which boxes and lines were filled and how each went, and on any failure the page's structure — never the bill's contents. */
  async function recordAudit(list: PageAction[], done: ActionResult[]) {
    if (!tab.url || !done.length) return;
    const failed = done.some((r) => !r.ok);
    const pageOutline = failed ? withoutNames(await bridge.describePage(tab.tabId, POWERGRID_PROBES).catch(() => null)) : null;
    await api
      .recordFill({
        documentIds: [],
        origin: tab.url.origin,
        path: tab.url.pathname,
        formTitle: 'POWERGRID Bill details',
        detected: done.length,
        autoMatched: done.length,
        fields: done.map((r) => ({
          label: (list[r.index] ? powergridAuditLabel(list[r.index]) : 'Bill details').slice(0, 120),
          fieldKey: 'powergrid-bill',
          confidence: null,
          source: 'profile',
          outcome: r.ok ? 'filled' : 'failed',
          message: r.ok && !r.warn ? null : r.message.slice(0, 1500),
        })),
        pageOutline,
      })
      .catch(() => undefined);
  }

  async function copyStructure() {
    try {
      const outline = await bridge.describePage(tab.tabId, POWERGRID_PROBES);
      await navigator.clipboard.writeText(JSON.stringify(outline, null, 2));
      setCopied('Page structure copied. Paste it to the developer. It has the labels, buttons and lists of this page, not what is typed in the fields. '
        + 'Read it before sending: the Medical IPD requests list is copied as the page shows it, so remove any patient names or numbers you do not want to share.');
    } catch (err) {
      onError(messageOf(err));
    }
  }

  const errors = claim?.checks.filter((c) => c.level === 'error') ?? [];
  const warnings = claim?.checks.filter((c) => c.level === 'warning') ?? [];
  const notes = claim?.checks.filter((c) => c.level === 'info') ?? [];
  const checksOpen = showChecks ?? errors.length > 0;
  const isReading = reading !== null;
  const failed = results?.filter((r) => !r.ok).length ?? 0;
  const toCheck = results?.filter((r) => r.ok && r.warn).length ?? 0;
  const drop = {
    onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(true); },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => { e.preventDefault(); setOver(false); read(e.dataTransfer.files); },
  };

  return (
    <>
      <section className="section">
        <div className="label">Bill details · POWERGRID</div>
        <input ref={input} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => read(e.target.files)} />

        {!claim && (
          <button type="button" className={`dropzone${over ? ' over' : ''}`} disabled={isReading} onClick={() => input.current?.click()} {...drop}>
            <span className="drop-icon"><UploadIcon size={18} /></span>
            <span className="strong">{reading !== null ? `Reading the bill… ${clock(reading)}` : 'Drop the summary bill PDF here'}</span>
            <span className="muted small">{isReading ? 'Scanned pages are read one by one — usually well under a minute.' : 'The summary bill (with the ICO number), or click to choose it'}</span>
          </button>
        )}

        {claim && (
          <div className="card bill" {...drop}>
            <div className="bill-name truncate">{claim.patient.name}</div>
            <div className="chips">
              <span className="chip">IP {claim.ipNo ?? '?'}</span>
              <span className="chip">Invoice {claim.invoiceNo ?? '?'}</span>
              <span className="chip">{rupees(claim.totals.billTotal)}</span>
            </div>
            <div className="muted small mt-sm">
              {claim.documents.filter((d) => !d.error).map((d) => `${KIND[d.docType ?? ''] ?? 'other PDF'}${d.pageCount ? ` · ${d.pageCount} p.` : ''}`).join('  +  ')}
            </div>

            {frameId === null && (
              <div className="msg msg-warn mt">
                The Bill details are not reachable. Click the patient's row in Medical IPD requests so Bill details open. If they are open,
                press Enable for POWERGRID again (it also covers SAP's srm.powergrid.in, where the form comes from).
              </div>
            )}
            {nameMismatch && (
              <div className="msg msg-error mt">
                Bill details show {pageName}, but this bill is for {billName}. Click the right request on the site, or choose the right PDF.
              </div>
            )}
            {nameMatch && <div className="outcome ok"><CheckIcon size={14} /> Same patient as in Bill details ({pageName}{pageAge ? `, ${pageAge}` : ''})</div>}
            {nameMatch && ageMismatch && <div className="warn-line">The site shows age {pageAge}, the bill {billAge} — check it is the right request.</div>}
            {frameId != null && !pageName && (
              <label className="remember">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                <span>The patient's name is not readable in Bill details — I confirm the request open on the site is {billName ?? 'this patient'}.</span>
              </label>
            )}

            <div className="row-inline wrap mt">
              <button className="btn btn-secondary btn-sm" disabled={isReading || running} onClick={() => input.current?.click()}>
                <UploadIcon size={13} /> {reading !== null ? `Reading… ${clock(reading)}` : 'Other PDF'}
              </button>
              <button className="btn btn-secondary btn-sm" disabled={running} onClick={() => look()}>Check the site again</button>
              {(errors.length > 0 || warnings.length > 0 || notes.length > 0) && (
                <button className="btn btn-secondary btn-sm" onClick={() => setShowChecks(!checksOpen)}>
                  {checksOpen ? '▾' : '▸'} Checks
                  {errors.length > 0 && <span className="tag tag-danger">{errors.length}</span>}
                  {warnings.length > 0 && <span className="tag tag-warn">{warnings.length}</span>}
                </button>
              )}
            </div>
            {checksOpen && <BillChecks checks={claim.checks} pdfs={pdfs} />}
          </div>
        )}

        {isReading && <div className="bar sweep mt"><span /></div>}
        {!claim && !isReading && <div className="safe mt"><ShieldIcon size={14} /> Read and handed back — the bill is not stored anywhere</div>}
        {note && <div className="warn-line">{note}</div>}
      </section>

      {claim && (
        <>
          <div className="steps">
            <div className={`step ${running ? 'running' : results?.length ? (failed ? 'problem' : 'done') : 'idle'}`}>
              <div className="step-head">
                <span className="step-num">{results?.length && !failed && !running ? <CheckIcon size={14} /> : 1}</span>
                <div className="step-title truncate">Bill details</div>
                {results && !running && results.length > 0 && (
                  <span className={`tag tag-${failed ? 'warn' : 'success'}`}>{failed ? `${failed} to fix` : toCheck ? `${toCheck} to check` : 'filled'}</span>
                )}
                {running && <span className="tag tag-info">{results?.length ?? 0}/{total}</span>}
              </div>

              {running && <div className="bar"><span style={{ width: `${Math.round(((results?.length ?? 0) / Math.max(1, total)) * 100)}%` }} /></div>}

              <details className="preview" open={!results}>
                <summary>{claim.rows.length} bill line(s) · {rupees(claim.totals.rows)}</summary>
                <div className="small">Admission {claim.admissionDate ?? '—'} · Discharge {claim.dischargeDate ?? '—'}</div>
                <div className="small">Invoice {claim.invoiceNo ?? '—'} · Invoice Date {claim.invoiceDate ?? '—'}</div>
                {claim.rows.map((r) => (
                  <div key={r.documentType} className="small">
                    {r.documentType} — {rupees(r.amount)}{!r.confirmed && <span className="tag tag-warn">to confirm</span>}
                    <span className="muted"> ({r.lines.join(', ')})</span>
                  </div>
                ))}
              </details>
              <div className="warn-line">✎ Each line: Discount 0 and Paid by Employee 0. SAP checks every change with its server, so the fill takes a little while.</div>
              <div className="warn-line">✎ E-Mail, Tax Amount (GST) and Review are yours. FillPilot never presses Review, Save or Submit.</div>

              {results && results.length > 0 && (
                <details className="preview results" open={failed > 0 || toCheck > 0}>
                  <summary>Result: {results.length - failed} done{toCheck ? ` (${toCheck} to check)` : ''}{failed ? `, ${failed} failed` : ''}</summary>
                  {results.map((r) => <ResultLine key={r.index} result={r} tabId={tab.tabId} />)}
                </details>
              )}
              {ended && <div className="warn-line">{ended}</div>}

              <div className="step-actions">
                <button className="btn btn-primary btn-sm" disabled={!canFill || running || isReading || !actions.length} onClick={fill}>
                  <BoltIcon size={13} /> {running ? 'Filling…' : results?.length ? 'Fill again' : 'Fill Bill details'}
                </button>
                {running && <button className="btn btn-danger btn-sm" onClick={() => { stopRequested.current = true; }}><StopIcon size={12} /> Stop</button>}
              </div>
              {!canFill && !nameMismatch && frameId != null && <div className="muted small mt-sm">Tick the patient check above to fill.</div>}
            </div>
          </div>

          <section className="section">
            <button className="btn btn-secondary btn-block" disabled={running || isReading} onClick={clear}>
              <CheckIcon size={14} /> Finished — clear this bill
            </button>
            <div className="muted small center-text mt-sm">Held only in this browser session. It also goes when you sign out or close the browser.</div>
          </section>
        </>
      )}

      <footer className="footer">
        <div className="safe"><ShieldIcon size={14} /> Fills Bill details only — never presses Review, Save or Submit</div>
        <div className="row-inline wrap" style={{ justifyContent: 'center' }}>
          <button className="btn btn-text btn-sm" onClick={copyStructure}>Copy page structure</button>
        </div>
        {copied && <div className="msg msg-success">{copied}</div>}
      </footer>
    </>
  );
}
