// terminalNoteAnswer.ts — answer a note above an agent's input box (Jan 2 2027).
//
// POST /api/sessions/:id/terminal-note/answer  { id, key }
//
// `key` is the digit the note itself gives that answer. The same gates as a terminal question
// (terminalQuestionAnswer.ts): the session is visible to the device, it may drive it, and it stays inside the same
// number of answers a minute. Whether the digit may be pressed is read off the screen right before (answerNote.ts).

import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { Session } from '../src/types/session.js';
import type { NoteAnswerResult } from './answerNote.js';
import { SESSION_STATUS } from './constants.js';
import log from './logger.js';
import { agentTerminalFor, answerBudget, answerDeviceOf, refuseAnswer, type AgentTerminalGate } from './requestAnswer.js';

export interface TerminalNoteAnswerDeps extends AgentTerminalGate {
  requireVisibleSession: RequestHandler;
  getSession(sessionId: string): Session | null;
  answer(terminalId: string, noteId: string, key: string): Promise<NoteAnswerResult>;
  /** Read the terminal again, so every device sees what it shows now. */
  lookNow(terminalId: string): Promise<void>;
  now?: () => number;
}

const BodySchema = z.object({ id: z.string().min(1).max(64), key: z.string().regex(/^\d$/) }).strict();

const param = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] ?? '' : value ?? '');

function tell(res: Response, result: NoteAnswerResult): void {
  switch (result) {
    case 'answered':
      res.json({ success: true, data: { accepted: true } });
      return;
    case 'changed':
      refuseAnswer(res, 409, 'stale', 'The note changed or is gone');
      return;
    case 'box-in-use':
      refuseAnswer(res, 409, 'box_in_use', 'There is text in the input box. Send or clear it first');
      return;
    case 'no-terminal':
      refuseAnswer(res, 409, 'no_terminal', 'The session has no live terminal');
      return;
    default:
      refuseAnswer(res, 422, 'unknown_prompt', 'The note took no answer; open the terminal');
  }
}

export function createTerminalNoteAnswerRouter(deps: TerminalNoteAnswerDeps): Router {
  const router = Router();
  const overBudget = answerBudget(deps.now ?? Date.now);
  const answering = new Set<string>();

  router.post('/sessions/:id/terminal-note/answer', deps.requireVisibleSession, async (req: Request, res: Response) => {
    const parsed = BodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'Invalid answer' });
      return;
    }
    const session = deps.getSession(param(req.params.id));
    if (!session) {
      res.status(404).json({ success: false, error: 'Session not found' });
      return;
    }
    const retryAfter = overBudget(answerDeviceOf(req, deps.isLocal(req)));
    if (retryAfter > 0) {
      refuseAnswer(res, 429, 'rate_limited', 'Too many answers from this device; wait a moment', { retryAfter });
      return;
    }
    const { id, key } = parsed.data;
    const note = session.terminalNote;
    if (!note || note.id !== id || session.status === SESSION_STATUS.ENDED) {
      refuseAnswer(res, 409, 'stale', 'The note changed or is gone');
      return;
    }
    if (!note.options.some((o) => o.key === key)) {
      refuseAnswer(res, 422, 'unknown_prompt', 'That is not one of its answers');
      return;
    }
    const terminalId = agentTerminalFor(req, res, session, deps, answering);
    if (!terminalId) return;
    answering.add(terminalId);
    try {
      const result = await deps.answer(terminalId, id, key);
      log.info('answer', `session=${session.sessionId.slice(0, 8)} note key=${key} → ${result}`);
      // Before the reply: the device that answered must not see the old note again.
      if (result !== 'no-terminal') await deps.lookNow(terminalId);
      tell(res, result);
    } catch (err) {
      log.error('answer', `note: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) res.status(500).json({ success: false, error: 'Couldn’t answer it' });
    } finally {
      answering.delete(terminalId);
    }
  });

  return router;
}
