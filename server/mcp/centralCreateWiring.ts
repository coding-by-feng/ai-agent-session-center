// centralCreateWiring.ts — the launch behind `central_create` (Dec 23 2026): a room or project central started on the
// running server, the way the built-in seats start theirs (builtinSeatsWiring.ts): the checks and the mint of
// `prepareCentralLaunch`, a PTY spawned with `spawnCentralTerminal` (the token lives only in that PTY's environment),
// then the card. A failure after the spawn closes the terminal, so no token is left in a shell nobody sees.
//
// Kept apart from the tool so its tests never load the PTY or the session store.

import { userInfo } from 'node:os';
import type { TerminalConfig } from '../../src/types/terminal.js';
import { createTerminalSession } from '../sessionStore.js';
import { closeTerminal, createTerminal, getTerminals } from '../sshManager.js';
import { checkTerminalCapacity } from '../terminalCapacity.js';
import { discardCentralTerminal, prepareCentralLaunch, spawnCentralTerminal } from './centralLaunch.js';
import type { CentralLaunchSpec, LaunchedCentral } from './tools/centralCreate.js';
import { ToolError } from './types.js';

/** Starts the central the person allowed, or throws before anything is spawned (capacity, the launch checks). */
export async function launchScopedCentral(spec: CentralLaunchSpec): Promise<LaunchedCentral> {
  const capacity = checkTerminalCapacity(getTerminals(), { sessions: 1 });
  if (!capacity.ok) throw new ToolError('BUDGET', 'AASC is at its session limit.', 'Ask the person to close a session first.');
  const central = prepareCentralLaunch(
    { kind: spec.kind, scopeRef: spec.scopeRef },
    {
      command: spec.command,
      permissionMode: spec.permissionMode,
      workingDir: spec.folder,
      isLocal: true,
      roomExists: spec.roomExists,
      title: spec.title,
    },
  );
  const config: TerminalConfig = {
    host: 'localhost',
    port: 22,
    username: userInfo().username,
    authMethod: 'key',
    workingDir: spec.folder,
    command: spec.command,
    sessionTitle: spec.title,
    ...(spec.model === undefined ? {} : { model: spec.model }),
    ...(spec.effort === undefined ? {} : { effortLevel: spec.effort as TerminalConfig['effortLevel'] }),
    ...(spec.permissionMode === null ? {} : { permissionMode: spec.permissionMode }),
    // As openWorker: a folder the CLI never worked in gets its trust question asked of the person, not answered by AASC.
    ...(spec.knownFolder ? {} : { autoConfirmTrust: false as const }),
    central,
  };
  const terminalId = await spawnCentralTerminal(central, () => createTerminal(config, null));
  try {
    const { sessionId } = await createTerminalSession(terminalId, config);
    return { centralId: central.centralId, sessionId, terminalId };
  } catch (err) {
    discardCentralTerminal(central, terminalId, closeTerminal);
    throw err;
  }
}
