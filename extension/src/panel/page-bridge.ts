// Talks to the target page through chrome.scripting. Refs from different frames
// can collide ("f1" in two iframes), so they are made unique here as
// "<frameId>:<ref>" and split again when addressing a frame.
import type {
  ActionResult, FieldDescriptor, FillAssignment, FillOutcome, PageAction, PageAgent, PageIdentity, PageMark, PageOutline, PageSpot,
} from '../../../web/projects/shared/src/page-contract';

export interface ActiveTab {
  tabId: number;
  /** Only known when the extension has host access to the page (approved + enabled). */
  url: URL | null;
  title: string;
}

declare global {
  // eslint-disable-next-line no-var
  var __pdfFormAssistant: PageAgent | undefined;
}

function split(ref: string): { frameId: number; ref: string } {
  const i = ref.indexOf(':');
  return { frameId: Number(ref.slice(0, i)), ref: ref.slice(i + 1) };
}

/**
 * The website an address belongs to, whatever its http/https, port or "www.":
 * "https://www.cilbpa.utiitsl.com:8443/coal" → "cilbpa.utiitsl.com". Staff open the same portal
 * under more than one of these; the server matches approved sites the same way.
 */
export function siteKey(address: string | URL | null | undefined): string | null {
  if (!address) return null;
  try {
    const url = typeof address === 'string' ? new URL(address) : address;
    return url.hostname ? url.hostname.toLowerCase().replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

/**
 * Sites whose form comes from another address, inside their own page: one Enable covers both.
 * POWERGRID's PRANIT portal shows its Bill details from SAP's srm.powergrid.in (2026-11-30).
 * TG GENCO's links page (tggenco.com) leads to its SAP app on erp.tggenco.com (2026-12-17): approving either covers the app.
 */
const COMPANION_HOSTS: Record<string, string[]> = {
  'etender.powergrid.in': ['srm.powergrid.in'],
  'srm.powergrid.in': ['etender.powergrid.in'],
  'tggenco.com': ['erp.tggenco.com'],
  'erp.tggenco.com': ['tggenco.com'],
};

/** A site's key plus its companions': approving either POWERGRID address approves the pair. */
export function companionKeys(key: string | null): string[] {
  return key ? [key, ...(COMPANION_HOSTS[key] ?? [])] : [];
}

/** The addresses an approved site may be opened under: as approved, plus https and http, with and without "www.". */
function accessPatterns(origin: string): string[] {
  const key = siteKey(origin);
  if (!key) return [`${origin}/*`];
  const hosts = [key, ...(COMPANION_HOSTS[key] ?? [])]
    .flatMap((h) => (/^[\d.]+$|^\[|^localhost$/i.test(h) ? [h] : [h, `www.${h}`]));
  return [...new Set([`${origin}/*`, ...hosts.flatMap((h) => [`https://${h}/*`, `http://${h}/*`])])];
}

async function ensureAgent(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] });
}

