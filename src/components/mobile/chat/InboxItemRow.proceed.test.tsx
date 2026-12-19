// InboxItemRow.proceed.test.tsx — plan D2 (Dec 19 2026): a finished turn that asks to proceed, answered in the Inbox.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Session } from '@/types';
import type { InboxItem } from '@/lib/chat/inboxItems';

const sendProceed = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/lib/chat/sendProceed', () => ({ sendProceed }));

import InboxItemRow from './InboxItemRow';

const NOW = Date.now();
const item = { id: 'finished:s1', kind: 'finished', sessionId: 's1', sessionIds: ['s1'], title: 'Release notes', line: 'Reply proceed to go on', at: NOW } as unknown as InboxItem;
const session = (over: Partial<Session>) => ({ sessionId: 's1', status: 'waiting', title: 'Release notes', lastActivityAt: NOW, ...over }) as unknown as Session;
const props = { item, now: NOW, unread: true, onOpen: vi.fn(), onRead: vi.fn(), onContinue: vi.fn(), continuing: false };

beforeEach(() => sendProceed.mockClear());

describe('InboxItemRow — Proceed', () => {
  it('a finished turn that asks to proceed sends it in one tap and marks the item read', async () => {
    const onRead = vi.fn();
    render(<ul><InboxItemRow {...props} onRead={onRead} session={session({ pendingProceedAt: NOW - 1_000 } as Partial<Session>)} /></ul>);
    fireEvent.click(screen.getByRole('button', { name: 'Proceed: send “proceed” to Release notes' }));
    await waitFor(() => expect(sendProceed).toHaveBeenCalledWith('s1'));
    expect(onRead).toHaveBeenCalledWith('finished:s1');
  });

  it('no Proceed on a finished turn that doesn’t ask', () => {
    render(<ul><InboxItemRow {...props} session={session({ pendingProceedAt: null } as Partial<Session>)} /></ul>);
    expect(screen.queryByRole('button', { name: /Proceed/ })).toBeNull();
  });
});
