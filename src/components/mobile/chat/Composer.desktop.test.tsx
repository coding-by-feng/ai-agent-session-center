// Composer.desktop.test.tsx — the composer in the desktop Formatted view (Dec 4 2026): no "Sent when AASC is
// open on your Mac" note in the Mac's own window, `/mcp`-like commands run in the terminal, and files pasted
// or dropped on the box attach (photos) or upload and go in by path (other files).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import type { DevicePresence, Session } from '@/types';

vi.mock('@/lib/deviceIdentity', () => ({ getClientId: () => 'desk', getClientLabel: () => 'MacBook', getWindowOriginId: () => 'desk:w' }));
vi.mock('@/lib/presenceClient', () => ({
  claimControl: vi.fn(async () => ({ ok: true, controller: null })),
  requestControl: vi.fn(async () => ({ ok: true })),
  grantControl: vi.fn(async () => ({ ok: true, controller: null })),
  releaseControl: vi.fn(async () => ({ ok: true, released: true })),
}));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/queueImageAttach', () => ({
  readQueueImages: vi.fn(async (files: File[]) => ({
    images: files.map((f) => ({ name: f.name, dataUrl: `data:image/png;base64,${f.name}` })),
    message: null,
  })),
}));

import Composer from './Composer';
import { usePresenceStore } from '@/stores/presenceStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import { useQueueStore } from '@/stores/queueStore';
import { waitingCardModel } from '@/lib/chat/waitingCardModel';

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function stubMac(): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });
    const reply = (status: number, json: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => json });
    if (url === '/api/terminal-files') return reply(200, { path: '/Users/me/.aasc/files/notes.pdf' });
    if (url === '/api/queue-images') return reply(200, { ids: ['queue-img-1-shot.png'] });
    if (/\/prompt$/.test(url) && method === 'POST') return reply(202, { success: true, data: { accepted: true, key: body?.key } });
    if (/\/prompt\/[^/]+$/.test(url)) return reply(200, { success: true, data: { key: 'k', state: 'submitted' } });
    return reply(200, { ok: true });
  }));
  return calls;
}

function device(clientId: string, isLocal: boolean): DevicePresence {
  return { clientId, label: clientId === 'desk' ? 'MacBook' : 'iPhone', address: '', isLocal, connections: 1, connectedAt: 1, lastSeenAt: 1 };
}

function session(extra: Partial<Session> = {}): Session {
  return {
    sessionId: 's1', status: 'waiting', cliSource: 'claude', projectName: 'agent-manager', projectPath: '/Users/me/agent-manager',
    terminalId: 'term-1', model: 'claude-opus-5-5', events: [], pendingRequest: null, pendingTool: null, pendingToolDetail: null, waitingDetail: null,
    ...extra,
  } as unknown as Session;
}

function renderComposer(s: Session, desktop?: { runInTerminal: (command: string) => void }) {
  useSessionStore.setState({ sessions: new Map([[s.sessionId, s]]) });
  return render(<Composer session={s} card={waitingCardModel(s)} inputRef={createRef<HTMLTextAreaElement>()} desktop={desktop} />);
}

const sendButton = () => screen.getByTestId('composer-send');

