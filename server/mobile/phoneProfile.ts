// phoneProfile.ts — what a paired phone may do on this Mac (AASC-28).
//
// A password sign-in (an iPad's browser) keeps the dashboard's full power. A
// paired phone can be lost or stolen, so its session token gets a narrower set:
// watch and drive shared sessions, start claude or codex in a folder under the
// home folder that isn't hidden or private (AASC-54; a known project folder may
// be hidden), browse those folders' names, and read files inside shared
// sessions' projects. Nothing that starts a
// free-form command (startup commands, ops shells, SSH, tmux), writes files,
// loads or saves the workspace, or changes how the Mac itself is set up.
//
// Deny by default: a route missing from PHONE_ROUTES is refused, so a route added
// later stays closed to phones until someone decides otherwise. Mounted after
// authMiddleware, before the API router; the routes' own visibility and baton
// checks still run after it.
//
// A phone types into an agent terminal only while the agent itself is the
// terminal's foreground program: every agent terminal is a login shell with the
// CLI typed into it, so once the agent exits the same keystrokes would reach the
// shell. (A phone that never holds a terminal gets no keystrokes at all.)
//
// What this does NOT contain: driving an agent is driving everything the agent
// can do. Claude Code's `!` prefix runs a shell command straight from the prompt,
// and the agent itself acts within its own permission mode. The profile limits
// what the DASHBOARD does on a phone's behalf; what reaches the agent's prompt is
// the agent's business. See AASC-28 for the open decision on `!` from phones.

import { existsSync } from 'fs';
import { homedir } from 'os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { extraStartMode } from '../../src/lib/extraStartModes.js';
import { SWITCHABLE_MODES } from '../../src/lib/runMode.js';
import type { RoomOp } from '../../src/types/room.js';
import log from '../logger.js';
import { databaseDirectory } from '../dbPaths.js';
import { browsableFolder, expandHome, inside, realOrNull, touchesSecret, writtenFolder } from './homeFolders.js';
import type { PhoneFullGate } from './phoneFullGate.js';
import { isShowSecretsOnPhonesOn } from './phoneSecretsSetting.js';
import {
  filterPhoneChangesAnswer,
  filterPhoneChatAnswer,
  filterPhoneSubagentTranscriptAnswer,
  filterPhoneTranscriptAnswer,
} from './phoneChatFilter.js';

/** The one permission set a paired phone has. The desktop shows it next to each phone. */
export const PHONE_ACCESS = 'sessions-only' as const;
export type PhoneAccess = typeof PHONE_ACCESS;

/**
 * How a phone request is judged:
 * - allow     the route's own visibility and baton checks are enough
 * - terminal  never an ops shell (a plain command prompt)
 * - type      a terminal write: not an ops shell, and the agent must be in the foreground
 * - prompt    a prompt the Mac types and confirms (AASC-42), within the phone's per-minute
 *             prompt budget; the route itself checks the baton and that the agent is running
 * - answer    a waiting request's answer: a shared session whose agent is in the foreground
 * - files     read-only, inside a shared session's project
 * - commands  the autocomplete catalog, for a shared project or none
 * - upload    an image upload, within the phone's per-minute budget
 * - launch    a CLI AASC launches, in a known project folder or a folder under home that
 *             isn't hidden or private (AASC-54), nothing else
 * - folders   the folder browser: a folder under home that isn't hidden or private (AASC-54)
 * - origin    an AI popup: from a shared session, asked from a shared session's terminal, and a
 *             file it names (a file popup, AASC-57) one the phone may read
 * - room-op   a room change of a kind the phone's own screens make (PHONE_ROOM_OPS); the rooms
 *             router still checks which rooms and sessions it may see
 * On top of the rule, every route that opens a new agent terminal (opensTerminal)
 * counts against the phone's per-minute terminal budget (AASC-32).
 */
export type PhoneRule =
  | 'allow' | 'terminal' | 'type' | 'prompt' | 'answer' | 'files' | 'commands' | 'upload' | 'launch' | 'folders' | 'origin'
  | 'room-op' | 'explain';

/**
 * The room changes a phone's screens make (RoomSheets, SessionsScreen, RoomGroupParts). A new kind of room change
 * reaches a phone only once it is added here. 'alert-level' since Dec 15 2026 (the room sheet's Alert level): it
 * reaches every session in the room and its sub-rooms, so roomsRouter refuses it when one is hidden from the device.
 */
// Dec 14 2026: 'nest' — the room sheet's "Put inside a room…" and "Move out of …" (sub-rooms).
export const PHONE_ROOM_OPS: ReadonlySet<RoomOp['type']> = new Set<RoomOp['type']>(['create', 'rename', 'color', 'delete', 'move', 'nest', 'reorder', 'alert-level']);

interface PhoneRoute {
  method: RegExp;
  path: RegExp;
  rule: PhoneRule;
}

function route(method: string, path: string, rule: PhoneRule): PhoneRoute {
  return {
    method: new RegExp(`^(?:${method})$`),
    path: new RegExp(`^${path.replace(/:id\b/g, '[^/]+')}/?$`),
    rule,
  };
}

