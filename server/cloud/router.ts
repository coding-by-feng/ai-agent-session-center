import { Router, json, type Request } from 'express';
import { hostname } from 'node:os';
import { assertCloudBinding, bindingFromHeaders } from './binding.js';
import { CloudError, type CloudConnector } from './types.js';
import type { GoogleSignIn } from './googleSignIn.js';
import { z } from 'zod';
import { exportCloudAccount } from './accountExport.js';
import log from '../logger.js';
/** Raw/decompressed cloud JSON cap. Mount BEFORE any global JSON parser. */
export function cloudJsonParser(): import('express').RequestHandler {
  return json({ limit: '1mb' });
}

/** The AASC Cloud backend the Connection form starts with; any other backend can still be typed. */
export const DEFAULT_CLOUD_BACKEND_URL = 'https://api.aasc.work';

/**
 * Ends this computer's own device in AASC Cloud, then forgets the connection here. Forgetting happens even when the
 * cloud couldn't be told, so signing out always works offline; the answer says which it was, because the account
 * then still lists this computer. A device the account had already ended counts as signed out.
 */
async function signOutOfAccount(cloud: CloudConnector, reviewed: ReturnType<typeof bindingFromHeaders>): Promise<boolean> {
  let signedOut = cloud.status().state === 'revoked';
  if (!signedOut) {
    try {
      await cloud.revokeDevice();
      signedOut = true;
    } catch (error) {
      signedOut = cloud.status().state === 'revoked';
      if (!signedOut) log.warn('cloud', `Signed out here only: ${error instanceof CloudError ? error.code : 'cloud_error'}`);
    }
  }
  // Telling the cloud can take seconds. A sign-in that finished meanwhile is not the one the person ended.
  assertCloudBinding(cloud, reviewed);
  await cloud.disconnectCloud();
  return signedOut;
}

/** Mount behind Resources' local gate and ordinary AASC authentication. */
/** Sign in with Google (AASC-61): the Mac's pending sign-in and the loopback URL the backend returns to. */
export interface CloudGoogleRoutes {
  signIn: GoogleSignIn;
  returnUrl: string;
}
const GoogleStartBody = z
  .object({
    backendUrl: z.string().max(2048).optional(),
    deviceName: z.string().max(256).optional(),
    // Plan 18: start the round trip that deletes the account instead of connecting this Mac.
    intent: z.literal('delete').optional(),
  })
  .strict();
/** Plan 18: where "Export my data" saves its file on this computer. */
export interface CloudAccountRoutes {
  exportDirectory(): Promise<string>;
}

