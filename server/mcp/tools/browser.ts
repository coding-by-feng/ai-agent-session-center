// tools/browser.ts — a session drives its OWN browser (Dec 14 2026, docs/feature/frontend/browser-tab.md).
//
// Each session has one browser in the desktop app (the BROWSER tab: electron/browserInstances.ts): its own tabs and its
// own cookie jar, kept across restarts. These tools reach it through the injected BrowserControl
// (server/browserControl.ts); without the desktop app they answer UNAVAILABLE.
//
// Whose browser: the caller's own session's (a self seat's card on its terminal, a central's own card). A global
// central may also READ another session's browser (browser_tabs / _snapshot / _text / _screenshot with `session`);
// nobody drives another session's browser. Page text, titles and addresses are written by websites: they reach the
// model fenced as untrusted. browser_type never types into a password field; sign-ins stay with the person.
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import type { Session } from '../../../src/types/session.js';
import { asBrowserError, browserControl, type BrowserControl, type BrowserTabView } from '../../browserControl.js';
import { resolveCentralSession } from '../centrals.js';
import type { ToolContext, ToolDef } from '../registry.js';
import { ToolError } from '../types.js';
import { defineTool, fence, plain } from './define.js';

const TAB = z.string().regex(/^t\d{1,9}$/).describe('A tab id from browser_tabs (t1, t2 …). Omit for the active tab.');
const REF = z.string().regex(/^e\d{1,6}$/).describe('An element ref from the latest browser_snapshot of that tab (e12).');
const URL_ARG = z.string().min(1).max(4_000).describe('An http(s) address, e.g. http://localhost:5173/ or https://example.com.');
const OTHER_SESSION = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe('Global centrals only: read ANOTHER session’s browser (its id from session_list). Omit for your own.');

const NAME_HINT = 'browser_tabs lists your tabs and their ids.';

function requireControl(): BrowserControl {
  const control = browserControl();
  if (!control) {
    throw new ToolError(
      'UNAVAILABLE',
      'This AASC has no session browsers: only the desktop app holds them.',
      'Use another browser tool you have, or ask the person to run this session in the AASC desktop app.',
    );
  }
  return control;
}

/** The caller's own session: a self seat's card on its terminal, a central's own card. */
function ownSession(ctx: ToolContext): Session {
  const all = ctx.sessions();
  const terminalId = ctx.central.kind === 'self' ? ctx.central.scopeRef : ctx.central.terminalId;
  const own = (terminalId ? all.find((s) => s.terminalId === terminalId) : undefined) ?? resolveCentralSession(ctx.central.centralId, all);
  if (!own) {
    throw new ToolError('NOT_FOUND', 'AASC can’t find this session’s card, so it has no browser yet.', 'Try again once the session shows in AASC.');
  }
  return own;
}

/** Whose browser a read looks at: your own, or (global centrals) the one named. */
function readTarget(ctx: ToolContext, other: string | undefined): string {
  if (other === undefined) return ownSession(ctx).sessionId;
  if (ctx.central.kind !== 'global') {
    throw new ToolError('NOT_IN_SCOPE', 'Only a global central may look at another session’s browser.', 'Omit `session` to use your own browser.');
  }
  const id = ctx.resolveSessionId(other);
  const session = id ? ctx.sessions().find((s) => s.sessionId === id) : undefined;
  if (!session || !ctx.inScope(session)) throw new ToolError('NOT_FOUND', 'No session has that id.', 'session_list names the sessions.');
  return session.sessionId;
}

/** A BrowserError in AASC's own words. */
async function call<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (thrown) {
    const err = asBrowserError(thrown);
    if (!err) throw thrown;
    switch (err.code) {
      case 'NOT_FOUND':
        throw new ToolError('NOT_FOUND', err.message, NAME_HINT);
      case 'INVALID':
        throw new ToolError('INVALID', err.message, 'Take a new browser_snapshot and use a ref from it.');
      case 'REFUSED':
        throw new ToolError('DENIED', err.message, 'Ask the person to do this step themselves in the BROWSER tab.');
      case 'LIMIT':
        throw new ToolError('BUDGET', err.message, 'Close a tab you no longer need (browser_close) first.');
      default:
        throw new ToolError('UPSTREAM', err.message, 'Try again; browser_reload may help.');
    }
  }
}

const src = (key: string, tabId: string): string => `browser:${plain(key.slice(0, 12), 12)}:${tabId}`;

