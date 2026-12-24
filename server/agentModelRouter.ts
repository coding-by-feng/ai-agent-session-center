// agentModelRouter.ts — OpenCode's and Antigravity's models for the Model and effort sheet (Dec 25 2026).
//
// GET  /api/sessions/:id/agent-models              what the session's agent offers, and what it runs now
// POST /api/sessions/:id/agent-model {model,effort} OpenCode only: agy takes `/model <slug>` as a prompt, like Claude
//
// The POST has the gates of an answer (requestAnswer.ts). It types nothing, so it works in the middle of a turn too:
// OpenCode uses the new model from its next step.

import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { AGENT_EFFORT_RE } from '../src/lib/agentModels.js';
import { agentKindOfCommand, isAgentKind, type AgentKind } from '../src/lib/agentKinds.js';
import type { AgentModelOption, AgentModelsResponse } from '../src/types/api.js';
import type { Session } from '../src/types/session.js';
import { SESSION_STATUS } from './constants.js';
import { agyModelOnScreen } from './agyModelCatalog.js';
import log from './logger.js';
import { opencodeModelsFrom, type askOpencode } from './opencodeControl.js';
import { agentTerminalFor, answerBudget, answerDeviceOf, refuseAnswer, type AgentTerminalGate } from './requestAnswer.js';

type Current = AgentModelsResponse['current'];

export interface AgentModelRouterDeps extends AgentTerminalGate {
  requireVisibleSession: RequestHandler;
  /** Its agent runs on this computer: one reached over SSH has its own list and its own plugin folder. */
  runsHere(session: Session): boolean;
  platform?: NodeJS.Platform;
  getSession(sessionId: string): Session | null;
  /** The id its CLI knows it by. */
  agentSessionId(session: Session): string;
  askOpencode: typeof askOpencode;
  agyModels(): Promise<AgentModelOption[]>;
  /** The terminal's visible rows, or null. */
  screenRows(terminalId: string): Promise<string[] | null>;
  noteModel(sessionId: string, model: string, effort: string | null): void;
  now?: () => number;
}

const BodySchema = z.object({
  model: z.string().min(3).max(200),
  effort: z.string().regex(AGENT_EFFORT_RE).nullable(),
}).strict();
const OPENCODE_SESSION_RE = /^ses_[A-Za-z0-9]{8,64}$/;
const param = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] ?? '' : value ?? '');
/** The agent it runs, as the phone's detectAgentKind reads it. */
function agentOf(session: Session): AgentKind | undefined {
  const source = (session.cliSource ?? '').toLowerCase();
  return isAgentKind(source) ? source : agentKindOfCommand(session.startupCommand || session.sshCommand || session.sshConfig?.command);
}
const NO_ANSWER = 'OpenCode didn’t answer. Restart this session once, then try again.';

