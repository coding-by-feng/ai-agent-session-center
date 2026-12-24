// phoneFullRoutes.ts — what a phone with Full control may do besides the normal phone routes (Dec 24 2026).
//
// Read by the phone gate BEFORE the normal table (phoneProfile.ts PHONE_ROUTES): a route here needs Full control,
// turned on at the Mac for that phone and unlocked with Face ID or the like (fullControl.ts), over an encrypted
// connection. Deny by default stays: a route in neither table is a 404 for a phone, Full control or not.
//
// Never here, whatever the switch says: showing unshared sessions, approving phones and computers, the dashboard
// password, the Mac's cloud sign-in, team invites and sharing the Mac with a team, saved API keys, hooks, updating
// or resetting AASC, deleting files for good. Those stay on the Mac.
//
// These limits keep a phone from doing such things by its buttons. They don't contain someone who holds the unlocked
// phone: Commands is a shell, and a shell reads and runs what this Mac's user can.

import { homedir } from 'node:os';
import { basename, isAbsolute, resolve } from 'node:path';
import type { Request } from 'express';
import { reconstructPermissionFlags } from '../config.js';
import { rootFromRequest } from '../fileRoots.js';
import { isLocalSshHost } from '../sshManager.js';
import { isAgentProcessName, phoneClisFor, phoneLaunchLine, phoneMayRead, PHONE_LAUNCH_FIELDS, PHONE_START_MODES } from './phoneProfile.js';

export interface FullRouteDeps {
  home?: string;
  sharedProjectPaths(): string[];
  isOpsTerminal(terminalId: string): boolean;
  /** What runs in front in a terminal (sshManager getForegroundProcess); omitted: unknown. */
  foregroundProcess?(terminalId: string): string | null;
  enabledClis?(): readonly string[];
  /** May a phone attach to this tmux session of this Mac (phoneTmux.ts)? Omitted: none. */
  mayAttachTmux?(name: string): boolean;
}

export interface FullRoute {
  method: RegExp;
  path: RegExp;
  /** Only this kind of request to the route needs Full control; any other falls to the normal phone rule. */
  when?(req: Request, path: string, deps: FullRouteDeps): boolean;
  /** Full control only adds to this route: while it isn't open, the normal phone rule answers as ever. */
  extra?: true;
  /** Why it is refused even with Full control; null when it may go on to the route's own checks. */
  check?(req: Request, path: string, deps: FullRouteDeps): string | null;
  /** Rewrites the request into what the route takes; runs after `check`, once Full control is open. */
  prepare?(req: Request): void;
  /** What the Mac's list says once it is done, in plain words. Absent: reading, or a step of something listed. */
  action?: string;
  /** What it was about: a path, a session. Never file contents, keystrokes or a password. */
  detail?(req: Request, path: string): string;
}

const one = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '');
const bodyOf = (req: Request): Record<string, unknown> =>
  (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {});
const segment = (path: string, n: number): string => {
  try { return decodeURIComponent(path.split('/')[n] ?? ''); } catch { return ''; }
};
const sessionOf = (_req: Request, path: string): string => segment(path, 2);

function route(method: string, path: string, more: Omit<FullRoute, 'method' | 'path'> = {}): FullRoute {
  return { method: new RegExp(`^(?:${method})$`), path: new RegExp(`^${path.replace(/:id\b/g, '[^/]+')}/?$`), ...more };
}

// ── Files ────────────────────────────────────────────────────────────────────

/** Every project path a file request names, relative to its root: from the query, the body, and each item in it. */
function namedPaths(req: Request): string[] | null {
  const body = bodyOf(req);
  const out: string[] = [];
  const take = (v: unknown): boolean => {
    if (typeof v !== 'string' || v.includes('\0')) return false;
    out.push(v);
    return true;
  };
  if (req.query.path !== undefined && !take(one(req.query.path))) return null;
  if (body.path !== undefined && !take(body.path)) return null;
  for (const list of [body.paths, body.items]) {
    if (list === undefined) continue;
    if (!Array.isArray(list)) return null;
    for (const item of list) {
      if (typeof item === 'string') out.push(item);
      else if (!item || typeof item !== 'object' || !take((item as { from?: unknown }).from) || !take((item as { to?: unknown }).to)) return null;
    }
  }
  return out;
}