function tabData(key: string, t: BrowserTabView) {
  return {
    id: t.id,
    active: t.active,
    url: fence(src(key, t.id), 'url', t.url),
    title: fence(src(key, t.id), 'title', t.title),
    name: t.name,
    nameBy: t.nameBy,
    loading: t.loading,
  };
}

const tabWords = (t: BrowserTabView): string => `tab ${t.id}${t.name ? ` (${t.name})` : ''}`;

const browserTabs = defineTool({
  name: 'browser_tabs',
  toolset: 'browser',
  title: 'List browser tabs',
  description:
    'Lists the tabs of this session’s own browser (the BROWSER tab in AASC): ids, addresses, titles, names and which is ' +
    'active. The browser keeps its tabs and sign-ins across restarts, so look here before opening a page again.',
  risk: 'read',
  phase: 1,
  input: { session: OTHER_SESSION },
  async run(args, ctx) {
    const control = requireControl();
    const key = readTarget(ctx, args.session);
    const tabs = control.tabs(key);
    return {
      data: { tabs: tabs.map((t) => tabData(key, t)) },
      summary: tabs.length === 0 ? 'No tabs open. browser_open opens one.' : `${tabs.length} tab${tabs.length === 1 ? '' : 's'} open.`,
    };
  },
});

const browserOpen = defineTool({
  name: 'browser_open',
  toolset: 'browser',
  title: 'Open a browser tab',
  description:
    'Opens a page in a new tab of this session’s own browser and shows it. Give the tab a short `name` (what it is for, ' +
    'at most 24 characters) so the person can tell tabs apart; otherwise AASC names it. Up to 12 tabs.',
  risk: 'write',
  phase: 2,
  input: {
    url: URL_ARG,
    name: z.string().max(80).optional().describe('A short name for the tab, e.g. "Checkout test".'),
    background: z.boolean().default(false).describe('Open it without switching to it.'),
  },
  async run(args, ctx) {
    const control = requireControl();
    const key = ownSession(ctx).sessionId;
    const tab = await call(() => control.open(key, args.url, { activate: !args.background, name: args.name ?? null }));
    return { data: { tab: tabData(key, tab) }, summary: `Opened ${tabWords(tab)}.` };
  },
});

const browserSwitch = defineTool({
  name: 'browser_switch',
  toolset: 'browser',
  title: 'Switch browser tab',
  description: 'Makes one of this session’s browser tabs the active (shown) one.',
  risk: 'write',
  phase: 2,
  idempotent: true,
  input: { tab: TAB },
  async run(args, ctx) {
    const control = requireControl();
    const key = ownSession(ctx).sessionId;
    const tab = await call(() => control.switchTo(key, args.tab));
    return { data: { tab: tabData(key, tab) }, summary: `Switched to ${tabWords(tab)}.` };
  },
});

const browserClose = defineTool({
  name: 'browser_close',
  toolset: 'browser',
  title: 'Close a browser tab',
  description: 'Closes one tab of this session’s browser. Its sign-ins stay (they belong to the browser, not the tab).',
  risk: 'write',
  phase: 2,
  input: { tab: TAB },
  async run(args, ctx) {
    const control = requireControl();
    const key = ownSession(ctx).sessionId;
    await call(() => control.close(key, args.tab));
    return { data: { closed: args.tab }, summary: `Closed tab ${args.tab}.` };
  },
});

const browserNavigate = defineTool({
  name: 'browser_navigate',
  toolset: 'browser',
  title: 'Go to an address',
  description: 'Loads an address in a tab of this session’s browser (the active one when `tab` is omitted), opening a tab if there is none.',
  risk: 'write',
  phase: 2,
  input: { url: URL_ARG, tab: TAB.optional() },
  async run(args, ctx) {
    const control = requireControl();
    const key = ownSession(ctx).sessionId;
    const tab = await call(() => control.navigate(key, args.tab ?? null, args.url));
    return { data: { tab: tabData(key, tab) }, summary: `Loaded in ${tabWords(tab)}.` };
  },
});

function historyTool(name: 'browser_back' | 'browser_forward' | 'browser_reload', where: 'back' | 'forward' | 'reload', title: string): ToolDef {
  return defineTool({
    name,
    toolset: 'browser',
    title,
    description: `${title} in a tab of this session’s browser (the active one when \`tab\` is omitted).`,
    risk: 'write',
    phase: 2,
    input: { tab: TAB.optional() },
    async run(args, ctx) {
      const control = requireControl();
      const key = ownSession(ctx).sessionId;
      const tab = await call(() => control.go(key, args.tab ?? null, where));
      return { data: { tab: tabData(key, tab) }, summary: `${title}: ${tabWords(tab)}.` };
    },
  });
}