/** Everything a paired phone may call under /api. Paths are relative to /api. */
export const PHONE_ROUTES: readonly PhoneRoute[] = [
  // What the app reads to draw itself; each answer is already filtered for remote devices.
  route('GET', '/config', 'allow'),
  route('GET', '/health-check', 'allow'),
  route('GET', '/sessions', 'allow'),
  route('GET', '/queues', 'allow'),
  route('GET', '/terminals', 'allow'),
  route('GET', '/known-projects', 'allow'),
  route('GET', '/commands', 'commands'),
  route('GET', '/codex/models', 'allow'),
  route('GET', '/claude/models', 'allow'),
  route('GET', '/presence', 'allow'),
  route('POST', '/presence/control/(claim|release|release-all|request|grant)', 'allow'),
  route('GET|POST', '/agenda', 'allow'),
  route('PUT|DELETE', '/agenda/:id', 'allow'),
  route('PATCH', '/agenda/:id/toggle', 'allow'),
  // A task's attachments (Dec 19 2026, agendaMedia.ts). Since plan D10 (same day) a phone adds them too, within its
  // per-minute upload budget, and removes one (it may already delete the whole task). Files are served sandboxed.
  route('GET', '/agenda-media', 'allow'),
  route('GET', '/agenda-media/[a-f0-9]{32}(\\.[a-z0-9]{1,8})?', 'allow'),
  route('POST', '/agenda/:id/media', 'upload'),
  route('DELETE', '/agenda-media/[a-f0-9]{32}', 'allow'),
  // A shared session: the /sessions/:id gate answers 404 for every other one. The phone's
  // transcript reader is an AI popup's sheet ("Read last answer"); the chat has its own route.
  route('GET', '/sessions/:id/(source|transcript|queue)', 'allow'),
  // A subagent's own messages (AGENTS tab): the same session's content as its transcript.
  route('GET', '/sessions/:id/subagents/[^/]+/transcript', 'allow'),
  // The phone chat (AASC-41) and what a session edited (AASC-44): the chat router's own
  // /sessions/:id gate answers 404 for a session that isn't shared.
  route('GET', '/sessions/:id/(chat|changes|context-breakdown|prompt-images)', 'allow'),
  // One reply whole (Dec 16 2026): a chat page carries 16K characters of each; assistant text only, same visibility.
  route('GET', '/sessions/:id/chat/entry', 'allow'),
  route('GET', '/sessions/:id/changes/\\d+', 'allow'),
  // Pinned (Nov 2 2026, reversing AASC-50): a shared session's PINNED flag, so the Mac brings it back if it
  // ends. No more than Restart or Resume already let a phone do to the same session; kill still unpins first.
  route('PUT', '/sessions/:id/(queue|title|remark|muted|alerted|pinned|accent-color|character-model|ai-popup)', 'allow'),
  // The PINNED order (Nov 18 2026: the row sheet's Move up / Move down). The route takes only shared
  // sessions from a remote device and leaves the pins it can't see where they are.
  route('PUT', '/pinned-order', 'allow'),
  route('POST', '/sessions/:id/(queue/resume|kill|resume|restart-terminal|reconnect-terminal|fork|clone)', 'allow'),
  // Switch agent (Dec 15 2026): the toolbar's restart on another agent CLI, with a handoff. It opens a terminal like
  // Restart (opensTerminal counts it); the route refuses what the desktop menu greys out, among them an agent that
  // isn't turned on in Settings → Agents, which is also what a phone may launch (phoneClisFor).
  route('POST', '/sessions/:id/switch-agent', 'allow'),
  // Alert levels (Dec 15 2026): read the Mac's table and set a shared session's own level. The table's PUT stays this
  // Mac's (the router 404s another device). A room's level is a room op (PHONE_ROOM_OPS).
  route('GET', '/alert-levels', 'allow'),
  route('PUT', '/sessions/:id/alert-level', 'allow'),
  // The long-press menu's Summarize and the Recent prompts sheet (Nov 27 2026): the desktop peek's AI Summary.
  // Spends a short `claude -p` on the Mac; the route's /sessions/:id visibility gate still runs.
  route('POST', '/sessions/:id/recap', 'allow'),
  // Dec 19 2026 (plan D9): the Agents segment's ✦ Explain (a short `claude -p`, at most 2 at once on the Mac, and this
  // phone's own per-minute budget) and the Info screen's free-disk chip. Both routes sit behind /sessions/:id visibility.
  route('POST', '/sessions/:id/explain', 'explain'),
  route('GET', '/sessions/:id/disk', 'allow'),
  route('DELETE', '/sessions/:id', 'allow'),
  // An AI popup (AASC-20): a floating fork of a shared session, started from its
  // Conversation text. The API's own gate checks the same thing; this keeps the
  // profile honest about what it lets through.
  route('POST', '/sessions/spawn-floating', 'origin'),
  route('POST', '/queue-images', 'upload'),
  route('POST', '/queue-media', 'upload'), // a prompt's video (Oct 27 2026)
  route('POST', '/terminal-files', 'upload'), // a file for the terminal's prompt (Nov 26 2026)
  // Shared from the Mac (AASC-20): a paused append, the QUEUE badge record, saved prompts.
  route('POST', '/sessions/:id/queue/items', 'upload'), // may carry shared images
  route('GET|POST', '/sessions/:id/queue/sent', 'allow'),
  route('GET|POST', '/snippets', 'allow'),
  route('PATCH|DELETE', '/snippets/:id', 'allow'),
  route('POST', '/snippets/:id/use', 'allow'),
  // This phone's own library from before the Mac kept it, merged in once (Dec 24 2026); MAX_SNIPPETS holds.
  route('POST', '/snippets/import', 'allow'),
  // Rooms come from the Mac (AASC-20): read the cut it may see, and ask the Mac
  // for a change its screens make. Never PUT /rooms: only the Mac's window sets the list.
  route('GET', '/rooms', 'allow'),
  route('POST', '/rooms/ops', 'room-op'),
  // Alerts centrals raise (Nov 26 2026): the phone's Inbox lists and dismisses the ones on sessions it may see (the
  // alerts router cuts them and 404s a hidden one). Raising (POST /alerts) stays this Mac's centrals': no rule.
  route('GET', '/alerts', 'allow'),
  route('POST', '/alerts/:id/dismiss', 'allow'),
  // The notifications center (Dec 21 2026): the open and ended records of sessions it may see (the router cuts them,
  // and never hands a phone a paired computer's), and × for every device.
  route('GET', '/notifications', 'allow'),
  route('POST', '/notifications/dismiss', 'allow'),
  // Notes and history of a shared session (the history and note gates check the owner).
  route('GET', '/db/sessions/:id', 'allow'),
  route('GET|POST', '/db/sessions/:id/notes', 'allow'),
  route('POST', '/db/sessions/:id/note-media', 'upload'),
  route('PUT|DELETE', '/db/notes/:id', 'allow'),
  route('GET', '/note-media/:id', 'allow'),
  route('GET', '/db/prompts', 'allow'),
  // Terminals of shared sessions, never an ops shell.
  route('GET', '/terminals/:id/output', 'terminal'),
  route('POST', '/terminals/:id/write', 'type'),
  // Claude's input box into the queue box (Dec 24 2026): it clears the box, so typing's rule.
  route('POST', '/terminals/:id/take-input', 'type'),
  // A prompt for a shared session's agent, typed and confirmed by the Mac (AASC-42).
  route('POST', '/sessions/:id/prompt', 'prompt'),
  // One item of a shared session's queue, sent by the Mac now (Dec 24 2026): a prompt like any other.
  route('POST', '/sessions/:id/queue/items/\\d+/send', 'prompt'),
  // What became of that prompt: typed and confirmed, or why not.
  route('GET', '/sessions/:id/prompt/[A-Za-z0-9._:-]+', 'allow'),
  // Answering a waiting request from its card (AASC-43): the Mac picks the keys and types
  // them into the session's own agent terminal. The route checks visibility, the baton
  // and a per-device limit itself.
  route('POST', '/sessions/:id/requests/[^/]+/answer', 'answer'),
  // A question only the terminal shows (terminalQuestionAnswer.ts): the option's number, never keys.
  route('POST', '/sessions/:id/terminal-question/answer', 'answer'),
  // A note above the input box (terminalNoteAnswer.ts): one of its own digits, only while the box is empty.
  route('POST', '/sessions/:id/terminal-note/answer', 'answer'),
  // Another run mode in a running Claude (runModeRouter.ts). Bypass is not among them: it needs a restart.
  route('POST', '/sessions/:id/run-mode', 'answer'),
  // OpenCode's and Antigravity's models, and OpenCode's switch (agentModelRouter.ts, Dec 25 2026).
  route('GET', '/sessions/:id/agent-models', 'allow'),
  route('POST', '/sessions/:id/agent-model', 'answer'),
  // A voice call to the Voice central (Nov 15 2026): the route itself refuses one not shared with remote devices.
  route('GET', '/voice/status', 'allow'),
  // Which Global session answers Call AASC (Dec 19 2026, plan D15): shared ones only, checked by the route.
  route('GET', '/voice/centrals', 'allow'),
  route('PUT', '/voice/brain', 'allow'),
  route('POST', '/voice/call', 'allow'),
  route('POST', '/voice/call/:id/end', 'allow'),
  // Pause / resume a call (Dec 24 2026): the route answers only the call's own device.
  route('POST', '/voice/call/:id/pause', 'allow'),
  // The phone's own calls, live and paused (Dec 24 2026): the route lists only the caller's.
  route('GET', '/voice/active-calls', 'allow'),
  // What the Voice central is doing for that call (Nov 22 2026): the route answers only the call's own device.
  route('GET', '/voice/call/:id/progress', 'allow'),
  // The call screen's ＋ Add (Nov 24 2026): a file or a picked skill counts against the phone's upload budget (each
  // one also tells the paid voice session); the routes answer only the call's own device.
  route('POST', '/voice/call/:id/attach', 'upload'),
  route('POST', '/voice/call/:id/skill', 'upload'),
  route('DELETE', '/voice/call/:id/attach/[^/]+', 'allow'),
  // The call's "Not sent yet" rows (Jan 2 2027): the routes answer only the call's own device, and check again that it
  // may still see the session before anything is queued or sent. Sending counts as a prompt.
  route('PUT|DELETE', '/voice/call/:id/rows/[^/]+', 'allow'),
  route('PUT', '/voice/call/:id/rows', 'allow'),
  route('POST', '/voice/call/:id/rows/send', 'prompt'),
  // Call memory review (Nov 22 2026): the routes show a phone only global items and its visible projects'.
  route('GET', '/voice/memory', 'allow'),
  // Fixing a misheard word on the call screen (Dec 8 2026): kept at once as a global correction.
  route('POST', '/voice/memory/correction', 'allow'),
  route('POST', '/voice/memory/:id', 'allow'),
  // Saved calls for review (Dec 15 2026, callRecordsRouter.ts): the phone's Info → Calls. The router shows another
  // device only the calls it made itself, and only while that session is still shared with it; anything else is 404.
  route('GET', '/voice/calls', 'allow'),
  route('GET|DELETE', '/voice/calls/:id', 'allow'),
  route('POST', '/voice/calls/:id/reviewed', 'allow'),
  // Hold-to-talk dictation (Nov 16 2026): a clip in, text out; the route limits each device itself.
  route('POST', '/voice/dictate', 'allow'),
  route('DELETE', '/terminals/:id', 'terminal'),
  // Starting a session, and the folder browser that finds where (AASC-54): folder names under home.
  route('POST', '/terminals', 'launch'),
  route('GET', '/folders', 'folders'),
  // The project tab, read-only.
  route('GET', '/files/(list|read|stream|search|grep|resolve)', 'files'),
  // Skill-note favourites for the compose autocomplete (AASC-20, M9): key, fav, tags, abbr only.
  route('GET', '/skill-notes/favorites', 'allow'),
  // AASC Cloud, read-only, through the Mac's own connection (AASC-51): its state, the resources
  // and project records, a resource's latest versions. Names, versions, dates and sizes only;
  // every desktop cloud route stays under /resources (the RESOURCES local gate).
  route('GET', '/phone-cloud/(status|browse)', 'allow'),
  route('GET', '/phone-cloud/resources/:id/versions', 'allow'),
  // More → Resources (Oct 24 2026, plan 16): the desktop's Library, Cloud sync and Projects, read
  // through the Mac. The router hides project resources outside shared projects itself and counts
  // uses over shared sessions only; /resources stays Mac-only.
  route('GET', '/phone-resources/(library|sync|projects)', 'allow'),
  // Agenda Cloud Sync's state without the account (Dec 19 2026, plan D11, phoneAgendaSync.ts): read only.
  route('GET', '/phone-agenda-sync', 'allow'),
  // HISTORY → Archived, only the sessions archived while shared (Dec 19 2026, plan D12, archivedShared.ts).
  route('GET', '/archived-shared', 'allow'),
  // PROMPTS → Days over shared sessions only (Dec 19 2026, plan D14), and a summary written from those alone (Dec 24).
  route('GET', '/shared-daily-review', 'allow'),
  route('POST', '/shared-daily-review/[0-9-]{10}/summary', 'allow'),
  // More → Memory: the shared sessions' own use, and which to close (Dec 24 2026, sharedMemory.ts).
  route('GET', '/shared-session-memory', 'allow'),
  route('GET', '/phone-resources/item/[a-f0-9]{16}(/file)?', 'allow'),
  // Its project actions (Dec 7 2026, plan 16 P2): Check, Pull, Push and Clone through the desktop's
  // own project jobs, and reading back a job the phone started. The router checks the connection,
  // and Clone's folder against the phone's home-folder rule, before the desktop's checks run.
  route('POST', '/phone-resources/projects/[0-9a-f-]{36}/(check|pull|push|clone)', 'allow'),
  route('GET', '/phone-resources/jobs/[0-9a-f-]{36}', 'allow'),
  // Sync now over what the phone may see (Dec 19 2026, plan D13): conflicts and memory stay on the desktop.
  route('POST', '/phone-resources/sync-now', 'allow'),
  // The Mac's agent CLIs (Oct 25 2026): their versions, and starting `claude update` / `codex update`.
  // The command lines are fixed; the router limits a phone to one update per CLI per 10 minutes.
  route('GET', '/cli-versions', 'allow'),
  route('POST', '/cli-versions/(claude|codex)/update', 'allow'),
  // Are they signed in, and a terminal running a CLI's login (Oct 29 2026): on a headless server a phone
  // may be the only screen. The login line is fixed by the server (cliLoginTerminal.ts).
  route('GET', '/cli-auth', 'allow'),
  route('POST', '/cli-auth/(claude|codex)/login', 'allow'),
  // Accounts (Dec 24 2026). A login answers only the device that opened it (cliLogins.ts).
  route('GET', '/cli-auth/accounts', 'allow'),
  route('GET', '/cli-auth/logins/:id', 'allow'),
  route('POST', '/cli-auth/logins/:id/(code|cancel)', 'allow'),
  // A central's confirmations a phone may answer (P5-15, server/mcp/phoneConfirmRoutes.ts): only the tools whose
  // routes this table already lets a phone call, about sessions shared with it; the route checks both, at answer
  // time. Nothing under /mcp: that stays this Mac's own.
  route('GET', '/phone-confirms', 'allow'),
  route('POST', '/phone-confirms/[^/]+', 'allow'),
  // Full control (fullControlRouter.ts, Dec 24 2026): is it on for this phone, and its unlock.
  route('GET', '/phone-control', 'allow'),
  route('POST', '/phone-control/(challenge|unlock|lock)', 'allow'),
];

