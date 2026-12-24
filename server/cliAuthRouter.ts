// cliAuthRouter.ts — are the agent CLIs signed in on this machine, and a way to sign in (Oct 29 2026).
//
//   GET  /api/cli-auth[?refresh=1]   the enabled CLIs' sign-in state (cliAuth.ts)
//   POST /api/cli-auth/:cli/login    open a terminal on this machine running that CLI's login (201), or name the one
//                                    this device already has open (200)
//   GET  /api/cli-auth/accounts      who each CLI is signed in as, and the sessions of another account (cliAccounts.ts)
//   GET    /api/cli-auth/logins/:terminalId        where that login is: the page to open, a code (cliLogins.ts)
//   POST   /api/cli-auth/logins/:terminalId/code   { code } the sign-in page gave
//   POST   /api/cli-auth/logins/:terminalId/cancel close it
//
// A paired phone may call both (phoneProfile.ts): on a headless server a phone may be the only screen
// there is. The login line is fixed by the server (cliLoginTerminal.ts); nothing from the request is
// typed but the code it sends to its own Claude login. A device that isn't this machine opens one CLI's login at most once per REMOTE_LOGIN_GAP_MS.

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import log from './logger.js';
import type { CliAuthService } from './cliAuth.js';
import type { CliLogins } from './cliLogins.js';
import type { AgentCli } from '../src/types/cliVersions.js';

/** How often one remote device may open one CLI's login terminal. */
export const REMOTE_LOGIN_GAP_MS = 60_000;
/** Remembered remote logins before old ones are swept. */
const MAX_REMEMBERED = 256;

const cliSchema = z.enum(['claude', 'codex']);
/** Letters, digits and the few marks a sign-in code has: nothing a terminal or a shell would act on. */
const codeSchema = z.object({ code: z.string().trim().regex(/^[A-Za-z0-9_\-#.~]{8,1024}$/) }).strict();

export interface LoginRequest {
  isLocal: boolean;
  /** The dashboard that asked (`X-AASC-Client-Id`), so it holds the new terminal's control baton. */
  clientId: string;
}

export interface CliAuthRouterOptions {
  service: Pick<CliAuthService, 'check'>;
  enabledClis(): readonly AgentCli[];
  isLocal(req: Request): boolean;
  /** The server-issued identity of a remote caller ('' when there is none). */
  deviceKeyOf(req: Request): string;
  /** Opens the login terminal; an error with a `status` (e.g. 429 at capacity) is answered with it. */
  openLogin(cli: AgentCli, request: LoginRequest): Promise<{ terminalId: string }>;
  logins: CliLogins;
  /** The Claude or Codex account's address. */
  emailOf(cli: AgentCli): Promise<string | null>;
  /** The other account's sessions, only those this caller may see. */
  otherAccountSessions(req: Request): Promise<string[]>;
  now?: () => number;
}

export function createCliAuthRouter({ service, enabledClis, isLocal, deviceKeyOf, openLogin, logins, emailOf, otherAccountSessions, now = Date.now }: CliAuthRouterOptions): Router {
  const router = Router();
  const lastRemote = new Map<string, number>();
  /** Whose login it is: '' for this Mac, and never '' for a caller without an identity. */
  const ownerOf = (req: Request): string => (isLocal(req) ? '' : deviceKeyOf(req) || 'anonymous');
  const idOf = (req: Request): string => String(req.params.terminalId ?? '');

  router.get('/cli-auth/accounts', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    try {
      const [{ host, clis }, others] = await Promise.all([
        service.check({ refresh: req.query.refresh === '1' }), otherAccountSessions(req),
      ]);
      const accounts = await Promise.all(clis.map(async (info) => ({ ...info, email: info.state === 'logged-out' ? null : await emailOf(info.cli) })));
      res.json({ success: true, data: { host, clis: accounts, otherAccountSessions: others } });
    } catch (err) {
      log.error('cli-auth', `accounts failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ success: false, error: 'Could not read the accounts' });
    }
  });

  router.get('/cli-auth/logins/:terminalId', (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    const progress = logins.progress(idOf(req), ownerOf(req));
    if (progress) res.json({ success: true, data: progress });
    else res.status(404).json({ success: false, error: 'No such login' });
  });

  router.post('/cli-auth/logins/:terminalId/code', (req: Request, res: Response) => {
    const parsed = codeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'That doesn’t look like the full code. Copy all of it.' });
      return;
    }
    if (logins.enterCode(idOf(req), ownerOf(req), parsed.data.code)) res.json({ success: true });
    else res.status(409).json({ success: false, error: 'This login isn’t waiting for a code any more. Start again.' });
  });

  router.post('/cli-auth/logins/:terminalId/cancel', (req: Request, res: Response) => {
    if (logins.cancel(idOf(req), ownerOf(req))) {
      // Its terminal is closed, so there is none to go back to: this device may open the next at once.
      for (const cli of cliSchema.options) lastRemote.delete(`${ownerOf(req)}:${cli}`);
      res.json({ success: true });
    } else res.status(404).json({ success: false, error: 'No such login' });
  });

  router.get('/cli-auth', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json({ success: true, data: await service.check({ refresh: req.query.refresh === '1' }) });
    } catch (err) {
      log.error('cli-auth', `check failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ success: false, error: 'Could not read the CLI sign-in state' });
    }
  });

  router.post('/cli-auth/:cli/login', async (req: Request, res: Response) => {
    const parsed = cliSchema.safeParse(req.params.cli);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'Unknown CLI' });
      return;
    }
    const cli = parsed.data;
    if (!enabledClis().includes(cli)) {
      res.status(409).json({ success: false, error: `${cli} is not enabled on this server` });
      return;
    }
    const local = isLocal(req);
    const open = logins.openOne(cli, ownerOf(req));
    if (open) {
      res.json({ success: true, data: { cli, terminalId: open } });
      return;
    }
    const key = local ? null : `${deviceKeyOf(req) || 'anonymous'}:${cli}`;
    const last = key ? lastRemote.get(key) : undefined;
    if (last !== undefined && now() - last < REMOTE_LOGIN_GAP_MS) {
      res.status(429).json({ success: false, error: 'A login terminal was opened from this device a moment ago. Use that one.' });
      return;
    }
    try {
      const clientId = typeof req.headers['x-aasc-client-id'] === 'string' ? req.headers['x-aasc-client-id'] : '';
      const { terminalId } = await openLogin(cli, { isLocal: local, clientId });
      logins.opened(terminalId, cli, ownerOf(req));
      if (key) {
        if (lastRemote.size >= MAX_REMEMBERED) {
          for (const [k, at] of lastRemote) if (now() - at >= REMOTE_LOGIN_GAP_MS) lastRemote.delete(k);
        }
        lastRemote.set(key, now());
      }
      log.info('cli-auth', `${cli} login terminal ${terminalId} opened by ${local ? 'this machine' : 'a remote device'}`);
      res.status(201).json({ success: true, data: { cli, terminalId } });
    } catch (err) {
      const status = typeof (err as { status?: unknown }).status === 'number' ? (err as { status: number }).status : 500;
      const message = err instanceof Error ? err.message : String(err);
      log.error('cli-auth', `${cli} login terminal failed: ${message}`);
      res.status(status).json({ success: false, error: status === 500 ? 'Could not open the login terminal' : message });
    }
  });

  return router;
}
