// Multi-step form actions for site profiles (e.g. TGNPDCL bill entry):
// switch tabs, fill fields by their label, add table rows, pick tariff items,
// press Next. Everything is found by visible text (labels, headings, button
// captions), not by ids/classes the site may change.
//
// Safety: a click on anything captioned save / submit / remove / delete /
// request / print / cancel / logout / draft / accept is refused here, whatever
// the caller asks.

import type { ActionResult, PageAction, PageIdentity, PageOutline, PageSpot } from '../../../web/projects/shared/src/page-contract';
import { fillControl, flash, OUTLINE, setNativeValue } from './fill';

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** "Draft" and "Accept" save the BHEL KareXpert bill. */
const FORBIDDEN_CLICK = /\b(save|submit|remove|delete|request|print|cancel|log\s*out|sign\s*out|upload|download|draft|accept)\b/i;
const CONTROL_SELECTOR = 'input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]):not([type=file]), select, textarea';
const CLICKABLE_SELECTOR = 'button, a, [role="tab"], [role="button"], input[type="button"], .nav-link, li';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();

/**
 * Pace of a fill, in ms: a pause after every step, and between the parts of
 * one step (pick a search result, then quantity, then amount). Slower than the
 * page needs, so the site's own scripts and server keep up as they do for a
 * person — at full speed a site can drop a value or add a row half-done.
 */
const PACE = { step: 600, part: 200 };
const rx = (source: string) => new RegExp(source, 'i');
/** A caption pattern as words, for messages: "No\\.?\\s*of\\s*Days" → "No. of Days". */
const readable = (source: string) =>
  norm(source.replace(/\\s\*/g, ' ').replace(/\\\.\??/g, '.').replace(/\(([^|)]*)\|[^)]*\)/g, '$1').replace(/\\[a-zA-Z]|[\\^$?*+()[\]{}]/g, ''));

function isVisible(el: Element): boolean {
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

async function waitFor<T>(probe: () => T | null | undefined | false, timeout = 5000): Promise<T | null> {
  const start = Date.now();
  for (;;) {
    const v = probe();
    if (v) return v;
    if (Date.now() - start > timeout) return null;
    await sleep(100);
  }
}

function textOf(el: Element): string {
  return norm(el instanceof HTMLInputElement ? el.value : el.textContent);
}

/** The element's own text, without the text of nested controls/blocks. */
function ownText(el: Element): string {
  let t = '';
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === Node.TEXT_NODE) t += n.textContent;
    else if (n instanceof HTMLElement && /^(SPAN|STRONG|B|I|EM|SMALL|SUP|ABBR)$/.test(n.tagName)) t += n.textContent;
  }
  return norm(t);
}

/**
 * What a click on `el` would activate: its own caption and that of the button
 * or link around it — a click on the "Next" inside "Save & Next" presses the
 * whole button.
 */
function clickCaptions(el: Element): string[] {
  const owner = el.closest('button, a, [role="button"], [role="tab"], input[type="button"], input[type="submit"]');
  return owner && owner !== el ? [textOf(el), textOf(owner)] : [textOf(el)];
}

const isForbidden = (el: Element) => clickCaptions(el).some((c) => FORBIDDEN_CLICK.test(c));

function safeClick(el: HTMLElement): void {
  const caption = clickCaptions(el).find((c) => FORBIDDEN_CLICK.test(c));
  if (caption) throw new Error(`Refused to click "${caption}" — the extension never saves, submits or removes.`);
  // Only as far as needed to bring it on screen — the page should not jump about while filling.
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  el.click();
}

const isInteractive = (el: Element) => el.matches('button, a, [role="tab"], [role="button"], input');

/**
 * The deepest visible elements whose whole text matches. Sites build tabs and
 * buttons from plain <div>/<span> too; a click on the innermost element
 * bubbles to whichever ancestor carries the handler.
 */
function textLeaves(r: RegExp, maxLength = 80): HTMLElement[] {
  const hits = Array.from(document.body.querySelectorAll<HTMLElement>('*')).filter((el) => {
    if (el.matches('script, style, noscript, option, select, textarea, input')) return false;
    if ((el.textContent || '').length > maxLength * 4) return false;
    const t = textOf(el);
    return t.length > 0 && t.length <= maxLength && r.test(t) && isVisible(el);
  });
  return hits.filter((el) => !hits.some((other) => other !== el && el.contains(other)));
}

const hasPointer = (el: Element) => getComputedStyle(el).cursor === 'pointer';

function findClickable(pattern: string, scope: ParentNode = document): HTMLElement | null {
  const r = rx(pattern);
  const found = Array.from(scope.querySelectorAll<HTMLElement>(CLICKABLE_SELECTOR))
    .filter((el) => isVisible(el) && r.test(textOf(el)) && !isForbidden(el))
    // Real buttons/links first (an <li> often only wraps the <a> that has the handler), then the tightest text.
    .sort((a, b) => Number(isInteractive(b)) - Number(isInteractive(a)) || textOf(a).length - textOf(b).length);
  if (found[0]) return found[0];
  // A "button" made of a styled <div>/<span>: accepted only when the page marks it clickable.
  if (scope !== document) return null;
  return textLeaves(r, 60).find((el) => hasPointer(el) && !isForbidden(el)) || null;
}

const TAB_CLASS = /(^|[\s_-])(tabs?|steps?|stepper|wizard|nav)([\s_-]|$)/i;

/** How much an element looks like a wizard tab rather than a heading with the same words. */
function tabScore(el: HTMLElement): number {
  let score = 0;
  if (hasPointer(el)) score += 2;
  if (el.closest('[role="tab"], [role="tablist"], button, a, li')) score += 2;
  let numbered = false;
  let tabClass = false;
  for (let node: Element | null = el, depth = 0; node && depth < 4; node = node.parentElement, depth++) {
    const text = textOf(node);
    if (text.length > 80) break;
    if (/^\d\s*[.)]?\s*\D/.test(text)) numbered = true;
    if (typeof node.className === 'string' && TAB_CLASS.test(node.className)) tabClass = true;
  }
  return score + (numbered ? 1 : 0) + (tabClass ? 1 : 0);
}

function findTab(pattern: string): HTMLElement | null {
  const ranked = textLeaves(rx(pattern), 60)
    .filter((el) => !isForbidden(el))
    .map((el) => ({ el, score: tabScore(el) }))
    .filter((c) => c.score > 0)
    // Best-looking tab; on a tie the first in the page (the tab strip sits above the content).
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.el || null;
}

/** A control the site will not let anyone type into. */
const isLocked = (c: Control) => c.disabled || (!(c instanceof HTMLSelectElement) && c.readOnly);

/** First visible control after `anchor` inside its ancestor `levels` up. */
function controlAfter(anchor: Element, levels: number, locked = false): Control | null {
  let container: Element | null = anchor;
  for (let i = 0; i < levels && container; i++) container = container.parentElement;
  if (!container) return null;
  for (const c of Array.from(container.querySelectorAll<Control>(CONTROL_SELECTOR))) {
    if (!isVisible(c) || isLocked(c) !== locked) continue;
    if (anchor.contains(c) || anchor.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) return c;
  }
  return null;
}

/**
 * The control a label describes: <label for>, a wrapping <label>, or the first
 * control after label-like text — preferring the tightest container, so read-only
 * text such as "Hospital bill number ICO…" in a summary table never captures
 * an unrelated input further down. `locked` looks for a disabled / read-only
 * control instead, to tell "the site locked it" from "it is not on this page".
 */
function findField(pattern: string, locked = false): Control | null {
  const r = rx(pattern);
  for (const label of Array.from(document.querySelectorAll('label'))) {
    if (!isVisible(label) || !r.test(norm(label.textContent))) continue;
    const c = (label.control as Control | null) || label.querySelector<Control>(CONTROL_SELECTOR) || controlAfter(label, 1, locked);
    if (c && isVisible(c) && isLocked(c) === locked) return c;
  }
  const byPlaceholder = Array.from(document.querySelectorAll<Control>(CONTROL_SELECTOR))
    .find((c) => isVisible(c) && isLocked(c) === locked && r.test(c.getAttribute('placeholder') || '') );
  if (byPlaceholder) return byPlaceholder;

  const texts = Array.from(document.querySelectorAll('span, div, p, td, th, strong, b, h5, h6, small, dt'))
    .filter((el) => isVisible(el) && ownText(el).length < 80 && r.test(ownText(el)));
  for (let level = 1; level <= 3; level++) {
    for (const el of texts) {
      const c = controlAfter(el, level, locked);
      if (c) return c;
    }
  }
  // A <label> in a grid column or table cell of its own, its box in the next one (NTPC Sanjeevani, 2026-11-13):
  // the first box after it in the row — tried last, so no page that worked before finds another box now.
  const labels = Array.from(document.querySelectorAll('label')).filter((l) => isVisible(l) && r.test(norm(l.textContent)));
  for (let level = 2; level <= 3; level++) {
    for (const label of labels) {
      const c = controlAfter(label, level, locked);
      if (c) return c;
    }
  }
  return null;
}

/** The visible control with this id. */
function fieldById(id: string): Control | null {
  const el = document.getElementById(id);
  return (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) && isVisible(el) ? el : null;
}

interface FoundTable {
  table: HTMLTableElement;
  headers: string[];
}

function findTable(headers: string[]): FoundTable | null {
  const patterns = headers.map(rx);
  for (const table of Array.from(document.querySelectorAll('table'))) {
    if (!isVisible(table)) continue;
    const headRow = table.tHead?.rows[0] ?? table.rows[0];
    if (!headRow) continue;
    const texts = Array.from(headRow.cells).map((c) => norm(c.textContent));
    if (patterns.every((p) => texts.some((t) => p.test(t)))) return { table, headers: texts };
  }
  return null;
}

function dataRows(t: FoundTable): HTMLTableRowElement[] {
  return Array.from(t.table.tBodies).flatMap((b) => Array.from(b.rows)).filter((r) => r.querySelector(CONTROL_SELECTOR));
}

function cellControl(t: FoundTable, row: HTMLTableRowElement, column: string): Control | null {
  const idx = t.headers.findIndex((h) => rx(column).test(h));
  if (idx < 0) return null;
  return row.cells[idx]?.querySelector<Control>(CONTROL_SELECTOR) ?? null;
}

function setValue(control: Control, value: string, optionMatch?: string): string | null {
  let v = value;
  if (control instanceof HTMLSelectElement) {
    const options = Array.from(control.options).filter((o) => o.value !== '');
    const byPattern = optionMatch ? options.find((o) => rx(optionMatch).test(o.text.replace(/,/g, ''))) : null;
    const exact = options.find((o) => o.value === value || norm(o.text).toLowerCase() === value.toLowerCase());
    const hit = byPattern || exact;
    if (!hit) return `None of the site's options fits (${options.map((o) => norm(o.text)).slice(0, 8).join(' / ')}) — choose it yourself`;
    v = hit.value;
  }
  const error = fillControl(control, v);
  flash(control, error ? OUTLINE.failed : OUTLINE.filled, 2500);
  return error;
}

// ------------------------------------------------------------- actions

/** A structural problem — the rest of the step cannot work, so it stops here. */
class StepStopped extends Error {}

const isMarkedActive = (el: Element) =>
  /(^|\s)(active|selected|current)(\s|$)/i.test(typeof el.className === 'string' ? el.className : '') || el.getAttribute('aria-selected') === 'true';

interface TabPosition {
  open: number;
  wanted: number;
  openCaption: string;
}

/**
 * Where the open tab and this tab sit in the strip — null when the strip does
 * not mark its open tab (no "active" class or aria-selected on any tab).
 */
function tabPosition(tab: HTMLElement): TabPosition | null {
  for (const el of [tab, tab.parentElement]) {
    const strip = el?.parentElement ? Array.from(el.parentElement.children) : [];
    const open = strip.findIndex(isMarkedActive);
    if (el && open >= 0) return { open, wanted: strip.indexOf(el), openCaption: textOf(strip[open]) };
  }
  return null;
}

const TAB_NOT_OPENED = 'This tab could not be opened automatically — open it on the site yourself; filling continues on the tab that is showing';

/**
 * Opens a wizard tab. Real tabs open on a click. A step indicator that only
 * looks like tabs does not — then the site's own Next button is pressed until
 * the tab is reached (`next` is that button's caption pattern). Going
 * backwards is left to the person.
 */
async function clickTab(pattern: string, next?: string): Promise<string> {
  const tab = await waitFor(() => findTab(pattern), 2000);
  if (!tab) throw new Error(TAB_NOT_OPENED);
  const caption = textOf(tab);
  const position = () => tabPosition(findTab(pattern) ?? tab);
  let at = position();
  if (at && at.open === at.wanted) return `"${caption}" is open`;

  safeClick(tab);
  await sleep(400);
  const clicked = await waitFor(() => {
    const p = position();
    return !p || p.open === p.wanted;
  }, 1200);
  if (clicked) return `Opened "${caption}"`;

  at = position();
  if (!at || !next) throw new Error(TAB_NOT_OPENED);
  if (at.wanted < at.open) throw new Error(`The site is on "${at.openCaption}" — go Back on the site to "${caption}", then press Fill again`);
  while (at.open < at.wanted) {
    const button = findClickable(next);
    if (!button) throw new Error(`"${at.openCaption}" has no Next button — open "${caption}" on the site yourself`);
    const from: number = at.open;
    safeClick(button);
    const moved: TabPosition | null = await waitFor(() => {
      const p = position();
      return p && p.open !== from ? p : null;
    }, 4000);
    if (!moved) throw new Error(`The site stayed on "${at.openCaption}" after Next — it may need something on that tab first. Then press Fill again`);
    at = moved;
    await sleep(300);
  }
  if (at.open !== at.wanted) throw new Error(TAB_NOT_OPENED);
  return `Opened "${caption}" with Next`;
}

async function clickButton(pattern: string): Promise<string> {
  const button = await waitFor(() => findClickable(pattern), 3000);
  if (!button) throw new Error('Button not found on the page');
  safeClick(button);
  await sleep(500);
  return `Clicked "${textOf(button)}"`;
}

async function setField(field: string, value: string, id?: string, calendar = false, keys = false): Promise<string> {
  const byId = () => (id ? fieldById(id) : null);
  const control = await waitFor(() => {
    const c = byId();
    return c && !isLocked(c) ? c : findField(field);
  }, 3000);
  if (!control) {
    const locked = byId() || findField(field, true);
    // A date box the site locks for typing because its calendar fills it: the
    // value is written as the calendar writes it. A disabled box is never sent with the form — left alone.
    if (locked && calendar && !locked.disabled && !(locked instanceof HTMLSelectElement)) {
      setNativeValue(locked, value);
      locked.dispatchEvent(new Event('input', { bubbles: true }));
      locked.dispatchEvent(new Event('change', { bubbles: true }));
      const ok = locked.value === value;
      flash(locked, ok ? OUTLINE.filled : OUTLINE.failed, 2500);
      if (!ok) throw new Error(`the site changed "${readable(field)}" to "${locked.value}"`);
      return `${readable(field)} = ${value} (calendar box)`;
    }
    if (locked) throw new Error(`"${readable(field)}" is locked on the site — it cannot be typed into right now`);
    throw new Error(`Field "${readable(field)}" not found on the page — is the right tab open?`);
  }
  if (keys && (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)) {
    const typed = enter(control, value);
    if (typed) throw new Error(typed);
    return `${readable(field)} = ${value}`;
  }
  const error = setValue(control, value);
  if (error) throw new Error(error);
  return `${readable(field)} = ${value}`;
}

async function ensureRows(headers: string[], count: number, addButton?: string): Promise<string> {
  const t = await waitFor(() => findTable(headers), 3000);
  if (!t) throw new Error(`Table with columns ${headers.map(readable).join(', ')} not found`);
  let rows = dataRows(t).length;
  while (rows < count) {
    if (!addButton) throw new Error(`Table has ${rows} row(s), ${count} needed, and no add button is configured`);
    const button = findClickable(addButton);
    if (!button) throw new Error(`Table has ${rows} row(s), ${count} needed — "${readable(addButton)}" button not found`);
    safeClick(button);
    const grew = await waitFor(() => dataRows(findTable(headers) || t).length > rows, 3000);
    if (!grew) throw new Error(`Clicking "${textOf(button)}" did not add a row`);
    rows = dataRows(findTable(headers) || t).length;
    await sleep(PACE.part);
  }
  return rows > count ? `${rows} rows present (${count} needed — extra rows left as they are)` : `${rows} row(s) ready`;
}

async function setCell(headers: string[], rowIndex: number, column: string, value: string, optionMatch?: string): Promise<string> {
  const t = findTable(headers);
  if (!t) throw new Error(`Table with columns ${headers.map(readable).join(', ')} not found`);
  const row = dataRows(t)[rowIndex];
  if (!row) throw new Error(`Row ${rowIndex + 1} not found`);
  const control = cellControl(t, row, column);
  if (!control) throw new Error(`Column "${readable(column)}" has no input in row ${rowIndex + 1}`);
  const error = setValue(control, value, optionMatch);
  if (error) throw new Error(error);
  return `Row ${rowIndex + 1}: ${value}`;
}

// ------------------------------------------- tariff items (Investigations)

interface BillRow {
  t: FoundTable;
  row: HTMLTableRowElement;
}

const SEARCH_BOX = 'Search.{0,24}(tariff|code|description|item|procedure|investigation)|(tariff|code).{0,16}search';
const ADD_BUTTON = '^\\+?\\s*Add(\\s*(item|row|to\\s*bill|from\\s*tariff))?\\s*$';

/**
 * A search result naming `code`: its text starts with the code as a whole
 * token, as the site prints it ("82A – C-Reactive Protein - CRP (₹750)").
 * "586" is not found in "1,586.00" or "5860", and a short code such as "23"
 * never matches another item's price "(₹23)" — that item would be added instead.
 */
