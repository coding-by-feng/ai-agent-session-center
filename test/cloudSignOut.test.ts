/**
 * POST /api/resources/cloud/sign-out (Dec 28 2026): the User Center's one way out of the account. Disconnect only
 * forgot the connection here and left the computer signed in at the backend.
 */
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCloudRouter } from '../server/cloud/router.js';
import { CloudError, type CloudConnector } from '../server/cloud/types.js';

const connection = {
  backendOrigin: 'https://backend.example', accountId: '11111111-1111-4111-8111-111111111111', generation: 3, deviceName: 'Mac',
};
let server: Server | null = null;
const closeServer = () => new Promise<void>((resolve) => {
  if (!server) return resolve();
  server.closeAllConnections();
  server.close(() => resolve());
  server = null;
});
afterEach(closeServer);

async function setup(revoke: (set: (state: string) => void) => Promise<void>, initial = 'connected') {
  let state = initial;
  let active: typeof connection | null = connection;
  const order: string[] = [];
  const cloud = {
    status: () => ({ connection: active, state, lastError: null }),
    revokeDevice: vi.fn(async () => { order.push('revoke'); await revoke((s) => { state = s; }); }),
    disconnectCloud: vi.fn(async () => { order.push('disconnect'); active = null; state = 'disconnected'; }),
  };
  const app = express();
  app.use('/cloud', createCloudRouter(cloud as unknown as CloudConnector, () => true));
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/cloud/sign-out`;
  const send = (generation = 3) => fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-aasc-cloud-backend': connection.backendOrigin,
      'x-aasc-cloud-account': connection.accountId,
      'x-aasc-cloud-generation': String(generation),
    },
    body: '{}',
  });
  const signInAgain = () => { active = { ...connection, generation: 4 }; };
  return { cloud, order, send, signInAgain };
}

describe('signing this computer out of its account', () => {
  it('ends the device in the cloud first, then forgets it here', async () => {
    const f = await setup(async (set) => set('revoked'));
    const res = await f.send();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true, data: { status: { connection: null, state: 'disconnected', lastError: null }, signedOut: true },
    });
    expect(f.order).toEqual(['revoke', 'disconnect']);
  });

  it('still forgets it here when the cloud can’t be reached, and says so', async () => {
    const f = await setup(async () => { throw new CloudError('offline', 'No answer', 503); });
    expect((await (await f.send()).json()).data.signedOut).toBe(false);
    expect(f.order).toEqual(['revoke', 'disconnect']);
  });

  it('counts a device the account had already ended as signed out', async () => {
    const known = await setup(async () => undefined, 'revoked');
    expect((await (await known.send()).json()).data.signedOut).toBe(true);
    expect(known.cloud.revokeDevice).not.toHaveBeenCalled();
    await closeServer();
    const learned = await setup(async (set) => { set('revoked'); throw new CloudError('unauthorized', 'Ended', 401); });
    expect((await (await learned.send()).json()).data.signedOut).toBe(true);
  });

  it('leaves alone a sign-in that finished while the cloud was being told', async () => {
    const f = await setup(async () => { f.signInAgain(); });
    expect((await f.send()).status).toBe(409);
    expect(f.order).toEqual(['revoke']);
  });

  it('refuses a page that reviewed another connection, and touches nothing', async () => {
    const f = await setup(async () => undefined);
    expect((await f.send(2)).status).toBe(409);
    expect(f.order).toEqual([]);
  });
});
