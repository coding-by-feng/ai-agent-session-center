/**
 * phoneRoutes.ts — the screens of the new phone frame (AASC-39), as paths.
 *
 *   /sessions                     Sessions tab root
 *   /sessions/<id>/chat|changes|project|prompts|agents|commands|notes   a session, on one segment (AASC-56)
 *   /sessions/<id>/terminal       a Claude / Codex session's terminal: a screen pushed
 *                                 over its Chat (Back returns to Chat); a plain
 *                                 shell's Terminal segment (Terminal · Project)
 *   /sessions/<id>/changes/<n>    one file's diff, from the Changes list (AASC-44)
 *   /sessions/<id>/info           its Info screen (AASC-46), and what Info opens:
 *   /sessions/<id>/info/queue|popups|calls
 *   /sessions/<id>/info/files     an old link: the Project segment now (/info/agents: Agents, /info/notes: Notes)
 *   /inbox   /queue   /more        the other tab roots
 *   /more/<page>                  History, Prompts, Saved prompts, Review, Agenda, Settings,
 *                                 This phone, About, UI kit
 *   /more/settings/<section>      a Settings page: back returns to the Settings list
 *   /more/resources[/projects]    More → Resources (plan 16): Library, Projects
 *   /more/resources/item/<id>     one Library resource: back returns to the Library
 *   /more/resources/projects/<id> one saved project: back returns to Projects
 *
 * Old links to the resource sync screens, removed Nov 2026, land on Projects:
 * /more/cloud (AASC-51's Cloud), /more/resources/cloud (Cloud sync) and
 * /more/cloud/<resourceId> (one cloud resource's versions).
 *
 * A path is what `phoneNavStore` keeps in its stacks and what the address bar
 * shows as `?m=<path>`, so a reload or a link lands on the same screen. Pure:
 * no DOM, no store.
 *
 * Old links (`?session=<id>&tab=terminal|conversation`, src/lib/deepLink.ts) map
 * onto the session's Chat, or its Terminal when that was asked for explicitly.
 */

export const PHONE_TABS = ['sessions', 'inbox', 'queue', 'more'] as const;
export type PhoneTab = (typeof PHONE_TABS)[number];

/** Every session path's last part. Which ones a session shows as tabs: `segmentsFor`. */
export const SESSION_SEGMENTS = ['chat', 'changes', 'project', 'prompts', 'agents', 'commands', 'notes', 'terminal'] as const;
export type SessionSegment = (typeof SESSION_SEGMENTS)[number];

export const MORE_PAGES = [
  'history', 'prompts', 'saved-prompts', 'review', 'agenda', 'days',
  'settings', 'appearance', 'accounts', 'notifications', 'translation', 'advanced',
  'phone', 'about', 'gallery', 'teams', 'mac-settings', 'centrals', 'memory',
] as const;
export type MorePage = (typeof MORE_PAGES)[number];

/** More → Resources' tabs (plan 16): the desktop RESOURCES tab's Library and Projects. */
export const RESOURCES_TABS = ['library', 'projects'] as const;
export type ResourcesTab = (typeof RESOURCES_TABS)[number];