function codeToken(code: string): RegExp {
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\s*${escaped}($|[^A-Za-z0-9.])`, 'i');
}

/** Tables of entered items: those with a "Code" column and rows that have inputs. */
function billTables(): FoundTable[] {
  return Array.from(document.querySelectorAll('table'))
    .filter(isVisible)
    .map((table) => ({ table, headers: Array.from((table.tHead?.rows[0] ?? table.rows[0])?.cells ?? []).map((c) => norm(c.textContent)) }))
    .filter((t) => t.headers.some((h) => /code/i.test(h)));
}

/**
 * The row already entered for `code`. Only the Code column is compared — a
 * quantity or an amount that happens to equal the code must never match.
 */
function rowWithCode(code: string): BillRow | null {
  const want = code.toUpperCase();
  for (const t of billTables()) {
    const idx = t.headers.findIndex((h) => /code/i.test(h));
    for (const row of dataRows(t)) {
      const cell = row.cells[idx];
      const control = cell?.querySelector<Control>(CONTROL_SELECTOR);
      if (norm(control ? control.value : cell?.textContent).toUpperCase() === want) return { t, row };
    }
  }
  return null;
}

const inEnteredRow = (el: Element) => Boolean(el.closest('tr')?.querySelector(CONTROL_SELECTOR));

/**
 * The search result to press for `code`: the innermost element naming the
 * code, outside the rows already entered. It must be something the page added
 * after typing, or sit in the search box's own block — a matching number
 * elsewhere on the page is not a result. Code-first, tightest text first.
 */
function findTariffResult(code: string, appeared: HTMLElement[], search: Element): HTMLElement | null {
  const r = codeToken(code);
  const fresh = appeared.filter((el) => el.isConnected);
  const isFresh = (el: Element) => fresh.some((root) => root.contains(el));
  const rank = (el: HTMLElement) => {
    const t = textOf(el).toUpperCase();
    return (isFresh(el) ? 0 : 3) + (t === code.toUpperCase() ? 0 : t.startsWith(code.toUpperCase()) ? 1 : 2);
  };
  const candidates = textLeaves(r, 250)
    .filter((el) => !inEnteredRow(el) && !isForbidden(el) && !el.closest('label, h1, h2, h3, h4, h5, h6, th'))
    .filter((el) => isFresh(el) || near(search, el, 5))
    .sort((a, b) => rank(a) - rank(b) || textOf(a).length - textOf(b).length);
  return candidates[0] || null;
}

/** Press like a person does — lists that pick on mousedown ignore a bare click(). */
function press(el: HTMLElement): void {
  const caption = clickCaptions(el).find((c) => FORBIDDEN_CLICK.test(c));
  if (caption) throw new Error(`Refused to click "${caption}" — the extension never saves, submits or removes.`);
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const init = { bubbles: true, cancelable: true };
  if (typeof PointerEvent === 'function') el.dispatchEvent(new PointerEvent('pointerdown', init));
  el.dispatchEvent(new MouseEvent('mousedown', init));
  if (typeof PointerEvent === 'function') el.dispatchEvent(new PointerEvent('pointerup', init));
  el.dispatchEvent(new MouseEvent('mouseup', init));
  el.click();
}

/** `el` sits in the same block as `anchor` (within `levels` ancestors of it). */
function near(anchor: Element, el: Element, levels = 4): boolean {
  let container: Element | null = anchor;
  for (let i = 0; i < levels && container?.parentElement; i++) container = container.parentElement;
  return Boolean(container?.contains(el));
}

/** Results offered natively: a <datalist> on the search box, or a <select> beside it listing tariff items. */
function pickNative(code: string, search: HTMLInputElement, typeSelect: Control | null): string | null {
  const r = codeToken(code);
  const option = search.list ? Array.from(search.list.options).find((o) => r.test(o.value) || r.test(o.text)) : null;
  if (option) {
    typeInto(search, option.value);
    search.dispatchEvent(new Event('change', { bubbles: true }));
    return option.value;
  }
  for (const select of Array.from(document.querySelectorAll('select'))) {
    if (select === typeSelect || !isVisible(select) || select.disabled || inEnteredRow(select) || !near(search, select)) continue;
    const o = Array.from(select.options).find((x) => x.value !== '' && r.test(x.text));
    if (o && !fillControl(select, o.value)) return norm(o.text);
  }
  return null;
}

/**
 * The price on a search result's line ("82A – C-Reactive Protein - CRP (₹750)"),
 * or null when the line shows none. Only the result's own line is read — never a
 * block that also holds other results' prices.
 */
function resultPrice(hit: HTMLElement, code: string): number | null {
  const parent = hit.parentElement;
  const line = hit.closest<HTMLElement>('tr, li, [role="option"], .list-group-item, .dropdown-item')
    ?? (parent && textOf(parent).length <= 200 && codeToken(code).test(textOf(parent)) ? parent : hit);
  const m = /(?:₹|Rs\.?|INR)\s*([\d,]+(?:\.\d+)?)/i.exec(textOf(line));
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

/** What the page added after typing (or `after` something else) — tells how this site answers. */
function describeAppeared(appeared: HTMLElement[], after = 'typing the code'): string {
  const live = appeared.filter((el) => el.isConnected && isVisible(el) && textOf(el));
  const roots = live.filter((el) => !live.some((o) => o !== el && o.contains(el))).slice(0, 3);
  if (!roots.length) return `nothing appeared on the page after ${after}`;
  return `after ${after} the page showed: ${roots.map((el) => `[${domPath(el).split(' < ').slice(0, 3).join(' < ')}] "${textOf(el).slice(0, 70)}"`).join(' | ')}`;
}

/** Types into a search box and keeps focus there — many result lists close on blur. */
function typeInto(control: HTMLInputElement, value: string): void {
  control.focus({ preventScroll: true });
  setNativeValue(control, value);
  control.dispatchEvent(new Event('input', { bubbles: true }));
  control.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: value.slice(-1) || 'Backspace' }));
}

/**
 * Adds the tariff item `code` to the bill (unless its row is there already)
 * and sets quantity and the amount the hospital claimed. The tariff type is
 * never guessed: the same code is a different item in another tariff, so only
 * the site's type that `option` names is searched (the site profile maps the
 * bill's tariff mark to it). The site's own rate for the item is compared
 * with the bill — many differences mean the wrong tariff type is mapped.
 *
 * `alternatives` are other readings of the code where OCR cannot tell I from 1
 * (78I / 781). Both may be real items, so the bill's rate decides: the reading
 * whose price on the site is the bill's rate is added. When no price settles it,
 * the bill's reading is kept (or the one the site has) and the step is marked
 * for the person to check.
 */
async function addTariffItem(
  code: string, tariff: string | null, qty: number, amountClaimed: number, option?: string | null, alternatives: string[] = [], moreOptions: string[] = [],
): Promise<{ message: string; warn: boolean }> {
  const readings = [code, ...alternatives.filter((c) => c.toUpperCase() !== code.toUpperCase())];
  /** The reading that went on the bill, and why it needs checking when that is not certain. */
  let used = code;
  let doubt = '';
  let found: BillRow | null = null;
  for (const c of readings) {
    found = rowWithCode(c);
    if (found) {
      used = c;
      if (c !== code) doubt = `the bill reads ${code}; ${c} is already on the site's bill — check it is the same item`;
      break;
    }
  }
  let via = 'already on the bill';

  if (!found) {
    const search = await waitFor(() => findField(SEARCH_BOX), 3000);
    if (!(search instanceof HTMLInputElement)) {
      throw new StepStopped('Tariff search box not found — open the "2. Investigations and Procedures" tab on the site, then press Fill again');
    }
    const typeSelect = findField('Tariff\\s*Type');
    if (!(typeSelect instanceof HTMLSelectElement)) {
      // Without the tariff type the search could add the same code from another tariff.
      throw new StepStopped('The "Tariff Type" box was not recognised on this page, so nothing was added (the page layout has been saved for the developer)');
    }
    const options = Array.from(typeSelect.options).filter((o) => o.value !== '');
    const patterns = [option, ...moreOptions].filter((p): p is string => Boolean(p));
    const candidates = patterns
      .map((p) => options.find((o) => rx(p).test(norm(o.text))))
      .filter((o): o is HTMLOptionElement => Boolean(o));
    if (!candidates.length) {
      const types = options.map((o) => norm(o.text)).join(' / ');
      throw new Error(option
        ? `The bill marks this code "${tariff}", but none of the site's tariff types (${types}) matches the one expected for it (${patterns.map(readable).join(' or ')}) — enter it yourself`
        : `The bill marks this code "${tariff ?? 'no tariff'}" and it is not known which of the site's tariff types that is (${types}) — enter it yourself`);
    }
    // Several tariff types for one mark (EHS: Ax-III, then Ax-II): the code is added from
    // the first that lists it at the bill's rate. One that lists it at another price is
    // passed over for the next — and used after all, marked to check, when none fits. A
    // type that does not list it is passed over too; any other trouble stops there.
    const rate = qty ? Math.round((amountClaimed / qty) * 100) / 100 : null;
    const fits = candidates.length > 1 ? (price: number | null) => price != null && rate != null && Math.abs(price - rate) <= 0.5 : undefined;
    const missed: string[] = [];
    const priced: { type: HTMLOptionElement; price: number | null }[] = [];
    let failure = '';
    for (const [k, wanted] of candidates.entries()) {
      const outcome = await searchTariffType(wanted, search, typeSelect, fits);
      if (outcome.row) {
        found = outcome.row;
        break;
      }
      failure = outcome.failure;
      if (outcome.otherPrice) priced.push({ type: wanted, price: outcome.price });
      else if (!outcome.notListed) break;
      else missed.push(norm(wanted.text));
      if (k === candidates.length - 1) break;
    }
    if (!found && priced.length) {
      // Listed, but not at the bill's rate anywhere: the first such type, for the person to check.
      const first = priced[0];
      const outcome = await searchTariffType(first.type, search, typeSelect);
      found = outcome.row;
      failure = outcome.failure;
      const prices = priced.map((p) => `${norm(p.type.text)} ${p.price != null ? `₹${p.price}` : 'no price shown'}`).join(', ');
      if (found) doubt = `the bill's rate is ₹${rate}, but the site lists ${used} at ${prices}${missed.length ? ` (not in ${missed.join(', ')})` : ''} — added from ${norm(first.type.text)}; check it is the right item`;
    }
    if (!found) throw new Error(missed.length ? `not in ${missed.join(', ')}; ${failure}` : failure);
    if (missed.length && !doubt) via = `${via}, not in ${missed.join(', ')}`;
  }

  /**
   * Chooses one tariff type and searches the code (or its other readings) in it,
   * pressing the result. → row: the new row on the site's bill; notListed: no
   * result at all — the code is not in this tariff type's list. With `accept`, a
   * result whose price it refuses is not pressed: otherPrice, with that price.
   */
  async function searchTariffType(
    wanted: HTMLOptionElement, search: HTMLInputElement, typeSelect: HTMLSelectElement, accept?: (price: number | null) => boolean,
  ): Promise<{ row: BillRow | null; failure: string; notListed: boolean; otherPrice?: boolean; price?: number | null }> {
    let found: BillRow | null = null;
    const switched = typeSelect.value !== wanted.value;
    if (switched) {
      fillControl(typeSelect, wanted.value);
      await sleep(700);
    }
    via = norm(wanted.text);

    const appeared: HTMLElement[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) for (const node of Array.from(record.addedNodes)) if (node instanceof HTMLElement) appeared.push(node);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    let failure = '';
    let notListed = false;
    try {
      // After a change of tariff type the site first loads that tariff's list —
      // the code is typed again until the list is there to be filtered.
      const look = async (tries: number, c = code): Promise<HTMLElement | null> => {
        for (let attempt = 0; attempt < tries; attempt++) {
          if (attempt) typeInto(search, '');
          typeInto(search, c);
          const result = await waitFor(() => findTariffResult(c, appeared, search), 3000);
          if (result) return result;
        }
        return null;
      };
      let hit = await look(switched ? 4 : 1);
      // Nothing found: choose the type again, as a person would, so the list
      // reloads, and search once more. The site shows the same text ("No tariff
      // items. Select a tariff type above to load.") for a list that is not
      // loaded and for a code that is not in it (690A in EHS Ax-V), so a
      // second look is the only way to tell them apart.
      if (!hit && !switched) {
        if (Array.from(typeSelect.options).some((o) => o.value === '')) {
          fillControl(typeSelect, '');
          await sleep(300);
        }
        fillControl(typeSelect, wanted.value);
        await sleep(700);
        hit = await look(4);
      }
      if (readings.length > 1) {
        // 78I or 781: the reading whose price on the site is the bill's rate.
        const rate = qty ? Math.round((amountClaimed / qty) * 100) / 100 : null;
        const fits = (price: number | null) => price != null && rate != null && Math.abs(price - rate) <= 0.5;
        const seen: { c: string; price: number | null }[] = hit ? [{ c: code, price: resultPrice(hit, code) }] : [];
        let typedOther = false;
        for (const alt of readings.slice(1)) {
          if (seen.some((s) => fits(s.price))) break;
          typedOther = true;
          const altHit = await look(2, alt);
          if (altHit) seen.push({ c: alt, price: resultPrice(altHit, alt) });
        }
        const choice = seen.find((s) => fits(s.price)) ?? seen[0];
        if (choice) {
          used = choice.c;
          const price = (s: { c: string; price: number | null }) => `${s.c}${s.price != null ? ` is ₹${s.price}` : ''}`;
          const others = seen.filter((s) => s !== choice);
          const absent = readings.filter((c) => !seen.some((s) => s.c === c));
          if (fits(choice.price)) {
            if (used !== code) {
              doubt = `the bill reads ${code}, but ${price(choice)} — the bill's rate (${others.length ? others.map(price).join(', ') : `${code} is not in ${via}`}) — check the code on the bill`;
            }
          } else if (others.length) {
            doubt = `the bill reads ${code}; OCR cannot tell I from 1 here and the site's prices do not settle it (${seen.map(price).join(', ')}, the bill's rate is ₹${rate}) — ${used} was added, check it is the right item`;
          } else if (used !== code) {
            doubt = `the bill reads ${code}, which is not in ${via}${absent.length > 1 ? ` (nor ${absent.filter((c) => c !== code).join(', ')})` : ''}; ${used} was added — check it is the right item`;
          }
          // Typing another reading replaced the result list: search the chosen one again.
          if (typedOther) hit = await look(2, used);
        }
      }
      // Listed here at another price than the bill's: not pressed — another tariff type may list it at the bill's rate.
      if (hit && accept && !accept(resultPrice(hit, used))) {
        const price = resultPrice(hit, used);
        return { row: null, failure: `${used} is in ${via} at ${price != null ? `₹${price}` : 'no price shown'}`, notListed: false, otherPrice: true, price };
      }
      let picked: string | null = null;
      if (!hit) {
        for (const c of readings) {
          picked = pickNative(c, search, typeSelect);
          if (picked) {
            used = c;
            if (c !== code) doubt = `the bill reads ${code}, which is not in ${via}; ${c} was chosen — check it is the right item`;
            break;
          }
        }
      }
      if (hit) {
        await sleep(PACE.part);
        press(hit);
      }
      if (hit || picked) {
        found = await waitFor(() => rowWithCode(used), 2500);
        if (!found) {
          // A result line with its own "Add" button — only the one on that line, never
          // another result's. After a native choice the form may wait for its "Add".
          const line = hit ? hit.closest<HTMLElement>('tr, li, [role="option"], .list-group-item, .dropdown-item') : null;
          const buttons = Array.from((hit ? line ?? hit : document).querySelectorAll<HTMLElement>('button, a, [role="button"], input[type="button"]'))
            .filter((b) => isVisible(b) && !isForbidden(b) && !inEnteredRow(b));
          const add = hit
            ? buttons.find((b) => /^\+?\s*(add|select|choose)\b/i.test(textOf(b)))
            : buttons.find((b) => near(search, b) && rx(ADD_BUTTON).test(textOf(b)));
          if (add) {
            safeClick(add);
            found = await waitFor(() => rowWithCode(used), 2500);
          }
        }
        if (!found) {
          const tables = billTables().map((t) => `[${t.headers.join(' | ')}] ${dataRows(t).length} row(s)`).join('; ') || 'no table with a Code column';
          failure = `chose "${(hit ? textOf(hit) : picked || '').slice(0, 70)}" but no row with code ${used} appeared (tables: ${tables})`;
        }
      } else {
        notListed = true;
        failure = `no search result for ${readings.join(' or ')} in ${via} — ${describeAppeared(appeared)}`;
      }
    } finally {
      observer.disconnect();
      typeInto(search, '');
    }
    return { row: found, failure, notListed };
  }

  // Not found by any search: `found` is set by searchTariffType, or by the row already on the bill.
  if (!found) throw new Error(`no row for ${code} on the site's bill`);

  const problems: string[] = [];
  await sleep(PACE.part);
  const qtyControl = cellControl(found.t, found.row, 'Qty|Quantity');
  if (qtyControl && !isLocked(qtyControl)) {
    const e = setValue(qtyControl, String(qty));
    if (e) problems.push(`quantity: ${e}`);
  } else if (qty !== 1) problems.push(`quantity ${qty} could not be typed (column locked or missing)`);
  await sleep(PACE.part);
  const amountControl = cellControl(found.t, found.row, 'claimed');
  /** The site's own figure, when it would not keep the bill's (it caps the claim at its tariff). */
  let siteAmount: number | null = null;
  if (amountControl && !isLocked(amountControl)) {
    const e = setValue(amountControl, String(amountClaimed));
    const kept = amountControl.value.trim() ? Number(amountControl.value) : NaN;
    if (e && Number.isFinite(kept)) {
      // The row is on the bill and the amount is the site's decision — for the person to check, not a failure.
      siteAmount = kept;
      flash(amountControl, OUTLINE.focus, 2500);
    } else if (e) problems.push(`amount: ${e}`);
  } else problems.push(`the "claimed by hospital" amount could not be typed (columns: ${found.t.headers.join(' | ')})`);
  if (problems.length) throw new Error(`${doubt ? `${doubt}. ` : ''}${used} is on the bill, but ${problems.join('; ')}`);

  const rate = Number(cellControl(found.t, found.row, 'rate')?.value);
  const differs = Number.isFinite(rate) && rate > 0 && Math.abs(rate * qty - amountClaimed) > 0.5;
  const siteTariff = differs ? `the site's tariff is ${rate} × ${qty} = ${Math.round(rate * qty * 100) / 100}` : '';
  const withDoubt = (message: string) => (doubt ? `${used}: ${doubt}. ${message}` : message);
  if (siteAmount != null) {
    return { message: withDoubt(`the site set the amount claimed to ${siteAmount}, the bill claims ${amountClaimed}${siteTariff ? ` — ${siteTariff}` : ''} (${via})`), warn: true };
  }
  return {
    message: withDoubt(differs ? `${siteTariff}, the bill claims ${amountClaimed} (${via})` : `${used} (${via}) qty ${qty}, claimed ${amountClaimed}`),
    warn: differs || Boolean(doubt),
  };
}

// ------------------------------------- PM-JAY Treatment Plan (procedures)

const PROCEDURE_LABEL = '^\\s*Procedure\\s*:?\\s*$';
const UNITS_LABEL = 'No\\.?\\s*of\\s*Days\\s*\\/?\\s*Units';
const ICHI_LABEL = '^\\s*ICHI\\s*Code\\s*:?\\s*$';
const PROBLEM_TEXT = '.invalid-feedback, .text-danger, .error, .error-message, [role="alert"], .toast, .alert, mat-error, .swal2-popup, .ng-invalid ~ small';

const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The site lists procedures as "Haemodialysis(NU116-None)": the entry ends with (code-stratification). */
const procedureEntry = (code: string) => new RegExp(`\\(\\s*${escapeRx(code)}\\s*-[^()]*\\)\\s*$`, 'i');

/** The visible element whose own text is this form label — never a table heading with the same word. */
function formLabel(pattern: string): HTMLElement | null {
  const r = rx(pattern);
  return Array.from(document.querySelectorAll<HTMLElement>('label, span, div, p, td, strong, b, h5, h6, dt'))
    .find((el) => isVisible(el) && !el.closest('th, thead') && r.test(ownText(el))) ?? null;
}

/** area: the block the dropdown was found in — where the chosen entry shows once picked. */
type Widget = { kind: 'select'; el: HTMLSelectElement } | { kind: 'combo'; box: HTMLElement; input: HTMLInputElement | null; area: Element };

const CUSTOM_DROPDOWN = '[role="combobox"], ng-select, .ng-select, .p-dropdown, mat-select, [class*="select" i], [class*="dropdown" i]';

/**
 * The dropdown a label stands for: a native <select>, or a custom one (ng-select,
 * PrimeNG, Material…) — its outer box and the input it searches with, if any.
 * The first one after the label in its block, looking a few levels up.
 */
