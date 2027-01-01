// terminalQuestionWiring.ts — questions only an agent's terminal shows (terminalQuestionWatch.ts), on the live server:
// they reach the card (`session.terminalQuestion`), alert when nobody is at that terminal, and take an answer from any
// device through POST /api/sessions/:id/terminal-question/answer (terminalQuestionAnswer.ts). Also the run mode switch
// (runModeRouter.ts), which presses keys behind the same gates.

import type { Request, Router } from 'express';
import { agentPlace } from './agentPlace.js';
import { answerNote } from './answerNote.js';
import { answerOnScreen } from './answerOnScreen.js';
import { clientIdFromRequest, requireVisibleSession } from './apiRouter.js';
import { onEveryHook } from './hookSignals.js';
import { MCP_CLIENT_PREFIX } from './mcp/policy.js';
import * as presence from './presenceManager.js';
import { isLocalRequest } from './requestLocality.js';
import type { AgentTerminalGate } from './requestAnswer.js';
import { switchRunMode } from './runMode.js';
import { createRunModeRouter } from './runModeRouter.js';
import { createAgentModelRouter } from './agentModelRouter.js';
import { getAgyModels } from './agyModelCatalog.js';
import { askOpencode } from './opencodeControl.js';
import {
  getSession, noteAgentModel, noteCardOn, noteRunMode, questionCardOn, resumableIdOf, setTerminalNote, setTerminalQuestion,
} from './sessionStore.js';
import {
  getForegroundProcess, getTerminals, onTerminalExit, readTerminalScreenCells, registerTerminalChunkCallback, writeToTerminal,
  isLocalSshHost,
} from './sshManager.js';
import type { ScreenQuestion } from './screenQuestion.js';
import { createTerminalNoteAnswerRouter } from './terminalNoteAnswer.js';
import { createNoteWatch, type NoteWatch } from './terminalNoteWatch.js';
import { createTerminalQuestionAnswerRouter } from './terminalQuestionAnswer.js';
import { registerQuestionNudge } from './terminalQuestionNudge.js';
import { createQuestionWatch, type QuestionWatch } from './terminalQuestionWatch.js';
import { serverUntakenPrompts } from './untakenWiring.js';

/** Someone gave the session input this recently: they see its question themselves, or just opened that menu. */
export const AT_TERMINAL_MS = 20_000;
/** The CLIs whose screens questionOnScreen can read. */
const READABLE: ReadonlySet<string> = new Set(['claude', 'codex']);
/**
 * What a dialog's drawing has in it: its pointer, or the keys at its foot. A status line that redraws in an idle
 * terminal has neither, and a look costs a replay of the terminal's output.
 */
const DIALOG_MARK_RE = /[❯›▔]|\b(?:esc|enter)\b/iu;

function personAtTerminal(sessionId: string): boolean {
  const holder = presence.getController(sessionId);
  return !!holder && !holder.clientId.startsWith(MCP_CLIENT_PREFIX)
    && typeof holder.lastInputAt === 'number' && Date.now() - holder.lastInputAt < AT_TERMINAL_MS;
}

/** They sent something from a phone and put it away, or left the terminal: a question still open then alerts after all. */
function alertLater(terminalId: string, question: ScreenQuestion): void {
  setTimeout(() => {
    const card = questionCardOn(terminalId);
    if (card?.shown !== question.id || !card.look) return;
    if (personAtTerminal(card.sessionId)) alertLater(terminalId, question);
    else setTerminalQuestion(terminalId, question, true);
  }, AT_TERMINAL_MS).unref();
}

/** Notes above Claude's input box: no hook tells of them, and they come while it works. */
function startNoteWatch(): NoteWatch {
  return createNoteWatch({
    card: (terminalId) => {
      const card = noteCardOn(terminalId);
      if (!card || (card.cli ?? 'claude').toLowerCase() !== 'claude') return null;
      return { shown: card.shown, look: card.look && agentPlace(getForegroundProcess(terminalId)) !== 'none' };
    },
    read: readTerminalScreenCells,
    show: setTerminalNote,
  });
}