/** The project and every path in it must be ones the phone may read: a shared project's, never a secret. */
function fileCheck(req: Request, _path: string, deps: FullRouteDeps): string | null {
  // Both the query and the body can name a root; when they differ this is '' (fileRoots.ts).
  const root = rootFromRequest({ query: req.query as Record<string, unknown>, body: req.body, path: '' });
  const paths = namedPaths(req);
  if (!root || !isAbsolute(root) || !paths) return 'outside shared projects';
  // Replacing removes what was there for good, whole folders too.
  if (bodyOf(req).exists === 'replace' && Array.isArray(bodyOf(req).items)) return 'it can’t replace what is there';
  const shared = deps.sharedProjectPaths();
  const home = deps.home ?? homedir();
  const targets = [root, ...paths.map((p) => resolve(root, p.replace(/^[/\\]+/, '')))];
  return targets.every((t) => phoneMayRead(t, shared, home)) ? null : 'outside shared projects, or a private file';
}

const fileDetail = (req: Request): string => {
  const paths = namedPaths(req) ?? [];
  const root = rootFromRequest({ query: req.query as Record<string, unknown>, body: req.body, path: '' });
  return `${basename(root)}: ${paths.slice(0, 2).join(' → ')}${paths.length > 2 ? ` and ${paths.length - 2} more` : ''}`;
};

const files = (method: string, path: string, action?: string): FullRoute => route(method, path, { check: fileCheck, action, detail: fileDetail });

// ── New session ──────────────────────────────────────────────────────────────

/** What a normal phone launch may carry (PHONE_LAUNCH_FIELDS) plus SSH, tmux and a command of one's own. */
const FULL_LAUNCH_FIELDS: ReadonlySet<string> = new Set([
  ...PHONE_LAUNCH_FIELDS,
  'host', 'port', 'username', 'authMethod', 'privateKeyPath', 'password', 'tmuxSession', 'useTmux', 'enableOpsTerminal', 'remoteControlName',
]);

/** A launch the normal rule can't make and Full control can. A field outside both lists stays refused by the normal rule. */
function isFullLaunch(req: Request, _path: string, deps: FullRouteDeps): boolean {
  const body = bodyOf(req);
  const set = Object.keys(body).filter((k) => body[k] !== undefined);
  if (typeof body.command !== 'string' || !set.every((k) => FULL_LAUNCH_FIELDS.has(k))) return false;
  return set.some((k) => !PHONE_LAUNCH_FIELDS.has(k)) || body.permissionMode === 'bypassPermissions'
    || !phoneClisFor(deps.enabledClis?.() ?? []).includes(body.command);
}

const isClaudeCommand = (command: unknown): boolean => /^claude(?:\s|$)/.test(one(command).trim());

/** Each agent's ways to reopen an earlier conversation. Codex's `-c` sets an option, so only its words count. */
const REOPENS: Readonly<Record<string, RegExp>> = {
  claude: /^(?:-[a-z]*[cr]|--(?:continue|resume|from-pr|teleport|session-id)(?:=.*)?)$/,
  codex: /^(?:resume|fork)$/,
  opencode: /^(?:-[cs]|--(?:continue|session|fork)(?:=.*)?)$/,
  agy: /^(?:-c|--(?:continue|conversation)(?:=.*)?)$/,
};

/** Would this line reopen a conversation? It may be an unshared session's, and the new card would be shared. */
function reopensConversation(command: string): boolean {
  const words = command.trim().split(/\s+/);
  const at = words.findIndex((w) => Object.hasOwn(REOPENS, basename(w)));
  return at >= 0 && words.slice(at + 1).some((w) => REOPENS[basename(words[at])].test(w));
}

/** A run mode belongs to Claude: for another command it would be silently lost. */
function launchCheck(req: Request, _path: string, deps: FullRouteDeps): string | null {
  const { permissionMode, command, host, tmuxSession } = bodyOf(req);
  if (isLocalSshHost(one(host).trim() || undefined)) {
    if (tmuxSession !== undefined && !deps.mayAttachTmux?.(one(tmuxSession))) return 'that tmux session isn’t shared';
    if (reopensConversation(one(command))) return 'reopen a session from History instead';
  }
  return permissionMode === undefined || permissionMode === 'default'
    || (isClaudeCommand(command) && (permissionMode === 'bypassPermissions' || PHONE_START_MODES.has(permissionMode))) ? null : 'Only Claude has this run mode';
}