/** The rule for a phone request, or null when phones may not call it at all. */
export function phoneRuleFor(method: string, path: string): PhoneRule | null {
  const match = PHONE_ROUTES.find((r) => r.method.test(method) && r.path.test(path));
  return match?.rule ?? null;
}

// ── Files ────────────────────────────────────────────────────────────────────

/**
 * Where a project lives on disk, or null when a phone may not use it: it must
 * sit strictly inside the home folder (never `/`, the home folder itself, `/tmp`
 * or another volume) and never in a secrets or agent-config folder.
 */
export function phoneProjectRoot(projectPath: string, home: string): string | null {
  const real = realOrNull(projectPath);
  const realHome = realOrNull(home);
  if (!real || !realHome || real === realHome || !inside(real, realHome)) return null;
  return touchesSecret(relative(realHome, real)) ? null : real;
}

/** Is `p` the home folder itself (links followed)? */
function isHomeFolder(p: string, home: string): boolean {
  if (!isAbsolute(p)) return false;
  const real = realOrNull(p);
  return real !== null && real === realOrNull(home);
}

/** The real path a request points at; a missing file resolves through its folder. */
function realTarget(p: string): string | null {
  return realOrNull(p) ?? (() => {
    const parent = realOrNull(dirname(p));
    return parent ? join(parent, basename(p)) : null;
  })();
}