function dropdownAfter(label: HTMLElement): Widget | null {
  const follows = (el: Element) => !label.contains(el) && Boolean(label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  let container: Element | null = label;
  for (let level = 1; level <= 4 && container; level++) {
    container = container.parentElement;
    if (!container) break;
    const first = Array.from(container.querySelectorAll<HTMLElement>(`select, ${CUSTOM_DROPDOWN}`)).find((el) => follows(el) && isVisible(el));
    if (!first) continue;
    if (first instanceof HTMLSelectElement) return { kind: 'select', el: first };
    // A styled box over a real <select> (select2 and the like): the <select> is what the page reads.
    const native = first.querySelector('select');
    if (native) return { kind: 'select', el: native };
    let box = first;
    for (let up = first.parentElement; up && up !== container && up.matches(CUSTOM_DROPDOWN); up = up.parentElement) box = up;
    // react-select: the element found is the search input itself.
    const input = box instanceof HTMLInputElement ? box : box.querySelector<HTMLInputElement>('input:not([type=hidden])');
    return { kind: 'combo', box, input, area: container };
  }
  return null;
}

/** The first visible control after `anchor` in its block — locked or not, so a locked box is never skipped for the next one. */
function controlNextTo(anchor: Element, levels: number): Control | null {
  let container: Element | null = anchor;
  for (let i = 0; i < levels && container; i++) container = container.parentElement;
  if (!container) return null;
  return Array.from(container.querySelectorAll<Control>(CONTROL_SELECTOR))
    .find((c) => isVisible(c) && !anchor.contains(c) && Boolean(anchor.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING)) ?? null;
}

/** Opens a custom dropdown the way a person does: a press on its visible text, which the box's own handlers hear. */
function openDropdown(box: HTMLElement): void {
  box.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const r = box.getBoundingClientRect();
  const at = document.elementFromPoint(r.left + Math.min(r.width / 2, 40), r.top + r.height / 2);
  press(at instanceof HTMLElement && box.contains(at) ? at : box);
}

/** The Treatment Plan table: the one with "Procedure" and "Days/Units" columns. */
function treatmentTable(): { table: HTMLTableElement; procedureColumn: number } | null {
  for (const table of Array.from(document.querySelectorAll('table'))) {
    if (!isVisible(table)) continue;
    const headers = Array.from((table.tHead?.rows[0] ?? table.rows[0])?.cells ?? []).map((c) => norm(c.textContent));
    const procedureColumn = headers.findIndex((h) => /^procedure$/i.test(h));
    if (procedureColumn >= 0 && headers.some((h) => /days\s*\/\s*units/i.test(h))) return { table, procedureColumn };
  }
  return null;
}

const treatmentRows = (t: { table: HTMLTableElement }) => Array.from(t.table.tBodies).flatMap((b) => Array.from(b.rows)).filter((r) => r.cells.length > 1);

/**
 * A table row that looks like this entry. The site shows only the first ~15
 * characters of a long name ("Haemodialysis /...Show More"), so a shortened
 * name that matches may still be a different procedure — exact: false.
 */
function rowLike(name: string): { row: HTMLTableRowElement; shown: string; exact: boolean } | null {
  const t = treatmentTable();
  if (!t) return null;
  const wanted = norm(name).toLowerCase();
  for (const row of treatmentRows(t)) {
    const raw = norm(row.cells[t.procedureColumn]?.textContent);
    const shortened = /show\s*more\s*$/i.test(raw);
    const shown = raw.replace(/\.{2,}\s*show\s*more\s*$/i, '').replace(/[\s/(]+$/, '').toLowerCase();
    if (!shortened && shown === wanted) return { row, shown, exact: true };
    if (shortened && shown.length >= 4 && wanted.startsWith(shown)) return { row, shown, exact: false };
  }
  return null;
}

/** Not added because the table seems to have it — always shown to the person, never a quiet tick. */
function skippedAsPresent(code: string, name: string, like: { shown: string; exact: boolean }) {
  return {
    message: like.exact
      ? `${code} is already in the Treatment Plan — not added again`
      : `a row starting "${like.shown}…" is already in the Treatment Plan — it may be ${code}, so it was not added; check the table`,
    warn: true,
    skipped: true,
    name,
  };
}

/** Messages the site shows next to fields or as a pop-up — why "+" did not add a row. */
function problemsShown(): string {
  return Array.from(document.querySelectorAll<HTMLElement>(PROBLEM_TEXT))
    .filter((el) => isVisible(el) && textOf(el))
    .map((el) => textOf(el).slice(0, 120))
    .filter((t, i, all) => all.indexOf(t) === i)
    .slice(0, 3)
    .join(' | ');
}

/**
 * The "+" that adds the treatment: the icon in the ICHI Code row after the ICHI
 * field, in its own column (PM-JAY draws it as a bare icon — no caption, and
 * hashed class names that say nothing). Outside the table, never in a dropdown.
 */
function addRowButton(): Element | null {
  const label = formLabel(ICHI_LABEL) ?? formLabel(UNITS_LABEL);
  if (!label) return null;
  const follows = (a: Node, el: Element) => !a.contains(el) && Boolean(a.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  // The row: the nearest block around the label that also holds its field.
  let row: Element | null = label;
  let field: Element | undefined;
  for (let level = 1; level <= 4 && row && !field; level++) {
    row = row.parentElement;
    field = row ? Array.from(row.querySelectorAll('input:not([type=hidden]), select, textarea, [role="combobox"]')).find((el) => follows(label, el)) : undefined;
  }
  if (!row || !field) return null;
  // The field's own column (a dropdown's arrow lives there) is not the "+".
  let fieldCell: Element = field;
  while (fieldCell.parentElement && fieldCell.parentElement !== row) fieldCell = fieldCell.parentElement;
  const caption = (el: Element) => textOf(el);
  const candidates = Array.from(row.querySelectorAll<Element>('button, [role="button"], a, svg, img, i, span, div'))
    .filter((el) => follows(field!, el) && !fieldCell.contains(el) && isVisible(el) && !el.closest('table') && !isForbidden(el))
    .filter((el) => /^(\+|add(_circle(_outline)?|_box)?)?$/i.test(caption(el)))
    .filter((el) => el.matches('button, [role="button"], a, svg, img, i') || (el instanceof HTMLElement && hasPointer(el)));
  // Its markup says plus / add as a word ("fa-plus", "btn-add" — not "padding"), else a real button, else the first icon.
  return candidates.find((el) => /\b(plus|add)\b/i.test(el.outerHTML.slice(0, 400)))
    ?? candidates.find((el) => el.matches('button, [role="button"], a'))
    ?? candidates[0]
    ?? null;
}

/** Presses what is drawn at the middle of `el`, so whichever element listens (icon, its wrapper) hears it. */
function pressCentre(el: Element): void {
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const r = el.getBoundingClientRect();
  const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const target = at instanceof HTMLElement && (el.contains(at) || at.contains(el)) ? at : el;
  if (target instanceof HTMLElement) press(target);
  else target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}

/**
 * Adds one procedure to the Treatment Plan: picks the entry ending "(code-…)"
 * in Procedure, types No. of Days/Units, presses "+" and waits for the new row.
 * A code with several entries (stratifications) is never guessed, and an entry
 * already in the table is not added twice. name: the entry's name — how its
 * table row is found again.
 */
async function addProcedure(code: string, units: number): Promise<{ message: string; warn: boolean; skipped?: boolean; name: string }> {
  const label = await waitFor(() => formLabel(PROCEDURE_LABEL), 3000);
  const widget = label ? dropdownAfter(label) : null;
  if (!widget) {
    throw new StepStopped('The Treatment Plan\'s "Procedure" box was not found — open the case and expand "Treatment Plan" on the site, then press Fill again');
  }
  const entry = procedureEntry(code);
  let name: string;

  if (widget.kind === 'select') {
    const matches = Array.from(widget.el.options).filter((o) => o.value !== '' && entry.test(norm(o.text)));
    if (matches.length !== 1) {
      throw new Error(matches.length ? `${matches.length} entries for ${code}: ${matches.map((o) => norm(o.text)).join(' / ')} — choose one yourself` : `${code} is not in the site's Procedure list`);
    }
    name = norm(matches[0].text).replace(entry, '').trim();
    const like = rowLike(name);
    if (like) return skippedAsPresent(code, name, like);
    const e = fillControl(widget.el, matches[0].value);
    if (e) throw new Error(`Procedure: ${e}`);
  } else {
    openDropdown(widget.box);
    await sleep(PACE.part);
    // The search box is in the dropdown, or opens with it (focused).
    const active = document.activeElement;
    const search = widget.input ?? (active instanceof HTMLInputElement ? active : null);
    if (search) typeInto(search, code);
    // The list can be slow to filter on a busy day — a false "not in the list" is worse than a short wait.
    const options = await waitFor(() => {
      const hits = textLeaves(entry, 250).filter((el) => !el.closest('table'));
      return hits.length ? hits : null;
    }, 6000);
    const close = () => (search ?? widget.box).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (!options) {
      close();
      throw new Error(`${code} is not in the site's Procedure list${search ? '' : ' (no search box was found in the list)'}`);
    }
    const texts = [...new Set(options.map(textOf))];
    if (texts.length > 1) {
      close();
      throw new Error(`${texts.length} entries for ${code}: ${texts.join(' / ')} — choose one yourself`);
    }
    name = texts[0].replace(entry, '').trim();
    const like = rowLike(name);
    if (like) {
      close();
      return skippedAsPresent(code, name, like);
    }
    await sleep(PACE.part);
    const picked = options[0];
    press(picked);
    // Taken when the list has closed and the box shows the entry ("…(NU116-None)").
    const named = new RegExp(`\\(\\s*${escapeRx(code)}\\s*-`, 'i');
    const shows = await waitFor(() => !picked.isConnected && named.test(widget.area.textContent || ''), 2500);
    if (!shows) {
      close();
      throw new Error(`${code} was chosen in the Procedure list, but the box does not show it — nothing was added`);
    }
    await sleep(PACE.part);
  }

  // No. of Days/Units — some procedures are fixed at 1 by the site.
  const notes: string[] = [];
  const unitsLabel = formLabel(UNITS_LABEL);
  const unitsBox = unitsLabel ? controlNextTo(unitsLabel, 2) ?? controlNextTo(unitsLabel, 3) : null;
  if (unitsBox && !isLocked(unitsBox)) {
    const e = setValue(unitsBox, String(units));
    if (e) notes.push(`Days/Units: ${e}`);
  } else if (units !== 1) {
    notes.push(`Days/Units could not be typed (the site ${unitsBox ? 'locks it' : 'shows no such box'}) — the bill has ${units}`);
  }
  await sleep(PACE.part);

  const t = treatmentTable();
  const before = t ? treatmentRows(t).length : 0;
  const add = addRowButton();
  if (!add) throw new StepStopped('The "+" button next to ICHI Code was not found, so nothing was added (the page layout has been saved for the developer)');
  pressCentre(add);
  const grew = await waitFor(() => {
    const now = treatmentTable();
    return now && treatmentRows(now).length > before;
  }, 4000);
  if (!grew) {
    const shown = problemsShown();
    throw new Error(`"+" did not add ${code} to the table${shown ? ` — the site says: ${shown}` : ''}`);
  }
  return {
    message: `${code} ${name.slice(0, 60)} — ${units} unit(s)${notes.length ? ` — ${notes.join('; ')}` : ''}`,
    warn: notes.length > 0,
    name,
  };
}

// ------------------------------- Coal India Bill Details (CGHS / Unlisted rows)

/**
 * e-Arogya Suvidha lists its rows under red "Category -: CGHS List Items"
 * headings, outside the table that holds the column headings — so a section is
 * everything between its heading and the next one, and a row is the boxes on
 * one line. Left to right, the drop-down list left out: code, name, quantity,
 * rate, hospital amount, entitled amount, remarks.
 */
const CIL_HEADING = '^\\s*Category\\s*[-–:]+\\s*';
const CIL_SECTION = { cghs: 'CGHS\\s*List\\s*Items', unlisted: 'Unlisted\\s*Procedures' } as const;
const CIL_SECTION_NAME = { cghs: 'CGHS List Items', unlisted: 'Unlisted Procedures' } as const;
const CIL_COL = { code: 0, name: 1, qty: 2, rate: 3, hospital: 4, entitled: 5, remarks: 6 } as const;
const CIL_BOXES = 7;
/** What an icon's markup says: "+" adds a row, the red cross deletes one — and is never pressed. */
const ADD_ICON = /add|plus|insert/i;
const DELETE_ICON = /del|remov|cross|minus|trash|close|cancel|clear/i;

type TextBox = HTMLInputElement | HTMLTextAreaElement;
type CilSectionKey = keyof typeof CIL_SECTION;

interface CilSection {
  heading: HTMLElement;
  /** The next "Category -:" heading — where this section ends. */
  end: HTMLElement | null;
  rows: TextBox[][];
}

const isAfter = (a: Node, b: Node) => a !== b && !a.contains(b) && Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const within = (s: { heading: Element; end: Element | null }, el: Element) => isAfter(s.heading, el) && (!s.end || isAfter(el, s.end));

/** Elements grouped by the line they sit on, top to bottom, each line left to right. */
function byLine<T extends Element>(els: T[]): T[][] {
  const lines: { mid: number; items: T[] }[] = [];
  for (const el of els) {
    const r = el.getBoundingClientRect();
    const mid = r.top + r.height / 2;
    const line = lines.find((l) => Math.abs(l.mid - mid) < Math.max(6, r.height / 2));
    if (line) line.items.push(el);
    else lines.push({ mid, items: [el] });
  }
  return lines
    .sort((a, b) => a.mid - b.mid)
    .map((l) => l.items.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left));
}

function cilSection(key: CilSectionKey): CilSection | null {
  const heading = textLeaves(rx(CIL_HEADING + CIL_SECTION[key]), 80)[0];
  if (!heading) return null;
  const end = textLeaves(rx(CIL_HEADING), 80).find((el) => isAfter(heading, el)) ?? null;
  const section = { heading, end };
  const boxes = Array.from(document.querySelectorAll<Control>(CONTROL_SELECTOR)).filter(
    (c): c is TextBox => !(c instanceof HTMLSelectElement) && !/^(checkbox|radio)$/i.test(c.type) && isVisible(c) && within(section, c),
  );
  return { ...section, rows: byLine(boxes) };
}

/** An icon's own markup and that of the link or button around it (file name, alt, title, class, handler). */
function iconWords(el: Element): string {
  const attrs = (n: Element | null) =>
    n
      ? ['src', 'alt', 'title', 'id', 'class', 'name', 'aria-label', 'onclick', 'href']
        .map((a) => {
          const v = n.getAttribute(a) || '';
          if (a === 'src') return v.split(/[\\/]/).pop() || '';
          return a === 'href' && !/^javascript:/i.test(v) ? '' : v;
        })
        .join(' ')
      : '';
  return norm(`${attrs(el)} ${attrs(el.closest('a, button'))} ${attrs(el.querySelector('img'))}`).slice(0, 300);
}

/**
 * Blue or red, from the picture itself — the site draws "+" in a blue circle
 * and the delete cross in red. null for a picture that cannot be read (from
 * another site) or that is neither.
 */
function iconHue(el: Element): 'blue' | 'red' | null {
  const img = el instanceof HTMLImageElement ? el : el.querySelector('img');
  if (!img || !img.complete || !img.naturalWidth) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, 16, 16);
    const { data } = ctx.getImageData(0, 0, 16, 16);
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < data.length; i += 4) {
      // Coloured pixels only: transparent, white and grey ones say nothing about the icon.
      if (data[i + 3] < 128 || Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) < 40) continue;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
    }
    if (b > 1.3 * r && b > g) return 'blue';
    if (r > 1.3 * b && r > g) return 'red';
    return null;
  } catch {
    return null;
  }
}

/** Captionless icons right of `row`'s last box, on its line, innermost first. */
function iconsAfter(row: TextBox[], s: CilSection): HTMLElement[] {
  const last = row[row.length - 1].getBoundingClientRect();
  const icons = Array.from(document.querySelectorAll<HTMLElement>('img, input[type="image"], a, button, [role="button"], i, span'))
    .filter((el) => within(s, el) && isVisible(el) && !textOf(el) && !isForbidden(el))
    .filter((el) => {
      const r = el.getBoundingClientRect();
      const mid = r.top + r.height / 2;
      return r.left >= last.right - 2 && mid > last.top - 4 && mid < last.bottom + 4;
    });
  return icons.filter((el) => !icons.some((other) => other !== el && el.contains(other)));
}

/**
 * The "+" after `row`: the icon whose markup says add / plus; failing that the
 * blue one; failing that the only icon beside one whose markup says delete.
 * Never one whose markup says delete or that is drawn red.
 */
function addIconFor(row: TextBox[], s: CilSection): HTMLElement | null {
  const icons = iconsAfter(row, s);
  const safe = icons.filter((el) => !DELETE_ICON.test(iconWords(el)) && iconHue(el) !== 'red');
  return safe.find((el) => ADD_ICON.test(iconWords(el)))
    ?? safe.find((el) => iconHue(el) === 'blue')
    ?? (safe.length === 1 && icons.some((el) => DELETE_ICON.test(iconWords(el))) ? safe[0] : null);
}

/**
 * Clicks as the page's own code would. A link like <a href="javascript:addRow()">
 * does nothing when a content script clicks it (Chrome refuses the javascript:
 * address there), so the element is marked and the extension's service worker
 * makes the click in the page's world. Anything else may fall back to a plain
 * click; such a link never does — it would only be refused again.
 */
async function pageClick(el: HTMLElement): Promise<void> {
  const token = Math.random().toString(36).slice(2);
  const scripted = /^\s*javascript:/i.test(el.closest('a')?.getAttribute('href') ?? '');
  el.setAttribute('data-fillpilot-click', token);
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  let answer: unknown;
  try {
    answer = await chrome.runtime.sendMessage({ type: 'fillpilot.pageClick', token });
  } catch (err) {
    answer = `the extension's background did not answer (${err instanceof Error ? err.message : String(err)})`;
  } finally {
    el.removeAttribute('data-fillpilot-click');
  }
  if (answer === 'clicked') return;
  if (!scripted) {
    el.click();
    return;
  }
  throw new StepStopped(`the "+" is a link that runs the site's own script, and the click could not be made in the page (${String(answer)}) — `
    + 'reload FillPilot in chrome://extensions, reload this page, then press Fill again');
}

/** A key event as a keyboard sends it — older pages read keyCode / which / charCode, not key. */
function keyEvent(box: Element, type: 'keydown' | 'keypress' | 'keyup', ch: string): void {
  const upper = ch.toUpperCase().charCodeAt(0);
  const keyCode = type === 'keypress'
    ? ch.charCodeAt(0)
    : /[A-Za-z0-9 ]/.test(ch) ? upper : ({ '-': 189, '.': 190, ',': 188, '/': 191 } as Record<string, number>)[ch] ?? upper;
  const init: KeyboardEventInit & { keyCode?: number; which?: number; charCode?: number } = {
    bubbles: true, cancelable: true, key: ch, keyCode, which: keyCode, charCode: type === 'keypress' ? keyCode : 0,
  };
  box.dispatchEvent(new KeyboardEvent(type, init));
}

/**
 * Focuses a box and types into it key by key, as a person does — pages look a
 * code up or work an amount out from key handlers. While the side panel has
 * the keyboard focus, the page's window does not, and the browser then sends
 * the page no focus or blur at all: those are sent here (and in `leave`).
 */
function typeKeys(box: TextBox, value: string): void {
  box.focus({ preventScroll: true });
  if (!document.hasFocus()) {
    box.dispatchEvent(new FocusEvent('focus'));
    box.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  }
  setNativeValue(box, '');
  let typed = '';
  for (const ch of value) {
    keyEvent(box, 'keydown', ch);
    keyEvent(box, 'keypress', ch);
    typed += ch;
    setNativeValue(box, typed);
    box.dispatchEvent(new InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }));
    keyEvent(box, 'keyup', ch);
  }
  if (!value) box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
}

