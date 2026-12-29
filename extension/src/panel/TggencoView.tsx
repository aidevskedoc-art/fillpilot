// TG GENCO mode (Hospital CC Billing App, SAP Fiori at erp.tggenco.com): choose the patient's Yashoda
// final and summary bills, check the bill open on the site is that patient (Hospital Billing Details
// show "Inpatient No." — the IP number — and the patient's name), then fill it one screen at a time:
// Investigation, Room Rent, Pharmacy, and the discharge and bill dates. FillPilot opens each screen
// from its button; the person keeps each one (Save All, Save and Continue) and saves the bill (Save As
// Draft, Submit) — FillPilot never presses those.
//
// Like the other bill modes, the bill is read on the server and handed back,
// and lives in this browser session (bill-session.ts) only until it is cleared.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import type { TggencoClaim, TggencoTariff } from '../../../web/projects/shared/src/api-types';
import type { ActionResult, PageAction, PageIdentity, PageOutline } from '../../../web/projects/shared/src/page-contract';
import { api, messageOf } from './api';
import { tggencoChecked, tggencoSession } from './bill-session';
import { BillChecks, ResultLine, useBillPdfs } from './CheckList';
import { BoltIcon, CheckIcon, ShieldIcon, StopIcon, UploadIcon } from './Icons';
import { ActiveTab, bridge } from './page-bridge';
import { TGGENCO_PROBES, TggencoStep, buildTggencoActions, sameTggencoName, tggencoAuditLabel, tggencoCard, tggencoScreen, tggencoTariff } from './tggenco-plan';

const KIND: Record<string, string> = {
  'yashoda-final-bill': 'final bill',
  'yashoda-summary-bill': 'summary bill',
  'yashoda-pharmacy-bill': 'pharmacy bill (not needed here)',
};

