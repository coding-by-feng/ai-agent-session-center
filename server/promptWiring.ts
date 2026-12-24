// promptWiring.ts — the prompt route (AASC-42) wired to the live server: sessions,
// terminals, the control baton, the hook signals and the queue-image store. Kept
// apart from promptRouter.ts so that the router and the submitter stay testable
// without the session store, and this wiring is testable on its own.

import { basename } from 'node:path';
import type { Request, Router } from 'express';
import { getSession } from './sessionStore.js';
import { getForegroundProcess, getTerminals, readTerminalScreenCells, tapTerminalOutput, writeToTerminal } from './sshManager.js';
import * as presence from './presenceManager.js';
import { centralCaller, clientIdFromRequest, reconnectCardTerminal, requireVisibleSession } from './apiRouter.js';
import { isLocalRequest } from './requestLocality.js';
import { canSeeSession } from './sessionVisibility.js';
import { extractToken, getTokenLineage, isLineageAlive } from './authManager.js';
import { onTerminalHook } from './hookSignals.js';
import { resolveQueueImage } from './queueImages.js';
import { isAgentProcessName } from './mobile/phoneProfile.js';
import { createPromptRouter } from './promptRouter.js';
import { createPromptSubmitter, type PromptSubmitter } from './promptSubmit.js';
import { promptOnScreen } from './promptOnScreen.js';
import { clearInputBox } from './inputBoxCapture.js';

const terminalExists = (terminalId: string): boolean => getTerminals().some((t) => t.terminalId === terminalId);

/**
 * May the remote caller behind `req` still reach a session? Its sign-in (token
 * lineage, which survives token refreshes) must still be alive: removing a phone
 * revokes its tokens, signing out removes them. And the session must still be
 * shared with remote devices: the same rule as the /sessions/:id gate.
 */
function remoteAccess(req: Request): (sessionId: string) => boolean {
  const lineage = getTokenLineage(extractToken(req));
  return (sessionId) => lineage !== null && isLineageAlive(lineage) && canSeeSession(false, getSession(sessionId));
}

/** OpenCode and Antigravity draw their input box their own way: promptOnScreen.ts reads Claude Code's and Codex's. */
const UNREAD_AGENTS: ReadonlySet<string> = new Set(['opencode', 'agy']);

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
      writeToTerminal(terminalId, data);
      return true;
    },
    getSession,
    isAgentForeground: (terminalId) => isAgentProcessName(getForegroundProcess(terminalId)),
    onTerminalHook,
    // After a slash command's Enter: hears the CLI say it has no such command (promptSubmit.ts).
    tapOutput: tapTerminalOutput,
    // Before it types and before every Enter: is a question open, is the prompt still in the box (promptScreenGuard.ts)?
    look: async (terminalId) => {
      if (UNREAD_AGENTS.has(basename(getForegroundProcess(terminalId) ?? '').toLowerCase())) return null;
      const rows = await readTerminalScreenCells(terminalId);
      return (prompt) => (rows ? promptOnScreen(rows, prompt) : 'unreadable');
    },
    clearInput: (terminalId) => clearInputBox(terminalId, {
      readScreen: readTerminalScreenCells,
      write: writeToTerminal,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    }),
  });
  return shared;
}

export function createServerPromptRouter(): Router {
  const submitter = createServerPromptSubmitter();
  return createPromptRouter({
    requireVisibleSession,
    isLocal: isLocalRequest,
    remoteAccess,
    stillShared: (sessionId) => {
      const s = getSession(sessionId);
      return !!s && canSeeSession(false, s);
    },
    clientIdOf: clientIdFromRequest,
    getSession,
    terminalExists,
    foregroundProcess: getForegroundProcess,
    noteControlActivity: presence.noteControlActivity,
    canControl: presence.canControl,
    controller: presence.getController,
    resolveImage: (id) => resolveQueueImage(id),
    submitter,
    // A person's prompt to a card whose agent isn't running starts it the way RECONNECT does (Nov 12 2026).
    startAgent: (sessionId, req) => reconnectCardTerminal(sessionId, centralCaller(req)).then((outcome) => outcome.ok),
  });
}
