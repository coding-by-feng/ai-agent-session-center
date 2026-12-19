// SessionListRow.proceed.test.tsx — plan D2 (Dec 19 2026): one-tap Proceed beside a phone row whose last answer asks
// for it, through the same confirmed prompt route as the desktop rail's P.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Session } from '@/types';

const sendProceed = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/lib/chat/sendProceed', () => ({ sendProceed }));

import SessionListRow from './SessionListRow';
import { useQueueStore } from '@/stores/queueStore';
import { useRoomStore } from '@/stores/roomStore';

const NOW = Date.now();
const base = { sessionId: 's1', title: 'Release notes', status: 'idle', projectName: 'p', cliSource: 'claude', lastActivityAt: NOW } as unknown as Session;

beforeEach(() => {
  sendProceed.mockClear();
  useQueueStore.setState({ queues: new Map() });
  useRoomStore.setState({ rooms: [] });
});

describe('SessionListRow — one-tap Proceed', () => {
  it('a row that asks to proceed carries a P that sends it, without opening the session', async () => {
    const onOpen = vi.fn();
    render(<ul><SessionListRow session={{ ...base, pendingProceedAt: NOW - 1_000 } as Session} onOpen={onOpen} now={NOW} /></ul>);
    fireEvent.click(screen.getByRole('button', { name: 'Proceed: send “proceed” to Release notes' }));
    await waitFor(() => expect(sendProceed).toHaveBeenCalledWith('s1'));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('no P on a row that doesn’t ask', () => {
    render(<ul><SessionListRow session={{ ...base, pendingProceedAt: null } as Session} onOpen={vi.fn()} now={NOW} /></ul>);
    expect(screen.queryByTestId('session-proceed-s1')).toBeNull();
  });
});
