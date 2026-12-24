// runModeRouter.ts — switch a running Claude's run mode from any device (Dec 24 2026).
//
// POST /api/sessions/:id/run-mode  { mode: 'default' | 'acceptEdits' | 'plan' | 'auto' }
//
// The gates of an answer (requestAnswer.ts). The reply comes once the terminal itself names the mode (runMode.ts).
// Bypass is not here: Claude has it only when it was started with it, so it goes through a restart.

import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { SWITCHABLE_MODES, type SwitchableMode } from '../src/lib/runMode.js';
import { asksInTerminal } from '../src/lib/terminalQuestion.js';
import type { Session } from '../src/types/session.js';
import { SESSION_STATUS } from './constants.js';
import log from './logger.js';
import { agentTerminalFor, answerBudget, answerDeviceOf, refuseAnswer, type AgentTerminalGate } from './requestAnswer.js';
import type { RunModeOutcome, RunModeResult, ScreenMode } from './runMode.js';

export interface RunModeRouterDeps extends AgentTerminalGate {
  requireVisibleSession: RequestHandler;
  getSession(sessionId: string): Session | null;
  switchMode(terminalId: string, mode: SwitchableMode): Promise<RunModeOutcome>;
  /** The mode its terminal names now, also after a switch that failed. */
  noteMode(sessionId: string, mode: ScreenMode): void;
  now?: () => number;
}

const BodySchema = z.object({ mode: z.enum(SWITCHABLE_MODES) }).strict();
const param = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] ?? '' : value ?? '');
const isAsking = (s: Session): boolean =>
  !!s.pendingRequest || asksInTerminal(s) || s.status === SESSION_STATUS.APPROVAL || s.status === SESSION_STATUS.INPUT;

export function createRunModeRouter(deps: RunModeRouterDeps): Router {
  const router = Router();
  const overBudget = answerBudget(deps.now ?? Date.now);
  const switching = new Set<string>();

  function tell(res: Response, result: RunModeResult, mode: SwitchableMode): void {
    if (result === 'switched') res.json({ success: true, data: { mode } });
    else if (result === 'no-terminal') refuseAnswer(res, 409, 'no_terminal', 'The session has no live terminal');
    else if (result === 'not-offered') refuseAnswer(res, 422, 'not_offered', 'Claude doesn’t offer that run mode in this session');
    else refuseAnswer(res, 422, 'unreadable', 'Couldn’t see Claude’s run mode in the terminal, so it may not have changed');
  }

  router.post('/sessions/:id/run-mode', deps.requireVisibleSession, async (req: Request, res: Response) => {
    const parsed = BodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'Invalid run mode' });
      return;
    }
    const session = deps.getSession(param(req.params.id));
    if (!session) {
      res.status(404).json({ success: false, error: 'Session not found' });
      return;
    }
    const retryAfter = overBudget(answerDeviceOf(req, deps.isLocal(req)));
    if (retryAfter > 0) {
      refuseAnswer(res, 429, 'rate_limited', 'Too many changes from this device; wait a moment', { retryAfter });
      return;
    }
    if ((session.cliSource ?? 'claude').toLowerCase() !== 'claude') {
      refuseAnswer(res, 422, 'not_offered', 'Only a Claude session can change its run mode while it runs');
      return;
    }
    // Shift+Tab in a permission dialog would answer it.
    if (isAsking(session)) {
      refuseAnswer(res, 409, 'awaiting_answer', 'Claude is asking you something. Answer it first');
      return;
    }
    const terminalId = agentTerminalFor(req, res, session, deps, switching);
    if (!terminalId) return;
    const { mode } = parsed.data;
    switching.add(terminalId);
    try {
      const { result, mode: now } = await deps.switchMode(terminalId, mode);
      log.info('run-mode', `session=${session.sessionId.slice(0, 8)} ${mode} → ${result}, now ${now ?? 'unknown'}`);
      if (now) deps.noteMode(session.sessionId, now);
      tell(res, result, mode);
    } catch (err) {
      log.error('run-mode', err instanceof Error ? err.message : String(err));
      if (!res.headersSent) res.status(500).json({ success: false, error: 'Couldn’t change the run mode' });
    } finally {
      switching.delete(terminalId);
    }
  });

  return router;
}
