// queueItemRouter.ts — POST /api/sessions/:id/queue/items/:itemId/send: the Mac sends one item of the queue
// (Dec 24 2026).
//
// Asked by the window that fires the queue, and by a person's Send button (the QUEUE tab, the phone's queue). Checked
// exactly as a prompt sent now is (promptGate.ts), then sent by queueItemSend.ts. A repeat for an item already being
// sent answers the same send, so two windows can't send it twice.
//
// Answers 202 once the item is marked `sending`; how it ends shows in the item itself (`queue_item`, `queue_update`).
// A refusal leaves the item as it is, with a `code`:
//   stale              the queue changed since `baseUpdatedAt`; `queue` is the one stored now
//   item_gone          no such item
//   too_large          the item handed over is over what a queue can carry
//   photo              a photo couldn't be saved; the item is marked
//   too_long           its text is over what one prompt may type (too_large: its photos are)
//   awaiting_answer    a question is open (its hook said so, or the screen shows one)
//   AGENT_NOT_RUNNING, agent_not_ready, busy, control_held: as for a prompt
// A central starts a queued prompt with its own tool (`queue_fire_now`), which leaves the timing to the window.
//
// Mounted in front of the main API router, so it applies the visibility gate itself.

import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import log from './logger.js';
import { createPromptGate, sendRefusal, type PromptGateDeps, type Refusal } from './promptGate.js';
import type { QueueItemSender, QueueSendAnswer } from './queueItemSend.js';
import type { QueueItem } from '../src/types/queue.js';

export interface QueueItemRouterDeps extends PromptGateDeps {
  /** apiRouter's /sessions/:id visibility gate. */
  requireVisibleSession: RequestHandler;
  sender: Pick<QueueItemSender, 'send' | 'isSending'>;
}

const sendBodySchema = z.object({
  /** The version of the queue the caller decided on. */
  baseUpdatedAt: z.number().int().nonnegative().nullish(),
  /** False: type it only, for the person to send (Auto-Enter off). */
  enter: z.boolean().default(true),
  /** The person said the agent is ready (the queue's hold banner), though no hook ever confirmed its start. */
  released: z.boolean().default(false),
  /** The item itself, from a window whose list is over what one queue may save, so the Mac doesn't hold it. */
  item: z.looseObject({ id: z.number(), text: z.string() }).nullish(),
});

/**
 * The most an item handed over may hold. One prompt's photos stay under 6 MB (src/lib/queueImageLimits.ts), but each
 * step of a chain may have its own; every window and phone hears the queue it joins.
 */
export const MAX_LENT_ITEM_CHARS = 24 * 1024 * 1024;

const str = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '');

const QUESTION: Refusal = { status: 409, code: 'awaiting_answer', error: 'A question is open in this session’s terminal; answer it first' };
const NO_AGENT: Refusal = { status: 409, code: 'AGENT_NOT_RUNNING', error: 'The agent is not running in this session’s terminal' };
const HELD: Refusal = { status: 423, code: 'control_held', error: 'Another device is using this session' };

/** What the caller hears when the item wasn't sent. */
function refusalOf(answer: Exclude<QueueSendAnswer, { state: 'sending' | 'held' }>): Refusal {
  switch (answer.state) {
    case 'stale':
      return {
        status: 409, code: 'stale', error: 'The queue changed since this list was loaded',
        more: { queue: { items: answer.row.items, automation: answer.row.automation, updatedAt: answer.row.updatedAt } },
      };
    case 'gone':
      return { status: 404, code: 'item_gone', error: 'This prompt is no longer in the queue' };
    case 'busy':
      return { status: 409, code: 'busy', error: 'Another prompt is already waiting to be typed here; try again in a moment' };
    case 'photo':
      return { status: 409, code: 'photo', error: 'A photo couldn’t be saved, so nothing was typed', more: { change: answer.change } };
    case 'in-the-way':
      return answer.why === 'no-agent' ? NO_AGENT : QUESTION;
    case 'too-large':
      return answer.what === 'text'
        ? { status: 413, code: 'too_long', error: 'This prompt is too long to send; split it up' }
        : { status: 413, code: 'too_large', error: 'This prompt has too many photos to send; remove some' };
  }
}

export function createQueueItemRouter(deps: QueueItemRouterDeps): Router {
  const router = Router();
  const gate = createPromptGate(deps);

  router.post('/sessions/:id/queue/items/:itemId/send', deps.requireVisibleSession, async (req: Request, res: Response) => {
    const session = deps.getSession(str(req.params.id));
    const itemId = Number(str(req.params.itemId));
    if (!session) {
      res.status(404).json({ success: false, error: 'Session not found' });
      return;
    }
    const body = sendBodySchema.safeParse(req.body ?? {});
    const lent = body.data?.item ?? null;
    if (!body.success || !Number.isFinite(itemId) || (lent && lent.id !== itemId)) {
      res.status(400).json({ success: false, error: 'Name one item of the queue' });
      return;
    }
    if (lent && JSON.stringify(lent).length > MAX_LENT_ITEM_CHARS) {
      sendRefusal(res, { status: 413, code: 'too_large', error: 'This prompt’s photos are too large to send; remove some' });
      return;
    }
    if (gate.isCentral(req)) {
      sendRefusal(res, { status: 403, code: 'not_for_centrals', error: 'A central starts a queued prompt with queue_fire_now' });
      return;
    }
    // Asked again while it is being sent: the same answer, whatever its terminal shows by now.
    let refused = deps.sender.isSending(session.sessionId, itemId) ? null : gate.refusal(req, session, { mode: 'now', released: body.data.released });
    if (refused) {
      sendRefusal(res, refused);
      return;
    }
    // Last of the checks, and after the sender's own look at the terminal: a send that goes nowhere takes nothing over.
    const claim = (): boolean => {
      refused = gate.claim(req, session);
      return refused === null;
    };
    try {
      const { mayDrive, behind } = gate.railsFor(req);
      const answer = await deps.sender.send({
        sessionId: session.sessionId,
        terminalId: session.terminalId ?? '',
        itemId,
        ...(body.data.baseUpdatedAt != null ? { baseUpdatedAt: body.data.baseUpdatedAt } : {}),
        ...(lent ? { item: lent as unknown as QueueItem } : {}),
        enter: body.data.enter,
        claim,
        ...(mayDrive ? { mayDrive } : {}),
        ...(behind ? { behind } : {}),
      });
      if (answer.state === 'sending') res.status(202).json({ success: true, data: { change: answer.change } });
      else sendRefusal(res, answer.state === 'held' ? refused ?? HELD : refusalOf(answer));
    } catch (err: unknown) {
      log.error('queue', `Sending item ${itemId} of ${session.sessionId.slice(0, 8)} failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ success: false, error: 'This prompt could not be sent' });
    }
  });

  return router;
}
