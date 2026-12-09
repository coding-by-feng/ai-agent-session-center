// callAdd.test.ts — the desktop's ＋ Add upload (Dec 8 2026). A fake fetch: nothing reaches a server.
import { describe, expect, it, vi } from 'vitest';
import { CALL_FILE_MAX_BYTES, addedSummary, pasteKeyLabel, pastedFileName, uploadFileToCall } from './callAdd';

const at = new Date(2026, 11, 8, 14, 5, 9);

describe('pastedFileName', () => {
  it('names a pasted image by the time, and keeps a real file name', () => {
    expect(pastedFileName({ name: 'image.png', type: 'image/png' }, at)).toBe('screenshot-14-05-09.png');
    expect(pastedFileName({ name: '', type: 'image/jpeg' }, at)).toBe('screenshot-14-05-09.jpg');
    expect(pastedFileName({ name: 'spec.pdf', type: 'application/pdf' }, at)).toBe('spec.pdf');
    expect(pastedFileName({ name: 'Screen Shot 2026-12-08.png', type: 'image/png' }, at)).toBe('Screen Shot 2026-12-08.png');
  });
});

describe('pasteKeyLabel', () => {
  it('is ⌘V on a Mac and Ctrl+V elsewhere', () => {
    expect(pasteKeyLabel('MacIntel')).toBe('⌘V');
    expect(pasteKeyLabel('Win32')).toBe('Ctrl+V');
  });
});

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('uploadFileToCall', () => {
  it('sends the file itself as raw bytes, its name percent-encoded', async () => {
    const fetchImpl = vi.fn(async () => respond(201, { success: true, data: { item: { id: 'att1', kind: 'photo', name: '截图.png' } } }));
    const file = new File(['png-bytes'], '截图.png', { type: 'image/png' });
    const r = await uploadFileToCall('call 1', file, { origin: 'http://localhost:3333', fetchImpl });
    expect(r).toEqual({ ok: true, item: { id: 'att1', kind: 'photo', name: '截图.png' } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost:3333/api/voice/call/call%201/attach');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(file);
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('截图.png'), 'X-File-Type': 'image/png' });
  });

  it('says why in plain words when the server refuses', async () => {
    const file = new File(['x'], 'a.mov', { type: 'video/quicktime' });
    const cases: [number, string][] = [
      [409, 'Your next question already carries 10 things.'],
      [413, 'a.mov is over 100 MB.'],
      [404, 'The call can no longer take it.'],
    ];
    for (const [status, message] of cases) {
      const r = await uploadFileToCall('c', file, { fetchImpl: async () => respond(status, { success: false, error: 'x' }) });
      expect(r, String(status)).toEqual({ ok: false, message });
    }
    expect(await uploadFileToCall('c', file, { fetchImpl: async () => { throw new TypeError('offline'); } })).toEqual({ ok: false, message: 'Can’t reach AASC right now.' });
  });

  it('refuses an empty or too large file without sending it', async () => {
    const fetchImpl = vi.fn();
    expect(await uploadFileToCall('c', new File([], 'empty.txt'), { fetchImpl })).toMatchObject({ ok: false });
    const big = new File(['x'], 'big.mov');
    Object.defineProperty(big, 'size', { value: CALL_FILE_MAX_BYTES + 1 });
    expect(await uploadFileToCall('c', big, { fetchImpl })).toEqual({ ok: false, message: 'big.mov is over 100 MB.' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('addedSummary', () => {
  it('counts what waits and what failed, and is empty with nothing added', () => {
    expect(addedSummary([])).toBe('');
    expect(addedSummary([{ state: 'ready' }])).toBe('1 thing goes with your next question');
    expect(addedSummary([{ state: 'ready' }, { state: 'uploading' }, { state: 'failed' }])).toBe('2 things go with your next question · 1 couldn’t be added');
  });

  it('a cancelled upload says so, not offline', async () => {
    const ctl = new AbortController();
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_r, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })) as unknown as typeof fetch;
    const pending = uploadFileToCall('c', new File(['x'], 'a.png'), { fetchImpl, signal: ctl.signal });
    ctl.abort();
    expect(await pending).toEqual({ ok: false, message: 'Cancelled.' });
  });
});
