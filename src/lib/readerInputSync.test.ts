// readerInputSync.test.ts — the Formatted view's composer and Claude's ❯ box hand the text over at each switch
// (Dec 3 2026). fetch is faked: nothing reaches a server or a terminal.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { draftKeys, draftToTerminal, takeIntoDraft } from './readerInputSync';
import { useComposerDraftStore } from '@/stores/composerDraftStore';

function fakeFetch(answer: (url: string, body: unknown) => { status: number; data: unknown }) {
  const calls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, body });
    const { status, data } = answer(url, body);
    return new Response(JSON.stringify(data), { status });
  }));
  return calls;
}

beforeEach(() => {
  useComposerDraftStore.setState({ drafts: {}, imagesRequest: null });
});
afterEach(() => vi.unstubAllGlobals());

describe('draftKeys', () => {
  it('types one line as is, several as a bracketed paste (a newline would send), nothing for blank', () => {
    expect(draftKeys('fix the queue  ')).toBe('fix the queue');
    expect(draftKeys('a\r\nb\n')).toBe('\x1b[200~a\nb\x1b[201~');
    expect(draftKeys('  \n ')).toBe('');
  });
});

describe('takeIntoDraft (terminal → Formatted)', () => {
  it('adds the ❯ text after the draft and hands its images to the composer', async () => {
    useComposerDraftStore.setState({ drafts: { s1: 'People Create -> for the CEO of' } });
    const img = { name: 'a.png', dataUrl: 'data:image/png;base64,AA' };
    const calls = fakeFetch(() => ({ status: 200, data: { success: true, data: { text: 'I think Anthropic and OpenAI CEO.', cleared: true, images: [img] } } }));
    expect(await takeIntoDraft('term-1', 's1')).toBe(true);
    expect(calls[0].url).toBe('/api/terminals/term-1/take-input');
    expect(useComposerDraftStore.getState().drafts.s1).toBe('People Create -> for the CEO of\nI think Anthropic and OpenAI CEO.');
    expect(useComposerDraftStore.getState().imagesRequest).toEqual({ sessionId: 's1', images: [img] });
  });

  it('a refused take (a dialog, pasted text) changes nothing: the text stays in the ❯ box', async () => {
    useComposerDraftStore.setState({ drafts: { s1: 'mine' } });
    fakeFetch(() => ({ status: 409, data: { error: "Couldn't find Claude's input box on screen." } }));
    expect(await takeIntoDraft('term-1', 's1')).toBe(false);
    expect(useComposerDraftStore.getState().drafts.s1).toBe('mine');
  });
});

describe('draftToTerminal (Formatted → terminal)', () => {
  it('types the draft into the ❯ box, then clears it', async () => {
    useComposerDraftStore.setState({ drafts: { s1: 'line one\nline two' } });
    const calls = fakeFetch(() => ({ status: 200, data: { ok: true } }));
    expect(await draftToTerminal('term-1', 's1')).toBe(true);
    expect(calls[0]).toEqual({ url: '/api/terminals/term-1/write', body: { data: '\x1b[200~line one\nline two\x1b[201~' } });
    expect(useComposerDraftStore.getState().drafts.s1).toBeUndefined();
  });

  it('keeps the draft when the write fails, and sends nothing for an empty draft', async () => {
    useComposerDraftStore.setState({ drafts: { s1: 'keep me' } });
    fakeFetch(() => ({ status: 409, data: { error: 'Another device is driving this session' } }));
    expect(await draftToTerminal('term-1', 's1')).toBe(false);
    expect(useComposerDraftStore.getState().drafts.s1).toBe('keep me');
    const calls = fakeFetch(() => ({ status: 200, data: {} }));
    expect(await draftToTerminal('term-1', 's2')).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe('switching on then off quickly (Dec 4 2026)', () => {
  it('waits for the take, so the taken text goes back into the ❯ box instead of a hidden composer', async () => {
    let releaseTake: () => void = () => {};
    const takeAnswered = new Promise<void>((resolve) => { releaseTake = resolve; });
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, body });
      if (url.endsWith('/take-input')) {
        await takeAnswered;
        return new Response(JSON.stringify({ success: true, data: { text: 'half a thought', cleared: true, images: [] } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const on = takeIntoDraft('term-1', 's1');
    const off = draftToTerminal('term-1', 's1'); // clicked before the take came back
    await Promise.resolve();
    expect(calls.map((c) => c.url)).toEqual(['/api/terminals/term-1/take-input']);
    releaseTake();
    expect(await on).toBe(true);
    expect(await off).toBe(true);
    expect(calls[1]).toEqual({ url: '/api/terminals/term-1/write', body: { data: 'half a thought' } });
    expect(useComposerDraftStore.getState().drafts.s1).toBeUndefined();
  });

  it('never holds one session up behind another', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      calls.push(url);
      return url.includes('term-slow') ? new Promise<Response>(() => {}) : Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }));
    void takeIntoDraft('term-slow', 's-slow');
    useComposerDraftStore.setState({ drafts: { s2: 'go' } });
    expect(await draftToTerminal('term-2', 's2')).toBe(true);
    expect(calls).toContain('/api/terminals/term-2/write');
  });
});