function startWatch(notes: NoteWatch): QuestionWatch {
  const watch = createQuestionWatch({
    card: (terminalId) => {
      const card = questionCardOn(terminalId);
      if (!card) return null;
      const readable = READABLE.has((card.cli ?? 'claude').toLowerCase());
      return { shown: card.shown, look: card.look && readable && agentPlace(getForegroundProcess(terminalId)) !== 'none' };
    },
    read: readTerminalScreenCells,
    show: (terminalId, question) => {
      const card = questionCardOn(terminalId);
      if (!card) return;
      const attended = personAtTerminal(card.sessionId);
      setTerminalQuestion(terminalId, question, !attended);
      if (question && attended) alertLater(terminalId, question);
      // A message that met the question goes out once it is answered.
      serverUntakenPrompts().look(card.sessionId);
    },
  });
  registerTerminalChunkCallback((terminalId, data) => {
    notes.noteOutput(terminalId, data);
    // A question on the card may be gone after any output; a new one draws a mark.
    if (DIALOG_MARK_RE.test(data) || questionCardOn(terminalId)?.shown) watch.noteOutput(terminalId);
  });
  registerQuestionNudge((terminalId) => watch.noteOutput(terminalId));
  // A turn that ended, or a permission a hook only guessed at: what was drawn meanwhile was not looked at.
  onEveryHook((signal) => {
    if (questionCardOn(signal.terminalId)?.look) watch.noteOutput(signal.terminalId);
  });
  onTerminalExit((terminalId) => {
    watch.forget(terminalId);
    notes.forget(terminalId);
  });
  return watch;
}

const gate: AgentTerminalGate = {
  clientIdOf: clientIdFromRequest,
  isLocal: isLocalRequest,
  canControl: presence.canControl,
  noteControlActivity: presence.noteControlActivity,
  terminalExists: (terminalId) => getTerminals().some((t) => t.terminalId === terminalId),
  foregroundProcess: getForegroundProcess,
};

/** Keys into a terminal whose screen is read back after each one. */
const keys = {
  read: readTerminalScreenCells,
  write: (id: string, data: string): boolean => {
    // The agent may have ended since the screen was read: a key would reach the shell under it.
    if (!gate.terminalExists(id) || agentPlace(getForegroundProcess(id)) === 'none') return false;
    writeToTerminal(id, data);
    return true;
  },
  wait: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
};

export function createServerTerminalQuestions(
  onAnswered: (sessionId: string, req: Request) => void,
  /** An answer's last key reached this terminal: end its wait once the agent works again (wsManager's dialog watch). */
  onAnswerTyped: (terminalId: string) => void = () => {},
): Router {
  const notes = startNoteWatch();
  const watch = startWatch(notes);
  const router = createTerminalQuestionAnswerRouter({
    ...gate,
    requireVisibleSession,
    getSession,
    answer: async (terminalId, questionId, choice) => {
      const result = await answerOnScreen(terminalId, questionId, choice, keys);
      // A plan or a guess the hooks reported keeps the card waiting until the next hook: the agent's screen knows sooner.
      if (result === 'answered') onAnswerTyped(terminalId);
      return result;
    },
    lookNow: (terminalId) => watch.lookNow(terminalId),
    onAnswered,
  });
  router.use(createTerminalNoteAnswerRouter({
    ...gate,
    requireVisibleSession,
    getSession,
    answer: (terminalId, noteId, key) => answerNote(terminalId, noteId, key, {
      ...keys,
      mayPress: (id) => noteCardOn(id)?.look === true,
    }),
    lookNow: (terminalId) => notes.lookNow(terminalId),
  }));
  return router;
}

export function createServerRunMode(): Router {
  return createRunModeRouter({
    ...gate,
    requireVisibleSession,
    getSession,
    switchMode: (terminalId, mode) => switchRunMode(terminalId, mode, keys),
    noteMode: noteRunMode,
  });
}

/** OpenCode's and Antigravity's models for the Model and effort sheet (agentModelRouter.ts). */
export function createServerAgentModels(): Router {
  return createAgentModelRouter({
    ...gate,
    requireVisibleSession,
    runsHere: (session) => isLocalSshHost(session.sshConfig?.host ?? session.sshHost ?? undefined),
    getSession,
    agentSessionId: resumableIdOf,
    askOpencode,
    agyModels: getAgyModels,
    screenRows: async (terminalId) => (await readTerminalScreenCells(terminalId))?.map((row) => row.map((cell) => cell.ch).join('')) ?? null,
    noteModel: noteAgentModel,
  });
}
