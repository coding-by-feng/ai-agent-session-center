// Raw uploads from the Files tab (Dec 9 2026): errors the server answers, progress, cancel, names.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHUNKED_FROM, keepBothName, uploadErrorFrom, uploadFileToServer, uploadInChunks, uploadToServer, uploadUrl, UploadError } from './fileUpload';

class FakeXhr {
  static last: FakeXhr | null = null;
  method = ''; url = ''; headers: Record<string, string> = {}; body: unknown = null;
  status = 0; responseText = ''; responseType = '';
  upload: { onprogress: ((e: { loaded: number; total: number; lengthComputable: boolean }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null; onerror: (() => void) | null = null; onabort: (() => void) | null = null;
  constructor() { FakeXhr.last = this; }
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; }
  send(body: unknown) { this.body = body; }
  abort() { this.onabort?.(); }
  answer(status: number, body: unknown) { this.status = status; this.responseText = JSON.stringify(body); this.onload?.(); }
}

beforeEach(() => { vi.stubGlobal('XMLHttpRequest', FakeXhr); });
afterEach(() => { vi.unstubAllGlobals(); FakeXhr.last = null; });

describe('uploadToServer', () => {
  it('PUTs the raw file with its place and policy, reports progress, and resolves with where it was saved', async () => {
    const file = new File(['hello'], 'a.txt');
    const onProgress = vi.fn();
    const p = uploadToServer('/p', '/docs/a.txt', file, { exists: 'rename', onProgress });
    const xhr = FakeXhr.last!;
    expect(xhr.method).toBe('PUT');
    expect(xhr.url).toBe(uploadUrl('/p', '/docs/a.txt', 'rename'));
    expect(xhr.headers['content-type']).toBe('application/octet-stream');
    expect(xhr.body).toBe(file);
    xhr.upload.onprogress?.({ loaded: 3, total: 5, lengthComputable: true });
    expect(onProgress).toHaveBeenCalledWith(3, 5);
    xhr.answer(200, { ok: true, path: '/docs/a (2).txt', size: 5 });
    await expect(p).resolves.toEqual({ path: '/docs/a (2).txt', size: 5 });
  });

  it('an existing file is an UploadError with its size; the default policy is fail', async () => {
    const p = uploadToServer('/p', '/a.txt', new File(['x'], 'a.txt'));
    expect(FakeXhr.last!.url).toContain('exists=fail');
    FakeXhr.last!.answer(409, { error: 'A file has that name', code: 'exists', size: 42 });
    await expect(p).rejects.toMatchObject({ code: 'exists', size: 42, status: 409 });
  });

  it('an abort signal cancels it', async () => {
    const c = new AbortController();
    const p = uploadToServer('/p', '/a.txt', new File(['x'], 'a.txt'), { signal: c.signal });
    c.abort();
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
  });
});

describe('uploadErrorFrom', () => {
  it('keeps known codes and the server message; an older server says to update', () => {
    expect(uploadErrorFrom(413, { error: 'Too big', code: 'too_large' })).toMatchObject({ code: 'too_large', message: 'Too big' });
    expect(uploadErrorFrom(500, { code: 'weird' }).code).toBe('failed');
    expect(uploadErrorFrom(404, null).message).toMatch(/too old/);
    expect(uploadErrorFrom(404, null)).toBeInstanceOf(UploadError);
  });
});

describe('keepBothName', () => {
  it('matches the server rule', () => {
    expect(keepBothName('a.txt', (n) => n === 'a (2).txt')).toBe('a (3).txt');
    expect(keepBothName('Makefile', () => false)).toBe('Makefile (2)');
    expect(keepBothName('.env', () => false)).toBe('.env (2)');
  });
});

// Dec 16 2026: pieces, retries, cancel, and an older server.
describe('uploadInChunks', () => {
  const okJson = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const server = (opts: { failFirstPut?: number; begin?: Response } = {}) => {
    const puts: Array<{ offset: number; size: number }> = [];
    let failures = opts.failFirstPut ?? 0;
    const calls: Array<[string, string]> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push([method, url]);
      if (url === '/api/files/uploads') return opts.begin ?? okJson({ ok: true, id: 'u1', chunkSize: 4 });
      if (method === 'PUT') {
        if (failures > 0) { failures--; throw new TypeError('network'); }
        const offset = Number(new URL(url, 'http://x').searchParams.get('offset'));
        puts.push({ offset, size: (init?.body as Blob).size });
        return okJson({ ok: true });
      }
      if (url.includes('/complete')) return okJson({ ok: true, path: '/big.bin', size: 10 });
      return okJson({ ok: true });
    });
    return { fetchMock, puts, calls };
  };
  const deps = (f: ReturnType<typeof server>) => ({ fetch: f.fetchMock as unknown as typeof fetch, sleep: vi.fn(async () => {}) });

  it('sends every piece, reports progress to the end, and completes', async () => {
    const s = server();
    const onProgress = vi.fn();
    const out = await uploadInChunks('/p', '/big.bin', new Blob(['abcdefghij']), { onProgress }, deps(s));
    expect(out).toEqual({ path: '/big.bin', size: 10 });
    expect(s.puts.map((p) => p.offset).sort((a, b) => a - b)).toEqual([0, 4, 8]);
    expect(s.puts.find((p) => p.offset === 8)?.size).toBe(2);
    expect(onProgress).toHaveBeenLastCalledWith(10, 10);
    expect(s.calls.at(-1)?.[1]).toBe('/api/files/uploads/u1/complete?root=%2Fp');
  });

  it('sends a dropped piece again', async () => {
    const s = server({ failFirstPut: 2 });
    const d = deps(s);
    await uploadInChunks('/p', '/big.bin', new Blob(['abcdefghij']), {}, d);
    expect(s.puts).toHaveLength(3);
    expect(d.sleep).toHaveBeenCalled();
  });

  it('gives up after the last try and cancels the upload on the server', async () => {
    const s = server({ failFirstPut: 100 });
    await expect(uploadInChunks('/p', '/big.bin', new Blob(['abcd']), {}, deps(s))).rejects.toMatchObject({ code: 'network' });
    expect(s.calls.some(([m, u]) => m === 'DELETE' && u === '/api/files/uploads/u1?root=%2Fp')).toBe(true);
  });

  it('an existing file is the same UploadError as a single PUT', async () => {
    const s = server({ begin: okJson({ error: 'A file has that name', code: 'exists', size: 3 }, 409) });
    await expect(uploadInChunks('/p', '/big.bin', new Blob(['abcd']), {}, deps(s))).rejects.toMatchObject({ code: 'exists', size: 3 });
  });
});

describe('uploadFileToServer', () => {
  it('a small file is one PUT; a large one asks for pieces and, on an older server (404), falls back to one PUT', async () => {
    const small = uploadFileToServer('/p', '/a.txt', new File(['hi'], 'a.txt'));
    expect(FakeXhr.last?.method).toBe('PUT');
    FakeXhr.last?.answer(200, { ok: true, path: '/a.txt', size: 2 });
    await small;
    FakeXhr.last = null;
    const fetchMock = vi.fn(async () => new Response('{}', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const big = new Blob([new Uint8Array(CHUNKED_FROM + 1)]);
    const pending = uploadFileToServer('/p', '/big.bin', big);
    await vi.waitFor(() => expect((FakeXhr.last as FakeXhr | null)?.method).toBe('PUT'));
    expect(fetchMock).toHaveBeenCalledWith('/api/files/uploads', expect.objectContaining({ method: 'POST' }));
    (FakeXhr.last as FakeXhr | null)?.answer(200, { ok: true, path: '/big.bin', size: big.size });
    await expect(pending).resolves.toMatchObject({ path: '/big.bin' });
  });
});