/**
 * May a phone read `target` (absolute)? Only inside a shared session's project,
 * after links are followed (a link in the project to ~/.ssh is still ~/.ssh),
 * and never a secrets folder, a secret-looking file or the server's own data folder.
 */
export function phoneMayRead(target: string, sharedProjects: readonly string[], home: string): boolean {
  if (!isAbsolute(target)) return false;
  const real = realTarget(resolve(target));
  const realHome = realOrNull(home);
  if (!real || !realHome || !inside(real, realHome) || touchesSecret(relative(realHome, real))) return false;
  // The server's own data (sessions.db, server-config.json, backups), wherever it sits.
  const dataDir = realOrNull(databaseDirectory()) ?? resolve(databaseDirectory());
  if (inside(real, dataDir)) return false;
  return sharedProjects.some((projectPath) => {
    const root = phoneProjectRoot(projectPath, home);
    return root !== null && inside(real, root);
  });
}

/**
 * What of a folder a phone may take in its zip (Dec 24 2026): `phoneMayRead` for everything under a folder it already
 * allowed, by name alone. The zip follows no links, so nothing under `folder` leads out of it.
 */
export function phoneFolderKeep(folder: string, home: string): (abs: string) => boolean {
  const realHome = realOrNull(home);
  const real = realOrNull(folder);
  if (!realHome || !real) return () => false;
  const dataDir = realOrNull(databaseDirectory()) ?? resolve(databaseDirectory());
  return (abs) => {
    const target = join(real, relative(folder, abs));
    return !touchesSecret(relative(realHome, target)) && !inside(target, dataDir);
  };
}

// ── Typing ───────────────────────────────────────────────────────────────────

/** Foreground programs that are an agent, not a shell (node-pty reports the process name). */
const AGENT_PROCESS_NAMES = new Set(['claude', 'codex', 'gemini', 'node', 'opencode', 'agy']);

/**
 * Claude Code's native installer runs `~/.local/share/claude/versions/<version>`, so the
 * kernel — and node-pty's `pty.process` — names the process `2.1.301`, never `claude`.
 * A version-shaped name counts only when that exact binary is there: a shell is never one.
 */
const NATIVE_CLAUDE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