/** Leaves a box: change, then blur — where many pages look a code up or recalculate. */
function leave(box: TextBox): void {
  box.dispatchEvent(new Event('change', { bubbles: true }));
  if (!document.hasFocus()) {
    box.dispatchEvent(new FocusEvent('blur'));
    box.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  }
  box.blur();
}

/** Types a whole value and leaves the box. → error message, or null when it took. */
function enter(box: TextBox, value: string): string | null {
  typeKeys(box, value);
  leave(box);
  const ok = box.value === value || (value.trim() !== '' && box.value.trim() !== '' && Number(box.value) === Number(value));
  flash(box, ok ? OUTLINE.filled : OUTLINE.failed, 2500);
  return ok ? null : `the page changed the value to "${box.value}"`;
}

/**
 * Types a CIL code and waits for the site to name the item — the proof that it
 * knows the code. A page may offer the code in a list as it is typed (then the
 * entry is picked, as a person would) or look it up when the box is left.
 * → null once named, else what the page did, for the message.
 */
async function enterCilCode(codeBox: TextBox, code: string, named: () => string): Promise<string | null> {
  const appeared: HTMLElement[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) for (const node of Array.from(record.addedNodes)) if (node instanceof HTMLElement) appeared.push(node);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  let picked = '';
  try {
    typeKeys(codeBox, code);
    const offer = await waitFor(() => (named() ? 'named' : findTariffResult(code, appeared, codeBox)), 2500);
    if (offer instanceof HTMLElement) {
      picked = textOf(offer).slice(0, 60);
      press(offer);
      await sleep(PACE.part);
    }
  } finally {
    observer.disconnect();
  }
  leave(codeBox);
  flash(codeBox, OUTLINE.filled, 2500);
  if (await waitFor(() => named(), 8000)) return null;
  return `the site did not fill in the item name for ${code}${picked ? ` after "${picked}" was picked from its list` : ''} (${describeAppeared(appeared)}; `
    + `the page ${document.hasFocus() ? 'had' : 'did not have'} the keyboard focus)`;
}

/** Long names are cut to what the box takes (maxlength), as typing would. */
const fit = (box: TextBox, text: string) => (box.maxLength > 0 ? text.slice(0, box.maxLength) : text);

/** The number in a box ("2,689.00" → 2689), or null when it is empty or not a number. */
function amountIn(box: Control | null | undefined): number | null {
  const text = (box?.value ?? '').replace(/,/g, '').trim();
  const n = Number(text);
  return text && Number.isFinite(n) ? n : null;
}

/** A box holds this text — or its start, where the box cut a long name short. */
function sameText(box: TextBox, text: string): boolean {
  const have = norm(box.value).toLowerCase();
  const want = norm(text).toLowerCase();
  return have === want || (have.length >= 8 && want.startsWith(have));
}

/**
 * Adds one Bill Details row: into the first empty row of its section, or a new
 * one from the "+" after the last row. CGHS rows: the code (the site fills in
 * the name), the quantity, the bill's rate only when the site gives none, the
 * service in Remarks. Unlisted rows: code, name, quantity, rate. A row already
 * entered for this code and service is not added twice.
 */
async function addCilRow(a: Extract<PageAction, { type: 'addCilRow' }>): Promise<{ message: string; warn: boolean; skipped?: boolean }> {
  const where = CIL_SECTION_NAME[a.section];
  const service = (a.section === 'cghs' ? a.remarks : a.name) ?? '';
  const serviceCol = a.section === 'cghs' ? CIL_COL.remarks : CIL_COL.name;

  const read = (s: CilSection | null) => {
    if (!s) throw new StepStopped(`"Category -: ${where}" was not found — open the Bill Details tab on the site, then press Fill again`);
    const odd = s.rows.find((r) => r.length !== CIL_BOXES);
    if (odd) throw new StepStopped(`A "${where}" row has ${odd.length} boxes where ${CIL_BOXES} were expected, so nothing was added (the page layout has been saved for the developer)`);
    return s;
  };
  const s = read(await waitFor(() => cilSection(a.section), 3000));

  const withCode = s.rows.filter((r) => norm(r[CIL_COL.code].value).toUpperCase() === a.code.toUpperCase());
  // A CIL code is one row for the whole bill: any row with it means it is entered.
  if (a.section === 'cghs' && withCode.length) {
    const qty = withCode.map((r) => r[CIL_COL.qty].value.trim() || '?').join(' + ');
    return { message: `${a.code} is already in ${where} (quantity ${qty}; the bill: ${a.qty}) — not added again; check that row`, warn: true, skipped: true };
  }
  if (service && withCode.some((r) => sameText(r[serviceCol], service))) {
    return { message: `${a.code} for "${service.slice(0, 50)}" is already in ${where} — not added again`, warn: true, skipped: true };
  }
  if (withCode.some((r) => !norm(r[serviceCol].value))) {
    return { message: `a ${a.code} row without the service is already in ${where} — not added; check that row against the bill`, warn: true, skipped: true };
  }

  const isEmpty = (r: TextBox[]) => !norm(r[CIL_COL.code].value) && !Number(r[CIL_COL.qty].value);
  let row = s.rows.find(isEmpty);
  if (!row) {
    const last = s.rows[s.rows.length - 1];
    if (!last) throw new StepStopped(`"${where}" has no row to type into, so nothing was added (the page layout has been saved for the developer)`);
    const plus = addIconFor(last, s);
    if (!plus) {
      const seen = iconsAfter(last, s).map((el) => `<${el.tagName.toLowerCase()}> ${iconWords(el) || '(no markup)'} ${iconHue(el) ?? ''}`.trim());
      throw new StepStopped(`The blue "+" after the last "${where}" row was not recognised (icons there: ${seen.join(' | ') || 'none'}), so nothing was added — the page layout has been saved for the developer`);
    }
    const before = s.rows.length;
    await pageClick(plus);
    row = (await waitFor(() => {
      const now = cilSection(a.section);
      return now && now.rows.length > before ? now.rows.find(isEmpty) : null;
    }, 4000)) ?? undefined;
    if (!row) {
      const shown = problemsShown();
      throw new StepStopped(`the blue "+" (<${plus.tagName.toLowerCase()}> ${iconWords(plus) || 'no markup'}) was pressed but no new "${where}" row appeared`
        + `${shown ? ` — the site says: ${shown}` : ''}; the page layout has been saved for the developer`);
    }
    read(cilSection(a.section));
    await sleep(PACE.part);
  }

  const box = (col: number) => row![col];
  if (isLocked(box(CIL_COL.code))) {
    throw new Error(a.section === 'unlisted'
      ? 'the Unlisted Procedures row is locked on the site — tick "Prior approval has already taken" there if it applies, then press Fill again'
      : `the "${where}" row is locked on the site`);
  }

  let e: string | null;
  if (a.section === 'cghs') {
    const notNamed = await enterCilCode(box(CIL_COL.code), a.code, () => norm(box(CIL_COL.name).value));
    if (notNamed) {
      enter(box(CIL_COL.code), '');
      throw new Error(`${notNamed} — the code was cleared again; enter this line yourself`);
    }
  } else {
    e = enter(box(CIL_COL.code), a.code);
    if (e) throw new Error(`Item Code: ${e}`);
  }

  const problems: string[] = [];
  if (a.section === 'unlisted' && a.name) {
    e = enter(box(CIL_COL.name), fit(box(CIL_COL.name), a.name));
    if (e) problems.push(`Item Name: ${e}`);
  }
  await sleep(PACE.part);
  e = enter(box(CIL_COL.qty), String(a.qty));
  if (e) problems.push(`Quantity: ${e}`);

  // CGHS: the site prices its own items — its rate is kept. Typed only when it gives none.
  const rateBox = box(CIL_COL.rate);
  const siteRate = a.section === 'cghs' ? await waitFor(() => ((amountIn(rateBox) ?? 0) > 0 ? amountIn(rateBox) : null), 2000) : null;
  if (siteRate == null) {
    if (a.rate == null) problems.push('Rate: not readable on the bill — type it yourself');
    else if (isLocked(rateBox)) problems.push(`Rate: the box is locked on the site (the bill's rate is ${a.rate})`);
    else {
      e = enter(rateBox, String(a.rate));
      if (e) problems.push(`Rate: ${e}`);
    }
  }
  if (a.remarks) {
    e = enter(box(CIL_COL.remarks), fit(box(CIL_COL.remarks), a.remarks));
    if (e) problems.push(`Remarks: ${e}`);
  }
  if (problems.length) throw new Error(`${a.code} was typed, but ${problems.join('; ')}`);

  const hospital = box(CIL_COL.hospital);
  const siteAmount = await waitFor(() => ((amountIn(hospital) ?? 0) > 0 ? amountIn(hospital) : null), 2000);
  if (siteAmount == null) {
    return { message: `${a.code} × ${a.qty} typed — the site shows no Hospital Amount yet; check the row (the bill: ${a.amount})`, warn: true };
  }
  if (Math.abs(siteAmount - a.amount) > 0.5) {
    return { message: `${a.code} × ${a.qty}: the site's amount is ${siteAmount}${siteRate ? ` at its rate ${siteRate}` : ''}, the bill's is ${a.amount} — check it`, warn: true };
  }
  return { message: `${a.code} × ${a.qty} = ${siteAmount}`, warn: false };
}

/** Boxes on the same line as `label`, after it. */
function boxesBeside(label: HTMLElement): Control[] {
  const r = label.getBoundingClientRect();
  return Array.from(document.querySelectorAll<Control>(CONTROL_SELECTOR))
    .filter((c) => {
      if (!isVisible(c) || !isAfter(label, c)) return false;
      const b = c.getBoundingClientRect();
      const mid = b.top + b.height / 2;
      return mid >= r.top - 6 && mid <= r.bottom + 6;
    })
    .slice(0, 4);
}

const CIL_PHARMACY_LABEL = '^\\s*Pharmacy\\s*Amount\\s*:?\\s*$';
const CIL_GRAND_TOTAL_LABEL = '^\\s*Grand\\s*Total\\s*:?\\s*$';

/**
 * The site's Pharmacy Amount and Grand Total (Hospital Amount column) against
 * the bill. The Grand Total may fall short by exactly what is left for the
 * person (room rent, doctor fees) — that is said, not flagged.
 */
async function checkCilTotals(netAmount: number | null, pharmacy: number | null, notFilled: number): Promise<{ message: string; warn: boolean }> {
  await sleep(PACE.part);
  const problems: string[] = [];
  const fine: string[] = [];

  if (pharmacy != null) {
    const label = formLabel(CIL_PHARMACY_LABEL);
    const site = label ? amountIn(boxesBeside(label)[0]) : null;
    if (site == null) problems.push(`Pharmacy Amount not found on the page (the bill's pharmacy: ${pharmacy})`);
    else if (Math.abs(site - pharmacy) > 1) problems.push(`Pharmacy Amount on the site is ${site}, the bill's pharmacy is ${pharmacy} — check the Pharmacy/Consumable tab`);
    else fine.push(`Pharmacy ${site} matches the bill`);
  }

  const label = formLabel(CIL_GRAND_TOTAL_LABEL);
  const boxes = label ? boxesBeside(label) : [];
  // The Hospital Amount column: the box under that heading, else the one before the last (Entitled Amount).
  const header = textLeaves(rx('^\\s*Hospital\\s*Amount\\s*$'), 40)[0];
  const centre = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.left + r.width / 2;
  };
  const totalBox = header && boxes.length
    ? boxes.reduce((best, b) => (Math.abs(centre(b) - centre(header)) < Math.abs(centre(best) - centre(header)) ? b : best))
    : boxes[boxes.length - 2] ?? boxes[0];
  const site = amountIn(totalBox);
  if (site == null) problems.push('Grand Total not found on the page');
  else if (netAmount != null) {
    const gap = Math.round((netAmount - site) * 100) / 100;
    if (Math.abs(gap) <= 1) fine.push(`Grand Total ${site} = the bill's net amount ${netAmount}`);
    else if (notFilled > 0 && Math.abs(gap - notFilled) <= 1) fine.push(`Grand Total ${site} — with the ${notFilled} left for you (room rent, doctor fees…) it comes to the bill's ${netAmount}`);
    else problems.push(`Grand Total on the site is ${site}, the bill's net amount is ${netAmount} — ${gap} apart${notFilled ? ` (${notFilled} of the bill is left for you to enter)` : ''}; check the rows`);
  }
  return { message: [...problems, ...fine].join('. '), warn: problems.length > 0 };
}

// ------------------------------------------ TGNPDCL Pharmacy tab (upload Excel)

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEET_ACCEPT = /xls|spreadsheet|excel/i;
const UPLOAD_EXCEL = '^\\s*Upload\\s*Excel\\s*$';

/**
 * The open tab's Excel file box: the one beside its visible "Upload Excel"
 * button (the box itself is hidden — the button opens it). The wizard keeps
 * every tab in the page, and Investigations has an Excel upload of its own
 * (#invExcelFile, also taking .xlsx): the pharmacy Excel went into that one
 * on 2026-11-06. So a box counts only in the open tab — another tab's sits in
 * a hidden pane — and only right beside the button; two there is no answer.
 */
function excelFileBox(): HTMLInputElement | null {
  const button = textLeaves(rx(UPLOAD_EXCEL), 40)[0];
  if (!button) return null;
  // A <label for="…"> drawn as the button names its box outright.
  const labelled = button.closest('label')?.control;
  if (labelled instanceof HTMLInputElement && labelled.type === 'file' && !labelled.disabled) return labelled;
  const inOpenTab = (b: HTMLElement) => {
    let up: HTMLElement | null = b.parentElement;
    for (let i = 0; i < 3 && up; i++, up = up.parentElement) if (isVisible(up)) return true;
    return false;
  };
  const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'))
    .filter((b) => !b.disabled && (SHEET_ACCEPT.test(b.accept) || !b.accept.trim()) && inOpenTab(b));
  for (let level = 1; level <= 4; level++) {
    const beside = boxes.filter((b) => near(button, b, level));
    if (beside.length) return beside.length === 1 ? beside[0] : null;
  }
  return null;
}

/** "<input type=file accept=".xlsx" id="x"> in div.card < …" — which box a message is about. */
const describeBox = (box: HTMLInputElement) =>
  `<input type=file${box.accept ? ` accept="${box.accept}"` : ''}${box.id ? ` id="${box.id}"` : ''}${box.name ? ` name="${box.name}"` : ''}> in ${domPath(box).split(' < ').slice(1, 4).join(' < ')}`;

/** The pharmacy table's items (rows with an item's name) and their Rate × Qty added up; null when the table is not there. */
function pharmacyItems(headers: string[]): { count: number; total: number } | null {
  const t = findTable(headers);
  if (!t) return null;
  let count = 0;
  let total = 0;
  for (const row of dataRows(t)) {
    const name = cellControl(t, row, 'Name\\s*of\\s*item');
    if (!name || !norm(name.value)) continue;
    count++;
    const rate = Number(cellControl(t, row, '^Rate$')?.value);
    const qty = Number(cellControl(t, row, '^Qty$')?.value);
    if (Number.isFinite(rate) && Number.isFinite(qty)) total += rate * qty;
  }
  return { count, total: Math.round(total * 100) / 100 };
}

/**
 * Gives the pharmacy bill's Excel to the tab's file box, as a person choosing
 * the file after "Upload Excel" does — that button is never pressed (nothing
 * captioned upload ever is). The site reads the file and fills its table; the
 * table is then counted and added up against the bill. A table that has items
 * already is left alone, so a second Fill never enters them twice.
 */
async function loadPharmacyExcel(a: Extract<PageAction, { type: 'loadPharmacyExcel' }>): Promise<{ message: string; warn: boolean; skipped?: boolean }> {
  // The table may only be drawn once there are items: no table is no items.
  const before = pharmacyItems(a.headers);
  if (before?.count) {
    const same = before.count === a.rows && Math.abs(before.total - a.total) <= 1;
    return {
      message: same
        ? `the table already has the bill's ${a.rows} item(s), ${before.total} — not loaded again`
        : `the table already has ${before.count} item(s) (${before.total}); the bill has ${a.rows} (${a.total}) — nothing was loaded, so nothing goes in twice. Remove those rows on the site and press Fill again, or check them yourself`,
      warn: !same,
      skipped: true,
    };
  }
  const box = excelFileBox();
  if (!box) {
    const others = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]')).map(describeBox);
    throw new Error('No Excel upload box of this tab was found beside its "Upload Excel" button — the site may make it only when that button is pressed, which FillPilot never does'
      + `${others.length ? ` (upload boxes elsewhere on the page, left alone: ${others.join(' | ')})` : ''}. `
      + 'Use "Download Excel" in the panel, then the site\'s "Upload Excel" button; "Copy page structure" shows the developer how the tab is built');
  }

  // What the site writes after taking the file ("Loaded 2 pharmacy items from Excel.") — never a notice that was there before.
  const appeared: HTMLElement[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) if (node instanceof HTMLElement) appeared.push(node);
      if (record.type === 'characterData' && record.target.parentElement) appeared.push(record.target.parentElement);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  let loaded: { count: number; total: number } | null = null;
  let said: HTMLElement | undefined;
  try {
    const bytes = Uint8Array.from(atob(a.base64), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], a.fileName, { type: XLSX_TYPE }));
    box.files = transfer.files;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('change', { bubbles: true }));

    // All the rows, or as many as the site took once it stops adding (it may have a row limit).
    let seen = -1;
    let still = 0;
    loaded = await waitFor(() => {
      const now = pharmacyItems(a.headers);
      if (!now) return null;
      if (now.count >= a.rows) return now;
      still = now.count && now.count === seen ? still + 1 : 0;
      seen = now.count;
      return still >= 20 ? now : null;
    }, 10000) ?? pharmacyItems(a.headers);
    said = textLeaves(/Loaded\s+\d+\s+pharmacy\s+items?/i, 120).find((el) => appeared.some((root) => root.isConnected && (root.contains(el) || el.contains(root))));
  } finally {
    observer.disconnect();
  }
  const siteSays = said ? ` — the site: "${textOf(said)}"` : '';
  if (!loaded?.count) {
    throw new Error(`the Excel was given to ${describeBox(box)}, but no item appeared in the table (${describeAppeared(appeared, 'giving it the file')}). `
      + 'Use "Download Excel" in the panel, then the site\'s "Upload Excel" button; "Copy page structure" shows the developer how the tab is built');
  }
  const problems: string[] = [];
  if (loaded.count !== a.rows) problems.push(`the table shows ${loaded.count} of the bill's ${a.rows} item(s) — check which are missing`);
  if (Math.abs(loaded.total - a.total) > 1) problems.push(`its Rate × Qty come to ${loaded.total}, the bill's rows to ${a.total} — check the table`);
  return { message: `${loaded.count} item(s) loaded, ${loaded.total}${siteSays}${problems.length ? ` — ${problems.join('; ')}` : ''}`, warn: problems.length > 0 };
}

// ------------------------------------- BHEL KareXpert (Upload Bill screen)

/** The calendar a date box opens (ngx-daterangepicker and its kin); its Apply button is inside it. */
const DATE_PICKER = '.md-drppicker, ngx-daterangepicker-material, .daterangepicker, [class*="drppicker" i], [class*="daterangepicker" i], [class*="datepicker" i], .owl-dt-container, mat-datepicker-content';
const PICKER_APPLY = /^\s*(apply|ok|done|set)\s*$/i;

/** The open calendar's Apply / OK button. */
function pickerApply(): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], input[type="button"]'))
    .find((b) => isVisible(b) && PICKER_APPLY.test(textOf(b)) && Boolean(b.closest(DATE_PICKER)) && !isForbidden(b)) ?? null;
}

