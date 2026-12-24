// More → Memory (Dec 24 2026): closes only what the Mac still suggests when asked again.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const kill = vi.hoisted(() => vi.fn(async (t: readonly unknown[]) => ({ killed: t.length, failed: 0 })));
vi.mock('@/lib/roomKill', () => ({ killSessions: kill }));

import { useSessionStore } from '@/stores/sessionStore';
import MemoryScreen from './MemoryScreen';

const MB = 1024 * 1024;
let suggested: string[];
beforeEach(() => {
  kill.mockClear();
  suggested = ['a', 'b'];
  const card = (id: string, title: string) => [id, { sessionId: id, title, status: 'idle', promptHistory: [] }];
  useSessionStore.setState({ sessions: new Map([card('a', 'Old one'), card('b', 'Older one'), card('c', 'Busy one')] as never) });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    ok: true, bySession: { a: 300 * MB, b: 200 * MB, c: 100 * MB }, suggestions: suggested.map((sessionId) => ({ sessionId, reason: 'idle', quietMs: 7_200_000 })),
  }))));
});
afterEach(() => vi.unstubAllGlobals());

it('shows what each uses, and keeps one that was used since', async () => {
  render(<MemoryScreen />);
  expect(await screen.findByText('Last prompt 2 h ago · ≈ 300 MB')).toBeTruthy();
  expect(screen.getByText('≈ 100 MB')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Close all 2/ }));
  suggested = ['b'];
  fireEvent.click((await screen.findAllByRole('button', { name: 'Close' })).at(-1)!);
  await waitFor(() => expect(kill).toHaveBeenCalledTimes(1));
  expect(kill.mock.calls[0][0]).toMatchObject([{ sessionId: 'b' }]);
});
