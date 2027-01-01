// The "Not sent yet" rows' routes (Jan 2 2027): only the caller who may control the call, and only valid bodies.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createVoiceRouter, type VoiceRouterDeps } from '../../server/voice/voiceRouter.js';
import { ROW_TEXT_MAX } from '../../server/voice/callRows.js';

describe('voice call rows', () => {
  const call = {
    editRow: vi.fn((id: string) => id === 'row1'),
    removeRow: vi.fn((id: string) => id === 'row1'),
    reorderRows: vi.fn(),
    sendRows: vi.fn(async () => ({ ok: true, said: 'Queued.' })),
  };
  let key = 'lineage-phone';
  const app = express();
  app.use(express.json());
  app.use('/api', createVoiceRouter({
    isLocal: () => false,
    callerKey: () => key,
    callRows: (callId: string, caller: { key: string }) => (callId === 'call-1' && caller.key === 'lineage-phone' ? call : null),
  } as unknown as VoiceRouterDeps));

  const send = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/voice/call/${path}`, {
        method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: await res.json() };
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  };

  beforeEach(() => { key = 'lineage-phone'; vi.clearAllMocks(); });

  it('edits, deletes, reorders and sends', async () => {
    expect((await send('PUT', 'call-1/rows/row1', { text: 'blue' })).status).toBe(200);
    expect((await send('DELETE', 'call-1/rows/row1')).status).toBe(200);
    expect((await send('PUT', 'call-1/rows', { ids: ['row2', 'row1'] })).status).toBe(200);
    expect(call.reorderRows).toHaveBeenCalledWith(['row2', 'row1']);
    expect(await send('POST', 'call-1/rows/send', { to: 'queue' })).toEqual({ status: 200, body: { success: true, data: { said: 'Queued.' } } });
  });

  it('says a row is gone, and why rows were not sent', async () => {
    expect((await send('PUT', 'call-1/rows/row9', { text: 'blue' })).body.code).toBe('gone');
    expect((await send('DELETE', 'call-1/rows/row9')).status).toBe(404);
    call.sendRows.mockResolvedValueOnce({ ok: false, said: 'KTS is waiting on a question on the screen.' });
    expect(await send('POST', 'call-1/rows/send', { to: 'session' })).toMatchObject({ status: 409, body: { error: 'KTS is waiting on a question on the screen.' } });
  });

  it('refuses bodies that say nothing, too much, or another place', async () => {
    for (const body of [{ text: '  ' }, { text: 'x'.repeat(ROW_TEXT_MAX + 1) }, {}]) expect((await send('PUT', 'call-1/rows/row1', body)).status).toBe(400);
    expect((await send('PUT', 'call-1/rows', { ids: 'row1' })).status).toBe(400);
    expect((await send('POST', 'call-1/rows/send', { to: 'elsewhere' })).status).toBe(400);
    expect(call.editRow).not.toHaveBeenCalled();
    expect(call.sendRows).not.toHaveBeenCalled();
  });

  it('another device finds no such call', async () => {
    key = 'lineage-other';
    const all = [await send('PUT', 'call-1/rows/row1', { text: 'x' }), await send('DELETE', 'call-1/rows/row1'), await send('PUT', 'call-1/rows', { ids: [] }), await send('POST', 'call-1/rows/send', { to: 'queue' })];
    expect(all.map((r) => r.status)).toEqual([404, 404, 404, 404]);
    expect(call.sendRows).not.toHaveBeenCalled();
  });
});
