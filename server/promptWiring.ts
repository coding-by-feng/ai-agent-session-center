// promptWiring.ts — the prompt route (AASC-42) wired to the live server: sessions,
// terminals, the control baton, the hook signals and the queue-image store. Kept
// apart from promptRouter.ts so that the router and the submitter stay testable
// without the session store, and this wiring is testable on its own.

import { basename } from 'node:path';
import type { Request, Router } from 'express';
import { asksInTerminal } from '../src/lib/terminalQuestion.js';
import { getSession } from './sessionStore.js';
import { getForegroundProcess, getTerminalSessionId, getTerminals, readTerminalScreenCells, tapTerminalOutput, writeToTerminal } from './sshManager.js';
import * as presence from './presenceManager.js';
import { centralCaller, clientIdFromRequest, reconnectCardTerminal, requireVisibleSession } from './apiRouter.js';
import { isLocalRequest } from './requestLocality.js';
import { remoteSeesSession } from './sessionVisibility.js';
import { fullComputerCheck } from './peerControl/fullAccess.js';
import { peerClientSees } from './peerControl/fullComputers.js';
import { extractToken, getTokenDeviceId, getTokenLineage, isLineageAlive } from './authManager.js';
import { onTerminalHook } from './hookSignals.js';
import { terminalHeard } from './heardTerminals.js';
import { resolveQueueImage } from './queueImages.js';
import { isAgentProcessName } from './mobile/phoneProfile.js';
import { agentPlace, behindOnScreen } from './agentPlace.js';
import type { PromptGateDeps } from './promptGate.js';
import { createPromptRouter } from './promptRouter.js';
import { createPromptSubmitter, type PromptSubmitter } from './promptSubmit.js';
import { promptOnScreen } from './promptOnScreen.js';
import { serverUntakenPrompts } from './untakenWiring.js';
import { clearInputBox, forgetTypedInput, noteTerminalWrite, noteTypedInput } from './inputBoxCapture.js';

const terminalExists = (terminalId: string): boolean => getTerminals().some((t) => t.terminalId === terminalId);

/**
 * May the remote caller behind `req` still reach a session? Its sign-in (token
 * lineage, which survives token refreshes) must still be alive: removing a phone
 * revokes its tokens, signing out removes them. And the session must still be
 * shared with remote devices, or the computer have Full control here: the same rule as the /sessions/:id gate.
 */
function remoteAccess(req: Request): (sessionId: string) => boolean {
  const lineage = getTokenLineage(extractToken(req));
  const full = fullComputerCheck(req);
  return (sessionId) => lineage !== null && isLineageAlive(lineage) && remoteSeesSession(full(), getSession(sessionId));
}

/** promptOnScreen.ts reads the screens these draw, by a session's `cliSource`. */
const READ_AGENTS: ReadonlySet<string> = new Set(['claude', 'codex']);
/** OpenCode and Antigravity (whose program is `agy`) draw their input box their own way. */
const UNREAD_AGENTS: ReadonlySet<string> = new Set(['opencode', 'antigravity', 'agy']);

/** Which CLI draws this terminal: the program in front, or the session's own when that program is ssh or tmux. */
function cliDrawing(terminalId: string): string {
  const inFront = getForegroundProcess(terminalId);
  if (agentPlace(inFront) !== 'behind') return basename(inFront ?? '').toLowerCase();
  const sessionId = getTerminalSessionId(terminalId) ?? terminalId;
  return (getSession(sessionId)?.cliSource ?? '').toLowerCase();
}

let shared: PromptSubmitter | null = null;

/**
 * The server's one sender, on the live terminals, sessions and hook signals. Everything that types a prompt gets this
 * same one (the prompt route, a voice call, a central's notices and its Esc): its line of prompts per terminal is what
 * keeps two of them from typing into each other. Each used to have its own, with its own line (Dec 24 2026).
 */
export function createServerPromptSubmitter(): PromptSubmitter {
  shared ??= createPromptSubmitter({
    write: (terminalId, data) => {
      if (!terminalExists(terminalId)) return false;
      // As POST /terminals/:id/write notes it: words without their Enter are still in the box, so nothing takes them out
      // of it and no Claude update restarts the session over them (cliUpdateRestart.ts).
      noteTerminalWrite(terminalId, data);
      noteTypedInput(terminalId, data);
      writeToTerminal(terminalId, data);
      return true;
    },
    getSession,
    isAgentForeground: (terminalId) => isAgentProcessName(getForegroundProcess(terminalId)),
    isCarried: (terminalId) => agentPlace(getForegroundProcess(terminalId)) === 'behind',
    seeBehind: async (terminalId) => {
      const seen = behindOnScreen(await readTerminalScreenCells(terminalId));
      return seen === 'unclear' && !READ_AGENTS.has(cliDrawing(terminalId)) ? 'unread' : seen;
    },
    onTerminalHook,
    terminalHeard,
    // After a slash command's Enter: hears the CLI say it has no such command (promptSubmit.ts).
    tapOutput: tapTerminalOutput,
    // Before it types and before every Enter: is a question open, is the prompt still in the box (promptScreenGuard.ts)?
    look: async (terminalId) => {
      if (UNREAD_AGENTS.has(cliDrawing(terminalId))) return null;
      const rows = await readTerminalScreenCells(terminalId);
      return (prompt) => (rows ? promptOnScreen(rows, prompt) : 'unreadable');
    },
    clearInput: async (terminalId) => {
      const cleared = await clearInputBox(terminalId, {
        readScreen: readTerminalScreenCells,
        write: writeToTerminal,
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
      if (cleared) forgetTypedInput(terminalId);
      return cleared;
    },
  });
  return shared;
}

/** The gate every prompt passes (promptGate.ts), on the live server: sent now, or from the queue. */
export function serverPromptGate(): PromptGateDeps {
  return {
    isLocal: isLocalRequest,
    isPhone: (req) => getTokenDeviceId(extractToken(req)) !== null,
    remoteAccess,
    stillShared: (sessionId, clientId) => peerClientSees(clientId, getSession(sessionId)),
    clientIdOf: clientIdFromRequest,
    getSession,
    terminalExists,
    foregroundProcess: getForegroundProcess,
    noteControlActivity: presence.noteControlActivity,
    canControl: presence.canControl,
    controller: presence.getController,
    submitter: createServerPromptSubmitter(),
  };
}

export function createServerPromptRouter(): Router {
  return createPromptRouter({
    ...serverPromptGate(),
    requireVisibleSession,
    resolveImage: (id) => resolveQueueImage(id),
    submitter: createServerPromptSubmitter(),
    untaken: serverUntakenPrompts(),
    asksInTerminal: (sessionId) => {
      const s = getSession(sessionId);
      return !!s && asksInTerminal(s);
    },
    // A person's prompt to a card whose agent isn't running starts it the way RECONNECT does (Nov 12 2026).
    startAgent: (sessionId, req) => reconnectCardTerminal(sessionId, centralCaller(req)).then((outcome) => outcome.ok),
  });
}
