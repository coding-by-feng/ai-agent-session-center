// builtinSeatsWiring.ts — the built-in seats on the running server: their file, folders and launch.

import { mkdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TerminalConfig } from '../../src/types/terminal.js';
import { createTerminalSession, getAllSessions } from '../sessionStore.js';
import { closeTerminal, createTerminal, getTerminals } from '../sshManager.js';
import { checkTerminalCapacity } from '../terminalCapacity.js';
import { createBuiltinSeats, type BuiltinSeats, type SeatLaunch } from './builtinSeats.js';
import { discardCentralTerminal, prepareCentralLaunch, spawnCentralTerminal } from './centralLaunch.js';
import { isSessionRestarting } from '../sessionRestart.js';
import { builtinSeatFolder } from './runtime.js';
import { centrals } from './centrals.js';

const TITLES = { global: 'Global Central', agenda: 'Agenda' } as const;

const dataDir = (): string =>
  process.env.APP_USER_DATA ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data');

async function launch(l: SeatLaunch): Promise<{ centralId: string; sessionId: string }> {
  const capacity = checkTerminalCapacity(getTerminals(), { sessions: 1 });
  if (!capacity.ok) throw new Error(capacity.error);
  // A folder of its own, so no project's instructions reach the agent.
  const workingDir = builtinSeatFolder(l.seat);
  mkdirSync(workingDir, { recursive: true });
  const central = prepareCentralLaunch(
    { kind: l.seat, ...(l.centralId === undefined ? {} : { centralId: l.centralId }) },
    { command: l.cli, permissionMode: null, workingDir, isLocal: true, roomExists: () => false, title: TITLES[l.seat] },
  );
  const config: TerminalConfig = {
    host: 'localhost',
    port: 22,
    username: userInfo().username,
    authMethod: 'key',
    workingDir,
    command: l.cli,
    sessionTitle: TITLES[l.seat],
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