function escapeKey(box: Element): void {
  for (const type of ['keydown', 'keyup'] as const) {
    box.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape', keyCode: 27, which: 27 } as KeyboardEventInit));
  }
}

/** Chrome's own date boxes (NTPC Sanjeevani): whatever they show, they take yyyy-mm-dd[Thh:mm]. */
const isNativeDate = (box: HTMLInputElement) => box.type === 'date' || box.type === 'datetime-local';

/** "03-11-2026 16:54" (or 03/11/2026) → "2026-11-03T16:54"; the date alone for a date box. Null: no time for a box that needs one. */
function isoOf(value: string, withTime: boolean): string | null {
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(value.trim());
  if (!m) return null;
  const date = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (!withTime) return date;
  return m[4] ? `${date}T${m[4].padStart(2, '0')}:${m[5]}` : null;
}

/**
 * The focus events a person's click gives. box.focus() alone fires none while the person works in the
 * side panel, and NTPC's discharge box hides its "Select date and time" cover only on them (2026-11-17).
 */
function focusEvents(box: HTMLElement, way: 'in' | 'out'): void {
  const [own, bubbling] = way === 'in' ? ['focus', 'focusin'] : ['blur', 'focusout'];
  box.dispatchEvent(new FocusEvent(own, { bubbles: false }));
  box.dispatchEvent(new FocusEvent(bubbling, { bubbles: true }));
}

/** A label the site lays over its date box while the box is empty ("Select date and time", NTPC), still showing. */
function coverOver(box: HTMLInputElement): HTMLElement | null {
  if (!box.id) return null;
  const label = document.querySelector<HTMLElement>(`label[for="${CSS.escape(box.id)}"]`);
  if (!label || !isVisible(label)) return null;
  const a = label.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom ? label : null;
}

/**
 * A date written into Chrome's own date box, with the events a person's choice would give. Looked at
 * again a moment later: a site that empties the box once more (after another box changed) gets it again.
 */
async function setNativeDate(box: HTMLInputElement, field: string, value: string): Promise<{ message: string; warn: boolean }> {
  const iso = isoOf(value, box.type === 'datetime-local');
  if (!iso) throw new Error(`"${readable(field)}" needs a date and a time, and the bill gives "${value}" — pick it in the site's calendar yourself`);
  if (box.value === iso && !coverOver(box)) return { message: `${readable(field)} = ${value} (already on the site)`, warn: false };
  const write = () => {
    box.focus({ preventScroll: true });
    focusEvents(box, 'in');
    setNativeValue(box, iso);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('change', { bubbles: true }));
    box.blur();
    focusEvents(box, 'out');
  };
  write();
  await sleep(700);
  let again = false;
  if (box.value !== iso) {
    again = true;
    write();
    await sleep(700);
  }
  const ok = box.value === iso;
  flash(box, ok ? OUTLINE.filled : OUTLINE.failed, 2500);
  if (!ok) {
    throw new Error(`${value} was given to the date box, but the site ${box.value ? `changed it to "${box.value}"` : 'emptied it again'} — pick the date in the site's calendar yourself`);
  }
  const cover = coverOver(box);
  if (cover) {
    return { message: `${readable(field)} = ${value} is in the box, but the site still shows "${textOf(cover)}" over it — click the box and check the date`, warn: true };
  }
  return { message: `${readable(field)} = ${value}${again ? ' (the site emptied it once; given again)' : ''}`, warn: false };
}

/**
 * A date-and-time box with a calendar: a click opens the calendar, the value is
 * typed key by key (the calendar reads what is typed), then the calendar's Apply
 * — which is what hands the date to the site's form. Without an Apply button the
 * calendar is closed with Escape and the person is asked to check the date.
 */
async function setDateTime(field: string, value: string, id?: string): Promise<{ message: string; warn: boolean }> {
  const found = await waitFor(() => (id ? fieldById(id) : null) ?? findField(field) ?? findField(field, true), 3000);
  if (!(found instanceof HTMLInputElement)) throw new Error(`Field "${readable(field)}" not found on the page — is the bill page open?`);
  const box = found;
  if (box.disabled) {
    // A date box the site keeps locked and fills itself (NTPC's Bill Date, from the discharge date — page structure
    // 2026-11-13): given a moment to open or fill, then what it shows is checked against the bill.
    await waitFor(() => !box.disabled || box.value, 1500);
  }
  if (box.disabled) {
    const shown = box.value;
    const iso = isNativeDate(box) ? isoOf(value, box.type === 'datetime-local') : null;
    flash(box, OUTLINE.focus, 2500);
    if (shown && (shown === iso || norm(shown) === value)) return { message: `${readable(field)} = ${value} (filled by the site)`, warn: false };
    if (shown) return { message: `${readable(field)}: the site filled it with "${shown}" and keeps it locked — the bill says ${value}; check it`, warn: true };
    throw new Error(`"${readable(field)}" is locked on the site and empty — the site may fill it from another box; if it stays empty, tell the developer`);
  }
  if (isNativeDate(box)) return setNativeDate(box, field, value);
  if (norm(box.value) === value) return { message: `${readable(field)} = ${value} (already on the site)`, warn: false };

  press(box);
  await sleep(PACE.part);
  // A text box ("Select date and time") that turns into Chrome's own date box when clicked.
  if (isNativeDate(box)) return setNativeDate(box, field, value);
  typeKeys(box, value);
  await sleep(PACE.part);
  const apply = await waitFor(() => pickerApply(), 1000);
  if (apply) press(apply);
  else escapeKey(box);
  await sleep(PACE.part);
  leave(box);
  await sleep(PACE.part);

  const shown = norm(box.value);
  const date = value.slice(0, 10);
  flash(box, shown.startsWith(date) ? OUTLINE.filled : OUTLINE.failed, 2500);
  if (!shown.startsWith(date)) throw new Error(`${value} was typed, but the box shows "${shown}" — pick the date in the site's calendar yourself`);
  if (shown !== value) return { message: `${readable(field)}: ${value} was typed, the box shows "${shown}" — check the time`, warn: true };
  // KareXpert's calendar has no Apply button: it takes what is typed (the box keeps it, as on 2026-11-11).
  return { message: `${readable(field)} = ${value}${apply ? '' : ' (typed)'}`, warn: false };
}

/** The Bill Details boxes: by the site's ids (page structure, 2026-11-09), else by their labels. */
const BHEL_ID = { serviceType: 'serviceType_code', qty: 'quantity', amount: 'amount', discount: 'discount_amount', remarks: 'remarks' } as const;
const BHEL_LABEL: Record<keyof typeof BHEL_ID, string> = {
  serviceType: '^\\s*Service\\s*Type\\s*\\*?\\s*$',
  qty: '^\\s*Quantity\\s*\\*?\\s*$',
  amount: '^\\s*Amount\\s*\\*?\\s*$',
  discount: '^\\s*Discount\\s*Amount\\s*\\*?\\s*$',
  remarks: '^\\s*Remarks\\s*\\*?\\s*$',
};
const BHEL_NAME: Record<keyof typeof BHEL_ID, string> = { serviceType: 'Service Type', qty: 'Quantity', amount: 'Amount', discount: 'Discount Amount', remarks: 'Remarks' };
/** The rows added so far, listed under Bill Details. */
const BHEL_TABLE = ['Service\\s*Type', 'Amount'];
const BHEL_ADD = /^\s*\+?\s*Add\s*\+?\s*$/i;
const BHEL_TOTAL = '^\\s*Total\\s*Amount\\s*(\\(\\s*Without\\s*GST\\s*\\))?\\s*:?\\s*$';

function bhelBox(key: keyof typeof BHEL_ID): Control | null {
  return fieldById(BHEL_ID[key]) ?? findField(BHEL_LABEL[key]) ?? findField(BHEL_LABEL[key], true);
}

function bhelTable(): { table: HTMLTableElement; headers: string[]; typeColumn: number } | null {
  const t = findTable(BHEL_TABLE);
  if (!t) return null;
  return { ...t, typeColumn: t.headers.findIndex((h) => /service\s*type/i.test(h)) };
}

/** Its rows with data — not a "No records" line spanning the table. */
const bhelRows = (t: { table: HTMLTableElement }) => Array.from(t.table.tBodies).flatMap((b) => Array.from(b.rows)).filter((r) => r.cells.length > 1);

/**
 * The table row of this Service Type — and these Remarks, when given (Other
 * Unlisted Item has a row per bill section). A long remark the table shows cut
 * short still counts.
 */
function bhelRowOf(serviceType: string, remarks?: string): HTMLTableRowElement | null {
  const t = bhelTable();
  if (!t || t.typeColumn < 0) return null;
  const want = norm(serviceType).toLowerCase();
  const remarksColumn = t.headers.findIndex((h) => /remarks/i.test(h));
  const wantRemarks = norm(remarks).toLowerCase();
  const sameRemarks = (r: HTMLTableRowElement) => {
    if (!remarks || remarksColumn < 0) return true;
    const shown = norm(r.cells[remarksColumn]?.textContent).replace(/\.{2,}$/, '').toLowerCase();
    return shown === wantRemarks || (shown.length >= 8 && wantRemarks.startsWith(shown));
  };
  return bhelRows(t).find((r) => norm(r.cells[t.typeColumn]?.textContent).toLowerCase() === want && sameRemarks(r)) ?? null;
}

/** The amount a row shows (its "Submitted Amount", else its first "Amount" column). */
function bhelRowAmount(row: HTMLTableRowElement): number | null {
  const t = bhelTable();
  if (!t) return null;
  const col = [/submitted\s*amount/i, /^amount$/i, /amount/i].map((r) => t.headers.findIndex((h) => r.test(h) && !/discount|gst/i.test(h))).find((i) => i >= 0);
  const text = col == null ? '' : norm(row.cells[col]?.textContent).replace(/[₹,\s]/g, '');
  return text && Number.isFinite(Number(text)) ? Number(text) : null;
}

/** A Billing Summary box (Total Amount, Net Amount): the box under or beside its caption. */
function bhelSummaryAmount(pattern: string): number | null {
  const label = formLabel(pattern);
  return label ? amountIn(controlNextTo(label, 1) ?? controlNextTo(label, 2)) : null;
}

/** The "Add" of Bill Details: the first one after its boxes — Document Upload and Payment Details have their own further down. */
function bhelAddButton(after: Element): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], a, input[type="button"]'))
    .find((el) => isVisible(el) && isAfter(after, el) && BHEL_ADD.test(textOf(el)) && !isForbidden(el)) ?? null;
}

/**
 * Adds one Bill Details row: the Service Type (Service Item and Priority stay
 * empty, as the client asked), Quantity where the site shows it (it hides it for
 * Pharmacy), Amount, Discount 0 and Remarks, then "Add". A Service Type already
 * in the table below (with these Remarks, for Other Unlisted Item) is not added twice.
 */
async function addBhelRow(a: Extract<PageAction, { type: 'addBhelRow' }>): Promise<{ message: string; warn: boolean; skipped?: boolean }> {
  const select = await waitFor(() => {
    const c = bhelBox('serviceType');
    return c instanceof HTMLSelectElement ? c : null;
  }, 3000);
  if (!select) throw new StepStopped('The Bill Details "Service Type" list was not found — open the Upload Bill page on the site, then press Fill again');

  const remarks = a.byRemarks ? a.remarks : undefined;
  const what = a.byRemarks ? `${a.serviceType} "${a.remarks}"` : a.serviceType;
  const present = bhelRowOf(a.serviceType, remarks);
  if (present) {
    const shown = bhelRowAmount(present);
    return {
      message: `a ${what} row is already in Bill Details${shown != null ? ` (${shown})` : ''} — not added again${shown != null && Math.abs(shown - a.amount) > 1 ? `; the bill's amount is ${a.amount}, check that row` : ''}`,
      warn: true,
      skipped: true,
    };
  }

  const chosen = setValue(select, a.serviceType);
  if (chosen) throw new Error(`Service Type "${a.serviceType}": ${chosen}`);
  // The site may load the type's items and reset the boxes below it: let it settle before typing.
  await sleep(PACE.step);

  const problems: string[] = [];
  const typeBox = (key: keyof typeof BHEL_ID, value: string): boolean => {
    const box = bhelBox(key);
    if (!box || box instanceof HTMLSelectElement) {
      problems.push(`${BHEL_NAME[key]}: box not found`);
      return false;
    }
    if (isLocked(box)) {
      if (norm(box.value) === value || (value.trim() && Number(box.value) === Number(value))) return true;
      problems.push(`${BHEL_NAME[key]}: locked on the site (it shows "${box.value}")`);
      return false;
    }
    const e = enter(box, value);
    if (e) problems.push(`${BHEL_NAME[key]}: ${e}`);
    return !e;
  };
  // Quantity only where the site shows it for this type — by its id, so another "Quantity" on the page is never typed into.
  if (fieldById(BHEL_ID.qty)) typeBox('qty', String(a.qty));
  if (!typeBox('amount', String(a.amount))) {
    throw new Error(`${what} was chosen, but ${problems.join('; ')} — nothing was added; enter this row yourself`);
  }
  const discount = bhelBox('discount');
  if (discount && !(discount instanceof HTMLSelectElement) && amountIn(discount) !== 0) typeBox('discount', '0');
  // Other Unlisted Item lists several section names: cut to what the box takes, as typing would.
  const remarksBox = bhelBox('remarks');
  const remarksText = remarksBox && !(remarksBox instanceof HTMLSelectElement) ? fit(remarksBox, a.remarks) : a.remarks;
  typeBox('remarks', remarksText);
  if (remarksText.length < a.remarks.length) problems.push(`Remarks: the site takes ${remarksText.length} characters, so it reads "${remarksText}"`);
  await sleep(PACE.part);

  const anchor = bhelBox('remarks') ?? bhelBox('amount') ?? select;
  const add = bhelAddButton(anchor);
  if (!add) throw new StepStopped('The "Add" button of Bill Details was not found after its boxes, so nothing was added (the page layout has been saved for the developer)');
  const before = bhelTable();
  const rowsBefore = before ? bhelRows(before).length : 0;
  const totalBefore = bhelSummaryAmount(BHEL_TOTAL);
  press(add);
  const added = await waitFor(() => {
    if (bhelRowOf(a.serviceType, remarks)) return 'row';
    const t = bhelTable();
    if (t && bhelRows(t).length > rowsBefore) return 'row';
    const total = bhelSummaryAmount(BHEL_TOTAL);
    return total != null && totalBefore != null && Math.abs(total - totalBefore - a.amount) <= 1 ? 'total' : null;
  }, 5000);
  if (!added) {
    const shown = problemsShown();
    throw new Error(`"Add" was pressed but no ${what} row appeared${shown ? ` — the site says: ${shown}` : ''}; check Bill Details on the site`);
  }
  const row = bhelRowOf(a.serviceType, remarks);
  const shownAmount = row ? bhelRowAmount(row) : null;
  if (shownAmount != null && Math.abs(shownAmount - a.amount) > 1) problems.push(`the row shows ${shownAmount}, the bill's amount is ${a.amount}`);
  return {
    message: `${what} ${a.amount} added${problems.length ? ` — but ${problems.join('; ')}` : ''}`,
    warn: problems.length > 0,
  };
}

/** Billing Summary's Total Amount against the rows filled and the bill. A shortfall of exactly what is left for the person is said, not flagged. */
async function checkBhelTotals(rowsTotal: number, netAmount: number | null, notFilled: number): Promise<{ message: string; warn: boolean }> {
  await sleep(PACE.part);
  const site = bhelSummaryAmount(BHEL_TOTAL);
  if (site == null) return { message: 'Total Amount (Billing Summary) not found on the page — compare it with the bill yourself', warn: true };
  if (netAmount != null && Math.abs(site - netAmount) <= 1) return { message: `Total Amount ${site} = the bill's net amount ${netAmount}`, warn: false };
  if (Math.abs(site - rowsTotal) <= 1) {
    if (notFilled > 0) return { message: `Total Amount ${site} = the rows filled; ${notFilled} of the bill is left for you to add (listed in the panel)`, warn: true };
    return { message: `Total Amount ${site} = the rows filled${netAmount != null ? ` (the bill's net amount is ${netAmount}: each row is rounded to the rupee)` : ''}`, warn: false };
  }
  return {
    message: `Total Amount on the site is ${site}; the rows filled come to ${rowsTotal}${netAmount != null ? ` and the bill's net amount is ${netAmount}` : ''} — check the Bill Details rows`,
    warn: true,
  };
}

// ------------------------------- POWERGRID PRANIT (SAP Web Dynpro, Bill details)

/**
 * SAP Web Dynpro sends each change to its server and redraws the page: waits until the
 * page has been still for `quiet` ms — at most `max` (POWERGRID's srm.powergrid.in, 2026-12-01).
 */
function settle(quiet = 500, max = 10000): Promise<void> {
  return new Promise((resolve) => {
    let timer = 0;
    const finish = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      window.clearTimeout(cap);
      resolve();
    };
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(finish, quiet);
    });
    const cap = window.setTimeout(finish, max);
    timer = window.setTimeout(finish, quiet);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
}

/**
 * A box of the Bill details, typed as a person types it — after SAP's last redraw, and
 * looked at again after the one this change sets off: SAP may rewrite or refuse a value.
 */
async function setSapField(field: string, value: string): Promise<{ message: string; warn: boolean }> {
  await settle();
  const message = await setField(field, value, undefined, false, true);
  await settle();
  const box = findField(field) ?? findField(field, true);
  const shown = box && !(box instanceof HTMLSelectElement) ? norm(box.value) : null;
  if (shown === null || shown === value) return { message, warn: false };
  const said = problemsShown();
  if (!shown) throw new Error(`${value} was typed, but the site emptied "${readable(field)}"${said ? ` — it says: ${said}` : ''}; enter it yourself`);
  return { message: `${readable(field)}: ${value} was typed, the site shows "${shown}"${said ? ` — it says: ${said}` : ''}; check it`, warn: true };
}

/** The bill lines table's columns, by where their headings sit — SAP's table keeps its headings apart from its rows. */
const SAP_COLUMN = {
  type: '^\\s*Document\\s*type\\s*$',
  total: '^\\s*Total\\s*Amount\\b',
  discount: '^\\s*Discount\\s*in\\s*Amount\\s*$',
  paid: '^\\s*Paid\\s*by\\s*Employee\\s*$',
} as const;
type SapColumn = keyof typeof SAP_COLUMN;

/** Each column heading's place on the page now, or null when the table is not showing. */
function sapColumns(): Record<SapColumn, DOMRect> | null {
  const out: Partial<Record<SapColumn, DOMRect>> = {};
  for (const [key, pattern] of Object.entries(SAP_COLUMN) as [SapColumn, string][]) {
    const heading = textLeaves(rx(pattern), 60).find((el) => !el.closest('[role="listbox"]'));
    if (!heading) return null;
    out[key] = heading.getBoundingClientRect();
  }
  return out as Record<SapColumn, DOMRect>;
}

const centreX = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.left + r.width / 2;
};
const underColumn = (el: Element, column: DOMRect) => centreX(el) >= column.left - 2 && centreX(el) <= column.right + 2;

interface SapLine {
  row: HTMLTableRowElement;
  /** The Document type box: SAP's dropdown, a locked input showing the chosen type. */
  type: HTMLInputElement;
}

/** The bill lines on the page: the rows below the headings that have a Document type box. */
function sapLines(cols = sapColumns()): SapLine[] {
  if (!cols) return [];
  const lines: SapLine[] = [];
  for (const box of Array.from(document.querySelectorAll<HTMLInputElement>('input'))) {
    if (!isVisible(box) || box.getBoundingClientRect().top < cols.type.bottom - 2 || !underColumn(box, cols.type)) continue;
    const row = box.closest('tr');
    if (row && !lines.some((l) => l.row === row)) lines.push({ row, type: box });
  }
  return lines;
}

