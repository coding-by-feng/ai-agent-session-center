// promptImagesRouter.ts — GET /api/sessions/:id/prompt-images?ts=<timestamp> (Dec 4 2026): the images AASC kept for
// one of a session's prompts (promptImages.ts), for the queue's History → Sent tab. Behind the same visibility gate
// as every other read of a session (a remote device sees only shared sessions; hidden is 404).
import { Router, type RequestHandler, type Request, type Response } from 'express';
import { listPromptImages } from './promptImages.js';

const str = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '');

export function createPromptImagesRouter(requireVisibleSession: RequestHandler, dir?: string): Router {
  const router = Router();
  router.get('/sessions/:id/prompt-images', requireVisibleSession, async (req: Request, res: Response) => {
    const ts = Number(str(req.query.ts));
    if (!Number.isSafeInteger(ts) || ts <= 0) {
      res.status(400).json({ success: false, error: 'ts must be a prompt timestamp' });
      return;
    }
    const images = await listPromptImages(str(req.params.id), ts, dir);
    res.json({ success: true, data: { images } });
  });
  return router;
}