function isNativeClaudeBinary(name: string): boolean {
  return NATIVE_CLAUDE_VERSION.test(name)
    && existsSync(join(homedir(), '.local', 'share', 'claude', 'versions', name));
}

/**
 * New session's recent projects as a phone sees them: only folders its launch rule takes as a
 * known project (`phoneProjectRoot`), so it never offers a one-tap start that is always refused
 * (the home folder itself, a private folder, anything outside home).
 */
export function filterPhoneKnownProjects(body: unknown, home: string): unknown {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { paths?: unknown }).paths)) return body;
  const paths = (body as { paths: unknown[] }).paths;
  return { ...(body as object), paths: paths.filter((p) => typeof p === 'string' && phoneProjectRoot(p, home) !== null) };
}

/** Is this terminal's foreground program an agent? Unknown (null) is not. */
export function isAgentProcessName(name: string | null | undefined): boolean {
  if (typeof name !== 'string' || /[\s\0]/.test(name)) return false;
  // Linux node-pty reads argv[0] from /proc, which may be an absolute
  // executable path. macOS reports the short process name. Do not split a
  // command line or accept a relative path as proof of a running agent.
  const executable = isAbsolute(name) ? basename(name) : name;
  if (AGENT_PROCESS_NAMES.has(executable.toLowerCase())) return true;
  if (!isNativeClaudeBinary(executable)) return false;
  return !isAbsolute(name)
    || resolve(name) === join(homedir(), '.local', 'share', 'claude', 'versions', executable);
}

/** Uploads (queue images, note media) one phone may make per minute. */
export const PHONE_UPLOADS_PER_MINUTE = 20;

/**
 * New agent terminals one phone may open per minute (AASC-32). Each one is a
 * PTY on the Mac, and the Mac has a hard ceiling (terminalCapacity.ts): a stuck
 * retry or a misbehaving app must not fill it. A person tapping makes a few.
 */
export const PHONE_TERMINALS_PER_MINUTE = 10;

/**
 * Prompts one phone may send through the Mac per minute (AASC-42). Each one types
 * into an agent's input box and presses Enter until the CLI takes it; a person sends
 * a few, a stuck retry loop sends many.
 */
export const PHONE_PROMPTS_PER_MINUTE = 20;

/** Folder listings one phone may ask for per minute (AASC-54): a person drills down a few a minute. */
export const PHONE_FOLDER_LISTS_PER_MINUTE = 60;

/** ✦ Explains one phone may ask for per minute (Dec 19 2026, plan D9): each spends a short `claude -p` on the Mac. */
export const PHONE_EXPLAINS_PER_MINUTE = 6;

const BUDGET_WINDOW_MS = 60_000;

/** The routes that open a new agent terminal: launch, resume, restart, reconnect, fork, clone, switch agent, AI popup. */
const TERMINAL_OPENING: ReadonlyArray<{ method: string; path: RegExp }> = [
  { method: 'POST', path: /^\/terminals\/?$/ },
  { method: 'POST', path: /^\/sessions\/[^/]+\/(resume|restart-terminal|reconnect-terminal|reconnect-ops-terminal|fork|clone|switch-agent)\/?$/ },
  { method: 'POST', path: /^\/sessions\/spawn-floating\/?$/ },
  { method: 'POST', path: /^\/cli-auth\/(claude|codex)\/login\/?$/ },
];

/** Does this request open a new agent terminal on the Mac? */
export function opensTerminal(method: string, path: string): boolean {
  return TERMINAL_OPENING.some((r) => r.method === method.toUpperCase() && r.path.test(path));
}

const one = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '');

/** The paths a project-tab request reads: its root and the file or folder in it. */
function filesTargets(req: Request, home: string): string[] | null {
  // A glob can make ripgrep include hidden folders the denylist protects.
  if (req.query.glob !== undefined) return null;
  if (req.path.startsWith('/files/resolve')) {
    const raw = one(req.query.path).trim();
    return raw ? [expandHome(raw, home)] : null;
  }
  const root = one(req.query.root);
  if (!root || !isAbsolute(root)) return null;
  return [root, resolve(root, one(req.query.path).replace(/^\/+/, ''))];
}

/**
 * A search answers with paths of its own: a text search returns lines from any
 * file under the root (ripgrep skips only hidden and ignored files, and the grep
 * fallback not even those), and a name search lists every name. A phone gets
 * only the hits it could open (AASC-20): `credentials.json`, `server.pem` or
 * `.claude/settings.json` never reach it, not even one line.
 */
export function filterPhoneSearchAnswer(body: unknown, root: string, shared: readonly string[], home: string): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !isAbsolute(root)) return body;
  const answer = body as { matches?: unknown; results?: unknown };
  const mayOpen = (p: unknown) => typeof p === 'string' && phoneMayRead(resolve(root, p.replace(/^\/+/, '')), shared, home);
  const field = (item: unknown, key: 'file' | 'path') => (item && typeof item === 'object' ? (item as Record<string, unknown>)[key] : undefined);
  return {
    ...answer,
    ...(Array.isArray(answer.matches) ? { matches: answer.matches.filter((m) => mayOpen(field(m, 'file'))) } : {}),
    ...(Array.isArray(answer.results) ? { results: answer.results.filter((r) => mayOpen(field(r, 'path'))) } : {}),
  };
}

// ── Launch ───────────────────────────────────────────────────────────────────

/**
 * The CLIs AASC launches. Not `gemini`: AASC no longer installs Gemini hooks (its support
 * is being removed, hooks/install-hooks-api.js), so a Gemini session would never get a card's
 * status, chat or prompts — the phone could start it and then never see it work.
 */
export const PHONE_CLIS: ReadonlySet<string> = new Set(['claude', 'codex']);

/**
 * The extra agents a phone may start (Nov 29 2026), by launch command → agent kind (src/lib/agentKinds.ts).
 * Each only while enabled in Settings → Hooks (`enabledClis`): without its hooks the phone would start a
 * session whose card never shows it working, the same reason the desktop menus hide it.
 */
const PHONE_EXTRA_CLIS: ReadonlyMap<string, string> = new Map([['opencode', 'opencode'], ['agy', 'antigravity']]);