/** "Total Room C…" shows a long type cut short; the box holds it whole, or its start. */
const isType = (line: SapLine, documentType: string) => sameText(line.type, documentType);

/** The line's box under a column (null when SAP has not drawn one there yet). */
function sapCell(line: SapLine, column: DOMRect): HTMLInputElement | null {
  return Array.from(line.row.querySelectorAll<HTMLInputElement>('input')).find((b) => isVisible(b) && underColumn(b, column)) ?? null;
}

/** The option of an open dropdown list with exactly this text — in SAP's list popup where there is one. */
function sapOption(option: string): HTMLElement | null {
  const want = new RegExp(`^\\s*${option.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
  const hits = textLeaves(want, 80).filter((el) => !el.closest('tr') || Boolean(el.closest('[role="listbox"], [class*="istbox" i], [class*="opup" i]')));
  const inList = hits.find((el) => el.closest('[role="listbox"], [role="option"], [class*="istbox" i], [class*="opup" i]'));
  return inList ?? hits[0] ?? null;
}

/** Opens SAP's dropdown (its box, else the arrow beside it) and picks the option, as a person clicks it. */
async function chooseSapOption(box: HTMLInputElement, option: string): Promise<void> {
  press(box);
  let item = await waitFor(() => sapOption(option), 2500);
  if (!item) {
    // The arrow: the clickable thing right after the box in its cell.
    const cell = box.closest('td') ?? box.parentElement;
    const arrow = Array.from(cell?.querySelectorAll<HTMLElement>('span, div, img, a') ?? [])
      .find((el) => el !== box && !el.contains(box) && isVisible(el) && (box.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) > 0);
    if (arrow) {
      press(arrow);
      item = await waitFor(() => sapOption(option), 2500);
    }
  }
  if (!item) {
    escapeKey(box);
    throw new Error(`the Document type list did not open, or it has no "${option}" — choose it yourself`);
  }
  item.scrollIntoView({ block: 'nearest' });
  press(item);
  await settle();
}

/** Types an amount into the line's box under `column` and waits for SAP's redraw. → a problem, or null. */
async function typeSapAmount(documentType: string, column: SapColumn, value: number): Promise<string | null> {
  const name = { type: 'Document type', total: 'Total Amount', discount: 'Discount in Amount', paid: 'Paid by Employee' }[column];
  const find = () => {
    const cols = sapColumns();
    const line = cols ? sapLines(cols).find((l) => isType(l, documentType)) : undefined;
    return cols && line ? sapCell(line, cols[column]) : null;
  };
  const box = await waitFor(find, 3000);
  if (!box) return `${name}: box not found in the ${documentType} line`;
  if (amountIn(box) === value) return null;
  if (isLocked(box)) return `${name}: locked on the site (it shows "${box.value}")`;
  typeKeys(box, String(value));
  leave(box);
  await settle();
  const after = find();
  const shown = amountIn(after);
  flash(after ?? box, shown === value ? OUTLINE.filled : OUTLINE.failed, 2500);
  return shown === value ? null : `${name}: ${value} was typed, the site shows "${after?.value ?? ''}"`;
}

/**
 * One bill line: a Document type and its Total Amount, Discount 0 and Paid by Employee 0. Into an
 * empty line on the page, else a new one from "Add line". A line of this type already on the page
 * gets the amount when it shows 0 (the site can list types with 0.00); one with another amount is left alone.
 */
async function addSapRow(a: Extract<PageAction, { type: 'addSapRow' }>): Promise<{ message: string; warn: boolean; skipped?: boolean }> {
  await settle();
  const cols = await waitFor(() => sapColumns(), 3000);
  if (!cols) throw new StepStopped('The bill lines table ("Document type") was not found — open the patient\'s request so its Bill details show, then press Fill again');

  let line = sapLines(cols).find((l) => isType(l, a.documentType));
  let added = false;
  if (line) {
    const shown = amountIn(sapCell(line, cols.total));
    if (shown === a.amount) return { message: `a ${a.documentType} line with ${a.amount} is already there — not added again`, warn: false, skipped: true };
    if (shown) {
      return { message: `a ${a.documentType} line is already there with ${shown}; the bill's amount is ${a.amount} — check that line`, warn: true, skipped: true };
    }
  } else {
    line = sapLines(cols).find((l) => !norm(l.type.value));
    if (!line) {
      const add = findClickable('^\\s*Add\\s*line\\s*$');
      if (!add) throw new StepStopped('"Add line" was not found below the bill lines (the page layout has been saved for the developer)');
      const before = sapLines(cols).length;
      press(add);
      await settle();
      line = (await waitFor(() => {
        const now = sapLines();
        return now.length > before ? now.find((l) => !norm(l.type.value)) : null;
      }, 5000)) ?? undefined;
      if (!line) {
        const said = problemsShown();
        throw new Error(`"Add line" was pressed but no new line appeared${said ? ` — the site says: ${said}` : ''}; add this line yourself`);
      }
    }
    await chooseSapOption(line.type, a.documentType);
    const chosen = await waitFor(() => sapLines().find((l) => isType(l, a.documentType)), 4000);
    if (!chosen) {
      const said = problemsShown();
      throw new Error(`"${a.documentType}" was picked, but the line does not show it${said ? ` — the site says: ${said}` : ''}; choose it yourself`);
    }
    added = true;
  }

  const problems = [await typeSapAmount(a.documentType, 'total', a.amount)].filter((p): p is string => Boolean(p));
  if (problems.length) throw new Error(`${a.documentType} ${added ? 'was chosen' : 'is there'}, but ${problems.join('; ')} — enter its amount yourself`);
  for (const column of ['discount', 'paid'] as const) {
    const p = await typeSapAmount(a.documentType, column, 0);
    if (p) problems.push(p);
  }
  return {
    message: `${a.documentType} ${a.amount} ${added ? 'added' : 'entered in its line'}${problems.length ? ` — but ${problems.join('; ')}` : ''}`,
    warn: problems.length > 0,
  };
}

/** Invoice Amount, which the site adds up from the lines, against the lines filled. */
async function checkSapTotal(rowsTotal: number): Promise<{ message: string; warn: boolean }> {
  await settle();
  const caption = textLeaves(rx('^\\s*Invoice\\s*Amount\\s*:?\\s*$'), 40)[0];
  const shown = caption ? valueAfterCaption(caption) : null;
  const site = shown ? Number(shown.replace(/,/g, '')) : NaN;
  if (!Number.isFinite(site)) return { message: 'Invoice Amount not found on the page — compare it with the bill yourself', warn: true };
  if (Math.abs(site - rowsTotal) <= 0.01) return { message: `Invoice Amount ${site} = the lines filled`, warn: false };
  if (site === 0) return { message: `Invoice Amount still shows 0.00 — the site may add it up on Review; it should come to ${rowsTotal}`, warn: false };
  return { message: `Invoice Amount on the site is ${site}; the lines filled come to ${rowsTotal} — check the lines`, warn: true };
}

/** The text printed after a caption in its row ("Patient Name : T Anil Kumar") — null when there is none. */
function valueAfterCaption(caption: Element): string | null {
  const row = caption.closest('tr') ?? caption.parentElement?.parentElement ?? null;
  if (!row) return null;
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let past = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (caption.contains(node)) {
      past = true;
      continue;
    }
    if (!past) continue;
    const text = norm(node.textContent);
    if (text) return /:\s*$/.test(text) ? null : text;
  }
  return null;
}

// --------------------- TG GENCO Hospital CC Billing App (SAP Fiori / UI5, erp.tggenco.com)
//
// The app keeps its screens in one page: Hospital Billing Details, with an Investigation page
// (its own address, #…/Investigation/<card no>) and the Room Rent and Pharmacy dialogs over it.
// Its boxes are SAP's: an <input> inside SAP's own wrapper, with grey hint text ("Enter Bill
// Number") and a caption SAP ties to it (aria-labelledby); its dropdowns are SAP's Select — a
// box with role="combobox" that opens a list of role="option" items. Every change goes through
// SAP's own handlers (focus, typing, change, leaving the box), as for a person. The dialogs are
// closed with Save and Continue or Cancel, and Investigation is kept with Save All: never here.

/** SAP draws its icons as characters of an icon font: not words. */
const shownText = (el: Element) => norm((el instanceof HTMLInputElement ? el.value : el.textContent || '').replace(/[\uE000-\uF8FF]/g, ''));

/** The dialog in front (SAP's Dialog: role="dialog"), or null when none is open. */
function tgDialog(): HTMLElement | null {
  const open = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')).filter(isVisible);
  return open[open.length - 1] ?? null;
}

/** A dialog's title: the text its aria-labelledby names, else its header's. */
function tgDialogTitle(dialog: HTMLElement): string {
  const named = (dialog.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => (id ? shownText(document.getElementById(id) ?? document.createElement('i')) : '')).filter(Boolean);
  if (named.length) return named.join(' ').slice(0, 60);
  const head = dialog.querySelector('header, h1, h2, [class*="Title" i]');
  return head ? shownText(head).slice(0, 60) : '';
}

/** A button by its whole caption (SAP's buttons are real <button>s, their icon a font character). */
function tgButton(caption: string, scope: ParentNode = document): HTMLElement | null {
  const r = rx(`^\\s*${caption}\\s*$`);
  return Array.from(scope.querySelectorAll<HTMLElement>('button, [role="button"]'))
    .find((b) => isVisible(b) && r.test(shownText(b)) && !isForbidden(b) && !(b.getAttribute('aria-disabled') === 'true' || (b as HTMLButtonElement).disabled)) ?? null;
}

/** The boxes in `root`, without those of a dialog when `root` is the page. */
function tgBoxes(root: ParentNode): HTMLInputElement[] {
  return Array.from(root.querySelectorAll<HTMLInputElement>('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=button])'))
    .filter((b) => isVisible(b) && (root !== document || !b.closest('[role="dialog"], [role="alertdialog"]')));
}

/** The captions SAP ties to a box: aria-labelledby, and a <label for> its own id or its wrapper's. */
function tgCaptions(box: HTMLInputElement): string[] {
  const ids = (box.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
  const own = box.id.replace(/-inner$/, '');
  const labels = [box.id, own].filter(Boolean).map((id) => document.querySelector(`label[for="${CSS.escape(id)}"]`));
  return [...ids.map((id) => document.getElementById(id)), ...labels].filter((el): el is HTMLElement => Boolean(el)).map((el) => shownText(el));
}

/**
 * A box by its grey hint text, its caption, or the caption printed just before it — in `root`.
 * `locked` takes a read-only box too (the totals the site works out).
 */
function tgField(pattern: string, root: ParentNode, locked = false): HTMLInputElement | null {
  const r = rx(pattern);
  const boxes = tgBoxes(root).filter((b) => locked || !(b.readOnly || b.disabled));
  const hit = boxes.find((b) => r.test(norm(b.getAttribute('placeholder')))) ?? boxes.find((b) => tgCaptions(b).some((t) => r.test(t)));
  if (hit) return hit;
  const captions = Array.from(root.querySelectorAll<HTMLElement>('label, span, bdi, div'))
    .filter((el) => isVisible(el) && !el.querySelector('input') && shownText(el).length < 60 && r.test(shownText(el)))
    .filter((el) => root !== document || !el.closest('[role="dialog"], [role="alertdialog"]'));
  for (let level = 1; level <= 4; level++) {
    for (const c of captions) {
      let block: Element | null = c;
      for (let i = 0; i < level && block; i++) block = block.parentElement;
      const box = block ? boxes.find((b) => block!.contains(b) && Boolean(c.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)) : undefined;
      if (box) return box;
    }
  }
  return null;
}

/**
 * A click as the mouse makes it, at the middle of `el`: SAP turns mousedown + mouseup on the same spot
 * into its own "tap", which its buttons, dropdowns and lists act on. Refused for save / submit / cancel.
 */
function tgPress(el: HTMLElement): void {
  const caption = clickCaptions(el).find((c) => FORBIDDEN_CLICK.test(c));
  if (caption) throw new Error(`Refused to click "${caption}" — the extension never saves, submits or removes.`);
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const r = el.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
  if (typeof PointerEvent === 'function') el.dispatchEvent(new PointerEvent('pointerdown', { ...at, buttons: 1, pointerType: 'mouse', isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
  if (typeof PointerEvent === 'function') el.dispatchEvent(new PointerEvent('pointerup', { ...at, buttons: 0, pointerType: 'mouse', isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mouseup', { ...at, buttons: 0 }));
  el.dispatchEvent(new MouseEvent('click', { ...at, buttons: 0, detail: 1 }));
}

/**
 * Presses one of SAP's buttons once: a plain click first — the full mouse press (tgPress) counted twice on
 * "Add Row", which added two rows (first live run, 2026-12-17) — and the full press only when the click did
 * nothing. → what `done` finds once the press took effect, or null.
 */
async function tgClick<T>(button: HTMLElement, done: () => T | null | undefined | false, timeout: number): Promise<T | null> {
  const caption = clickCaptions(button).find((c) => FORBIDDEN_CLICK.test(c));
  if (caption) throw new Error(`Refused to click "${caption}" — the extension never saves, submits or removes.`);
  button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  button.click();
  // Long enough for a slow screen: a second press on a page already moving on could open it twice.
  const took = await waitFor(done, Math.min(timeout, 5000));
  if (took) return took;
  tgPress(button);
  return waitFor(done, timeout);
}

/** "26,423.22" and "26423.22" are the same amount. */
const sameShown = (shown: string, typed: string) => {
  if (shown === typed) return true;
  const a = Number(shown.replace(/,/g, ''));
  const b = Number(typed.replace(/,/g, ''));
  return shown.trim() !== '' && typed.trim() !== '' && Number.isFinite(a) && Number.isFinite(b) && a === b;
};

/** Enter in a box, as the keyboard sends it — SAP looks a code up on it. */
function enterKey(box: HTMLElement): void {
  for (const type of ['keydown', 'keyup'] as const) {
    box.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13 } as KeyboardEventInit));
  }
}

/** Types into one of SAP's boxes and leaves it, then waits for SAP. → what the box shows afterwards. */
async function tgType(box: HTMLInputElement, value: string, withEnter = false): Promise<string> {
  box.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  typeKeys(box, value);
  if (withEnter) enterKey(box);
  leave(box);
  await settle(300, 4000);
  return norm(box.value);
}

/** SAP marks a box it refuses (a date it cannot read): aria-invalid, or its error look. */
const tgRefused = (box: HTMLInputElement) =>
  box.getAttribute('aria-invalid') === 'true' || Boolean(box.closest('[class*="ErrorState" i], [class*="sapMInputBaseContentWrapperError"]'));

/** The same date written the ways SAP's date boxes may take it: dd/mm/yyyy first (as the site shows dates). */
function dateForms(value: string): string[] {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!m) return [value];
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1];
  return [value, `${m[1]}.${m[2]}.${m[3]}`, `${m[1]}-${m[2]}-${m[3]}`, `${month} ${Number(m[1])}, ${m[3]}`];
}

/** The dialog that is open must be this one (by its title) — or none, for the page. */
function tgScope(scope: 'dialog' | 'page'): ParentNode {
  const dialog = tgDialog();
  if (scope === 'dialog') {
    if (!dialog) throw new StepStopped('The dialog is not open — press Fill again, so FillPilot opens it');
    return dialog;
  }
  if (dialog) {
    throw new StepStopped(`The "${tgDialogTitle(dialog) || 'dialog'}" is open over the page — finish it (Save and Continue) or close it (Cancel) yourself, then press Fill again`);
  }
  return document;
}

/** A box of the open dialog or of the page, typed and left as a person does; a date tried in SAP's other ways when refused. */
async function tgSetField(a: Extract<PageAction, { type: 'tgField' }>): Promise<{ message: string; warn: boolean }> {
  await settle(300, 4000);
  const root = tgScope(a.scope);
  const box = await waitFor(() => tgField(a.field, root), 3000);
  if (!box) {
    const locked = tgField(a.field, root, true);
    if (locked) throw new Error(`"${readable(a.field)}" is locked on the site (it shows "${locked.value}") — enter it yourself if it is wrong`);
    throw new StepStopped(`"${readable(a.field)}" was not found ${a.scope === 'dialog' ? 'in the dialog' : 'on the page'} (the page layout has been saved for the developer)`);
  }
  if (sameShown(norm(box.value), a.value) && !tgRefused(box)) return { message: `${readable(a.field)}: ${a.value} is there already`, warn: false };
  const forms = dateForms(a.value);
  for (const [i, form] of forms.entries()) {
    const shown = await tgType(box, form);
    if (shown && !tgRefused(box)) {
      flash(box, OUTLINE.filled, 2500);
      if (i > 0) return { message: `${readable(a.field)}: the site did not take ${a.value}, it took ${form} — check it shows ${a.value}`, warn: true };
      if (!sameShown(shown, form)) return { message: `${readable(a.field)}: ${form} was typed, the site shows "${shown}" — check it`, warn: true };
      return { message: `${readable(a.field)} = ${form}`, warn: false };
    }
    if (forms.length === 1) break;
  }
  flash(box, OUTLINE.failed, 2500);
  const said = problemsShown();
  throw new Error(`${a.value} was typed, but the site did not take it in "${readable(a.field)}"${said ? ` — it says: ${said}` : ''}; enter it yourself`);
}

/** SAP's dropdown: its Select (a box with role="combobox", or SAP's own class), or a ComboBox's typing box. */
const isTgSelect = (el: Element) => el.getAttribute('role') === 'combobox' || /(^|\s)sapMSlt(\s|$)/.test(typeof el.className === 'string' ? el.className : '');
const TG_SELECTS = '[role="combobox"], .sapMSlt';

/**
 * The option a dropdown shows: SAP's label inside the box, not the hidden helper text it keeps there too
 * (for screen readers), which would make "CGHS" read as "CGHS Select" and look like another option.
 */
function tgChosen(select: HTMLElement): string {
  if (select instanceof HTMLInputElement) return norm(select.value);
  const label = select.querySelector<HTMLElement>('.sapMSltLabel, [id$="-label"], [class*="SltLabel" i]');
  if (label) return shownText(label);
  const shown = Array.from(select.querySelectorAll<HTMLElement>('*'))
    .filter((el) => !el.children.length && isVisible(el))
    .map((el) => shownText(el))
    .filter(Boolean);
  return norm(shown.join(' ')) || shownText(select);
}

/** The dropdown shows this option (case aside; a word SAP adds after it does not count). */
const showsOption = (select: HTMLElement, option: string) => {
  const shown = tgChosen(select).toLowerCase();
  const want = option.toLowerCase();
  return shown === want || shown.startsWith(`${want} `);
};

/** The open list's options — never the text shown in a dropdown's own box. */
const tgOptions = (owner: Element): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="option"], li'))
    .filter((el) => isVisible(el) && !owner.contains(el))
    .filter((el) => el.closest('[role="listbox"], [class*="SelectList" i], [class*="Popover" i], [class*="Picker" i]') || el.getAttribute('role') === 'option');

/** The open list's option with exactly this text. */
function tgOption(option: string, owner: Element): HTMLElement | null {
  const want = new RegExp(`^\\s*${escapeRx(option)}\\s*$`, 'i');
  return tgOptions(owner).find((el) => want.test(shownText(el))) ?? null;
}

/** Opens SAP's dropdown and picks the option, as a person clicks it; F4 (SAP's "open the list") when a click does not open it. */
async function tgChoose(select: HTMLElement, option: string, what: string): Promise<void> {
  if (showsOption(select, option)) return;
  if (select instanceof HTMLInputElement) {
    // A ComboBox: the option typed, Enter takes it.
    const shown = await tgType(select, option, true);
    if (shown.toLowerCase() !== option.toLowerCase() || tgRefused(select)) throw new Error(`"${option}" was typed in ${what}, but it shows "${shown}" — choose it yourself`);
    return;
  }
  select.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  tgPress(select);
  let item = await waitFor(() => tgOption(option, select), 2000);
  if (!item) {
    select.focus({ preventScroll: true });
    for (const type of ['keydown', 'keyup'] as const) {
      select.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, key: 'F4', code: 'F4', keyCode: 115, which: 115 } as KeyboardEventInit));
    }
    item = await waitFor(() => tgOption(option, select), 2000);
  }
  if (!item) {
    const offered = [...new Set(tgOptions(select).map((el) => shownText(el)).filter(Boolean))].slice(0, 12);
    escapeKey(select);
    throw new Error(offered.length
      ? `the ${what} list has no "${option}" (it offers ${offered.join(', ')}) — choose it yourself`
      : `the ${what} list did not open — choose "${option}" yourself`);
  }
  item.scrollIntoView({ block: 'nearest' });
  tgPress(item);
  await settle(300, 4000);
  // SAP may have drawn the dropdown anew, under the same id.
  const now = () => (select.isConnected || !select.id ? select : document.getElementById(select.id) ?? select);
  if (!(await waitFor(() => showsOption(now(), option), 2000))) {
    throw new Error(`"${option}" was picked in ${what}, but it shows "${tgChosen(now())}" — choose it yourself`);
  }
}

