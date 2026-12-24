// Full control on the phone (Dec 24 2026): what the Mac says, the app's question, and an action that waits for both.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requireFullControl, useFullControlStore } from './fullControlStore';
import { FULL_CONTROL_EVENT } from '@/lib/phoneFullControl';

const NONCE = 'n'.repeat(32);
const PROOF = 'a'.repeat(64);
let mac: { status: number; state?: string; openForMs?: number; encrypted?: boolean };
let unlockStatus = 200;
const posted: Array<Record<string, unknown>> = [];
const calls: string[] = [];
let answer: Record<string, unknown> | null;

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

function installApp() {
  Object.assign(window, {
    webkit: { messageHandlers: { aascFullControl: { postMessage: (m: Record<string, unknown>) => {
      posted.push(m);
      if (answer) queueMicrotask(() => window.dispatchEvent(new CustomEvent(FULL_CONTROL_EVENT, { detail: { id: m.id, ...answer } })));
    } } } },
  });
}

beforeEach(() => {
  mac = { status: 200, state: 'locked', openForMs: 0, encrypted: true };
  unlockStatus = 200;
  answer = { state: 'proof', proof: PROOF };
  posted.length = 0;
  calls.length = 0;
  useFullControlStore.setState({ view: 'unknown', busy: false, error: null, question: null });
  installApp();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/api/phone-control') return reply(mac.status, { data: mac });
    if (url.endsWith('/challenge')) return reply(200, { data: { nonce: NONCE, device: 'dev-1234' } });
    expect(JSON.parse(String(init?.body))).toEqual({ nonce: NONCE, proof: PROOF });
    return unlockStatus === 200 ? reply(200, { data: { openForMs: 600_000 } }) : reply(unlockStatus, { error: 'That didn’t unlock. Try again.' });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (window as { webkit?: unknown }).webkit;
});
const store = () => useFullControlStore.getState();

describe('fullControlStore', () => {
  it('reads each answer of the Mac', async () => {
    await store().refresh();
    expect(store().view).toBe('locked');
    for (const [change, view] of [
      [{ state: 'off' }, 'off'], [{ encrypted: false }, 'plain'], [{ state: 'open', openForMs: 9_000 }, 'open'], [{ status: 404 }, 'free'],
    ] as const) {
      const before = mac;
      mac = { ...mac, ...change };
      await store().refresh();
      expect(store().view).toBe(view);
      mac = before;
    }
    delete (window as { webkit?: unknown }).webkit;
    await store().refresh();
    expect(store().view).toBe('old-app');
  });

  it('asks the app with the number it already has, so the question comes right after the tap', async () => {
    await store().refresh();
    calls.length = 0;
    await store().unlock();
    expect(posted).toEqual([{ id: expect.any(String), action: 'unlock', nonce: NONCE, device: 'dev-1234' }]);
    expect(calls).toEqual(['POST /api/phone-control/unlock']);
    expect(store().view).toBe('open');
  });

  it('locks again when the time is up', async () => {
    vi.useFakeTimers();
    await store().refresh();
    await store().unlock();
    vi.advanceTimersByTime(600_000);
    expect(store().view).toBe('locked');
  });

  it('stays locked when the person says no, and says why when the app or the Mac refuses', async () => {
    await store().refresh();
    answer = { state: 'cancelled' };
    await store().unlock();
    expect(store()).toMatchObject({ view: 'locked', error: null, busy: false });
    answer = { state: 'failed', message: 'Tap Unlock again.' };
    await store().unlock();
    expect(store().error).toBe('Tap Unlock again.');
    answer = { state: 'proof', proof: PROOF };
    unlockStatus = 401;
    await store().unlock();
    expect(store()).toMatchObject({ view: 'locked', error: 'That didn’t unlock. Try again.' });
  });

  it('an action waits for the unlock, goes straight on while open, and stops when the sheet is closed', async () => {
    const waiting = requireFullControl('Rename a file');
    await vi.waitFor(() => expect(store().question?.purpose).toBe('Rename a file'));
    await store().unlock();
    expect(await waiting).toBe(true);
    expect(store().question).toBeNull();
    mac = { ...mac, state: 'open', openForMs: 1_000 };
    expect(await requireFullControl('Rename a file')).toBe(true);
    mac = { ...mac, state: 'off' };
    const refused = requireFullControl('Rename a file');
    await vi.waitFor(() => expect(store().question).not.toBeNull());
    store().dismiss();
    expect(await refused).toBe(false);
  });

  it('works the same through Android’s port', async () => {
    delete (window as { webkit?: unknown }).webkit;
    const heard = new Set<(e: Event) => void>();
    Object.assign(window, { aascFullControl: {
      postMessage: (m: string) => {
        const { id } = JSON.parse(m) as { id: string };
        queueMicrotask(() => [...heard].forEach((l) => l(new MessageEvent('message', { data: JSON.stringify({ id, state: 'proof', proof: PROOF }) }))));
      },
      addEventListener: (_t: string, l: (e: Event) => void) => heard.add(l),
      removeEventListener: (_t: string, l: (e: Event) => void) => heard.delete(l),
    } });
    await store().refresh();
    await store().unlock();
    expect(store().view).toBe('open');
    expect(heard.size).toBe(0);
    delete (window as { aascFullControl?: unknown }).aascFullControl;
  });
});
