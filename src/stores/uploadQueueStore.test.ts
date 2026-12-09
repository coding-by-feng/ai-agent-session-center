// The Files tab's upload queue (Dec 9 2026): 4 at a time, Replace / Keep both / Skip, cancel, one refresh.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetUploadQueue, UPLOAD_CONCURRENCY, useUploadQueueStore } from './uploadQueueStore';
import { UploadError, type UploadOptions } from '@/lib/fileUpload';
import type { FileSystemProvider } from '@/lib/fileSystemProvider';

interface Call { relPath: string; opts: UploadOptions; resolve: () => void; reject: (e: unknown) => void }
let calls: Call[];
const provider = {
  uploadFile: (_root: string, relPath: string, file: File, opts: UploadOptions) => new Promise((resolve, reject) => {
    const call: Call = { relPath, opts, resolve: () => resolve({ path: relPath, size: file.size }), reject };
    opts.signal?.addEventListener('abort', () => reject(new UploadError('Cancelled', 'aborted')));
    calls.push(call);
  }),
} as unknown as FileSystemProvider;
const tick = () => new Promise((r) => setTimeout(r, 0));
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ file: new File(['ab'], `f${i}.txt`), relPath: `/f${i}.txt` }));
const states = () => useUploadQueueStore.getState().rows.map((r) => r.state);

beforeEach(() => { calls = []; resetUploadQueue(); });
afterEach(() => { resetUploadQueue(); vi.useRealTimers(); });

describe('uploadQueueStore', () => {
  it(`sends ${UPLOAD_CONCURRENCY} at a time and starts the next as one finishes`, async () => {
    useUploadQueueStore.getState().enqueue('/p', items(6), provider);
    expect(calls).toHaveLength(UPLOAD_CONCURRENCY);
    calls[0].resolve();
    await tick();
    expect(calls).toHaveLength(UPLOAD_CONCURRENCY + 1);
    expect(states()[0]).toBe('done');
  });

  it('an existing file waits for an answer; Replace sends it again with replace, Skip drops it', async () => {
    const refresh = vi.fn();
    document.addEventListener('filetree:refresh', refresh);
    useUploadQueueStore.getState().enqueue('/p', items(2), provider);
    calls[0].reject(new UploadError('exists', 'exists', 409, 9));
    calls[1].reject(new UploadError('exists', 'exists', 409, 9));
    await tick();
    expect(states()).toEqual(['exists', 'exists']);
    expect(useUploadQueueStore.getState().rows[0].existingSize).toBe(9);
    const [a, b] = useUploadQueueStore.getState().rows;
    useUploadQueueStore.getState().answerExists(a.id, 'replace');
    expect(calls[2].opts.exists).toBe('replace');
    useUploadQueueStore.getState().answerExists(b.id, 'skip');
    calls[2].resolve();
    await tick();
    expect(states()).toEqual(['done', 'skipped']);
    expect(refresh).toHaveBeenCalledTimes(1);
    document.removeEventListener('filetree:refresh', refresh);
  });

  it('cancel aborts a running upload, and a folder cancels as one', async () => {
    useUploadQueueStore.getState().enqueue('/p', items(1), provider);
    useUploadQueueStore.getState().enqueue('/p', items(2).map((i) => ({ ...i, group: 'data\u00001' })), provider);
    const first = useUploadQueueStore.getState().rows[0];
    useUploadQueueStore.getState().cancel(first.id);
    useUploadQueueStore.getState().cancelGroup('data\u00001');
    await tick();
    expect(states()).toEqual(['cancelled', 'cancelled', 'cancelled']);
  });

  it('a failure stays with its message; finished rows clear themselves', async () => {
    vi.useFakeTimers();
    useUploadQueueStore.getState().enqueue('/p', items(2), provider);
    calls[0].resolve();
    calls[1].reject(new UploadError('No room', 'no_space', 507));
    await vi.advanceTimersByTimeAsync(0);
    expect(useUploadQueueStore.getState().rows[1]).toMatchObject({ state: 'failed', error: 'No room' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(states()).toEqual(['failed']);
  });
});