/**
 * A table's columns, from their headings: each runs from its heading's left edge to the next heading's.
 * SAP may draw headings apart from the rows, so rows are matched to columns by where they sit.
 */
function tgColumns<K extends string>(headings: Record<K, string>, root: ParentNode, optional: K[] = []): Record<K, { left: number; right: number; bottom: number }> | null {
  const found: { key: K; left: number; bottom: number }[] = [];
  for (const [key, pattern] of Object.entries(headings) as [K, string][]) {
    const leaf = textLeaves(rx(pattern), 40).find((el) => (root === document ? !el.closest('[role="dialog"], [role="alertdialog"]') : (root as Element).contains(el))
      && !el.closest('[role="listbox"], [role="option"]'));
    if (!leaf) {
      if (optional.includes(key)) continue;
      return null;
    }
    const cell = leaf.closest('th, [role="columnheader"]') ?? leaf;
    const rect = cell.getBoundingClientRect();
    found.push({ key, left: rect.left, bottom: rect.bottom });
  }
  found.sort((a, b) => a.left - b.left);
  const out = {} as Record<K, { left: number; right: number; bottom: number }>;
  found.forEach((c, i) => { out[c.key] = { left: c.left - 4, right: (found[i + 1]?.left ?? Infinity) - 4, bottom: c.bottom }; });
  return out;
}

const centreY = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.top + r.height / 2;
};
const inColumn = (el: Element, c: { left: number; right: number; bottom: number }) => centreX(el) >= c.left && centreX(el) < c.right && el.getBoundingClientRect().top >= c.bottom - 2;
const sameLine = (a: Element, b: Element) => Math.abs(centreY(a) - centreY(b)) <= Math.max(10, a.getBoundingClientRect().height / 2);

/** What a cell shows: its box's value, else its text. */
const cellText = (el: Element | null) => (el ? shownText(el) : '');

const TG_INVESTIGATION = {
  sno: '^\\s*S\\.?\\s*No\\.?\\s*$', type: '^\\s*Tariff\\s*Type\\s*$', bill: '^\\s*Bill\\s*No\\.?\\s*$', qty: '^\\s*Qty\\.?\\s*$', code: '^\\s*O\\s*Code\\s*$',
  desc: '^\\s*Injury\\s*Description\\s*$', amount: '^\\s*Hosp\\.?\\s*Bill\\s*Amount\\s*$', rate: '^\\s*Tariff\\s*Rate\\s*$', utr: '^\\s*UTR\\s*$',
} as const;
type TgInvColumn = keyof typeof TG_INVESTIGATION;
const tgInvColumns = () => tgColumns(TG_INVESTIGATION, document, ['sno', 'rate', 'utr']);

interface TgInvLine {
  code: HTMLInputElement;
  type: HTMLElement | null;
  bill: HTMLInputElement | null;
  qty: HTMLInputElement | null;
  desc: HTMLElement | null;
  amount: HTMLElement | null;
}

/** The Investigation rows on the page: one per OCode box, with the row's other boxes beside it. */
function tgInvLines(cols = tgInvColumns()): TgInvLine[] {
  if (!cols) return [];
  const boxes = tgBoxes(document);
  const selects = Array.from(document.querySelectorAll<HTMLElement>(TG_SELECTS)).filter((el) => isVisible(el) && isTgSelect(el));
  const texts = Array.from(document.querySelectorAll<HTMLElement>('span, bdi, div')).filter((el) => isVisible(el) && !el.children.length);
  const under = <T extends Element>(list: T[], column: TgInvColumn, code: Element) => list.find((el) => inColumn(el, cols[column]) && sameLine(el, code)) ?? null;
  return boxes
    .filter((b) => inColumn(b, cols.code))
    .sort((a, b) => centreY(a) - centreY(b))
    .map((code) => ({
      code,
      type: under(selects, 'type', code) ?? under(boxes, 'type', code),
      bill: under(boxes, 'bill', code),
      qty: under(boxes, 'qty', code),
      desc: under(boxes, 'desc', code) ?? under(texts, 'desc', code),
      amount: under(boxes, 'amount', code) ?? under(texts, 'amount', code),
    }));
}

/** A number a box or cell shows ("61050.00", "6,105.00") — null when none. */
function tgAmount(el: HTMLElement | null): number | null {
  const t = cellText(el).replace(/,/g, '');
  const n = Number(t);
  return t && Number.isFinite(n) ? n : null;
}