// Discharge & Bill Date first (the client, 2026-12-17): they are on Hospital Billing Details, where the bill opens.
const STEPS: { key: TggencoStep; title: string; keep: string }[] = [
  { key: 'dates', title: 'Discharge & Bill Date', keep: 'Check both dates. Save As Draft or Submit only after the other screens are done.' },
  { key: 'investigation', title: 'Investigation', keep: 'Then press Save All on the site, and go back (←) to Hospital Billing Details.' },
  { key: 'room', title: 'Room Rent', keep: 'Check the rows, then press Save and Continue in the dialog.' },
  { key: 'pharmacy', title: 'Pharmacy', keep: 'Check it, then press Save and Continue in the dialog. Then check the whole bill and press Save As Draft or Submit yourself.' },
];

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const rupees = (n: number | null | undefined) => (n == null ? '—' : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
const digits = (s: string | null | undefined) => (s ?? '').replace(/\D+/g, '');

/** The layout saved with a failed fill, without clickable texts — on the site's lists they are patients' names. */
const withoutNames = (outline: PageOutline | null): PageOutline | null =>
  outline && { ...outline, clickables: [], inner: outline.inner?.map((f) => ({ ...f, outline: { ...f.outline, clickables: [] } })) };

/** unit: the signed-in person's hospital unit, which decides the Tariff Type; without one they choose it. */
export function TggencoView({ tab, unit, onError }: { tab: ActiveTab; unit: string | null; onError: (message: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [claim, setClaim] = useState<TggencoClaim | null>(null);
  const [chosenTariff, setChosenTariff] = useState<TggencoTariff | null>(null);
  const [reading, setReading] = useState<number | null>(null);
  const [over, setOver] = useState(false);
  /** The patient Hospital Billing Details show; undefined while looking. */
  const [identity, setIdentity] = useState<PageIdentity | null | undefined>(undefined);
  /** The credit card number (in the site's address) of the bill checked to be this patient's — Investigation shows no patient. */
  const [checkedCard, setCheckedCard] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [results, setResults] = useState<Partial<Record<TggencoStep, ActionResult[]>>>({});
  const [running, setRunning] = useState<TggencoStep | null>(null);
  const [ended, setEnded] = useState<Partial<Record<TggencoStep, string>>>({});
  const [showChecks, setShowChecks] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const [copied, setCopied] = useState('');
  const [total, setTotal] = useState(0);
  const stopRequested = useRef(false);
  const pdfs = useBillPdfs();

  const screen = tggencoScreen(tab.url);
  const card = tggencoCard(tab.url);
  const unitTariff = tggencoTariff(unit);
  const tariff = unitTariff ?? chosenTariff ?? claim?.tariffType ?? null;
  const billKey = claim ? `${claim.ipNo ?? ''}|${claim.invoiceNo ?? ''}` : '';

  useEffect(() => {
    tggencoSession.load().then(setClaim).catch(() => undefined);
  }, []);
  useEffect(() => {
    tggencoChecked.load().then((c) => setCheckedCard(c && c.bill === billKey ? c.card : null)).catch(() => undefined);
  }, [billKey]);

  /** Reads the patient on Hospital Billing Details; on a match, remembers the bill's card number for its other pages. */
  async function look(): Promise<PageIdentity | null> {
    if (tggencoScreen(tab.url) !== 'main') {
      setIdentity(null);
      return null;
    }
    const who = await bridge.readIdentity(tab.tabId).catch(() => null);
    setIdentity(who);
    if (claim && who && sameIp(who) && !nameDiffers(who) && card) {
      setCheckedCard(card);
      await tggencoChecked.save({ bill: billKey, card }).catch(() => undefined);
    }
    return who;
  }

  const pageKey = `${tab.tabId} ${tab.url?.href ?? ''}`;
  useEffect(() => {
    setConfirmed(false);
    if (!claim) return;
    look();
  }, [claim, pageKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const sameIp = (who: PageIdentity) => Boolean(claim?.ipNo && who.ipNumber && digits(claim.ipNo) === digits(who.ipNumber));
  /** The site writes names its own way ("A Sakkubai" for MRS. SAKKUBAI ALLAVULA): sameTggencoName allows for that. */
  const nameDiffers = (who: PageIdentity) => !sameTggencoName(claim?.patient.name, who.patientName);
  const pageIp = identity?.ipNumber ?? null;
  const pageName = identity?.patientName ?? null;
  const ipMismatch = Boolean(identity && claim?.ipNo && pageIp && !sameIp(identity));
  const nameMismatch = Boolean(identity && nameDiffers(identity));
  const ipMatch = Boolean(identity && sameIp(identity));
  // Hospital Billing Details: the IP number decides; a name written too differently needs the person's word as well.
  // Investigation: the same bill (card number) that was checked there.
  const samePatient = screen === 'main' ? ipMatch && !nameMismatch : Boolean(card && checkedCard && card === checkedCard);
  /** Same Inpatient No., name written differently: the person may confirm it. Without the IP number, a different name stops it. */
  const nameToConfirm = screen === 'main' && ipMatch && nameMismatch;
  const canFill = Boolean(claim) && screen !== 'list' && !ipMismatch && !(nameMismatch && !ipMatch) && (samePatient || confirmed);

  // Confirmed on Hospital Billing Details: the Investigation page (same card number) counts as checked too.
  useEffect(() => {
    if (!confirmed || screen !== 'main' || !card || !billKey || ipMismatch) return;
    setCheckedCard(card);
    tggencoChecked.save({ bill: billKey, card }).catch(() => undefined);
  }, [confirmed, screen, card, billKey, ipMismatch]);

  async function read(list: FileList | null) {
    const files = Array.from(list ?? []).filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (!files.length) {
      if (list?.length) setNote('Choose the final bill and the summary bill PDFs.');
      return;
    }
    if (reading !== null || running) return;
    if (!tariff) {
      setNote('Choose the Tariff Type first — CGHS for Hitech City, EHS for the other units.');
      if (input.current) input.current.value = '';
      return;
    }
    setNote('');
    setReading(0);
    const started = Date.now();
    const timer = window.setInterval(() => setReading(Math.round((Date.now() - started) / 1000)), 1000);
    try {
      const fresh = await api.readTggencoBills(files, tariff);
      await tggencoSession.save(fresh);
      pdfs.hold(files, fresh.documents);
      setClaim(fresh);
      setResults({});
      setEnded({});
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
    await tggencoSession.clear().catch(() => undefined);
    await tggencoChecked.clear().catch(() => undefined);
    pdfs.release();
    setClaim(null);
    setResults({});
    setEnded({});
    setConfirmed(false);
    setCheckedCard(null);
    setNote('The bill has been cleared from this browser.');
  }

  /** Runs one screen's steps one at a time, so each shows as it is done and Stop takes effect between them. */
  async function fill(step: TggencoStep) {
    if (running || !claim) return;
    // The person may have opened another bill since: the same patient before anything is typed.
    if (tggencoScreen(tab.url) === 'main') {
      const who = await look();
      if (who && claim.ipNo && who.ipNumber && !sameIp(who)) {
        onError(`The site now shows Inpatient No. ${who.ipNumber}, but the loaded bill is IP ${claim.ipNo}. Nothing was filled.`);
        return;
      }
    }
    const list = buildTggencoActions(claim, step);
    if (!list.length) return;
    stopRequested.current = false;
    setTotal(list.length);
    setRunning(step);
    setEnded((e) => ({ ...e, [step]: '' }));
    const done: ActionResult[] = [];
    setResults((r) => ({ ...r, [step]: [] }));
    let why = '';
    try {
      for (let i = 0; i < list.length; i++) {
        if (stopRequested.current) {
          why = `Stopped by you after ${done.length} of ${list.length}. Press Fill again to carry on — rows already there are not added twice.`;
          break;
        }
        let result: ActionResult | undefined;
        try {
          [result] = await bridge.runActions(tab.tabId, [list[i]]);
        } catch {
          result = undefined;
        }
        if (!result) {
          why = 'The page did not answer — it may have reloaded. Open the patient\'s bill again and press Fill again.';
          break;
        }
        done.push({ ...result, index: i });
        setResults((r) => ({ ...r, [step]: [...done] }));
        if (result.stopped) {
          why = 'Stopped: the page is not as expected (see the message above).';
          break;
        }
      }
    } catch (err) {
      onError(messageOf(err));
    } finally {
      setEnded((e) => ({ ...e, [step]: why }));
      setRunning(null);
      await recordAudit(step, list, done);
    }
  }

  /** Activity log: which boxes and rows were filled and how each went, and on any failure the page's structure — never the bill's contents. */
  async function recordAudit(step: TggencoStep, list: PageAction[], done: ActionResult[]) {
    if (!tab.url || !done.length) return;
    const failed = done.some((r) => !r.ok);
    const pageOutline = failed ? withoutNames(await bridge.describePage(tab.tabId, TGGENCO_PROBES).catch(() => null)) : null;
    await api
      .recordFill({
        documentIds: [],
        origin: tab.url.origin,
        path: tab.url.pathname,
        formTitle: `TG GENCO ${STEPS.find((s) => s.key === step)?.title ?? step}`,
        detected: done.length,
        autoMatched: done.length,
        fields: done.map((r) => ({
          label: (list[r.index] ? tggencoAuditLabel(list[r.index]) : 'TG GENCO').slice(0, 120),
          fieldKey: `tggenco-${step}`,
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
      const outline = await bridge.describePage(tab.tabId, TGGENCO_PROBES);
      await navigator.clipboard.writeText(JSON.stringify(outline, null, 2));
      setCopied('Page structure copied. Paste it to the developer. It has the labels, buttons and lists of this page, not what is typed in the fields. '
        + 'Read it before sending: lists of patients are copied as the page shows them, so remove any patient names or numbers you do not want to share.');
    } catch (err) {
      onError(messageOf(err));
    }
  }

  const plans = useMemo(() => Object.fromEntries(STEPS.map((s) => [s.key, claim ? buildTggencoActions(claim, s.key) : []])) as Record<TggencoStep, PageAction[]>, [claim]);
  const errors = claim?.checks.filter((c) => c.level === 'error') ?? [];
  const warnings = claim?.checks.filter((c) => c.level === 'warning') ?? [];
  const notes = claim?.checks.filter((c) => c.level === 'info') ?? [];
  const checksOpen = showChecks ?? errors.length > 0;
  const isReading = reading !== null;
  const drop = {
    onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(true); },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => { e.preventDefault(); setOver(false); read(e.dataTransfer.files); },
  };
  const manual = claim?.investigations.filter((r) => r.manual) ?? [];

  function preview(step: TggencoStep) {
    if (!claim) return null;
    switch (step) {
      case 'investigation':
        return (
          <>
            <summary>{claim.investigations.filter((r) => !r.manual).length} row(s) · Bill No. {claim.invoiceNo ?? '—'} · Tariff Type {claim.tariffType}</summary>
            {claim.investigations.filter((r) => !r.manual).map((r) => (
              <div key={`${r.code}`} className="small">
                {r.code} × {r.qty} <span className="muted">— {r.description}{r.lines > 1 ? ` (${r.lines} lines)` : ''}, bill {rupees(r.billAmount)}</span>
                {r.review && <span className="tag tag-warn">check</span>}
              </div>
            ))}
            {manual.length > 0 && <div className="warn-line">✎ Yours (no {claim.tariffType} code): {manual.map((r) => `${r.description} ${rupees(r.billAmount)}`).join('; ')}</div>}
          </>
        );
      case 'room':
        return (
          <>
            <summary>{claim.rooms.length} room row(s) · {claim.totals.roomDays} day(s) · {rupees(claim.totals.rooms)}</summary>
            {claim.rooms.map((r, i) => (
              <div key={i} className="small">
                {r.roomType ?? <span className="bad">no room type for this rate</span>} — {r.days} day(s) × {rupees(r.ratePerDay)} = Room Rent {rupees(r.amount ?? r.days * r.ratePerDay)}
                {r.review && <span className="tag tag-warn">check</span>}
              </div>
            ))}
          </>
        );
      case 'pharmacy':
        return <summary>Hospital Amount {rupees(claim.pharmacy?.amount)}{claim.pharmacy?.from === 'final' ? ' (from the final bill)' : ''} · Bill Number {claim.invoiceNo ?? '—'}</summary>;
      case 'dates':
        return <summary>Discharge Date {claim.dischargeDate ?? '—'} · Bill Date {claim.billDate ?? '—'}</summary>;
      default:
        return null;
    }
  }

  return (
    <>
      <section className="section">
        <div className="label">Hospital CC Billing · TG GENCO</div>
        <input ref={input} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => read(e.target.files)} />

        {!claim && (unitTariff ? (
          <div className="muted small">Investigation is entered as Tariff Type <span className="strong">{unitTariff}</span> — your unit is {unit}.</div>
        ) : (
          <label className="field">
            Tariff Type on Investigation
            <select className="input input-sm" value={chosenTariff ?? ''} disabled={isReading} onChange={(e) => setChosenTariff((e.target.value || null) as TggencoTariff | null)}>
              <option value="">Choose…</option>
              <option value="CGHS">CGHS — Hitech City</option>
              <option value="EHS">EHS — Somajiguda, Secunderabad, Malakpet</option>
            </select>
          </label>
        ))}
        {!claim && (
          <button type="button" className={`dropzone${over ? ' over' : ''}`} disabled={isReading} onClick={() => input.current?.click()} {...drop}>
            <span className="drop-icon"><UploadIcon size={18} /></span>
            <span className="strong">{reading !== null ? `Reading the bills… ${clock(reading)}` : 'Drop the final and summary bill PDFs here'}</span>
            <span className="muted small">{isReading ? 'Scanned pages are read one by one — usually well under a minute.' : 'Both bills of one patient, or click to choose them'}</span>
          </button>
        )}

        {claim && (
          <div className="card bill" {...drop}>
            <div className="bill-name truncate">{claim.patient.name}</div>
            <div className="chips">
              <span className="chip">IP {claim.ipNo ?? '?'}</span>
              <span className="chip">Invoice {claim.invoiceNo ?? '?'}</span>
              <span className="chip">{rupees(claim.totals.billTotal)}</span>
              <span className="chip">{claim.tariffType}</span>
            </div>
            <div className="muted small mt-sm">
              {claim.documents.filter((d) => !d.error).map((d) => `${KIND[d.docType ?? ''] ?? 'other PDF'}${d.pageCount ? ` · ${d.pageCount} p.` : ''}`).join('  +  ')}
            </div>

            {screen === 'list' && <div className="msg msg-warn mt">Open the patient's bill on the site (Hospital Billing Details) — FillPilot checks its Inpatient No. before filling.</div>}
            {ipMismatch && (
              <div className="msg msg-error mt">
                The site shows Inpatient No. {pageIp}{pageName ? ` (${pageName})` : ''}, but this bill is IP {claim.ipNo}. Open the right bill on the site, or choose the right PDFs.
              </div>
            )}
            {!ipMismatch && nameMismatch && !ipMatch && (
              <div className="msg msg-error mt">The site shows {pageName}, but this bill is for {claim.patient.name}. Open the right bill on the site, or choose the right PDFs.</div>
            )}
            {nameToConfirm && (
              <>
                <div className="msg msg-warn mt">
                  Inpatient No. {pageIp} is the bill's IP number, but the site writes the name as "{pageName}" and the bill as "{claim.patient.name}".
                </div>
                <label className="remember">
                  <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  <span>I checked: "{pageName}" on the site is {claim.patient.name} — the same patient.</span>
                </label>
              </>
            )}
            {samePatient && (
              <div className="outcome ok">
                <CheckIcon size={14} /> {screen === 'main'
                  ? `Same patient as on the site (Inpatient No. ${pageIp}${pageName ? `, written there as ${pageName}` : ''})`
                  : 'The same patient\'s bill that was checked on Hospital Billing Details'}
              </div>
            )}
            {screen === 'investigation' && !samePatient && (
              <label className="remember">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                <span>Investigation shows no patient. Go back to Hospital Billing Details so FillPilot can check the Inpatient No. — or tick to confirm this is IP {claim.ipNo}'s bill.</span>
              </label>
            )}
            {screen === 'main' && identity && !pageIp && !nameMismatch && (
              <label className="remember">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                <span>Inpatient No. is not readable on the page — I confirm the bill open on the site is IP {claim.ipNo}{claim.patient.name ? ` (${claim.patient.name})` : ''}.</span>
              </label>
            )}

            <div className="row-inline wrap mt">
              <button className="btn btn-secondary btn-sm" disabled={isReading || Boolean(running)} onClick={() => input.current?.click()}>
                <UploadIcon size={13} /> {reading !== null ? `Reading… ${clock(reading)}` : 'Other PDFs'}
              </button>
              <button className="btn btn-secondary btn-sm" disabled={Boolean(running)} onClick={() => look()}>Check the site again</button>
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
            {STEPS.map((s, n) => {
              const plan = plans[s.key];
              const done = results[s.key];
              const failed = done?.filter((r) => !r.ok).length ?? 0;
              const toCheck = done?.filter((r) => r.ok && r.warn).length ?? 0;
              const isRunning = running === s.key;
              const wrongPage = s.key === 'investigation' ? false : screen === 'investigation';
              return (
                <div key={s.key} className={`step ${isRunning ? 'running' : done?.length ? (failed ? 'problem' : 'done') : 'idle'}`}>
                  <div className="step-head">
                    <span className="step-num">{done?.length && !failed && !isRunning ? <CheckIcon size={14} /> : n + 1}</span>
                    <div className="step-title truncate">{s.title}</div>
                    {done && !isRunning && done.length > 0 && (
                      <span className={`tag tag-${failed ? 'warn' : 'success'}`}>{failed ? `${failed} to fix` : toCheck ? `${toCheck} to check` : 'filled'}</span>
                    )}
                    {isRunning && <span className="tag tag-info">{done?.length ?? 0}/{total}</span>}
                    {!plan.length && <span className="tag">nothing to fill</span>}
                  </div>
                  {isRunning && <div className="bar"><span style={{ width: `${Math.round(((done?.length ?? 0) / Math.max(1, total)) * 100)}%` }} /></div>}
                  {plan.length > 0 && <details className="preview" open={!done}>{preview(s.key)}</details>}
                  {done && done.length > 0 && (
                    <details className="preview results" open={failed > 0 || toCheck > 0}>
                      <summary>Result: {done.length - failed} done{toCheck ? ` (${toCheck} to check)` : ''}{failed ? `, ${failed} failed` : ''}</summary>
                      {done.map((r) => <ResultLine key={r.index} result={r} tabId={tab.tabId} />)}
                    </details>
                  )}
                  {ended[s.key] && <div className="warn-line">{ended[s.key]}</div>}
                  {plan.length > 0 && <div className="warn-line">✎ {s.keep}</div>}
                  {plan.length > 0 && (
                    <div className="step-actions">
                      <button className="btn btn-primary btn-sm" disabled={!canFill || Boolean(running) || isReading || wrongPage} onClick={() => fill(s.key)}>
                        <BoltIcon size={13} /> {isRunning ? 'Filling…' : done?.length ? 'Fill again' : `Fill ${s.title}`}
                      </button>
                      {isRunning && <button className="btn btn-danger btn-sm" onClick={() => { stopRequested.current = true; }}><StopIcon size={12} /> Stop</button>}
                    </div>
                  )}
                  {plan.length > 0 && wrongPage && <div className="muted small mt-sm">Go back to Hospital Billing Details (← on the site) for this one.</div>}
                </div>
              );
            })}
          </div>
          {claim.leftOut.length > 0 && (
            <section className="section">
              <div className="warn-line">✎ Not filled — the site has no place for these yet: {claim.leftOut.map((l) => `${l.name} ${rupees(l.amount)}`).join('; ')}</div>
            </section>
          )}

          <section className="section">
            <button className="btn btn-secondary btn-block" disabled={Boolean(running) || isReading} onClick={clear}>
              <CheckIcon size={14} /> Finished — clear this bill
            </button>
            <div className="muted small center-text mt-sm">Held only in this browser session. It also goes when you sign out or close the browser.</div>
          </section>
        </>
      )}

      <footer className="footer">
        <div className="safe"><ShieldIcon size={14} /> Fills the boxes only — never presses Save All, Save and Continue, Save As Draft or Submit</div>
        <div className="row-inline wrap" style={{ justifyContent: 'center' }}>
          <button className="btn btn-text btn-sm" onClick={copyStructure}>Copy page structure</button>
        </div>
        {copied && <div className="msg msg-success">{copied}</div>}
      </footer>
    </>
  );
}
