// windowSignIn.ts — the desktop app's own window signs itself in (Dec 24 2026).
//
// User decision: on the computer running AASC, the app never asks for the dashboard password; the password guards
// phones and other computers. Only the app's own window gets that, never "any loopback request": loopback is also
// curl, scripts, agent CLIs, centrals and other macOS accounts, which may not pair a phone, answer an MCP
// confirmation or reach /api past a central's limits (security review, Dec 24 2026). The window proves itself with
// this launch's window key (electron/remote/windowKey.ts): made in memory by Electron's main process, handed to the
// server through startServer's options and to the app's own pages only through the preload. It is in no file, env
// var or log. The answer is an ordinary session cookie, so every other gate works exactly as with a typed password.

import { Router, type Request } from 'express';
import { hasWindowKey } from './computersRouter.js';

export interface WindowSignInDeps {
  /** This launch's window key, or null when no desktop window exists (headless, `npm start`, tests). */
  windowKey: string | null;
  isHosted: () => boolean;
  isPasswordEnabled: () => boolean;
  /** isLocalRequest: this computer, not a tunnel, proxy, remote-only listener or web page. */
  isLocal: (req: Request) => boolean;
  issueToken: () => string;
  cookieFor: (token: string, req: Request) => string;
  ttlSeconds: number;
}

function isCentral(req: Request): boolean {
  const id = req.headers['x-aasc-client-id'];
  return typeof id === 'string' && id.startsWith('mcp:');
}

export function createWindowSignInRouter(deps: WindowSignInDeps): Router {
  const router = Router();
  router.post('/', (req, res) => {
    if (deps.isHosted() || !deps.isLocal(req) || isCentral(req) || !hasWindowKey(req, deps.windowKey)) {
      res.status(404).json({ success: false, error: 'Not found' });
      return;
    }
    if (!deps.isPasswordEnabled()) {
      res.json({ success: true });
      return;
    }
    const token = deps.issueToken();
    res.setHeader('Set-Cookie', deps.cookieFor(token, req));
    res.json({ success: true, expiresIn: deps.ttlSeconds });
  });
  return router;
}