/** One Investigation row: Tariff Type, Bill No., Qty, then OCode — after which the site looks the code up in that tariff. */
async function tgInvestigationRow(a: Extract<PageAction, { type: 'tgInvestigationRow' }>): Promise<{ message: string; warn: boolean; skipped?: boolean }> {
  await settle(300, 4000);
  tgScope('page');
  const cols = await waitFor(() => tgInvColumns(), 4000);
  if (!cols) throw new StepStopped('The Investigation Line Items table was not found — open Investigation, then press Fill again');
  const code = a.code.toUpperCase();

  const there = tgInvLines(cols).find((l) => norm(l.code.value).toUpperCase() === code);
  const otherType = (l: TgInvLine) => Boolean(l.type && isTgSelect(l.type) && !showsOption(l.type, a.tariffType));
  if (there) {
    // The same code under another Tariff Type is another item at another price: the person settles it.
    if (otherType(there)) {
      flash(there.code, OUTLINE.failed, 2500);
      return { message: `${code} is there already under Tariff Type "${tgChosen(there.type!)}", not ${a.tariffType} — correct that row yourself`, warn: true, skipped: true };
    }
    const qty = amountIn(there.qty);
    if (qty === a.qty) return { message: `${code} × ${a.qty} is there already — not added again`, warn: false, skipped: true };
    // The row of this code with another Qty (an earlier fill, or typed by hand): its Qty set to the bill's — the site prices it again.
    if (!there.qty || there.qty.readOnly || there.qty.disabled) {
      return { message: `${code} is there already with Qty ${there.qty?.value ?? '?'}; the bill has ${a.qty} — change it yourself`, warn: true, skipped: true };
    }
    await tgType(there.qty, String(a.qty));
    const row = tgInvLines().find((l) => norm(l.code.value).toUpperCase() === code) ?? there;
    const shown = amountIn(row.qty);
    flash(row.qty ?? there.code, shown === a.qty ? OUTLINE.filled : OUTLINE.failed, 2500);
    if (shown !== a.qty) throw new Error(`${code}: Qty ${qty ?? '?'} on the site; ${a.qty} was typed, but it shows "${row.qty?.value ?? ''}" — change it yourself`);
    await waitFor(() => (tgAmount(row.amount) ?? 0) > 0, 4000);
    const amount = tgAmount(row.amount);
    const off = amount != null && a.billAmount != null && Math.abs(amount - a.billAmount) > 0.5;
    return {
      message: `${code}: Qty changed from ${qty ?? '?'} to ${a.qty}${amount != null ? `, ₹${amount}` : ''}${off ? ` — the bill has ₹${a.billAmount}; check Qty and the code` : ''}`,
      warn: off,
    };
  }

  // A row with no OCode: empty, or left half done by an earlier try (this bill's Bill No., no item named) — used again, not left behind.
  const empty = (l: TgInvLine) => !norm(l.code.value) && (!norm(l.bill?.value) || norm(l.bill?.value) === (a.billNo ?? '')) && !cellText(l.desc);
  let line = tgInvLines(cols).find(empty);
  let added = false;
  if (!line) {
    const add = tgButton('Add\\s*Row');
    if (!add) throw new StepStopped('"Add Row" was not found above the Investigation rows (the page layout has been saved for the developer)');
    const before = tgInvLines(cols).length;
    line = (await tgClick(add, () => {
      const now = tgInvLines();
      return now.length > before ? now.find(empty) : null;
    }, 6000)) ?? undefined;
    if (!line) {
      const said = problemsShown();
      throw new Error(`"Add Row" was pressed but no new row appeared${said ? ` — the site says: ${said}` : ''}; add ${code} yourself`);
    }
    added = true;
  }
  // The row's boxes, found again after each change: SAP may draw the row anew.
  const at = tgInvLines().findIndex((l) => l.code === line!.code);
  const again = () => {
    const now = tgInvLines();
    return now.find((l) => l.code === line!.code) ?? now.find((l) => norm(l.code.value).toUpperCase() === code)
      ?? now.find((l, i) => i === at && empty(l)) ?? line!;
  };
  const problems: string[] = [];

  // The code is looked up in the row's tariff, so without the right one nothing more is typed: the same code may be another item there.
  if (line.type && otherType(line)) {
    try {
      await tgChoose(line.type, a.tariffType, 'Tariff Type');
    } catch (err) {
      throw new StepStopped(`${code} was not entered: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (a.tariffType !== 'CGHS' && !(line.type && isTgSelect(line.type))) {
    // The site starts its rows on CGHS.
    throw new StepStopped(`${code} was not entered: the Tariff Type list was not found in the row, so ${a.tariffType} could not be chosen (the page layout has been saved for the developer)`);
  }
  if (a.billNo) {
    const box = again().bill;
    if (!box) problems.push('Bill No. box not found in the row');
    else if (norm(box.value) !== a.billNo && (await tgType(box, a.billNo)) !== a.billNo) problems.push(`Bill No. shows "${box.value}"`);
  }
  const qtyBox = again().qty;
  if (!qtyBox) throw new Error(`the Qty box was not found in the row — enter ${code} × ${a.qty} yourself`);
  if (amountIn(qtyBox) !== a.qty) await tgType(qtyBox, String(a.qty));

  // OCode: picked from SAP's suggestions when it offers the code as it is typed, else Enter and leave the box.
  const codeBox = again().code;
  const appeared: HTMLElement[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) for (const node of Array.from(record.addedNodes)) if (node instanceof HTMLElement) appeared.push(node);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  try {
    codeBox.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    typeKeys(codeBox, code);
    const offer = await waitFor(() => {
      const fresh = appeared.filter((el) => el.isConnected);
      return Array.from(document.querySelectorAll<HTMLElement>('[role="option"], li'))
        .find((el) => isVisible(el) && fresh.some((f) => f.contains(el)) && codeToken(code).test(shownText(el)) && !isForbidden(el)) ?? null;
    }, 1500);
    if (offer) tgPress(offer);
    else enterKey(codeBox);
  } finally {
    observer.disconnect();
  }
  leave(codeBox);
  await settle(300, 4000);

  // The site names the item and prices it once it knows the code.
  const looked = await waitFor(() => {
    const l = again();
    return cellText(l.desc) || (tgAmount(l.amount) ?? 0) > 0 ? l : null;
  }, 10000);
  const now = again();
  flash(now.code, looked ? OUTLINE.filled : OUTLINE.failed, 2500);
  if (now.qty && amountIn(now.qty) != null && amountIn(now.qty) !== a.qty) problems.push(`Qty shows "${now.qty?.value ?? ''}" after the code was looked up (${a.qty} typed)`);
  if (!looked) {
    const said = problemsShown();
    throw new Error(`${code} was typed, but the site did not name or price it${said ? ` — it says: ${said}` : ''}; check the code on the site (OCode's search button)`);
  }
  if (otherType(now)) problems.push(`Tariff Type shows "${tgChosen(now.type!)}", not ${a.tariffType}`);
  const amount = tgAmount(now.amount);
  const name = cellText(now.desc).slice(0, 60);
  // The site prices the code itself; a price far from the bill's usually means another unit (oxygen: hours, not days).
  if (amount != null && a.billAmount != null && Math.abs(amount - a.billAmount) > 0.5) {
    problems.push(`the site prices it at ₹${amount}, the bill has ₹${a.billAmount} — check Qty (the site may count another unit) and the code`);
  }
  return {
    message: `${code} × ${a.qty}${name ? ` — ${name}` : ''}${amount != null ? `, ₹${amount}` : ''}${added ? '' : ' (in an empty row)'}${problems.length ? ` — but ${problems.join('; ')}` : ''}`,
    warn: problems.length > 0,
  };
}

const TG_ROOM = { type: '^\\s*Room\\s*Type\\s*$', days: '^\\s*No\\.?\\s*of\\s*Days\\s*$', rent: '^\\s*Room\\s*Rent\\s*$' } as const;

interface TgRoomLine {
  type: HTMLElement;
  days: HTMLInputElement | null;
  rent: HTMLInputElement | null;
}

/** The Room Rent dialog's rows: one per Room Type dropdown, with No. of Days and Room Rent beside it. */
function tgRoomLines(dialog: HTMLElement): TgRoomLine[] {
  const cols = tgColumns(TG_ROOM, dialog);
  if (!cols) return [];
  const boxes = tgBoxes(dialog);
  return Array.from(dialog.querySelectorAll<HTMLElement>(TG_SELECTS))
    .filter((el) => isVisible(el) && isTgSelect(el) && inColumn(el, cols.type))
    .sort((a, b) => centreY(a) - centreY(b))
    .map((type) => ({
      type,
      days: boxes.find((b) => inColumn(b, cols.days) && sameLine(b, type)) ?? null,
      rent: boxes.find((b) => inColumn(b, cols.rent) && sameLine(b, type)) ?? null,
    }));
}

/** The dialog must be Room Rent's. */
function tgRoomDialog(): HTMLElement {
  const dialog = tgDialog();
  if (!dialog || !/Room\s*Rent/i.test(`${tgDialogTitle(dialog)} ${shownText(dialog).slice(0, 200)}`)) {
    throw new StepStopped('The Room Rent dialog is not open — press Fill again, so FillPilot opens it');
  }
  return dialog;
}

/** One Room Rent row: Room Type, No. of Days and Room Rent, in the row of that type, else the first one not used. */
async function tgRoomRow(a: Extract<PageAction, { type: 'tgRoomRow' }>): Promise<{ message: string; warn: boolean; skipped?: boolean }> {
  await settle(300, 4000);
  const dialog = tgRoomDialog();
  const lines = tgRoomLines(dialog);
  if (!lines.length) throw new StepStopped('The Room Breakdown rows (Room Type, No. of Days, Room Rent) were not found in the dialog (the page layout has been saved for the developer)');
  const isType = (l: TgRoomLine) => showsOption(l.type, a.roomType);
  let line = lines.find(isType);
  if (line && amountIn(line.days) === a.days && amountIn(line.rent) === a.rent) {
    return { message: `${a.roomType}: ${a.days} day(s), Room Rent ${a.rent} is there already`, warn: false, skipped: true };
  }
  const unused = (l: TgRoomLine) => !tgChosen(l.type) || /^select\b/i.test(tgChosen(l.type));
  if (!line) {
    line = lines.find(unused);
    if (!line) throw new Error(`no unused row in Room Breakdown — enter ${a.roomType}, ${a.days} day(s), Room Rent ${a.rent} yourself`);
    await tgChoose(line.type, a.roomType, 'Room Type');
  }
  const row = () => tgRoomLines(tgRoomDialog()).find(isType);
  const problems: string[] = [];
  for (const [key, value, name] of [['days', a.days, 'No. of Days'], ['rent', a.rent, 'Room Rent']] as const) {
    const box = row()?.[key];
    if (!box) {
      problems.push(`${name} box not found in the row`);
      continue;
    }
    if (amountIn(box) === value) continue;
    await tgType(box, String(value));
    const shown = amountIn(row()?.[key]);
    if (shown !== value) problems.push(`${name}: ${value} was typed, the site shows "${row()?.[key]?.value ?? ''}"`);
  }
  const done = row();
  for (const box of [done?.days, done?.rent]) if (box) flash(box, problems.length ? OUTLINE.failed : OUTLINE.filled, 2500);
  if (problems.length) throw new Error(`${a.roomType} chosen, but ${problems.join('; ')} — enter them yourself`);
  return { message: `${a.roomType}: ${a.days} day(s), Room Rent ${a.rent}`, warn: false };
}

/** The dialog's Total No. of Days and Total Room Rent, which the site works out, against the bill's. */
async function tgCheckRoomTotal(a: Extract<PageAction, { type: 'tgCheckRoomTotal' }>): Promise<{ message: string; warn: boolean }> {
  await settle(300, 4000);
  const dialog = tgRoomDialog();
  const total = amountIn(tgField('^\\s*Total\\s*Room\\s*Rent\\s*:?\\s*$', dialog, true));
  const days = amountIn(tgField('^\\s*Total\\s*No\\.?\\s*of\\s*Days\\s*:?\\s*$', dialog, true));
  if (total == null) return { message: 'Total Room Rent not found in the dialog — compare it with the bill yourself', warn: true };
  const said = [`Total Room Rent ${total}`, ...(days != null ? [`Total No. of Days ${days}`] : [])].join(', ');
  if (Math.abs(total - a.total) <= 0.01 && (days == null || days === a.days)) return { message: `${said} = the bill's room rent`, warn: false };
  return {
    message: `${said} on the site; the bill has ${a.total} for ${a.days} day(s) — check the Room Rent rows before Save and Continue`,
    warn: true,
  };
}

/** Brings up a screen of the app: Investigation, or the Room Rent or Pharmacy dialog; 'main' only checks the page shows. */
async function tgOpen(screen: Extract<PageAction, { type: 'tgOpen' }>['screen']): Promise<string> {
  await settle(300, 4000);
  const dialog = tgDialog();
  const title = dialog ? tgDialogTitle(dialog) || shownText(dialog).slice(0, 40) : '';
  const want = { investigation: null, room: /Room\s*Rent/i, pharmacy: /Pharmacy/i, main: null }[screen];
  if (dialog && want && want.test(`${title} ${shownText(dialog).slice(0, 200)}`)) return `the ${title || screen} dialog is open`;
  if (dialog) {
    throw new StepStopped(`The "${title || 'dialog'}" is open over the page — finish it (Save and Continue) or close it (Cancel) yourself, then press Fill again`);
  }
  const onInvestigation = Boolean(tgInvColumns());
  if (screen === 'investigation') {
    if (onInvestigation) return 'Investigation is open';
    const button = tgButton('Investigation');
    if (!button) throw new StepStopped('The Investigation button was not found — open the patient\'s Hospital Billing Details, then press Fill again');
    if (!(await tgClick(button, () => tgInvColumns(), 15000))) {
      throw new StepStopped('Investigation was pressed, but its Line Items table did not show — open it yourself, then press Fill again');
    }
    await settle(300, 4000);
    return 'Investigation opened';
  }
  if (onInvestigation) {
    throw new StepStopped('This is the Investigation page — go back to Hospital Billing Details (the ← at the top left; press Save All first if you have not), then press Fill again');
  }
  if (screen === 'main') {
    if (!tgField('Discharge\\s*Date', document)) throw new StepStopped('Hospital Billing Details (with Discharge Date) is not showing — open the patient\'s bill, then press Fill again');
    return 'Hospital Billing Details is showing';
  }
  const caption = screen === 'room' ? 'Room\\s*Rent' : 'Pharmacy';
  const button = tgButton(caption);
  if (!button) throw new StepStopped(`The ${screen === 'room' ? 'Room Rent' : 'Pharmacy'} button was not found — open the patient's Hospital Billing Details, then press Fill again`);
  const opened = await tgClick(button, () => {
    const d = tgDialog();
    return d && want!.test(`${tgDialogTitle(d)} ${shownText(d).slice(0, 200)}`) ? d : null;
  }, 8000);
  if (!opened) throw new StepStopped(`${screen === 'room' ? 'Room Rent' : 'Pharmacy'} was pressed, but its dialog did not open — open it yourself, then press Fill again`);
  await settle(300, 4000);
  return `the ${tgDialogTitle(opened) || screen} dialog opened`;
}

/**
 * Where an action's row or field is, to find it again when the person asks to
 * see it. A procedure row is known by its name on the site, so only once it
 * was found in the list (`name`).
 */
function spotOf(a: PageAction, name?: string): PageSpot | null {
  switch (a.type) {
    case 'setField': return { kind: 'field', field: a.field, ...(a.id ? { id: a.id } : {}) };
    case 'setCell': return { kind: 'cell', headers: a.headers, row: a.row, column: a.column };
    case 'addTariffItem': return { kind: 'codeRow', codes: [a.code, ...(a.alternatives ?? [])] };
    case 'addProcedure': return name ? { kind: 'procedure', name } : null;
    case 'addCilRow': return { kind: 'cilRow', section: a.section, code: a.code, ...(a.section === 'unlisted' && a.name ? { service: a.name } : {}) };
    case 'checkCilTotals': return { kind: 'cilTotals' };
    case 'loadPharmacyExcel': return { kind: 'table', headers: a.headers };
    case 'setDateTime': return { kind: 'field', field: a.field, ...(a.id ? { id: a.id } : {}) };
    case 'addBhelRow': return { kind: 'bhelRow', serviceType: a.serviceType, ...(a.byRemarks ? { remarks: a.remarks } : {}) };
    case 'checkBhelTotals': return { kind: 'field', field: BHEL_TOTAL };
    case 'tgField': return { kind: 'field', field: a.field };
    case 'tgInvestigationRow': return { kind: 'tgRow', code: a.code };
    case 'tgRoomRow': return { kind: 'tgRow', roomType: a.roomType };
    default: return null;
  }
}

export async function runActions(actions: PageAction[]): Promise<ActionResult[]> {
  const results: ActionResult[] = [];
  for (const [index, a] of actions.entries()) {
    try {
      let message: string;
      let warn = false;
      let skipped: boolean | undefined;
      let name: string | undefined;
      switch (a.type) {
        case 'clickTab': message = await clickTab(a.text, a.next); break;
        case 'clickButton': message = await clickButton(a.text); break;
        case 'setField': message = await setField(a.field, a.value, a.id, a.calendar, a.keys); break;
        case 'ensureRows': message = await ensureRows(a.headers, a.count, a.addButton); break;
        case 'setCell': message = await setCell(a.headers, a.row, a.column, a.value, a.optionMatch); break;
        case 'addTariffItem': ({ message, warn } = await addTariffItem(a.code, a.tariff, a.qty, a.amountClaimed, a.tariffOption, a.alternatives, a.moreTariffOptions)); break;
        case 'addProcedure': ({ message, warn, skipped, name } = await addProcedure(a.code, a.units)); break;
        case 'addCilRow': ({ message, warn, skipped } = await addCilRow(a)); break;
        case 'checkCilTotals': ({ message, warn } = await checkCilTotals(a.netAmount, a.pharmacy, a.notFilled)); break;
        case 'loadPharmacyExcel': ({ message, warn, skipped } = await loadPharmacyExcel(a)); break;
        case 'setDateTime': ({ message, warn } = await setDateTime(a.field, a.value, a.id)); break;
        case 'addBhelRow': ({ message, warn, skipped } = await addBhelRow(a)); break;
        case 'checkBhelTotals': ({ message, warn } = await checkBhelTotals(a.rowsTotal, a.netAmount, a.notFilled)); break;
        case 'setSapField': ({ message, warn } = await setSapField(a.field, a.value)); break;
        case 'addSapRow': ({ message, warn, skipped } = await addSapRow(a)); break;
        case 'checkSapTotal': ({ message, warn } = await checkSapTotal(a.rowsTotal)); break;
        case 'tgOpen': message = await tgOpen(a.screen); break;
        case 'tgField': ({ message, warn } = await tgSetField(a)); break;
        case 'tgInvestigationRow': ({ message, warn, skipped } = await tgInvestigationRow(a)); break;
        case 'tgRoomRow': ({ message, warn, skipped } = await tgRoomRow(a)); break;
        case 'tgCheckRoomTotal': ({ message, warn } = await tgCheckRoomTotal(a)); break;
        default: throw new Error('Unknown action');
      }
      const spot = spotOf(a, name);
      results.push({ index, label: a.label, ok: true, message, ...(warn ? { warn } : {}), ...(skipped ? { skipped } : {}), ...(spot ? { spot } : {}) });
    } catch (err) {
      // A step that failed part-way may still have left its row or field to look at (show() says when it is not there).
      const spot = spotOf(a);
      results.push({
        index, label: a.label, ok: false, message: err instanceof Error ? err.message : String(err),
        ...(err instanceof StepStopped ? { stopped: true } : {}), ...(spot ? { spot } : {}),
      });
      // Fewer results than actions tells the panel the step stopped. A tab that
      // would not open or a row that could not be added does not stop it: the
      // person may have the tab open already, and the rows that exist still fill.
      if (err instanceof StepStopped) break;
    }
    await sleep(PACE.step);
  }
  return results;
}

// ------------------------------------------------- showing a step's work

/** The boxes of a table row, else its cells — what is outlined to show the row. */
function rowParts(row: HTMLTableRowElement): HTMLElement[] {
  const boxes = Array.from(row.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)).filter(isVisible);
  return boxes.length ? boxes : Array.from(row.cells);
}

/** What on the page holds a step's work now — looked up again, as the site may have redrawn it. */
export function spotElements(spot: PageSpot): HTMLElement[] {
  switch (spot.kind) {
    case 'field': {
      const c = (spot.id ? fieldById(spot.id) : null) ?? findField(spot.field) ?? findField(spot.field, true);
      return c ? [c] : [];
    }
    case 'cell': {
      const t = findTable(spot.headers);
      const row = t ? dataRows(t)[spot.row] : undefined;
      const c = t && row ? cellControl(t, row, spot.column) : null;
      return c ? [c] : [];
    }
    case 'codeRow': {
      for (const code of spot.codes) {
        const found = rowWithCode(code);
        if (found) return rowParts(found.row);
      }
      return [];
    }
    case 'procedure': {
      const like = rowLike(spot.name);
      return like ? Array.from(like.row.cells) : [];
    }
    case 'cilRow': {
      const { section, code, service } = spot;
      const rows = (cilSection(section)?.rows ?? [])
        .filter((r) => r.length === CIL_BOXES && norm(r[CIL_COL.code].value).toUpperCase() === code.toUpperCase());
      // Several rows can carry the hospital's own code (YSSH): the one with this service.
      const row = service ? rows.find((r) => sameText(r[CIL_COL.name], service)) : rows[0];
      return row ?? [];
    }
    case 'cilTotals':
      return [CIL_PHARMACY_LABEL, CIL_GRAND_TOTAL_LABEL].flatMap((pattern) => {
        const label = formLabel(pattern);
        return label ? boxesBeside(label) : [];
      });
    case 'table': {
      const t = findTable(spot.headers);
      return t ? [t.table] : [];
    }
    case 'bhelRow': {
      const row = bhelRowOf(spot.serviceType, spot.remarks);
      return row ? rowParts(row) : [];
    }
    case 'tgRow': {
      if (spot.code) {
        const line = tgInvLines().find((l) => norm(l.code.value).toUpperCase() === spot.code!.toUpperCase());
        return line ? [line.bill, line.qty, line.code].filter((el): el is HTMLInputElement => Boolean(el)) : [];
      }
      const dialog = tgDialog();
      const line = dialog && spot.roomType ? tgRoomLines(dialog).find((l) => showsOption(l.type, spot.roomType!)) : undefined;
      return line ? [line.type, line.days, line.rent].filter((el): el is HTMLElement => Boolean(el)) : [];
    }
    default:
      return [];
  }
}

/**
 * Scrolls to a step's row or field and outlines it. Nothing is clicked, typed
 * or focused — a focused box could set off the site's own look-ups.
 * → false when it is not on the page now (another tab is open, or it was removed).
 */
export function showSpot(spot: PageSpot): boolean {
  const els = spotElements(spot).filter(isVisible);
  if (!els.length) return false;
  els[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
  for (const el of els) flash(el, OUTLINE.focus, 3000);
  return true;
}

// ------------------------------------------------------- read-only helpers

/** NTPC Sanjeevani's "Hospital IPD No:*" box, which the site fills with the patient's IP number. */
const IPD_BOX = '^\\s*Hospital\\s*IPD\\s*No\\.?[\\s:*]*$';

/**
 * IP number / admission number / patient name as printed anywhere on the page (hidden tabs included),
 * else the IP number in a "Hospital IPD No" box; and the hospital's user id after "Logged in as".
 */
export function readIdentity(): PageIdentity {
  const text = (document.body.textContent || '').replace(/\s+/g, ' ');
  const ip = /IP\s*(?:Number|No\.?)\s*[:\-]?\s*(\d{4,})/i.exec(text);
  const admission = /Admission\s*No\.?\s*[:\-]?\s*(\d{4,})/i.exec(text);
  const name = /Patient\s*Name\s*[:\-]?\s*([A-Z][A-Z .]{2,60}?)(?=\s*(?:Employee|IP|Date|Patient|Admission|Claim|$))/.exec(text);
  // "Logged in as YASODHA HEALTHCARE SERVICES PVT. LTD.(HITECH CITY)(0610),HYDERABAD (Telangana)": the number in brackets.
  // No \b after "as": the page breaks the line there (<br>), so its text runs on — "Logged in asYASODHA…".
  const login = /Logged\s*in\s*as.{0,200}?\(\s*(\d{2,10})\s*\)/i.exec(text);
  // TG GENCO's Hospital Billing Details: "Inpatient No.: 140124" and "Patient Name: SHOBA …" in SAP's form, whose
  // captions and values run together in the page's text ("…DERANGULARelationship:"): the name ends at the next caption.
  const inpatient = /Inpatient\s*No\.?\s*:?\s*(\d{4,})/i.exec(text);
  const tgName = inpatient
    ? /Patient\s*Name\s*:?\s*([A-Za-z][A-Za-z .]{1,60}?)\s*(?=Relationship|Doctor\s*Name|Hospital\s*Mail|Admission\s*Date|Inpatient|Disease|$)/.exec(text)
    : null;
  let ipNumber = ip ? ip[1] : inpatient ? inpatient[1] : null;
  if (!ipNumber && /Hospital\s*IPD\s*No/i.test(text)) {
    const box = findField(IPD_BOX) ?? findField(IPD_BOX, true);
    const value = box && !(box instanceof HTMLSelectElement) ? norm(box.value) : '';
    if (/^\d{4,}$/.test(value)) ipNumber = value;
  }
  // POWERGRID's Bill details print "Patient Name : T Anil Kumar   Patient Age 51" in captions and cells of their own,
  // the name in mixed case — read after the captions (the request list's headings have no value after them).
  const after = (pattern: string, fits: (value: string) => boolean) => {
    for (const caption of textLeaves(rx(pattern), 30)) {
      const value = valueAfterCaption(caption);
      if (value && fits(value)) return value;
    }
    return null;
  };
  const shownName = name || !/\bPatient\s*Age\b/i.test(text) ? null : after('^\\s*Patient\\s*Name\\s*:?\\s*$', (v) => /^[A-Za-z][A-Za-z .]{1,60}$/.test(v) && !/^Patient\s*(Name|Age)\b/i.test(v));
  const age = /\bPatient\s*Age\b/i.test(text) ? after('^\\s*Patient\\s*Age\\s*:?\\s*$', (v) => /^\d{1,3}$/.test(v)) : null;
  return {
    ipNumber,
    admissionNumber: admission ? admission[1] : null,
    patientName: name ? norm(name[1]) : tgName ? norm(tgName[1]) : shownName,
    ...(login ? { loginId: login[1] } : {}),
    ...(age ? { patientAge: age } : {}),
  };
}

/** "div.step.active[role=tab] < ul.steps < …" — the element and up to five ancestors. */
function domPath(el: Element): string {
  const parts: string[] = [];
  for (let node: Element | null = el; node && node !== document.body && parts.length < 6; node = node.parentElement) {
    const classes = typeof node.className === 'string' ? node.className.split(/\s+/).filter(Boolean).slice(0, 4).map((c) => `.${c.slice(0, 30)}`).join('') : '';
    const role = node.getAttribute('role');
    parts.push(`${node.tagName.toLowerCase()}${classes}${role ? `[role=${role}]` : ''}`);
  }
  return parts.join(' < ');
}

/**
 * Structure only — labels, captions, headings, option texts. Never the values
 * typed into fields. `probes` are captions the site profile looks for; where
 * each one sits in the page shows how the site builds its tabs and buttons.
 */
export function describePage(probes: string[] = []): PageOutline {
  const visible = <T extends Element>(sel: string) => Array.from(document.querySelectorAll<T>(sel)).filter(isVisible);
  const standard = 'button, a, input, select, textarea, label, option';
  const pointerRoots = visible<HTMLElement>('body *')
    .filter((el) => !el.matches(standard) && !el.closest('button, a, label') && hasPointer(el) && !(el.parentElement && hasPointer(el.parentElement)))
    .map((el) => ({ text: textOf(el).slice(0, 60), path: domPath(el) }))
    .filter((c) => c.text);
  const labelFor = (c: Element) => {
    const id = c.getAttribute('id');
    const l = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : c.closest('label');
    return norm(l?.textContent).slice(0, 80);
  };
  // The page's own handlers (onblur="getItem(this)") show what a box reacts to — a lookup on blur, a sum on keyup.
  const attrsOf = (c: Element) => ['role', 'list', 'autocomplete', 'aria-autocomplete', 'aria-controls', 'aria-haspopup', 'data-bs-toggle',
    'onblur', 'onchange', 'onkeyup', 'onkeypress', 'onkeydown', 'onfocus', 'oninput']
    .map((a) => (c.hasAttribute(a) ? `${a}=${(c.getAttribute(a) || '').slice(0, 80)}` : ''))
    .filter(Boolean)
    .join(' ');
  return {
    // SAP puts the login session in the path (";sap-ext-sid=…", POWERGRID): never copied.
    url: location.origin + location.pathname.replace(/;.*$/, ''),
    title: document.title,
    tabs: visible('[role="tab"], .nav-link, .nav-tabs li, .tab, .step-tab').map((e) => textOf(e)).filter(Boolean).slice(0, 30),
    headings: visible('h1, h2, h3, h4, h5, h6, legend, .card-header, .card-title').map((e) => textOf(e).slice(0, 80)).filter(Boolean).slice(0, 40),
    buttons: visible<HTMLElement>('button, input[type="button"], a.btn').map((e) => textOf(e)).filter(Boolean).slice(0, 60),
    labels: visible('label').map((e) => norm(e.textContent).slice(0, 80)).filter(Boolean).slice(0, 80),
    fields: visible<HTMLInputElement | HTMLTextAreaElement>('input:not([type=hidden]), textarea').slice(0, 120).map((c) => ({
      tag: c.tagName.toLowerCase(),
      type: (c as HTMLInputElement).type || '',
      name: c.getAttribute('name') || '',
      id: c.getAttribute('id') || '',
      placeholder: c.getAttribute('placeholder') || '',
      label: labelFor(c),
      state: `${c.disabled ? 'disabled ' : ''}${c.readOnly ? 'readonly' : ''}`.trim(),
      attrs: attrsOf(c),
      path: domPath(c).split(' < ').slice(0, 4).join(' < '),
    })),
    selects: visible<HTMLSelectElement>('select').slice(0, 40).map((s) => ({
      name: s.getAttribute('name') || '',
      id: s.getAttribute('id') || '',
      label: labelFor(s),
      options: Array.from(s.options).map((o) => norm(o.text)).slice(0, 30),
    })),
    tables: visible<HTMLTableElement>('table').slice(0, 20).map((t) => {
      const cells = Array.from((t.tHead?.rows[0] ?? t.rows[0])?.cells ?? []);
      // Only real column headings: the first row of a table without them is data (a patient's name, an amount).
      const headed = Boolean(t.tHead) || (cells.length > 0 && cells.every((c) => c.tagName === 'TH'));
      return {
        headers: headed ? cells.map((c) => norm(c.textContent)) : cells.map(() => '(data)'),
        rows: Array.from(t.tBodies).reduce((n, b) => n + b.rows.length, 0),
      };
    }),
    captions: probes.flatMap((probe) =>
      textLeaves(rx(probe), 80).slice(0, 4).map((el) => ({ probe, text: textOf(el).slice(0, 80), path: domPath(el), pointer: hasPointer(el) })),
    ),
    clickables: pointerRoots.slice(0, 60),
    icons: visible<HTMLElement>('img, input[type="image"], i, span[class*="icon" i], a[onclick], a[href^="javascript"]')
      .filter((el) => !textOf(el))
      .slice(0, 60)
      .map((el) => ({ tag: el.tagName.toLowerCase(), attrs: iconWords(el), path: domPath(el).split(' < ').slice(0, 4).join(' < ') })),
    // Hidden ones too: an "Upload Excel" button usually opens a hidden file box.
    fileBoxes: Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]')).slice(0, 20).map((b) => {
      let block: Element | null = b;
      for (let i = 0; i < 3 && block?.parentElement; i++) block = block.parentElement;
      return {
        accept: b.accept,
        id: b.id,
        name: b.getAttribute('name') || '',
        multiple: b.multiple,
        hidden: !isVisible(b),
        attrs: attrsOf(b),
        path: domPath(b).split(' < ').slice(0, 5).join(' < '),
        near: Array.from(block?.querySelectorAll<HTMLElement>('button, a, label, [role="button"]') ?? []).map((e) => textOf(e)).filter(Boolean).slice(0, 6).join(' | '),
      };
    }),
    frames: document.querySelectorAll('iframe, frame').length,
    frameAddresses: Array.from(document.querySelectorAll<HTMLIFrameElement | HTMLFrameElement>('iframe, frame')).map((f) => {
      const src = f.getAttribute('src');
      if (!src) return '(no address)';
      try {
        const u = new URL(src, location.href);
        return u.protocol === 'about:' || u.protocol === 'javascript:' ? `(${u.protocol.slice(0, -1)})` : u.origin + u.pathname.replace(/;.*$/, '');
      } catch {
        return '(unreadable address)';
      }
    }),
    shadowHosts: Array.from(document.querySelectorAll('*')).filter((el) => el.shadowRoot).length,
  };
}
