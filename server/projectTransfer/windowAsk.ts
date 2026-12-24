/**
 * /api/project-transfer/window — Copy / Move a project from a phone (Dec 24 2026). Only the desktop app's own window
 * can send one (the paired computers and their keys live in Electron), so the server asks it and passes the answer on.
 *
 *   The phone:   GET  /computers                    → TransferTarget[]
 *                POST /transfers                    TransferStartArgs with a transferId → null, once a window took it
 *                GET  /transfers/:id                → WindowTransfer
 *                POST /transfers/:id/cancel         { discard }
 *   The window:  POST /asks/:id/claim               → true for the first one, else 409
 *                POST /asks/:id/answer              { result }
 *                POST /progress                     { transferId, progress }, at least every few seconds while it sends
 *
 * Mounted behind the router's own gate: this computer, or a phone with Full control on the phone's four routes only.
 */
import { randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import type { TransferAsk, TransferStartArgs, TransferStartResult, WindowTransfer } from '../../src/types/projectTransfer.js';

export const PROJECT_TRANSFER_ASK = 'project_transfer_ask';
export const CLAIM_WAIT_MS = 5_000;
export const ANSWER_WAIT_MS = 30_000;
/** A window that sends says so every few seconds; silent this long, it was closed. */
export const SILENT_MS = 45_000;
const KEEP_DONE_MS = 30 * 60_000;
const MAX_ASKS = 20;

const NO_WINDOW = 'Open the AASC app on your Mac, then try again.';
const Id = z.uuid();
const StartSchema = z.object({
  remoteId: z.string().min(1).max(200),
  planId: z.string().min(1).max(200),
  destination: z.string().min(1).max(4096),
  mode: z.enum(['copy', 'move']),
  transferId: Id,
}).strict();
const TargetsSchema = z.array(z.object({
  id: z.string().max(200), name: z.string().max(300), status: z.enum(['pending', 'active', 'revoked']), secure: z.boolean(),
})).max(200);
const DoneSchema = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), error: z.string().max(2000) }),
]);
const ProgressSchema = z.object({
  transferId: Id,
  progress: z.object({
    transferId: Id,
    stage: z.enum(['connecting', 'waiting-allow', 'sending', 'committing', 'moving', 'done', 'failed']),
    sentFiles: z.number(), totalFiles: z.number(), sentBytes: z.number(), totalBytes: z.number(),
    message: z.string().max(2000).nullable(),
  }).nullable(),
}).strict();

interface Pending { ask: TransferAsk; claimed: boolean; claim(): boolean; settle(result: unknown): void }
interface Running extends WindowTransfer { heardAt: number }

export interface WindowAskDeps {
  /** To this computer's own windows only. */
  broadcast(ask: TransferAsk): void;
  now?: () => number;
}

const refuse = (res: Response, status: number, error: string, code: string): void => {
  res.status(status).json({ success: false, error, code });
};

