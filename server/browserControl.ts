/**
 * How this server drives each session's own browser (Dec 14 2026, docs/feature/frontend/browser-tab.md).
 *
 * The pages live in the desktop app's main process (electron/browserInstances.ts: one tab set per session, each tab a
 * WebContentsView in its own cookie partition). The server runs in that same process, so `startServer` is handed this
 * narrow surface, like the paired computers (peers/peerAccess.ts). A server started without it (npm / headless
 * `aasc-server`, a dev run, tests) has no browsers: every browser_* tool answers UNAVAILABLE.
 *
 * `key` is the session id. Element refs (`e12`) come from the tab's latest snapshot and stop working when its page
 * changes.
 */

export type TabNamer = 'person' | 'agent' | 'ai';

export interface BrowserTabView {
  id: string;
  url: string;
  title: string;
  name: string | null;
  nameBy: TabNamer | null;
  aiNaming: boolean;
  active: boolean;
  loading: boolean;
  naming: boolean;
}

export interface BrowserElement {
  ref: string;
  role: string;
  name: string;
  value?: string;
  /** e.g. checked, disabled, password. */
  state?: string[];
}

export interface BrowserSnapshot {
  tabId: string;
  url: string;
  title: string;
  elements: BrowserElement[];
  truncated: boolean;
}

/** Why the desktop app refused a browser call; the tool turns it into its own words. */
export type BrowserErrorCode = 'NOT_FOUND' | 'INVALID' | 'REFUSED' | 'LIMIT' | 'FAILED';

export class BrowserError extends Error {
  constructor(readonly code: BrowserErrorCode, message: string) {
    super(message);
    this.name = 'BrowserError';
  }
}

const CODES: ReadonlySet<string> = new Set(['NOT_FOUND', 'INVALID', 'REFUSED', 'LIMIT', 'FAILED']);

/** The desktop app throws its own class of the same name and codes (electron/ compiles apart): match by shape. */
export function asBrowserError(err: unknown): BrowserError | null {
  if (err instanceof BrowserError) return err;
  if (err instanceof Error && err.name === 'BrowserError') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && CODES.has(code)) return new BrowserError(code as BrowserErrorCode, err.message);
  }
  return null;
}

/** A tab's page changed, or its name or ✦ toggle did: the namer listens. */
export interface BrowserPageEvent {
  key: string;
  tabId: string;
  url: string;
  title: string;
  nameBy: TabNamer | null;
  aiNaming: boolean;
  /** The tab was closed (or its whole browser): forget it. */
  closed?: boolean;
}

export interface BrowserControl {
  tabs(key: string): BrowserTabView[];
  open(key: string, url: string, opts: { activate: boolean; name?: string | null }): Promise<BrowserTabView>;
  switchTo(key: string, tabId: string): BrowserTabView;
  close(key: string, tabId: string): void;
  navigate(key: string, tabId: string | null, url: string): Promise<BrowserTabView>;
  go(key: string, tabId: string | null, where: 'back' | 'forward' | 'reload'): Promise<BrowserTabView>;
  snapshot(key: string, tabId: string | null): Promise<BrowserSnapshot>;
  text(key: string, tabId: string | null, maxChars: number): Promise<{ tabId: string; url: string; title: string; text: string; truncated: boolean }>;
  /** A PNG of the tab's page. */
  screenshot(key: string, tabId: string | null): Promise<{ tabId: string; png: Buffer; width: number; height: number }>;
  click(key: string, tabId: string | null, ref: string): Promise<BrowserTabView>;
  /** Refuses a password field (REFUSED). */
  type(key: string, tabId: string | null, ref: string, text: string, opts: { submit: boolean; replace: boolean }): Promise<BrowserTabView>;
  press(key: string, tabId: string | null, keys: string): Promise<BrowserTabView>;
  /** Copies to the clipboard and returns what was copied. */
  copy(key: string, tabId: string | null, what: 'url' | 'title' | 'selection'): Promise<string>;
  rename(key: string, tabId: string, name: string | null, by: TabNamer, forUrl?: string): BrowserTabView;
  setNaming(key: string, tabId: string, on: boolean): void;
  onPageChanged(listener: (event: BrowserPageEvent) => void): () => void;
  /** A session was re-keyed (term-* → the CLI's id): its browser follows it. */
  rekey(oldKey: string, newKey: string): void;
}

let control: BrowserControl | null = null;

export function setBrowserControl(next: BrowserControl | null): void {
  control = next;
}

export function browserControl(): BrowserControl | null {
  return control;
}

/** sessionStore's re-key seam: a no-op without the desktop app. */
export function rekeyBrowser(oldKey: string, newKey: string): void {
  try {
    control?.rekey(oldKey, newKey);
  } catch {
    // A browser that can't follow keeps its old key; the session still works.
  }
}