beforeEach(() => {
  useComposerDraftStore.setState({ drafts: {} });
  useQueueStore.setState({ queues: new Map(), automation: new Map() });
  usePresenceStore.setState({ pendingRequests: new Map() });
  usePresenceStore.getState().applyPresence({
    devices: [device('desk', true)],
    controllers: [],
    restoreOwner: 'desk',
    workspaceWriter: 'desk',
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const NOTE = 'Sent when AASC is open on your Mac';
const box = () => screen.getByTestId('composer-input');
const type = (text: string) => fireEvent.change(box(), { target: { value: text, selectionStart: text.length } });

describe('Composer in the desktop Formatted view', () => {
  it("drops the phone's \"open on your Mac\" note: this window is the Mac's and sends the queue", () => {
    stubMac();
    useQueueStore.setState({ queues: new Map([['s1', [{ id: 1, sessionId: 's1', text: 'next', type: 'once', nextFireAt: 0, position: 0, createdAt: 1 }]]]) });
    const { unmount } = renderComposer(session({ status: 'working' }));
    type('later please');
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    unmount();
    renderComposer(session({ status: 'working' }), { runInTerminal: vi.fn() });
    type('later please');
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('types /mcp into the terminal instead of sending it, and clears the box', () => {
    const calls = stubMac();
    const runInTerminal = vi.fn();
    renderComposer(session(), { runInTerminal });
    type('/mcp');
    fireEvent.click(sendButton());
    expect(runInTerminal).toHaveBeenCalledWith('/mcp');
    expect(calls.some((c) => c.url.endsWith('/prompt'))).toBe(false);
    expect(useComposerDraftStore.getState().drafts.s1 ?? '').toBe('');
  });

  it('still sends a skill or /compact as a prompt', async () => {
    const calls = stubMac();
    const runInTerminal = vi.fn();
    renderComposer(session(), { runInTerminal });
    type('/compact');
    fireEvent.click(sendButton());
    await waitFor(() => expect(calls.some((c) => c.url === '/api/sessions/s1/prompt')).toBe(true));
    expect(runInTerminal).not.toHaveBeenCalled();
  });

  it('attaches a pasted photo', async () => {
    stubMac();
    renderComposer(session(), { runInTerminal: vi.fn() });
    const png = new File([new Uint8Array([1])], 'shot.png', { type: 'image/png' });
    fireEvent.paste(box(), { clipboardData: { files: [png], items: [], getData: () => '' } });
    await screen.findByRole('button', { name: 'View shot.png' });
  });

  it('uploads a dropped file and writes its path into the message', async () => {
    const calls = stubMac();
    renderComposer(session(), { runInTerminal: vi.fn() });
    type('read this');
    const pdf = new File([new Uint8Array([1])], 'notes.pdf', { type: 'application/pdf' });
    fireEvent.drop(box().parentElement!, { dataTransfer: { files: [pdf], items: [], types: ['Files'] } });
    await waitFor(() => expect(useComposerDraftStore.getState().drafts.s1).toBe('read this /Users/me/.aasc/files/notes.pdf'));
    expect(calls.some((c) => c.url === '/api/terminal-files' && c.method === 'POST')).toBe(true);
  });

  it('puts a pasted file’s path at the caret, as the terminal does, and the caret after it (Dec 10 2026)', async () => {
    stubMac();
    renderComposer(session(), { runInTerminal: vi.fn() });
    type('review and fix');
    const el = box() as HTMLTextAreaElement;
    el.focus();
    el.setSelectionRange(7, 7);
    const pdf = new File([new Uint8Array([1])], 'notes.pdf', { type: 'application/pdf' });
    fireEvent.paste(el, { clipboardData: { files: [pdf], items: [], getData: () => '' } });
    const path = '/Users/me/.aasc/files/notes.pdf';
    await waitFor(() => expect(useComposerDraftStore.getState().drafts.s1).toBe(`review ${path} and fix`));
    await waitFor(() => expect(el.selectionStart).toBe(7 + path.length));
  });

  it('appends the path when the message changed while the file uploaded', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const calls = stubMac();
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => { await gate; return realFetch(...args); });
    renderComposer(session(), { runInTerminal: vi.fn() });
    type('review and fix');
    const el = box() as HTMLTextAreaElement;
    el.focus();
    el.setSelectionRange(7, 7);
    const pdf = new File([new Uint8Array([1])], 'notes.pdf', { type: 'application/pdf' });
    fireEvent.paste(el, { clipboardData: { files: [pdf], items: [], getData: () => '' } });
    type('review and fix it now');
    release();
    await waitFor(() => expect(useComposerDraftStore.getState().drafts.s1).toBe('review and fix it now /Users/me/.aasc/files/notes.pdf'));
    expect(calls.length).toBeGreaterThan(0);
  });

  it('on a phone, refuses a non-media file rather than uploading it', async () => {
    const calls = stubMac();
    renderComposer(session());
    const pdf = new File([new Uint8Array([1])], 'notes.pdf', { type: 'application/pdf' });
    fireEvent.paste(box(), { clipboardData: { files: [pdf], items: [], getData: () => '' } });
    expect(calls.some((c) => c.url === '/api/terminal-files')).toBe(false);
  });
});

describe('status chips in the box’s toolbar (Dec 11 2026)', () => {
  it('names the model beside Send on the desktop; the phone has it in the ◔ sheet', () => {
    const s = session();
    const { unmount } = renderComposer(s, { runInTerminal: vi.fn() });
    const chip = screen.getByRole('button', { name: /^Model .*: change$/ });
    expect(sendButton().parentElement?.contains(chip)).toBe(true);
    unmount();
    renderComposer(s);
    expect(screen.queryByRole('button', { name: /^Model .*: change$/ })).toBeNull();
    expect(sendButton().parentElement?.contains(screen.getByRole('button', { name: /Show details\.$/ }))).toBe(false);
  });
});