/** The commands a phone may start, given the Mac's enabled agents, in launcher order. */
export function phoneClisFor(enabledClis: readonly string[] = []): string[] {
  const enabled = new Set(enabledClis);
  return [...PHONE_CLIS, ...[...PHONE_EXTRA_CLIS].filter(([, kind]) => enabled.has(kind)).map(([command]) => command)];
}

/** `claude or codex`, `claude, codex or opencode`. */
function orList(items: readonly string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

/**
 * What a phone's launch may carry: the quick-launch request plus the new-session
 * form's name, model and effort. Anything else is refused, among them a startup
 * command, an ops shell, SSH or tmux settings, an API key, Remote Control and a resume
 * id. A run mode since Dec 24 2026 for Claude, never bypass; since Dec 29 2026 also Antigravity's that still ask.
 */
export const PHONE_LAUNCH_FIELDS: ReadonlySet<string> = new Set([
  'workingDir', 'command', 'forceNew', 'requireExistingDir', 'sessionTitle', 'label', 'model', 'effortLevel', 'permissionMode',
]);

/** The run modes a phone may start Claude in. Never bypass, which would let it run anything unasked. */
export const PHONE_START_MODES: ReadonlySet<unknown> = new Set(SWITCHABLE_MODES);

/** May a phone start this CLI in this mode without Full control? The modes that still ask, and only the CLI's own. */
function isPhoneStartMode(command: unknown, mode: unknown): boolean {
  if (command === 'claude') return PHONE_START_MODES.has(mode);
  const extra = extraStartMode(command, mode);
  return extra !== undefined && !extra.fullControl;
}

/** The line a phone's launch runs: its CLI, plus the run mode it chose. */
export function phoneLaunchLine(fields: { command?: unknown; permissionMode?: unknown }): string {
  const mode = fields.permissionMode;
  const extra = extraStartMode(fields.command, mode);
  if (extra) return extra.flags ? `${String(fields.command)} ${extra.flags}` : String(fields.command);
  return mode && mode !== 'default' ? `${String(fields.command)} --permission-mode ${String(mode)}` : String(fields.command);
}

const OUTSIDE_HOME = 'A phone can start sessions only in a folder inside your home folder that isn’t hidden or private';

/** Why the folder check refused, in the words the phone shows. */
const FOLDER_REFUSALS = {
  outside: OUTSIDE_HOME,
  missing: 'There’s no folder at that path on the Mac',
} as const;

/**
 * `known`: a known project's folder (in `trustedDirs`: Claude Code has worked there). Any other
 * folder — a shared session's included, since a phone's own launch makes one — starts without
 * the dashboard confirming Claude's folder-trust prompt for it.
 */
export type PhoneLaunchDecision = { ok: true; workingDir: string; known: boolean } | { ok: false; reason: string };

/**
 * May a phone start this session, and in which real folder? A known project
 * folder (or a shared session's) as before — it may sit in a hidden folder,
 * never in a private one — or, since AASC-54, any existing folder under the home
 * folder that isn't hidden or private, after links are followed. Never the home
 * folder itself: the agent would take the whole home folder as its project.
 * `workingDir` is the real path that was checked, so the session starts there
 * and not wherever a link points by the time the terminal opens.
 */
export function phoneLaunchDecision(
  body: unknown,
  allowedDirs: readonly string[],
  home: string,
  trustedDirs: readonly string[] = allowedDirs,
  enabledClis: readonly string[] = [],
): PhoneLaunchDecision {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, reason: 'Choose a project folder and a CLI' };
  const fields = body as Record<string, unknown>;
  const extra = Object.keys(fields).filter((k) => fields[k] !== undefined && !PHONE_LAUNCH_FIELDS.has(k));
  if (extra.length > 0) return { ok: false, reason: `A phone can’t set ${extra.sort().join(', ')} when starting a session` };
  const clis = phoneClisFor(enabledClis);
  if (typeof fields.command !== 'string' || !clis.includes(fields.command)) {
    return { ok: false, reason: `A phone can start only ${orList(clis)}` };
  }
  if (fields.permissionMode !== undefined && !isPhoneStartMode(fields.command, fields.permissionMode)) {
    return { ok: false, reason: 'A phone can’t start a session in that run mode' };
  }
  return launchFolderDecision(fields.workingDir, allowedDirs, home, trustedDirs);
}

/**
 * The folder half of a launch rule (Dec 19 2026: shared with every remote sign-in, plan 18 F-1): a known
 * project folder or a shared session's, or an existing folder under home that isn't hidden or private,
 * never home itself. `workingDir` is the real path checked.
 */
export function launchFolderDecision(
  workingDir: unknown,
  allowedDirs: readonly string[],
  home: string,
  trustedDirs: readonly string[] = allowedDirs,
): PhoneLaunchDecision {
  if (typeof workingDir !== 'string' || workingDir.trim() === '') return { ok: false, reason: 'Choose a project folder' };
  const requested = expandHome(workingDir.trim(), home);
  const real = isAbsolute(requested) ? realOrNull(requested) : null;
  const isRoot = (dir: string): boolean => phoneProjectRoot(dir, home) === real;
  if (real && allowedDirs.some(isRoot)) return { ok: true, workingDir: real, known: trustedDirs.some(isRoot) };
  const folder = browsableFolder(requested, home);
  if (!folder.ok) return { ok: false, reason: FOLDER_REFUSALS[folder.reason] };
  if (folder.path === realOrNull(home)) {
    return { ok: false, reason: 'Choose a folder inside your home folder, not the home folder itself' };
  }
  return { ok: true, workingDir: folder.path, known: false };
}

/** Why a phone may not start this session, or null when it may. */
export function phoneLaunchRefusal(
  body: unknown,
  allowedDirs: readonly string[],
  home: string,
  enabledClis: readonly string[] = [],
): string | null {
  const decision = phoneLaunchDecision(body, allowedDirs, home, allowedDirs, enabledClis);
  return decision.ok ? null : decision.reason;
}

// ── AI popups ────────────────────────────────────────────────────────────────