/** The run mode becomes part of the command line, as in a normal phone launch (phoneLaunchLine). */
function prepareLaunch(req: Request): void {
  const body = bodyOf(req);
  const mode = one(body.permissionMode);
  const command = mode === 'bypassPermissions' ? reconstructPermissionFlags(one(body.command), mode) : phoneLaunchLine(body);
  req.body = { ...body, permissionMode: undefined, command };
}

function launchDetail(req: Request): string {
  const body = bodyOf(req);
  const mode = one(body.permissionMode);
  return [one(body.command), mode && mode !== 'default' && `(${mode === 'bypassPermissions' ? 'Bypass permissions' : mode})`,
    one(body.tmuxSession) && `tmux ${one(body.tmuxSession)}`, one(body.host) && `on ${one(body.host)}`, one(body.workingDir) && `in ${one(body.workingDir)}`].filter(Boolean).join(' ');
}

// ── The table ────────────────────────────────────────────────────────────────

const isOps = (_req: Request, path: string, deps: FullRouteDeps): boolean => deps.isOpsTerminal(segment(path, 2));

export const PHONE_FULL_ROUTES: readonly FullRoute[] = [
  route('POST', '/sessions/:id/restart-terminal', {
    when: (req) => bodyOf(req).permissionMode !== undefined, action: 'Turned on Bypass permissions', detail: sessionOf,
  }),
  // The Commands tab: the session's plain shell. Its command lines are listed by shellLines.ts, not here.
  route('POST', '/sessions/:id/reconnect-ops-terminal', { action: 'Opened Commands', detail: sessionOf }),
  route('GET', '/terminals/:id/output', { when: isOps }),
  route('POST', '/terminals/:id/write', { when: isOps }),
  // A session that is no agent (a command of one's own, a server over SSH), or whose agent has ended.
  route('POST', '/terminals/:id/write', { when: (_req, path, deps) => !isAgentProcessName(deps.foregroundProcess?.(segment(path, 2))), extra: true }),
  route('DELETE', '/terminals/:id', { when: isOps, action: 'Closed Commands' }),
  // Changing files in a shared project. Delete goes to AASC's Trash; nothing here deletes for good.
  files('PUT', '/files/content', 'Saved a file'),
  files('PUT', '/files/upload', 'Uploaded a file'),
  files('POST', '/files/uploads', 'Uploaded a file'),
  files('GET|PUT|DELETE', '/files/uploads/:id'),
  files('POST', '/files/uploads/:id/complete'),
  files('POST', '/files/mkdir', 'Made a folder'),
  files('POST', '/files/move', 'Moved or renamed'),
  files('POST', '/files/copy', 'Copied'),
  files('POST', '/files/trash', 'Moved to the Trash'),
  files('GET', '/files/trash'),
  files('POST', '/files/trash/restore', 'Restored from the Trash'),
  // New session's "More options".
  route('POST', '/terminals', { when: isFullLaunch, check: launchCheck, prepare: prepareLaunch, action: 'Started a session', detail: launchDetail }),
  route('GET', '/ssh-keys'),
  route('POST', '/tmux-sessions'),
  // History.
  route('DELETE', '/db/sessions/:id', { action: 'Deleted a session from History', detail: (_req, path) => segment(path, 3) }),
];

/** The Full-control route this request is, or null. */
export function fullRouteFor(req: Request, path: string, deps: FullRouteDeps): FullRoute | null {
  return PHONE_FULL_ROUTES.find((r) => r.method.test(req.method) && r.path.test(path) && (r.when?.(req, path, deps) ?? true)) ?? null;
}

/** Is a plain shell the terminal's foreground program? Only then is a typed line a command, not an answer to one. */
export function isShellProcessName(name: string | null | undefined): boolean {
  return typeof name === 'string' && !isAgentProcessName(name) && /^-?(?:.*\/)?(?:zsh|bash|sh|fish|dash|ksh|tcsh|csh|nu|pwsh)$/.test(name);
}
