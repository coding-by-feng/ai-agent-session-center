// builtinSeatsWiring.ts — the built-in seats on the running server: their file, folders and launch.

import { mkdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TerminalConfig } from '../../src/types/terminal.js';
import { createTerminalSession, getAllSessions } from '../sessionStore.js';
import { closeTerminal, createTerminal, getTerminals } from '../sshManager.js';
import { checkTerminalCapacity } from '../terminalCapacity.js';
import { createBuiltinSeats, type BuiltinSeats, type SeatLaunch } from './builtinSeats.js';
import type { CentralCli } from './types.js';
import { discardCentralTerminal, prepareCentralLaunch, spawnCentralTerminal } from './centralLaunch.js';
import { isSessionRestarting } from '../sessionRestart.js';
import { builtinSeatFolder } from './runtime.js';
import { centrals } from './centrals.js';
import { nextGlobalName } from '../../src/lib/centralName.js';

const TITLES = { global: 'Global Central', agenda: 'Agenda', cleanup: 'Cleanup' } as const;

/**
 * The Cleanup seat's standing brief (Dec 8 2026), written into its own folder as CLAUDE.md and AGENTS.md at every
 * start, so Claude and Codex both read it. It proposes; the person decides: every close or kill goes through AASC's
 * confirm card, and the brief tells it to leave pinned and hands-off sessions alone.
 */
export const CLEANUP_BRIEF = `# AASC Cleanup

You are AASC's Cleanup session. Your one job: help the person tidy their AI agent sessions.

1. List every session with the aasc tools (session_list, session_get). Include memory use where the list gives it.
2. Propose closing only sessions that are clearly done or wasteful:
   - ended sessions still listed,
   - sessions idle for a long time (a day or more) with nothing queued,
   - duplicates (the same folder and agent, the older one idle),
   - sessions using a lot of memory while idle.
3. Show the person a short table first: session, why (ended / idle for how long / duplicate of which / memory), and
   what you suggest (close). Wait for them to choose.
4. Close only what they agreed to, one session at a time, with session_close (or session_kill when close fails).
   AASC shows its own confirm card for each: never try another way around a refusal.
5. Never touch a pinned session, a hands-off session, a central (including yourself), or a session that is working
   or waiting on the person. Never delete files, history or notes.

Finish with one line: how many were closed and how much memory that freed, if you know.
`;

const dataDir = (): string =>
  process.env.APP_USER_DATA ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data');

async function launch(l: SeatLaunch, name?: string): Promise<{ centralId: string; sessionId: string }> {
  const capacity = checkTerminalCapacity(getTerminals(), { sessions: 1 });
  if (!capacity.ok) throw new Error(capacity.error);
  // A folder of its own, so no project's instructions reach the agent.
  const workingDir = builtinSeatFolder(l.seat);
  mkdirSync(workingDir, { recursive: true });
  if (l.seat === 'cleanup') {
    for (const name of ['CLAUDE.md', 'AGENTS.md']) writeFileSync(join(workingDir, name), CLEANUP_BRIEF, { mode: 0o600 });
  }
  // Cleanup is a global central (it sees every session) with its own name, so it never takes the Global seat.
  const central = prepareCentralLaunch(
    {
      kind: l.seat === 'cleanup' ? 'global' : l.seat,
      ...(l.seat === 'cleanup' ? { name: 'Cleanup' } : name === undefined ? {} : { name }),
      ...(l.centralId === undefined ? {} : { centralId: l.centralId }),
    },
    { command: l.cli, permissionMode: null, workingDir, isLocal: true, roomExists: () => false, title: name ?? TITLES[l.seat] },
  );
  const config: TerminalConfig = {
    host: 'localhost',
    port: 22,
    username: userInfo().username,
    authMethod: 'key',
    workingDir,
    command: l.cli,
    // A seat the person renamed comes back under that name, card and all.
    sessionTitle: name ?? central.name ?? TITLES[l.seat],
    ...(l.model === undefined ? {} : { model: l.model }),
    ...(l.effort === undefined ? {} : { effortLevel: l.effort as TerminalConfig['effortLevel'] }),
    central,
  };
  const terminalId = await spawnCentralTerminal(central, () => createTerminal(config, null));
  try {
    const { sessionId } = await createTerminalSession(terminalId, config);
    return { centralId: central.centralId, sessionId };
  } catch (err) {
    discardCentralTerminal(central, terminalId, closeTerminal);
    throw err;
  }
}

let seats: BuiltinSeats | null = null;

/** The server's seats, made the first time they are asked for (the data folder is known by then). */
export function serverBuiltinSeats(): BuiltinSeats {
  seats ??= createBuiltinSeats({
    file: join(dataDir(), 'builtin-seats.json'),
    registry: centrals,
    sessions: () => Object.values(getAllSessions()),
    isTerminalLive: (id) => getTerminals().some((t) => t.terminalId === id),
    isRestarting: isSessionRestarting,
    launch,
  });
  return seats;
}

/**
 * Dec 16 2026: one more Global central, beside the seat's, with this agent. It holds no seat: it is an ordinary named
 * global central that starts in the Global seat's folder (no project's instructions reach it). Claude starts with the
 * seat's defaults (sonnet, medium); Codex and (Dec 17 2026) OpenCode with their own: no model or effort flags.
 */
export async function launchAnotherGlobal(cli: CentralCli): Promise<string> {
  const name = nextGlobalName(centrals.list().filter((c) => c.kind === 'global').map((c) => c.name));
  const made = await launch(cli === 'claude' ? { seat: 'global', cli, model: 'sonnet', effort: 'medium' } : { seat: 'global', cli, model: undefined, effort: undefined }, name);
  return made.sessionId;
}