const browserSnapshot = defineTool({
  name: 'browser_snapshot',
  toolset: 'browser',
  title: 'Read the page’s controls',
  description:
    'Lists the visible links, buttons, fields and other controls of a tab’s page, each with a ref (e12) for browser_click and ' +
    'browser_type. Refs last until the page changes: take a new snapshot after navigating.',
  risk: 'read',
  phase: 1,
  input: { tab: TAB.optional(), session: OTHER_SESSION },
  async run(args, ctx) {
    const control = requireControl();
    const key = readTarget(ctx, args.session);
    const snap = await call(() => control.snapshot(key, args.tab ?? null));
    const s = src(key, snap.tabId);
    const lines = snap.elements.map((e) => {
      const state = e.state && e.state.length > 0 ? ` [${e.state.join(', ')}]` : '';
      const value = e.value ? ` = ${JSON.stringify(e.value)}` : '';
      return `${e.ref} ${e.role} ${JSON.stringify(e.name)}${value}${state}`;
    });
    return {
      data: {
        tab: snap.tabId,
        url: fence(s, 'url', snap.url),
        title: fence(s, 'title', snap.title),
        elements: fence(s, 'page-controls', lines.join('\n')),
        truncated: snap.truncated,
      },
      summary: `${snap.elements.length} controls on tab ${snap.tabId}${snap.truncated ? ' (more below; scroll with browser_press PageDown and snapshot again)' : ''}.`,
    };
  },
});

const browserText = defineTool({
  name: 'browser_text',
  toolset: 'browser',
  title: 'Read the page’s text',
  description: 'The visible text of a tab’s page, up to `maxChars`.',
  risk: 'read',
  phase: 1,
  input: {
    tab: TAB.optional(),
    maxChars: z.number().int().min(200).max(40_000).default(8_000).describe('At most this many characters of text (200 to 40 000).'),
    session: OTHER_SESSION,
  },
  async run(args, ctx) {
    const control = requireControl();
    const key = readTarget(ctx, args.session);
    const page = await call(() => control.text(key, args.tab ?? null, args.maxChars));
    const s = src(key, page.tabId);
    return {
      data: { tab: page.tabId, url: fence(s, 'url', page.url), title: fence(s, 'title', page.title), text: fence(s, 'page-text', page.text), truncated: page.truncated },
      summary: `${page.text.length} characters from tab ${page.tabId}${page.truncated ? ' (cut)' : ''}.`,
    };
  },
});

let shotDir: Promise<string> | null = null;
const screenshotDir = (): Promise<string> => {
  shotDir ??= (async () => {
    const base = join(tmpdir(), 'aasc-browser-shots');
    await mkdir(base, { recursive: true, mode: 0o700 });
    return mkdtemp(join(base, 'run-'));
  })();
  return shotDir;
};

const browserScreenshot = defineTool({
  name: 'browser_screenshot',
  toolset: 'browser',
  title: 'Screenshot a tab',
  description: 'Saves a PNG of a tab’s page and answers its file path; read the file to see it.',
  risk: 'read',
  phase: 1,
  input: { tab: TAB.optional(), session: OTHER_SESSION },
  async run(args, ctx) {
    const control = requireControl();
    const key = readTarget(ctx, args.session);
    const shot = await call(() => control.screenshot(key, args.tab ?? null));
    const path = join(await screenshotDir(), `${plain(key.slice(0, 12), 12)}-${shot.tabId}-${ctx.now()}.png`);
    await writeFile(path, shot.png, { mode: 0o600 });
    return { data: { tab: shot.tabId, path, width: shot.width, height: shot.height }, summary: `Saved a ${shot.width}×${shot.height} screenshot of tab ${shot.tabId} to ${path}.` };
  },
});

const browserClick = defineTool({
  name: 'browser_click',
  toolset: 'browser',
  title: 'Click on the page',
  description: 'Clicks an element by its ref from browser_snapshot. A link that opens a new window opens a new tab here.',
  risk: 'write',
  phase: 2,
  input: { ref: REF, tab: TAB.optional() },
  async run(args, ctx) {
    const control = requireControl();
    const key = ownSession(ctx).sessionId;
    const tab = await call(() => control.click(key, args.tab ?? null, args.ref));
    return { data: { tab: tabData(key, tab) }, summary: `Clicked ${args.ref} on ${tabWords(tab)}.` };
  },
});

