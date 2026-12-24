import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  computers: vi.fn(), start: vi.fn(), read: vi.fn(), cancel: vi.fn(), claim: vi.fn(), answer: vi.fn(), progress: vi.fn(),
}));
vi.mock('@/lib/projectTransferApi', async (original) => ({ ...(await original<object>()), windowTransferApi: api }));
const native = vi.hoisted(() => ({ value: false }));
vi.mock('@/lib/platform', async (original) => ({ ...(await original<object>()), isNativeMobileApp: () => native.value }));

import { TransferRequestError } from './projectTransferApi';
import { POLL_MS, transferHost } from './transferHost';
import { handleTransferAsk } from './transferAsks';

const args = { remoteId: 'r1', planId: 'p1', destination: '~/app', mode: 'copy' as const, transferId: 't1' };
const progress = { transferId: 't1', stage: 'sending' as const, sentFiles: 1, totalFiles: 2, sentBytes: 1, totalBytes: 2, message: null };
const remotes = {
  list: vi.fn(), projectTransferStart: vi.fn(), projectTransferCancel: vi.fn(), onProjectTransferProgress: vi.fn(),
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  native.value = false;
  for (const f of [api.start, api.claim, api.answer, api.progress, api.cancel]) f.mockResolvedValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  delete (window as { electronAPI?: unknown }).electronAPI;
});

describe('transferHost', () => {
  it('is the desktop app or the phone app, never a browser', () => {
    expect(transferHost()).toBeNull();
    native.value = true;
    expect(transferHost()).not.toBeNull();
  });

  it('on the phone, starts it on the Mac and follows it to the end', async () => {
    native.value = true;
    const heard = vi.fn();
    const host = transferHost()!;
    const off = host.onProgress(heard);
    const outcome = { ok: true, data: { transferId: 't1' } };
    api.read.mockResolvedValueOnce({ progress, result: null }).mockRejectedValueOnce(new TransferRequestError('no network')).mockResolvedValueOnce({ progress, result: outcome });
    const running = host.start(args);
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(await running).toEqual(outcome);
    expect(heard).toHaveBeenCalledWith(progress);
    off();
  });

  it('stops asking when the Mac refuses: Full control was locked', async () => {
    native.value = true;
    api.read.mockRejectedValue(new TransferRequestError('Unlock Full control on this phone first.', 'FULL_CONTROL_LOCKED'));
    const running = transferHost()!.start(args);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(await running).toEqual({ ok: false, error: 'Unlock Full control on this phone first.' });
  });
});

describe('the Mac’s window doing it', () => {
  const desktop = () => { (window as unknown as { electronAPI: unknown }).electronAPI = { remotes }; };

  it('takes an ask, passes progress on, and answers with the outcome', async () => {
    desktop();
    let tell: (p: typeof progress) => void = () => undefined;
    remotes.onProjectTransferProgress.mockImplementation((l: typeof tell) => { tell = l; return () => undefined; });
    let finish: (r: unknown) => void = () => undefined;
    remotes.projectTransferStart.mockReturnValue(new Promise((r) => { finish = r; }));
    const done = handleTransferAsk({ id: 'a1', method: 'start', start: args });
    await vi.advanceTimersByTimeAsync(0);
    expect(api.claim).toHaveBeenCalledWith('a1');
    tell(progress);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.progress).toHaveBeenLastCalledWith('t1', progress);
    finish({ ok: true, data: {} });
    await done;
    expect(api.answer).toHaveBeenCalledWith('a1', { ok: true, data: {} });
  });

  it('leaves it alone when another window took it, or in a browser', async () => {
    await handleTransferAsk({ id: 'a1', method: 'list' });
    expect(api.claim).not.toHaveBeenCalled();
    desktop();
    api.claim.mockRejectedValueOnce(new TransferRequestError('taken', 'taken'));
    await handleTransferAsk({ id: 'a1', method: 'list' });
    expect(remotes.list).not.toHaveBeenCalled();
    expect(api.answer).not.toHaveBeenCalled();
  });

  it('answers a list with no address', async () => {
    desktop();
    remotes.list.mockResolvedValue([{ id: 'r1', name: 'studio', status: 'active', tailnet: '100.1.1.1', lan: null }]);
    await handleTransferAsk({ id: 'a1', method: 'list' });
    expect(api.answer).toHaveBeenCalledWith('a1', [{ id: 'r1', name: 'studio', status: 'active', secure: true }]);
  });
});
