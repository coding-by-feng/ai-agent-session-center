/**
 * edition.ts — which desktop version this bundle is, and what Lite (and Lite Plus) keeps.
 *
 * Full and Lite are one codebase and two builds: `vite.config.lite.ts` defines
 * `__AASC_EDITION__` as 'lite', and nothing else about the code differs. Absent (tests,
 * harnesses, anything the server imports) reads as Full.
 *
 * IS_LITE stays a build-time constant so Rollup can drop what Lite leaves out
 * (`scripts/verify-lite-bundle.mjs` fails the build if it doesn't). Lite hides features: it
 * turns none off. The server, its routes and the queue scheduler run the same in both.
 *
 * The lists are allow-lists on purpose: a new tab, setting or shortcut shows in Full only,
 * until someone decides it belongs in Lite.
 *
 * A phone paired to Lite loads its screens from this same bundle and keeps all of them, so a
 * check in a component a phone also renders must exempt it (see TerminalContainer).
 */
export type AascEdition = 'full' | 'lite' | 'liteplus';

export interface EditionProfile {
  edition: AascEdition;
  /** Lite's hides apply: true in Lite and in Lite Plus. */
  isLite: boolean;
  /** Lite Plus (docs/plans/lite-plus.md): Lite with REVIEW added. */
  isLitePlus: boolean;
  displayName: string;
  /** The top tabs a Lite-family build shows. Full ignores this list. */
  navRoutes: readonly string[];
}

/**
 * What a build's `__AASC_EDITION__` means. Pure, so each edition is testable without a build.
 * Lite Plus is Lite plus REVIEW: `isLite` stays true there, so every Lite hide carries over and
 * only what Lite Plus adds needs an `IS_LITE_PLUS` check. Anything else reads as Full.
 */
export function editionProfile(raw: unknown): EditionProfile {
  if (raw === 'liteplus') {
    return {
      edition: 'liteplus', isLite: true, isLitePlus: true,
      displayName: 'AI Agent Session Center Lite Plus', navRoutes: ['/', '/history', '/review'],
    };
  }
  if (raw === 'lite') {
    return {
      edition: 'lite', isLite: true, isLitePlus: false,
      displayName: 'AI Agent Session Center Lite', navRoutes: ['/', '/history'],
    };
  }
  return { edition: 'full', isLite: false, isLitePlus: false, displayName: 'AI Agent Session Center', navRoutes: ['/', '/history'] };
}

const RAW_EDITION: unknown = typeof __AASC_EDITION__ === 'string' ? __AASC_EDITION__ : undefined;

// Written out from the raw define (not read off the profile object) so each stays a constant
// Rollup can fold: what a build never renders must drop out of its bundle.
export const IS_LITE: boolean = RAW_EDITION === 'lite' || RAW_EDITION === 'liteplus';
export const IS_LITE_PLUS: boolean = RAW_EDITION === 'liteplus';

export const APP_DISPLAY_NAME = editionProfile(RAW_EDITION).displayName;

/** The top tabs Lite shows (HISTORY is how a user reopens an old session); Lite Plus adds REVIEW. */
export const LITE_NAV_ROUTES: ReadonlySet<string> = new Set(editionProfile(RAW_EDITION).navRoutes);

/** The Settings tabs Lite shows. `account` is its Devices page: no sign-in, teams or sync (Dec 28 2026). */
export const LITE_SETTINGS_TABS: ReadonlySet<string> = new Set(['account', 'appearance', 'sound', 'translation']);

/**
 * The session tabs Lite shows, in its order (TERMINAL first, then COMMANDS, the session's plain shell, since
 * Nov 10 2026). A session with no terminal, such as a `claude` started in iTerm, has nothing else to read: it
 * gets CONVERSATION.
 */
export function liteSessionTabs<T extends { id: string }>(tabs: readonly T[], hasTerminal = true): T[] {
  // 'call': Lite has desktop voice calls too, once it has an OpenAI key (useSessionCall), so it keeps their transcript tab.
  const ids = ['terminal', 'commands', ...(hasTerminal ? [] : ['conversation']), 'project', 'aiPopups', 'call'];
  return ids.flatMap((id) => tabs.filter((tab) => tab.id === id));
}

const LITE_SHORTCUTS: ReadonlySet<string> = new Set([
  'newSession', 'scrollToBottom', 'terminalToggleAutoScroll',
  'switchLatestSession', 'jumpToSession', 'searchSessions', 'switchTabProject', 'switchTabTerminal', 'switchTabCommands', 'switchTabAiPopups', 'switchTabQueue',
  // The devices panel's Switch part, which Lite has too (plan 18 stage 2).
  'switchDevice',
  // An AI popup window's keys, named on its buttons. Only a focused window reacts.
  'floatMinimize', 'floatMaximize', 'floatClose',
]);

/** Whether a keyboard action exists in Lite: only those that reach something Lite shows. */
export function liteAllowsShortcut(actionId: string): boolean {
  return LITE_SHORTCUTS.has(actionId)
    || /^switchSession\d$/.test(actionId)
    || actionId.startsWith('fileBrowser');
}

/** The remote-only Lite Client opens a session directly, with the queue under its terminal. */
export const LITE_CLIENT_TABS = ['terminal', 'project'] as const;
