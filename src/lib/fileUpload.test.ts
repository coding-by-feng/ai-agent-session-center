// Raw uploads from the Files tab (Dec 9 2026): errors the server answers, progress, cancel, names.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepBothName, uploadErrorFrom, uploadToServer, uploadUrl, UploadError } from './fileUpload';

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
