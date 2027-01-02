import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NotificationRecord } from '@/types/notification';
import { useAttentionStore } from './attentionStore';

const rec = (key: string, turn = 1) => ({ id: `${key}-${turn}`, key, sessionId: key }) as unknown as NotificationRecord;
const shown = () => useAttentionStore.getState().records.map((r) => r.key);
let sent: string[][] = [];
/** What the Mac lists as open. */
let open: NotificationRecord[] = [];
/** What the Mac does with the next calls: answers, refuses, or is out of reach. */
let mac: 'ok' | 'refuses' | 'away' = 'ok';

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  open = [rec('a'), rec('b')];
  mac = 'ok';
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (mac === 'away') throw new TypeError('Failed to fetch');
    if (init?.method === 'POST') {
      if (mac === 'refuses') return new Response('{}', { status: 403 });
      sent.push((JSON.parse(String(init.body)) as { keys: string[] }).keys);
      return new Response('{}', { status: 200 });
    }
    return new Response(JSON.stringify({ open }), { status: 200 });
  }));
  useAttentionStore.setState({ records: [rec('a'), rec('b')] });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('a finish marked seen while the Mac is out of reach is told to it later, and stays away meanwhile', async () => {
  mac = 'away';
  useAttentionStore.getState().markFinishedSeen(['a']);
  await vi.advanceTimersByTimeAsync(20_000);
  mac = 'ok';
  useAttentionStore.getState().setRecords([rec('a'), rec('b')]); // the list read on reconnecting
  expect(shown()).toEqual(['b']);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sent).toEqual([['a']]);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(sent).toHaveLength(1);
});

it('a refused mark comes back: the Mac says what is open', async () => {
  mac = 'refuses';
  useAttentionStore.getState().markFinishedSeen(['a']);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(shown()).toEqual(['a', 'b']);
});

it('a later finish of the same session is not taken for the one that was seen', async () => {
  mac = 'away';
  useAttentionStore.getState().markFinishedSeen(['a']);
  await vi.advanceTimersByTimeAsync(1_000);
  mac = 'ok';
  open = [rec('a', 2), rec('b')]; // it worked on, and finished again, while this device was away
  useAttentionStore.getState().setRecords(open);
  expect(shown()).toEqual(['a', 'b']);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sent).toEqual([]);
  expect(shown()).toEqual(['a', 'b']);
});