export function createAgentModelRouter(deps: AgentModelRouterDeps): Router {
  const router = Router();
  const overBudget = answerBudget(deps.now ?? Date.now);
  // One request file per terminal: a second would replace the first before it was read.
  const lines = new Map<string, Promise<unknown>>();
  const ask = (terminalId: string, request: Parameters<typeof askOpencode>[1]) => {
    const next = (lines.get(terminalId) ?? Promise.resolve()).then(() => deps.askOpencode(terminalId, request));
    const settled = next.catch(() => undefined).then(() => { if (lines.get(terminalId) === settled) lines.delete(terminalId); });
    lines.set(terminalId, settled);
    return next;
  };

  // Several readers of one terminal share one question.
  const lists = new Map<string, ReturnType<typeof askOpencode>>();
  const askList = (terminalId: string, sessionID?: string) => {
    const known = lists.get(terminalId);
    if (known) return known;
    const mine = ask(terminalId, { op: 'list', ...(sessionID ? { sessionID } : {}) }).finally(() => lists.delete(terminalId));
    lists.set(terminalId, mine);
    return mine;
  };

  /** Why this session's model can't be reached at all, or null. Restarting would not help. */
  const notHere = (session: Session): string | null => {
    if (!deps.runsHere(session)) return 'This agent runs on another computer over SSH. Change its model in the terminal.';
    if (agentOf(session) === 'opencode' && (deps.platform ?? process.platform) === 'win32') return 'On Windows, change OpenCode’s model in the terminal.';
    return null;
  };

  const liveTerminal = (session: Session): string | null =>
    (session.terminalId && session.status !== SESSION_STATUS.ENDED && deps.terminalExists(session.terminalId) ? session.terminalId : null);

  function found(req: Request, res: Response): Session | null {
    const session = deps.getSession(param(req.params.id));
    if (!session) res.status(404).json({ success: false, error: 'Session not found' });
    return session;
  }

  function reply(res: Response, session: Session, data: AgentModelsResponse): void {
    if (data.current) deps.noteModel(session.sessionId, data.current.model, data.current.effort);
    res.json({ success: true, data });
  }

  router.get('/sessions/:id/agent-models', deps.requireVisibleSession, async (req: Request, res: Response) => {
    const session = found(req, res);
    if (!session) return;
    res.setHeader('Cache-Control', 'no-store');
    const agent = agentOf(session);
    const terminalId = liveTerminal(session);
    const why = notHere(session);
    if (why) {
      refuseAnswer(res, 422, 'not_offered', why);
      return;
    }
    try {
      if (agent === 'antigravity') {
        const models = await deps.agyModels();
        const rows = terminalId ? await deps.screenRows(terminalId) : null;
        const known = session.runtime?.model ? { model: session.runtime.model, effort: session.runtime.effort ?? null } : null;
        const current: Current = (rows && agyModelOnScreen(rows, models)) ?? known;
        reply(res, session, { agent, models, current });
        return;
      }
      if (agent !== 'opencode') {
        refuseAnswer(res, 422, 'not_offered', 'This session’s agent lists its models elsewhere');
        return;
      }
      if (!terminalId) {
        refuseAnswer(res, 409, 'no_terminal', 'The session has no live terminal');
        return;
      }
      const id = deps.agentSessionId(session);
      const answer = await askList(terminalId, OPENCODE_SESSION_RE.test(id) ? id : undefined);
      if (!answer?.ok) {
        refuseAnswer(res, 503, 'no_answer', NO_ANSWER);
        return;
      }
      reply(res, session, { agent, ...opencodeModelsFrom(answer) });
    } catch (err) {
      log.error('agent-models', err instanceof Error ? err.message : String(err));
      if (!res.headersSent) refuseAnswer(res, 503, 'unavailable', 'Your Mac couldn’t list this agent’s models');
    }
  });

  router.post('/sessions/:id/agent-model', deps.requireVisibleSession, async (req: Request, res: Response) => {
    const parsed = BodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'Invalid model or effort' });
      return;
    }
    const session = found(req, res);
    if (!session) return;
    const retryAfter = overBudget(answerDeviceOf(req, deps.isLocal(req)));
    if (retryAfter > 0) {
      refuseAnswer(res, 429, 'rate_limited', 'Too many changes from this device; wait a moment', { retryAfter });
      return;
    }
    if (agentOf(session) !== 'opencode') {
      refuseAnswer(res, 422, 'not_offered', 'Only an OpenCode session changes its model this way');
      return;
    }
    const why = notHere(session);
    if (why) {
      refuseAnswer(res, 422, 'not_offered', why);
      return;
    }
    const sessionID = deps.agentSessionId(session);
    if (!OPENCODE_SESSION_RE.test(sessionID)) {
      refuseAnswer(res, 409, 'no_session', 'OpenCode opens its session with your first message. Send one, then change the model.');
      return;
    }
    const terminalId = agentTerminalFor(req, res, session, deps, new Set());
    if (!terminalId) return;
    const { model, effort } = parsed.data;
    try {
      const answer = await ask(terminalId, { op: 'switch', sessionID, model, effort });
      log.info('agent-models', `session=${session.sessionId.slice(0, 8)} → ${model} ${effort ?? 'default'}: ${answer ? answer.code ?? 'ok' : 'no answer'}`);
      if (!answer || answer.code === 'late') refuseAnswer(res, 503, 'no_answer', NO_ANSWER);
      else if (answer.ok) {
        deps.noteModel(session.sessionId, model, effort);
        res.json({ success: true, data: { model, effort } });
      } else if (answer.code === 'unknown_model' || answer.code === 'unknown_effort') {
        refuseAnswer(res, 422, answer.code, 'OpenCode doesn’t offer that model or effort in this project');
      } else refuseAnswer(res, 502, answer.code ?? 'failed', 'OpenCode couldn’t change its model');
    } catch (err) {
      log.error('agent-models', err instanceof Error ? err.message : String(err));
      if (!res.headersSent) res.status(500).json({ success: false, error: 'Couldn’t change the model' });
    }
  });

  return router;
}
