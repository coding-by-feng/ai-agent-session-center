// The Files tab's batch operations (Dec 16 2026): the pure helpers and what each call sends.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyFiles, intoFolder, moveFiles, nameOf, parentOf, selectionArchiveUrl, summarize, topLevel, trashFiles } from './fileOpsApi';

afterEach(() => vi.unstubAllGlobals());

describe('path helpers', () => {
  it('parentOf / nameOf', () => {
    expect(parentOf('/a/b.txt')).toBe('/a');
    expect(parentOf('/b.txt')).toBe('/');
    expect(nameOf('/a/b/')).toBe('b');
  });

  it('intoFolder puts each item under the folder by its name; blank means the project top', () => {
    expect(intoFolder(['/a/x.txt', '/b'], 'docs/')).toEqual([{ from: '/a/x.txt', to: '/docs/x.txt' }, { from: '/b', to: '/docs/b' }]);
    expect(intoFolder(['/a/x.txt'], '/')).toEqual([{ from: '/a/x.txt', to: '/x.txt' }]);
    expect(intoFolder(['/a/x.txt'], '')).toEqual([{ from: '/a/x.txt', to: '/x.txt' }]);
  });

  it('topLevel drops an item already inside a chosen folder, and duplicates', () => {
    expect(topLevel(['/src/a.ts', '/src', '/b.txt', '/b.txt', '/srcx'])).toEqual(['/b.txt', '/src', '/srcx']);
  });
});

describe('calls', () => {
  const ok = (results: unknown) => vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true, results })));

  it('move and copy keep both on a clash; trash sends the paths', async () => {
    const fetchMock = ok([{ ok: true }]);
    vi.stubGlobal('fetch', fetchMock);
    await moveFiles('/p', [{ from: '/a', to: '/b/a' }]);
    await copyFiles('/p', [{ from: '/a', to: '/b/a' }]);
    await trashFiles('/p', ['/a']);
    const bodies = fetchMock.mock.calls.map((c) => [c[0], JSON.parse(String((c[1] as RequestInit).body))]);
    expect(bodies).toEqual([
      ['/api/files/move', { root: '/p', items: [{ from: '/a', to: '/b/a' }], exists: 'rename' }],
      ['/api/files/copy', { root: '/p', items: [{ from: '/a', to: '/b/a' }], exists: 'rename' }],
      ['/api/files/trash', { root: '/p', paths: ['/a'] }],
    ]);
  });

  it('a refusal is an Error with the server’s words; an older server says to update', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Invalid project root' }), { status: 400 })));
    await expect(trashFiles('/p', ['/a'])).rejects.toThrow('Invalid project root');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    await expect(trashFiles('/p', ['/a'])).rejects.toThrow(/too old/);
  });

  it('the selection zip URL repeats paths', () => {
    expect(selectionArchiveUrl('/p', ['/a', '/b c'])).toBe('/api/files/archive?root=%2Fp&paths=%2Fa&paths=%2Fb+c');
  });
});

describe('summarize', () => {
  it('says how many went and names the first failure', () => {
    expect(summarize('Moved', [{ ok: true }, { ok: true }])).toEqual({ text: 'Moved 2', failed: 0 });
    expect(summarize('Moved', [{ ok: true }, { from: '/a/x.txt', ok: false, error: 'Not found' }, { from: '/y', ok: false }]).text)
      .toBe('Moved 1 · 2 failed: x.txt (Not found) and 1 more');
  });
});
