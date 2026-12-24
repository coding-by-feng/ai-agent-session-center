// terminalQuestionAnswer.ts — answer a question only the agent's terminal shows (Dec 24 2026).
//
// POST /api/sessions/:id/terminal-question/answer  { id, choice }
//
// `choice` is the option's index, or 'close'. As with requests/:id/answer (requestAnswer.ts) a device sends an intent,
// never bytes, and passes the same gates: the session is visible to it, it may drive it, and it stays inside the same
// number of answers a minute. The Mac then moves to that very option of that very question, reading the screen after
// each key (answerOnScreen.ts). The response comes once the question is gone, or says why it isn't.

import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { Session } from '../src/types/session.js';
import type { AnswerResult } from './answerOnScreen.js';
import { SESSION_STATUS } from './constants.js';
import log from './logger.js';
import { agentTerminalFor, answerBudget, answerDeviceOf, refuseAnswer, type AgentTerminalGate } from './requestAnswer.js';

export interface TerminalQuestionAnswerDeps extends AgentTerminalGate {
  requireVisibleSession: RequestHandler;
  getSession(sessionId: string): Session | null;
  answer(terminalId: string, questionId: string, choice: number | 'close'): Promise<AnswerResult>;
  /** Read the terminal again, so every device sees what it shows now. */
  lookNow(terminalId: string): Promise<unknown>;
  /** The notifications center: this device answered. */
  onAnswered?(sessionId: string, req: Request): void;
  now?: () => number;
}

const BodySchema = z.object({
  id: z.string().min(1).max(200),
  choice: z.union([z.number().int().min(0).max(99), z.literal('close')]),
}).strict();

const param = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] ?? '' : value ?? '');

export function createTerminalQuestionAnswerRouter(deps: TerminalQuestionAnswerDeps): Router {
  const router = Router();
  const overBudget = answerBudget(deps.now ?? Date.now);
  /** Terminals an answer is being given in: two at once would move the pointer against each other. */
  const answering = new Set<string>();

  /** Why this device can't answer it, already told; or the terminal to answer in. */
  function admit(req: Request, res: Response, body: z.infer<typeof BodySchema>): { session: Session; terminalId: string } | null {
    const session = deps.getSession(param(req.params.id));
    if (!session) {
      res.status(404).json({ success: false, error: 'Session not found' });
      return null;
    }
    const local = deps.isLocal(req);
    const retryAfter = overBudget(answerDeviceOf(req, local));
    if (retryAfter > 0) {
      refuseAnswer(res, 429, 'rate_limited', 'Too many answers from this device; wait a moment', { retryAfter });
      return null;
    }
    const question = session.terminalQuestion;
    if (!question || question.id !== body.id || session.status === SESSION_STATUS.ENDED) {
      refuseAnswer(res, 409, 'stale', 'Already answered');
      return null;
    }
    if (body.choice === 'close' ? !question.canClose : !question.options[body.choice]) {
      refuseAnswer(res, 422, 'unknown_prompt', 'That is not one of its answers');
      return null;
    }
    const terminalId = agentTerminalFor(req, res, session, deps, answering);
    if (!terminalId) return null;
    return { session, terminalId };
  }

  function tell(res: Response, result: AnswerResult): void {
    switch (result) {
      case 'answered':
        res.json({ success: true, data: { accepted: true } });
        return;
      case 'changed':
        refuseAnswer(res, 409, 'stale', 'The terminal asks something else now');
        return;
      case 'no-terminal':
        refuseAnswer(res, 409, 'no_terminal', 'The session has no live terminal');
        return;
      default:
        refuseAnswer(res, 422, 'unknown_prompt', 'AASC can’t answer this from here; open the terminal');
    }
  }

  router.post('/sessions/:id/terminal-question/answer', deps.requireVisibleSession, async (req: Request, res: Response) => {
    const parsed = BodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'Invalid answer' });
      return;
    }
    const admitted = admit(req, res, parsed.data);
    if (!admitted) return;
    const { session, terminalId } = admitted;
    const { id, choice } = parsed.data;
    answering.add(terminalId);
    try {
      const result = await deps.answer(terminalId, id, choice);
      if (result === 'answered') deps.onAnswered?.(session.sessionId, req);
      log.info('answer', `session=${session.sessionId.slice(0, 8)} terminal question choice=${choice} → ${result}`);
      // Before the reply: the device that answered must not see the old question again.
      if (result !== 'no-terminal') await deps.lookNow(terminalId);
      tell(res, result);
    } catch (err) {
      log.error('answer', `terminal question: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) res.status(500).json({ success: false, error: 'Couldn’t answer it' });
    } finally {
      answering.delete(terminalId);
    }
  });

  return router;
}