export function createCloudRouter(
  cloud: CloudConnector,
  sameOrigin: (req: Request) => boolean,
  google?: CloudGoogleRoutes,
  account?: CloudAccountRoutes,
): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/status', (_req, res) => res.json({ success: true, data: cloud.status() }));
  // What the Connection form fills in before the user types: the AASC backend and this Mac's name.
  router.get('/defaults', (_req, res) =>
    res.json({
      success: true,
      data: { backendUrl: DEFAULT_CLOUD_BACKEND_URL, deviceName: hostname().replace(/\.local$/, '') },
    }),
  );
  // Whether a browser round trip (sign-in or account deletion) is still waiting, and how the last
  // one ended: the card reads this to stop waiting. Flags only, nothing from the round trip itself.
  if (google)
    router.get('/google/state', (_req, res) =>
      res.json({ success: true, data: { pending: google.signIn.pending(), last: google.signIn.last() } }),
    );
  router.use((req, res, next) => {
    const origin = req.get('origin');
    const browserSite = req.get('sec-fetch-site');
    let mismatchedOrigin = false;
    if (origin && !browserSite) {
      try {
        mismatchedOrigin = new URL(origin).host !== req.get('host');
      } catch {
        mismatchedOrigin = true;
      }
    }
    if (!sameOrigin(req) || mismatchedOrigin)
      return res.status(403).json({ success: false, error: 'Same-origin request required' });
    if (!req.is('application/json'))
      return res
        .status(415)
        .json({ success: false, error: 'Content-Type must be application/json' });
    next();
  });
  router.use(cloudJsonParser());
  router.post('/connect', async (req, res) =>
    res.json({ success: true, data: await cloud.connectCloud(req.body) }),
  );
  if (google) {
    // The page opens the answered URL in the system browser; the backend sends it back to
    // `returnUrl` (googleCallbackRouter.ts), which finishes the pairing.
    router.post('/google/start', (req, res) => {
      const body = GoogleStartBody.safeParse(req.body ?? {});
      if (!body.success) throw new CloudError('invalid_input', 'Provide a backend URL and a device name.', 400);
      if (body.data.intent === 'delete') {
        // Deleting is bound to the connection the page reviewed and goes to that backend only:
        // nothing in the body can point it elsewhere.
        assertCloudBinding(cloud, bindingFromHeaders(req));
        const connection = cloud.status().connection!;
        const { url } = google.signIn.begin({
          backendUrl: connection.backendOrigin,
          deviceName: connection.deviceName,
          returnUrl: google.returnUrl,
          intent: 'delete',
        });
        res.json({ success: true, data: { url } });
        return;
      }
      const { url } = google.signIn.begin({
        backendUrl: body.data.backendUrl || DEFAULT_CLOUD_BACKEND_URL,
        deviceName: body.data.deviceName || hostname().replace(/\.local$/, ''),
        returnUrl: google.returnUrl,
      });
      res.json({ success: true, data: { url } });
    });
    router.post('/google/cancel', (_req, res) => {
      google.signIn.cancel();
      res.json({ success: true, data: { pending: false } });
    });
  }
  if (account)
    // "Export my data": the file is written on this computer; the page learns its path and size.
    router.post('/account/export', async (req, res) => {
      assertCloudBinding(cloud, bindingFromHeaders(req));
      // The page gave up (dialog closed, window gone): stop reading and remove the partial file,
      // instead of writing into Downloads for half an hour with nobody to tell.
      const gone = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) gone.abort();
      });
      const saved = await exportCloudAccount({
        client: cloud.client,
        directory: await account.exportDirectory(),
        now: Date.now,
        signal: gone.signal,
      });
      res.json({ success: true, data: saved });
    });
  router.post('/recheck', async (req, res) => {
    assertCloudBinding(cloud, bindingFromHeaders(req));
    res.json({ success: true, data: await cloud.recheckCloud() });
  });
  router.post('/disconnect', async (req, res) => {
    if (cloud.status().connection) assertCloudBinding(cloud, bindingFromHeaders(req));
    await cloud.disconnectCloud();
    res.json({ success: true, data: cloud.status() });
  });
  // The User Center's "Sign out" (Dec 28 2026): out of the account in the cloud too, not only forgotten here.
  router.post('/sign-out', async (req, res) => {
    const reviewed = bindingFromHeaders(req);
    assertCloudBinding(cloud, reviewed);
    const signedOut = await signOutOfAccount(cloud, reviewed);
    res.json({ success: true, data: { status: cloud.status(), signedOut } });
  });
  router.post('/revoke', async (req, res) => {
    assertCloudBinding(cloud, bindingFromHeaders(req));
    await cloud.revokeDevice();
    res.json({ success: true, data: cloud.status() });
  });
  router.use(
    (
      error: unknown,
      _req: Request,
      res: import('express').Response,
      _next: import('express').NextFunction,
    ) => {
      const safe =
        error instanceof CloudError
          ? error
          : new CloudError(
              'cloud_error',
              'Cloud action failed. Check the backend and private local storage.',
            );
      res
        .status(safe.status)
        .json({ success: false, error: { code: safe.code, message: safe.message } });
    },
  );
  return router;
}