const browserType = defineTool({
  name: 'browser_type',
  toolset: 'browser',
  title: 'Type into a field',
  description:
    'Types text into a field by its ref from browser_snapshot (replacing what is there unless `replace` is false), and ' +
    'presses Enter when `submit` is true. Never types into a password field: sign-ins are the person’s.',
  risk: 'write',
  phase: 2,
  input: {
    ref: REF,
    text: z.string().max(10_000).describe('The text to type.'),
    submit: z.boolean().default(false).describe('Press Enter afterwards.'),
    replace: z.boolean().default(true).describe('Replace what the field holds (false: add to it).'),
    tab: TAB.optional(),
  },
  async run(args, ctx) {
    const control = requireControl();
    const key = ownSession(ctx).sessionId;
    const tab = await call(() => control.type(key, args.tab ?? null, args.ref, args.text, { submit: args.submit, replace: args.replace }));
    return { data: { tab: tabData(key, tab) }, summary: `Typed into ${args.ref} on ${tabWords(tab)}${args.submit ? ' and pressed Enter' : ''}.` };
  },
});

const browserPress = defineTool({
  name: 'browser_press',
  toolset: 'browser',
  title: 'Press keys',
  description: 'Presses a key or a combination in a tab, e.g. "Enter", "Escape", "PageDown", "Tab", "Meta+A".',
  risk: 'write',
  phase: 2,
  input: { keys: z.string().regex(/^[A-Za-z0-9+]{1,40}$/).describe('Key names joined with +.'), tab: TAB.optional() },
  async run(args, ctx) {
    const control = requireControl();
    const key = ownSession(ctx).sessionId;
    const tab = await call(() => control.press(key, args.tab ?? null, args.keys));
    return { data: { tab: tabData(key, tab) }, summary: `Pressed ${args.keys} on ${tabWords(tab)}.` };
  },
});

const browserCopy = defineTool({
  name: 'browser_copy',
  toolset: 'browser',
  title: 'Copy from a tab',
  description: 'Copies a tab’s address, title or selected text to the clipboard and answers it.',
  risk: 'write',
  phase: 2,
  input: { what: z.enum(['url', 'title', 'selection']).default('url').describe('The address, the title, or the text selected on the page.'), tab: TAB.optional() },
  async run(args, ctx) {
    const control = requireControl();
    const key = ownSession(ctx).sessionId;
    const text = await call(() => control.copy(key, args.tab ?? null, args.what));
    return { data: { copied: fence(`browser:${plain(key.slice(0, 12), 12)}`, args.what, text) }, summary: `Copied the ${args.what} (${text.length} characters).` };
  },
});

const browserRename = defineTool({
  name: 'browser_rename',
  toolset: 'browser',
  title: 'Name a browser tab',
  description:
    'Names a tab of this session’s browser (at most 24 characters: what it is for), or clears your name with null. A name the ' +
    'person gave stays theirs.',
  risk: 'write',
  phase: 2,
  idempotent: true,
  input: { tab: TAB, name: z.string().max(80).nullable().describe('What the tab is for, at most 24 characters; null clears your name.') },
  async run(args, ctx) {
    const control = requireControl();
    const key = ownSession(ctx).sessionId;
    const tab = await call(() => control.rename(key, args.tab, args.name, 'agent'));
    if (tab.nameBy === 'person') {
      return { data: { tab: tabData(key, tab) }, summary: `Kept the person’s name for tab ${tab.id}: ${tab.name}.` };
    }
    return { data: { tab: tabData(key, tab) }, summary: tab.name ? `Named tab ${tab.id}: ${tab.name}.` : `Cleared tab ${tab.id}'s name.` };
  },
});

export const browserTools: readonly ToolDef[] = [
  browserTabs,
  browserOpen,
  browserSwitch,
  browserClose,
  browserNavigate,
  historyTool('browser_back', 'back', 'Go back'),
  historyTool('browser_forward', 'forward', 'Go forward'),
  historyTool('browser_reload', 'reload', 'Reload'),
  browserSnapshot,
  browserText,
  browserScreenshot,
  browserClick,
  browserType,
  browserPress,
  browserCopy,
  browserRename,
];