/** The Settings pages: pushed over the Settings list, at /more/settings/<section>. */
export const SETTINGS_SECTIONS = ['appearance', 'accounts', 'notifications', 'translation', 'advanced'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** What a session's Info screen opens (AASC-46). Files moved to the Project segment (AASC-56), Agents to the Agents segment (Oct 22 2026), Notes to the Notes segment (Dec 25 2026). */
export const INFO_PAGES = ['queue', 'popups', 'calls'] as const;
export type InfoPage = (typeof INFO_PAGES)[number];

export type PhoneRoute =
  | { kind: 'tab-root'; tab: PhoneTab }
  | { kind: 'session'; sessionId: string; segment: SessionSegment }
  | { kind: 'diff'; sessionId: string; fileIndex: number }
  /** `page` null: Info itself. */
  | { kind: 'session-info'; sessionId: string; page: InfoPage | null }
  | { kind: 'more'; page: MorePage }
  /** More → Resources on one of its tabs (plan 16). */
  | { kind: 'resources'; tab: ResourcesTab }
  /** Resources → Everything: the Mac's own page (Dec 24 2026, Full control). */
  | { kind: 'resources-all' }
  /** One Library resource, by its catalog id (plan 16). */
  | { kind: 'resource-item'; id: string }
  /** One project saved to AASC Cloud, by its cloud id (Nov 2 2026). */
  | { kind: 'project-item'; id: string };

/** The same shape the backend accepts as a push session reference (deepLink.ts). */
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A file's index in a session's changes list (the server's own bound: 4 digits). */
const FILE_INDEX = /^\d{1,4}$/;

/** A Library resource's catalog id, as the Mac's phone-resources route takes it. */
const CATALOG_ID = /^[a-f0-9]{16}$/;

/** An AASC Cloud id (a saved project's, a cloud resource's): a canonical (lower-case) UUID. */
const CLOUD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A More page reached from another More page, not from the More list itself. */
const MORE_PARENT: Partial<Record<MorePage, MorePage>> = {
  gallery: 'phone',
  appearance: 'settings',
  accounts: 'settings',
  notifications: 'settings',
  translation: 'settings',
  advanced: 'settings',
};

const isOneOf = <T extends string>(list: readonly T[], value: string): value is T =>
  (list as readonly string[]).includes(value);

export function tabRootPath(tab: PhoneTab): string {
  return `/${tab}`;
}

export function sessionPath(sessionId: string, segment: SessionSegment = 'chat'): string {
  return `/sessions/${sessionId}/${segment}`;
}

/** One file's diff in a session's Changes (`fileIndex`: its index in the list, newest edit first). */
export function diffPath(sessionId: string, fileIndex: number): string {
  return `/sessions/${sessionId}/changes/${fileIndex}`;
}

/** A session's Info screen, or one of the screens it opens. */
export function infoPath(sessionId: string, page: InfoPage | null = null): string {
  return page ? `/sessions/${sessionId}/info/${page}` : `/sessions/${sessionId}/info`;
}

/** More → Resources on a tab (plan 16); the Library is the bare path. */
export function resourcesPath(tab: ResourcesTab = 'library'): string {
  return tab === 'library' ? '/more/resources' : `/more/resources/${tab}`;
}

/** The Mac's whole RESOURCES page, over the Library. */
export const RESOURCES_ALL_PATH = '/more/resources/all';

/** One Library resource (plan 16). */
export function resourceItemPath(id: string): string {
  return `/more/resources/item/${id}`;
}

/** One saved project, under Resources → Projects. */
export function projectItemPath(id: string): string {
  return `/more/resources/projects/${id}`;
}

export function phonePath(route: PhoneRoute): string {
  if (route.kind === 'tab-root') return tabRootPath(route.tab);
  if (route.kind === 'session') return sessionPath(route.sessionId, route.segment);
  if (route.kind === 'diff') return diffPath(route.sessionId, route.fileIndex);
  if (route.kind === 'session-info') return infoPath(route.sessionId, route.page);
  if (route.kind === 'resources') return resourcesPath(route.tab);
  if (route.kind === 'resources-all') return RESOURCES_ALL_PATH;
  if (route.kind === 'resource-item') return resourceItemPath(route.id);
  if (route.kind === 'project-item') return projectItemPath(route.id);
  return morePath(route.page);
}

/** A More page's path: a Settings page sits under /more/settings. */
export function morePath(page: MorePage): string {
  return isOneOf(SETTINGS_SECTIONS, page) ? `/more/settings/${page}` : `/more/${page}`;
}

/**
 * `path` with a re-keyed session's old id swapped for its new one (a /clear or a
 * resume gives the session a new id): the same screen, segment and page.
 * Anything else, or a new id this frame couldn't draw, comes back unchanged.
 */
export function renameSessionInPath(path: string, oldId: string, newId: string): string {
  const parts = path.split('/');
  if (parts[1] !== 'sessions' || parts[2] !== oldId || parts.length < 4) return path;
  const renamed = [...parts.slice(0, 2), newId, ...parts.slice(3)].join('/');
  return parsePhonePath(renamed) ? renamed : path;
}

/** The route a path names, or null for anything this frame doesn't draw. */
export function parsePhonePath(path: string): PhoneRoute | null {
  if (typeof path !== 'string' || !path.startsWith('/')) return null;
  const parts = path.slice(1).split('/');
  const [head] = parts;
  if (parts.length === 1) return isOneOf(PHONE_TABS, head) ? { kind: 'tab-root', tab: head } : null;
  if (head === 'sessions' && parts.length === 3) {
    const [, sessionId, segment] = parts;
    if (!SESSION_ID.test(sessionId)) return null;
    if (segment === 'info') return { kind: 'session-info', sessionId, page: null };
    if (!isOneOf(SESSION_SEGMENTS, segment)) return null;
    return { kind: 'session', sessionId, segment };
  }
  if (head === 'sessions' && parts.length === 4 && parts[2] === 'changes') {
    const [, sessionId, , index] = parts;
    if (!SESSION_ID.test(sessionId) || !FILE_INDEX.test(index)) return null;
    return { kind: 'diff', sessionId, fileIndex: Number(index) };
  }
  if (head === 'sessions' && parts.length === 4 && parts[2] === 'info') {
    const [, sessionId, , page] = parts;
    if (!SESSION_ID.test(sessionId)) return null;
    // Info → Files before AASC-56 (a saved stack, an old link): the Project segment.
    if (page === 'files') return { kind: 'session', sessionId, segment: 'project' };
    // Info → Agents before the Agents tab (Oct 22 2026): the Agents segment.
    if (page === 'agents') return { kind: 'session', sessionId, segment: 'agents' };
    // Info → Notes before the Notes tab (Dec 25 2026): the Notes segment.
    if (page === 'notes') return { kind: 'session', sessionId, segment: 'notes' };
    if (!isOneOf(INFO_PAGES, page)) return null;
    return { kind: 'session-info', sessionId, page };
  }
  if (head === 'more' && parts.length === 2 && isOneOf(MORE_PAGES, parts[1]) && !isOneOf(SETTINGS_SECTIONS, parts[1])) {
    return { kind: 'more', page: parts[1] };
  }
  if (head === 'more' && parts.length === 3 && parts[1] === 'settings' && isOneOf(SETTINGS_SECTIONS, parts[2])) {
    return { kind: 'more', page: parts[2] };
  }
  // API keys (before Oct 20 2026) and Voice (read aloud, removed Dec 15 2026): a saved stack or an old link lands on Settings.
  if (head === 'more' && parts.length === 3 && parts[1] === 'settings' && (parts[2] === 'api-keys' || parts[2] === 'voice')) {
    return { kind: 'more', page: 'settings' };
  }
  return parseResourcesPath(parts);
}

/** Where an old link to a resource sync screen lands (the sync screens were removed Nov 2026). */
const syncLinkLanding = (): PhoneRoute => ({ kind: 'resources', tab: 'projects' });

/** More → Resources' paths, and the old links to its resource sync screens. */
function parseResourcesPath(parts: string[]): PhoneRoute | null {
  if (parts[0] !== 'more') return null;
  // AASC-51's More → Cloud, and one cloud resource's versions under it.
  if (parts[1] === 'cloud' && (parts.length === 2 || (parts.length === 3 && CLOUD_ID.test(parts[2])))) return syncLinkLanding();
  if (parts[1] !== 'resources') return null;
  if (parts.length === 2) return { kind: 'resources', tab: 'library' };
  if (parts.length === 3 && parts[2] === 'all') return { kind: 'resources-all' };
  // Resources → Cloud sync.
  if (parts.length === 3 && parts[2] === 'cloud') return syncLinkLanding();
  if (parts.length === 3 && parts[2] !== 'library' && isOneOf(RESOURCES_TABS, parts[2])) return { kind: 'resources', tab: parts[2] };
  if (parts.length === 4 && parts[2] === 'item' && CATALOG_ID.test(parts[3])) return { kind: 'resource-item', id: parts[3] };
  if (parts.length === 4 && parts[2] === 'projects' && CLOUD_ID.test(parts[3])) return { kind: 'project-item', id: parts[3] };
  return null;
}

/** The tab a path belongs to when nothing else says (a reload, a link). */
export function tabOfPath(path: string): PhoneTab {
  const route = parsePhonePath(path);
  if (!route) return 'sessions';
  if (route.kind === 'tab-root') return route.tab;
  return route.kind === 'more' || route.kind === 'resources' || route.kind === 'resources-all'
    || route.kind === 'resource-item' || route.kind === 'project-item'
    ? 'more'
    : 'sessions';
}

/** The stack a link to `path` restores: its tab's root, any parent screens, then the path. */
export function pathChain(path: string): string[] {
  const route = parsePhonePath(path);
  if (!route) return [tabRootPath('sessions')];
  if (route.kind === 'tab-root') return [path];
  if (route.kind === 'session') {
    // A linked terminal lands over its Chat, so Back returns to Chat (AASC-56).
    return route.segment === 'terminal'
      ? [tabRootPath('sessions'), sessionPath(route.sessionId, 'chat'), path]
      : [tabRootPath('sessions'), path];
  }
  if (route.kind === 'diff') return [tabRootPath('sessions'), sessionPath(route.sessionId, 'changes'), path];
  if (route.kind === 'session-info') {
    // Under its session (on Chat: what a reload knows of it), and Info under its screens.
    const info = infoPath(route.sessionId);
    const base = [tabRootPath('sessions'), sessionPath(route.sessionId), info];
    return route.page ? [...base, path] : base;
  }
  if (route.kind === 'resources') return [tabRootPath('more'), resourcesPath(route.tab)];
  if (route.kind === 'resources-all') return [tabRootPath('more'), resourcesPath('library'), path];
  if (route.kind === 'resource-item') return [tabRootPath('more'), resourcesPath('library'), path];
  if (route.kind === 'project-item') return [tabRootPath('more'), resourcesPath('projects'), path];
  const chain: string[] = [];
  for (let page: MorePage | undefined = route.page; page; page = MORE_PARENT[page]) {
    chain.unshift(morePath(page));
  }
  return [tabRootPath('more'), ...chain];
}

// ---------------------------------------------------------------------------
// The address bar: ?m=<path>
// ---------------------------------------------------------------------------

export const PHONE_PATH_PARAM = 'm';

export function phonePathFromSearch(search: string): string | null {
  const path = new URLSearchParams(search).get(PHONE_PATH_PARAM);
  return path && parsePhonePath(path) ? path : null;
}

/** `href` reduced to path + query + hash, with `?m=` set to `path` (slashes left readable). */
export function withPhonePath(href: string, path: string): string {
  const url = new URL(href);
  url.searchParams.delete(PHONE_PATH_PARAM);
  const rest = url.searchParams.toString();
  const m = `${PHONE_PATH_PARAM}=${path.split('/').map(encodeURIComponent).join('/')}`;
  return `${url.pathname}?${rest ? `${rest}&` : ''}${m}${url.hash}`;
}

export function withoutPhonePath(href: string): string {
  const url = new URL(href);
  url.searchParams.delete(PHONE_PATH_PARAM);
  const rest = url.searchParams.toString();
  return `${url.pathname}${rest ? `?${rest}` : ''}${url.hash}`;
}

// ---------------------------------------------------------------------------
// Old deep links
// ---------------------------------------------------------------------------

/**
 * `?session=<id>&tab=…` as a new-frame path. `waitsForUser(id)` says whether the
 * session is waiting on an approval or a question right now: today's shell sends
 * those taps with `tab=terminal` (mobile/shell/src/notificationTap.ts), and in the
 * new design they open the chat, where the waiting card is. A `kind=approval|input`
 * parameter says the same thing outright.
 */
export function legacyDeepLinkToPath(search: string, waitsForUser: (sessionId: string) => boolean): string | null {
  const params = new URLSearchParams(search);
  const sessionId = params.get('session');
  if (!sessionId || !SESSION_ID.test(sessionId)) return null;
  const kind = params.get('kind');
  const askedForTerminal = params.get('tab') === 'terminal'
    && kind !== 'approval' && kind !== 'input'
    && !waitsForUser(sessionId);
  return sessionPath(sessionId, askedForTerminal ? 'terminal' : 'chat');
}

/**
 * The segment a session opens on: Chat for Claude Code and Codex, Terminal for
 * anything else (a plain shell, an unknown CLI), which has no transcript (DU1).
 */
export function defaultSegment(cli: string | null): SessionSegment {
  return cli === 'claude' || cli === 'codex' ? 'chat' : 'terminal';
}

// ---------------------------------------------------------------------------
// Segments and the terminal (AASC-56)
// ---------------------------------------------------------------------------

/** Claude Code and Codex sessions have a transcript, so a Chat; anything else shows its terminal. */
export function sessionHasChat(cli: string | null): boolean {
  return defaultSegment(cli) === 'chat';
}

/**
 * The tabs a session shows: Chat · Changes · Project · Prompts · Agents · Commands · Notes, or Terminal · Project ·
 * Commands · Notes for a shell. OpenCode and Antigravity have no Chat but do have prompts (`hasPrompts`, Dec 29 2026):
 * the shell's tabs and Prompts.
 */
export function segmentsFor(hasChat: boolean, hasPrompts = hasChat): readonly SessionSegment[] {
  if (hasChat) return ['chat', 'changes', 'project', 'prompts', 'agents', 'commands', 'notes'];
  return hasPrompts ? ['terminal', 'project', 'prompts', 'commands', 'notes'] : ['terminal', 'project', 'commands', 'notes'];
}

/**
 * What a session screen at `segment` shows. A shell has no Chat, Changes, Prompts or Agents (an agent
 * without a Chat has Prompts), so a path to one (a selection that opened Chat, a link) shows its Terminal; a
 * chat session's `terminal` is its pushed terminal screen, not a tab.
 */
export function shownSegment(segment: SessionSegment, hasChat: boolean, hasPrompts = hasChat): SessionSegment {
  return segment === 'terminal' || segmentsFor(hasChat, hasPrompts).includes(segment) ? segment : 'terminal';
}

/** The screens that open a session on `segment`, above whatever is under them. */
export function sessionScreens(sessionId: string, segment: SessionSegment, hasChat = true): string[] {
  return segment === 'terminal' && hasChat
    ? [sessionPath(sessionId, 'chat'), sessionPath(sessionId, 'terminal')]
    : [sessionPath(sessionId, segment)];
}

function isSessionScreen(path: string | undefined, sessionId: string): boolean {
  const route = path ? parsePhonePath(path) : null;
  return route?.kind === 'session' && route.sessionId === sessionId;
}

/**
 * `stack` with the session's terminal on top. A chat session's terminal goes over
 * its Chat (a Changes or Project segment on top becomes Chat), so Back returns to
 * Chat; a shell switches its top screen to the Terminal segment. Unchanged (the
 * same array) when the terminal is already on top.
 */
export function withTerminalOnTop(stack: readonly string[], sessionId: string, hasChat: boolean): readonly string[] {
  const wanted = sessionScreens(sessionId, 'terminal', hasChat);
  const run = sessionRunOnTop(stack, sessionId);
  const top = stack.slice(stack.length - run);
  if (top.length === wanted.length && top.every((p, i) => p === wanted[i])) return stack;
  // The session's own screens on top give way (a segment, a terminal left without Chat under it).
  return [...stack.slice(0, stack.length - run), ...wanted];
}

/**
 * `stack` with the session's own screens on top (its segment, its terminal and
 * the Chat under it) swapped for `path`: "N more need you" moves to the next
 * session without leaving this one's Chat behind.
 */
export function withSessionReplaced(stack: readonly string[], sessionId: string, path: string): string[] {
  const run = Math.max(1, sessionRunOnTop(stack, sessionId));
  return [...stack.slice(0, stack.length - run), path];
}

/**
 * `stack` back on the session's own screen, showing `segment` (Info → Files opens
 * the Project segment): everything above the session's segment screen goes, and
 * that screen switches segment. A chat session's pushed terminal is not a segment
 * screen and goes too. With no screen of the session in the stack, it is pushed.
 */
export function withSegmentShown(stack: readonly string[], sessionId: string, segment: SessionSegment, hasChat: boolean): string[] {
  for (let i = stack.length - 1; i >= 1; i--) {
    const route = parsePhonePath(stack[i]);
    if (route?.kind !== 'session' || route.sessionId !== sessionId) continue;
    if (hasChat && route.segment === 'terminal') continue;
    return [...stack.slice(0, i), sessionPath(sessionId, segment)];
  }
  return [...stack, sessionPath(sessionId, segment)];
}

/** How many screens at the top of `stack` are this session's own (its segments, its terminal). */
export function sessionRunOnTop(stack: readonly string[], sessionId: string): number {
  let n = 0;
  for (let i = stack.length - 1; i >= 1 && isSessionScreen(stack[i], sessionId); i--) n++;
  return n;
}