/**
 * Is this AI popup refused? It forks a session's conversation, so the session it
 * comes from must be shared, and so must the session of the terminal it was asked
 * from (`spawnTerminalId`), which the spawner forks instead when it is set.
 *
 * A popup from a project file (AASC-57) names the file (`filePath`: Translate the
 * file, or an explanation that names its file). The phone read that file's text
 * through the `files` rule; the name must pass the same rule (`mayReadFile`:
 * inside a shared project, never a secret), so a phone can't point the agent at a
 * file it could never open. Without `mayReadFile` a named file is refused.
 */
export function phoneFloatingRefusal(
  body: unknown,
  deps: Pick<PhoneProfileDeps, 'isSharedSession' | 'sessionOfTerminal'>,
  mayReadFile?: (path: string) => boolean,
): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return true;
  const { originSessionId, spawnTerminalId, filePath } = body as Record<string, unknown>;
  if (typeof originSessionId !== 'string' || !originSessionId || !deps.isSharedSession(originSessionId)) return true;
  if (filePath !== undefined && filePath !== '') {
    if (typeof filePath !== 'string' || !mayReadFile || !mayReadFile(filePath)) return true;
  }
  if (spawnTerminalId === undefined) return false;
  if (typeof spawnTerminalId !== 'string') return true;
  const host = deps.sessionOfTerminal(spawnTerminalId);
  return !host || !deps.isSharedSession(host);
}

// ── Middleware ───────────────────────────────────────────────────────────────

export interface PhoneProfileDeps {
  /** The paired phone a request's session token belongs to, or null (a password sign-in, or the Mac). */
  phoneOf(req: Request): string | null;
  /** Project folders of the sessions shared with remote devices right now. */
  sharedProjectPaths(): string[];
  /** The quick-launch list (known project folders). */
  knownProjectPaths(): string[];
  isOpsTerminal(terminalId: string): boolean;
  /** Is this session shared with remote devices right now? Unknown is not. */
  isSharedSession(sessionId: string): boolean;
  /** The session a terminal belongs to, or null when it can't be told. */
  sessionOfTerminal(terminalId: string): string | null;
  /** The agent terminal a session runs in, or null when it has none. */
  terminalOfSession(sessionId: string): string | null;
  /** The terminal's foreground program (node-pty's process name), or null when unknown. */
  foregroundProcess(terminalId: string): string | null;
  /** The agents enabled in Settings → Hooks (`enabledClis`), read per launch; absent means Claude and Codex only. */
  enabledClis?(): readonly string[];
  /** The routes that need Full control (phoneFullGate.ts), asked before the table above. Absent: none open. */
  full?: PhoneFullGate;
  home?: string;
  now?: () => number;
}

const NOT_FOUND = { error: 'Not found', code: 'PHONE_NOT_ALLOWED' } as const;

