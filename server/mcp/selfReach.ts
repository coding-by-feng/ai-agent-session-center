// selfReach.ts — how far a plain session's own tools (a `self` seat) reach past its own card (Dec 15 2026).
//
// The person sets it in Settings → CENTRAL, under "Give every session AASC tools" (runtime.ts `selfReachNow`):
//
//   self     the seat's own card only, as from Dec 10 2026
//   project  (the default) also this Mac's sessions in the folder the session was launched in, or below it
//   all      every session
//
// It is read at each call, so a change applies at once, and it widens the tools named in SELF_REACH_TOOLS and no other:
// a tool missing from the set, and a context no tool asked for (a completion, a resource subscription), stays on the
// seat's own card. Of those tools, the ones in SELF_ASK_TOOLS wait for the person, every time (selfAsk.ts).
//
// "Its project" is the folder in the card's launch config, never `projectPath`: a local card's `projectPath` follows the
// CLI's own folder at each SessionStart, so an agent could widen its reach by moving. A session launched in the home
// folder, above it, or in no known folder has no project, and reaches itself only.
//
// Pure: nothing here reads the setting, the store or the disk.

import type { EverySessionReach } from '../../src/types/central.js';
import type { Session } from '../../src/types/session.js';
import { expandHomePath } from './launchRule.js';
import { normalizeFolder } from './paths.js';
import { isWithin, scopePredicate, type OwnWorkerTest } from './scope.js';
import type { CentralRecord } from './types.js';

/** The tools that may name another session, as far as the setting allows. */
export const SELF_REACH_TOOLS: ReadonlySet<string> = new Set([
  'scope_get', 'session_get', 'queue_get', 'queue_add_item',
  'chat_read', 'chat_last_answer',
  'prompt_send', 'prompt_status',
  'task_delegate', 'task_wait', 'task_get', 'task_list', 'task_cancel',
  'session_create',
]);

/** Of those, the ones the person allows each time: they type into a session, or open one. */
export const SELF_ASK_TOOLS: ReadonlySet<string> = new Set(['prompt_send', 'task_delegate', 'session_create']);

/** The seat's own card: the one on its terminal, whatever id it was re-keyed to. */
export function selfCardOf(central: Pick<CentralRecord, 'kind' | 'scopeRef'>, sessions: readonly Session[]): Session | null {
  if (central.kind !== 'self' || !central.scopeRef) return null;
  return sessions.find((s) => s.terminalId === central.scopeRef) ?? null;
}

/** The folder a session was launched in, normalized; null for home, a folder above it, or none. */
export function launchFolderOf(card: Pick<Session, 'sshConfig'> | null, home: string): string | null {
  const written = expandHomePath(card?.sshConfig?.workingDir ?? '', home);
  if (written === null) return null;
  const folder = normalizeFolder(written);
  return isWithin(normalizeFolder(home), folder) ? null : folder;
}

export interface SelfReach {
  /** Which sessions this tool may name. */
  sees(s: Session): boolean;
  /** Which folders `session_create` may open a session in (the launch rule still judges each). */
  folder(folder: string): boolean;
}

/** What `tool` reaches for this seat under `reach`. `ownWorker`: a session this seat opened itself. `freehand`: under "Allow without asking". */
export function selfReachOf(
  central: Pick<CentralRecord, 'kind' | 'scopeRef'>,
  tool: string | undefined,
  reach: EverySessionReach,
  sessions: readonly Session[],
  home: string,
  ownWorker: OwnWorkerTest,
  freehand = false,
): SelfReach {
  const own = scopePredicate(central, []);
  const none: SelfReach = { sees: own, folder: () => false };
  // "Allow without asking" (freehand.ts): every tool it is offered names any session.
  if (tool !== undefined && freehand) return { sees: () => true, folder: () => true };
  if (tool === undefined || !SELF_REACH_TOOLS.has(tool)) return none;
  if (reach === 'all') return { sees: () => true, folder: () => true };
  if (reach !== 'project') return none;
  const root = launchFolderOf(selfCardOf(central, sessions), home);
  if (root === null) return none;
  const inProject = scopePredicate({ kind: 'project', scopeRef: root }, []);
  return {
    // In the project now, and launched in it: another project's session whose CLI moved here stays out.
    sees: (s) => own(s) || ownWorker(s) || (inProject(s) && isWithin(launchFolderOf(s, home) ?? '', root)),
    folder: (folder) => isWithin(normalizeFolder(folder), root),
  };
}