export const bridge = {
  async activeTab(): Promise<ActiveTab | null> {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return null;
    let url: URL | null = null;
    try {
      url = tab.url ? new URL(tab.url) : null;
    } catch {
      url = null;
    }
    if (url && !['http:', 'https:'].includes(url.protocol)) url = null;
    return { tabId: tab.id, url, title: tab.title || '' };
  },

  /** Must run from a click (user gesture). One Chrome prompt covers the site with and without "www.", http and https. */
  requestAccess(origin: string): Promise<boolean> {
    return chrome.permissions.request({ origins: accessPatterns(origin) });
  },

  async scan(tabId: number): Promise<FieldDescriptor[]> {
    await ensureAgent(tabId);
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => globalThis.__pdfFormAssistant?.scan() ?? [],
    });
    return results.flatMap((r) =>
      ((r.result as FieldDescriptor[] | undefined) || []).map((d) => ({ ...d, frameId: r.frameId, ref: `${r.frameId}:${d.ref}` })),
    );
  },

  async fill(tabId: number, assignments: FillAssignment[]): Promise<FillOutcome[]> {
    const byFrame = new Map<number, FillAssignment[]>();
    for (const a of assignments) {
      const { frameId, ref } = split(a.ref);
      if (!byFrame.has(frameId)) byFrame.set(frameId, []);
      byFrame.get(frameId)!.push({ ref, value: a.value });
    }
    const outcomes: FillOutcome[] = [];
    for (const [frameId, list] of byFrame) {
      try {
        const [result] = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [frameId] },
          func: (items: FillAssignment[]) =>
            globalThis.__pdfFormAssistant?.fill(items) ?? items.map((i) => ({ ref: i.ref, ok: false, error: 'Page changed — scan again' })),
          args: [list],
        });
        for (const o of (result?.result as FillOutcome[] | undefined) || []) outcomes.push({ ...o, ref: `${frameId}:${o.ref}` });
      } catch (err) {
        const error = err instanceof Error ? err.message : 'Could not reach the page';
        for (const a of list) outcomes.push({ ref: `${frameId}:${a.ref}`, ok: false, error });
      }
    }
    return outcomes;
  },

  async highlight(tabId: number, ref: string): Promise<void> {
    const { frameId, ref: local } = split(ref);
    await chrome.scripting
      .executeScript({ target: { tabId, frameIds: [frameId] }, func: (r: string) => globalThis.__pdfFormAssistant?.highlight(r), args: [local] })
      .catch(() => undefined);
  },

  /**
   * The frame of the tab whose address is on `host` (POWERGRID's SAP form inside the portal's frames),
   * the top frame first. → null when no frame FillPilot may read is there.
   */
  async frameOf(tabId: number, host: string): Promise<number | null> {
    await ensureAgent(tabId);
    const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => location.hostname });
    const hit = results
      .filter((r) => typeof r.result === 'string' && siteKey(`https://${r.result}`) === host)
      .sort((a, b) => a.frameId - b.frameId)[0];
    return hit ? hit.frameId : null;
  },

  /** Runs a site-profile step in the page's main frame (fills, row adds, tab switch, Next) — or in `frameId`. */
  async runActions(tabId: number, actions: PageAction[], frameId = 0): Promise<ActionResult[]> {
    await ensureAgent(tabId);
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: (list: PageAction[]) => globalThis.__pdfFormAssistant!.runActions(list),
      args: [actions],
    });
    return (result?.result as ActionResult[] | undefined) ?? [];
  },

  /** Scrolls the page to a step's row or field and outlines it. → false when it is not on the page now. */
  async show(tabId: number, spot: PageSpot): Promise<boolean> {
    await ensureAgent(tabId);
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (s: PageSpot) => globalThis.__pdfFormAssistant?.show(s) ?? false,
      args: [spot],
    });
    return result?.result === true;
  },

  /** Outlines these rows and fields on the page until replaced (an empty list takes them all away). → how many are on the page now. */
  async mark(tabId: number, marks: PageMark[]): Promise<number> {
    await ensureAgent(tabId);
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (list: PageMark[]) => globalThis.__pdfFormAssistant?.mark(list) ?? 0,
      args: [marks],
    });
    return typeof result?.result === 'number' ? result.result : 0;
  },

  async readIdentity(tabId: number, frameId = 0): Promise<PageIdentity> {
    await ensureAgent(tabId);
    const [result] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: () => globalThis.__pdfFormAssistant!.readIdentity() });
    return (result?.result as PageIdentity | undefined) ?? { ipNumber: null, patientName: null };
  },

  /**
   * The top frame's outline, with every inner frame FillPilot can read outlined under `inner` (a page built
   * of frames — POWERGRID's SAP portal — keeps its form in one of them). A frame from an address that is not
   * approved is skipped by Chrome; its address still shows in `frameAddresses`.
   */
  async describePage(tabId: number, probes: string[] = []): Promise<PageOutline | null> {
    await ensureAgent(tabId);
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (list: string[]) => globalThis.__pdfFormAssistant?.describePage(list) ?? null,
      args: [probes],
    });
    const top = results.find((r) => r.frameId === 0)?.result as PageOutline | null | undefined;
    if (!top) return null;
    const inner = results
      .filter((r) => r.frameId !== 0 && r.result)
      .map((r) => ({ frameId: r.frameId, outline: r.result as PageOutline }));
    return inner.length ? { ...top, inner } : top;
  },

  async clear(tabId: number): Promise<void> {
    await chrome.scripting
      .executeScript({ target: { tabId, allFrames: true }, func: () => globalThis.__pdfFormAssistant?.clear() })
      .catch(() => undefined);
  },
};