export function createPhoneProfile(deps: PhoneProfileDeps): RequestHandler {
  const home = deps.home ?? homedir();
  const now = deps.now ?? Date.now;
  type Bucket = { windowStart: number; count: number };
  const uploads = new Map<string, Bucket>();
  const terminalsOpened = new Map<string, Bucket>();
  const prompts = new Map<string, Bucket>();
  const folderLists = new Map<string, Bucket>();
  const explains = new Map<string, Bucket>();

  /** Count one more in this phone's current minute; true when it goes over `limit`. */
  function overBudget(buckets: Map<string, Bucket>, phone: string, limit: number): boolean {
    const t = now();
    const bucket = buckets.get(phone);
    if (!bucket || t - bucket.windowStart >= BUDGET_WINDOW_MS) {
      buckets.set(phone, { windowStart: t, count: 1 });
      return false;
    }
    bucket.count++;
    return bucket.count > limit;
  }

  const overUploadBudget = (phone: string): boolean => overBudget(uploads, phone, PHONE_UPLOADS_PER_MINUTE);

  /** Whole seconds until this phone's budget in `buckets` starts over. */
  function retryAfter(buckets: Map<string, Bucket>, phone: string): number {
    const bucket = buckets.get(phone);
    if (!bucket) return 0;
    return Math.max(1, Math.ceil((bucket.windowStart + BUDGET_WINDOW_MS - now()) / 1000));
  }

  function refusal(rule: PhoneRule, req: Request, res: Response, phone: string): string | null {
    switch (rule) {
      case 'allow':
        return null;
      case 'terminal':
      case 'type': {
        const id = decodeURIComponent(req.path.split('/')[2] ?? '');
        if (deps.isOpsTerminal(id)) return 'an ops shell';
        if (rule === 'type' && !isAgentProcessName(deps.foregroundProcess(id))) return 'the agent is not running';
        return null;
      }
      case 'answer': {
        // The keys go to the session's own agent terminal. A hidden session is refused
        // like a missing route before anything about its terminal can show.
        const sessionId = decodeURIComponent(req.path.split('/')[2] ?? '');
        if (!deps.isSharedSession(sessionId)) return 'not shared';
        const terminalId = deps.terminalOfSession(sessionId);
        return terminalId && isAgentProcessName(deps.foregroundProcess(terminalId)) ? null : 'the agent is not running';
      }
      case 'commands': {
        const projectPath = one(req.query.projectPath);
        if (!projectPath) return null;
        const shared = deps.sharedProjectPaths();
        // A session in the home folder itself (a Global or Codex central, Nov 25 2026): its catalog is the
        // commands and skills under ~/.claude, ~/.codex and the plugins enabled for home. That is names and
        // descriptions only; the phone still reads no file there (phoneMayRead never accepts the home folder).
        if (isHomeFolder(projectPath, home) && shared.some((p) => isHomeFolder(p, home))) return null;
        return phoneMayRead(projectPath, shared, home) ? null : 'outside shared projects';
      }
      case 'upload':
        return overUploadBudget(phone) ? 'too many uploads' : null;
      case 'prompt':
        return overBudget(prompts, phone, PHONE_PROMPTS_PER_MINUTE) ? 'too many prompts' : null;
      case 'files': {
        const targets = filesTargets(req, home);
        const shared = deps.sharedProjectPaths();
        return targets && targets.every((t) => phoneMayRead(t, shared, home)) ? null : 'outside shared projects';
      }
      case 'launch': {
        const known = deps.knownProjectPaths();
        const decision = phoneLaunchDecision(req.body, [...known, ...deps.sharedProjectPaths()], home, known, deps.enabledClis?.() ?? []);
        if (!decision.ok) return decision.reason;
        // Start in the folder that was checked (`~` expanded, links followed), and only there:
        // never the home-folder fallback if it is gone by the time the terminal opens.
        const asked = req.body as Record<string, unknown>;
        req.body = { ...asked, command: phoneLaunchLine(asked), permissionMode: undefined, workingDir: decision.workingDir, requireExistingDir: true };
        // The folder rule ran here against this profile's home (Dec 19 2026): the route's own F-1 check skips it.
        res.locals.phoneLaunchChecked = true;
        // In a new folder the person on the phone answers Claude's trust prompt (its hooks and
        // MCP servers run once trusted); the dashboard doesn't confirm it for them.
        if (!decision.known) res.locals.phoneUntrustedFolder = true;
        return null;
      }
      case 'folders':
        // The path as written (no disk access here; the route checks the real path, off the event loop).
        if (!writtenFolder(one(req.query.path), home)) return 'outside the home folder or private';
        return overBudget(folderLists, phone, PHONE_FOLDER_LISTS_PER_MINUTE) ? 'too many folder lists' : null;
      case 'origin':
        return phoneFloatingRefusal(req.body, deps, (p) => phoneMayRead(p, deps.sharedProjectPaths(), home))
          ? 'not from a shared session, or a file outside shared projects'
          : null;
      case 'explain':
        return overBudget(explains, phone, PHONE_EXPLAINS_PER_MINUTE) ? 'too many explains' : null;
      case 'room-op': {
        const type = (req.body as { type?: unknown } | undefined)?.type;
        return typeof type === 'string' && (PHONE_ROOM_OPS as ReadonlySet<string>).has(type) ? null : 'not a room change the phone makes';
      }
    }
  }

  return (req: Request, res: Response, next: NextFunction): void => {
    const phone = deps.phoneOf(req);
    if (!phone) {
      next();
      return;
    }
    const full = deps.full?.(phone, req, res) ?? 'normal';
    if (full === 'answered') return;
    const rule = phoneRuleFor(req.method, req.path);
    let reason: string | null;
    try {
      reason = full === 'open' ? null : rule ? refusal(rule, req, res, phone) : 'not open to phones';
    } catch {
      reason = 'malformed request';
    }
    if (reason === null) {
      // Counted only once the profile lets it through: a refused request opens nothing.
      if (opensTerminal(req.method, req.path) && overBudget(terminalsOpened, phone, PHONE_TERMINALS_PER_MINUTE)) {
        log.warn('mobile', `Paired phone ${phone.slice(0, 8)} refused: ${req.method} ${req.path} (terminal budget)`);
        res.status(429).json({
          error: 'This phone opened a lot of terminals in the last minute. Wait a moment and try again.',
          code: 'PHONE_TERMINAL_LIMIT',
          retryAfter: retryAfter(terminalsOpened, phone),
        });
        return;
      }
      if (req.method === 'GET' && /^\/known-projects\/?$/.test(req.path)) {
        const json = res.json.bind(res);
        res.json = (body: unknown) => json(filterPhoneKnownProjects(body, home));
      }
      if (rule === 'files' && /^\/files\/(grep|search)\/?$/.test(req.path)) {
        const root = one(req.query.root);
        const shared = deps.sharedProjectPaths();
        const json = res.json.bind(res);
        res.json = (body: unknown) => json(filterPhoneSearchAnswer(body, root, shared, home));
      }
      // The chat, its edits and the transcripts (a subagent's too) show what the agent read and
      // wrote: never a secret file's content. The readers mark what touched one
      // (server/chat/secretMarks.ts, transcriptMarks.ts); this hides by the marks. The owner can turn that off
      // for their phones ("Show secret files on my phones", phoneSecretsSetting.ts).
      const chatRoute = /^\/sessions\/[^/]+\/(chat|changes|transcript|subagents\/[^/]+\/transcript)(?:\/[^/]+)?\/?$/.exec(req.path);
      if (rule === 'allow' && req.method === 'GET' && chatRoute && !isShowSecretsOnPhonesOn()) {
        const json = res.json.bind(res);
        const filter = chatRoute[1] === 'chat' ? filterPhoneChatAnswer
          : chatRoute[1] === 'transcript' ? filterPhoneTranscriptAnswer
            : chatRoute[1] === 'changes' ? filterPhoneChangesAnswer : filterPhoneSubagentTranscriptAnswer;
        res.json = (body: unknown) => json(filter(body));
      }
      next();
      return;
    }
    log.warn('mobile', `Paired phone ${phone.slice(0, 8)} refused: ${req.method} ${req.path} (${rule === 'launch' ? 'launch' : reason})`);
    // A launch says why, so the phone can show it; so does typing while the agent
    // isn't running, and an upload or a prompt over budget. Everything else answers like a
    // missing route, so a refused path can't be told from one that isn't there.
    if (rule === 'launch') {
      res.status(403).json({ ok: false, error: reason, code: 'PHONE_NOT_ALLOWED' });
      return;
    }
    if ((rule === 'type' || rule === 'answer') && reason === 'the agent is not running') {
      res.status(409).json({ error: `A phone can ${rule} only while the agent is running`, code: 'AGENT_NOT_RUNNING' });
      return;
    }
    if (rule === 'folders' && reason === 'too many folder lists') {
      res.status(429).json({ error: 'Too many folder lists from this phone; try again in a minute', code: 'PHONE_RATE_LIMITED' });
      return;
    }
    if (rule === 'upload') {
      res.status(429).json({ error: 'Too many uploads from this phone; try again in a minute', code: 'PHONE_RATE_LIMITED' });
      return;
    }
    if (rule === 'prompt') {
      res.status(429).json({
        error: 'This phone sent a lot of prompts in the last minute. Wait a moment and try again.',
        code: 'PHONE_PROMPT_LIMIT',
        retryAfter: retryAfter(prompts, phone),
      });
      return;
    }
    res.status(404).json(NOT_FOUND);
  };
}