export function createWindowAskRouter(deps: WindowAskDeps): Router {
  const router = Router();
  const now = deps.now ?? Date.now;
  const asks = new Map<string, Pending>();
  const transfers = new Map<string, Running>();

  /** Asks a window; `onClaim` once one took it. Null when none did, or it never answered. */
  function askWindow(what: Omit<TransferAsk, 'id'>, answerMs: number | null, onClaim?: () => void): Promise<unknown> {
    forgetOld();
    if (asks.size >= MAX_ASKS) return Promise.resolve(null);
    return new Promise((resolve) => {
      const id = randomUUID();
      const settle = (result: unknown): void => {
        clearTimeout(timer);
        asks.delete(id);
        resolve(result);
      };
      let timer: NodeJS.Timeout | undefined;
      const waitAtMost = (ms: number): void => {
        clearTimeout(timer);
        timer = setTimeout(() => settle(null), ms);
        timer.unref();
      };
      const ask: TransferAsk = { id, ...what };
      const claim = (): boolean => {
        if (asks.get(id)?.claimed !== false) return false;
        asks.set(id, { ask, claimed: true, claim, settle });
        clearTimeout(timer);
        if (answerMs !== null) waitAtMost(answerMs);
        onClaim?.();
        return true;
      };
      asks.set(id, { ask, claimed: false, claim, settle });
      waitAtMost(CLAIM_WAIT_MS);
      deps.broadcast(ask);
    });
  }

  /** What the phone reads: a transfer whose window went silent has stopped, and can be picked up again. */
  function read(id: string): WindowTransfer | null {
    const t = transfers.get(id);
    if (!t) return null;
    if (!t.result && now() - t.heardAt > SILENT_MS) {
      const error = 'The AASC window on your Mac was closed, so this stopped.';
      transfers.set(id, { ...t, heardAt: now(), result: { ok: false, error, failure: { transferId: id, error, code: 'window_closed', resumable: true } } });
      for (const held of [...asks.values()]) if (held.ask.start?.transferId === id) held.settle(null);
    }
    const { progress, result } = transfers.get(id)!;
    return { progress, result };
  }

  /** Ends the ones whose window went silent (so their asks free their places), and drops the old finished ones. */
  function forgetOld(): void {
    for (const id of [...transfers.keys()]) read(id);
    for (const [id, t] of transfers) if (t.result && now() - t.heardAt > KEEP_DONE_MS) transfers.delete(id);
  }

  // ---- the phone ----
  router.get('/computers', async (_req, res) => {
    const targets = TargetsSchema.safeParse(await askWindow({ method: 'list' }, ANSWER_WAIT_MS));
    if (!targets.success) return refuse(res, 409, NO_WINDOW, 'no_window');
    res.json({ success: true, data: targets.data });
  });

  router.post('/transfers', async (req, res) => {
    const body = StartSchema.safeParse(req.body);
    if (!body.success) return refuse(res, 400, 'Choose a computer and a folder there.', 'invalid_request');
    const start: TransferStartArgs = body.data;
    const id = body.data.transferId;
    const running = read(id);
    if (running && !running.result) return refuse(res, 409, 'That transfer is already running.', 'running');
    let started = false;
    const finished = askWindow({ method: 'start', start }, null, () => {
      started = true;
      transfers.set(id, { progress: null, result: null, heardAt: now() });
      res.json({ success: true, data: null });
    });
    const result = await finished;
    if (!started) return refuse(res, 409, NO_WINDOW, 'no_window');
    if (transfers.get(id)?.result) return;
    const done = DoneSchema.safeParse(result);
    transfers.set(id, {
      progress: transfers.get(id)?.progress ?? null,
      result: done.success ? result as TransferStartResult : { ok: false, error: 'The transfer stopped.' },
      heardAt: now(),
    });
  });

  router.get('/transfers/:id', (req, res) => {
    const transfer = read(String(req.params.id));
    if (!transfer) return refuse(res, 404, 'That transfer isn’t here any more.', 'not_found');
    res.json({ success: true, data: transfer });
  });

  router.post('/transfers/:id/cancel', async (req, res) => {
    const id = Id.safeParse(req.params.id);
    const body = z.object({ discard: z.boolean() }).strict().safeParse(req.body);
    if (!id.success || !body.success) return refuse(res, 400, 'Not a transfer.', 'invalid_request');
    const done = DoneSchema.safeParse(await askWindow({ method: 'cancel', cancel: { transferId: id.data, discard: body.data.discard } }, ANSWER_WAIT_MS));
    if (!done.success) return refuse(res, 409, NO_WINDOW, 'no_window');
    if (!done.data.ok) return refuse(res, 409, done.data.error, 'refused');
    res.json({ success: true, data: null });
  });

  // ---- the window ----
  router.post('/asks/:id/claim', (req, res) => {
    const held = asks.get(String(req.params.id));
    if (!held?.claim()) return refuse(res, 409, 'Another window has it.', 'taken');
    res.json({ success: true, data: true });
  });

  router.post('/asks/:id/answer', (req, res) => {
    const held = asks.get(String(req.params.id));
    if (!held?.claimed) return refuse(res, 404, 'Nobody waits for that.', 'not_found');
    held.settle((req.body as { result?: unknown } | undefined)?.result);
    res.json({ success: true, data: null });
  });

  router.post('/progress', (req, res) => {
    const body = ProgressSchema.safeParse(req.body);
    const t = body.success ? transfers.get(body.data.transferId) : undefined;
    if (!body.success || !t || t.result) return refuse(res, 404, 'Not a running transfer.', 'not_found');
    transfers.set(body.data.transferId, { ...t, progress: body.data.progress ?? t.progress, heardAt: now() });
    res.json({ success: true, data: null });
  });

  return router;
}
