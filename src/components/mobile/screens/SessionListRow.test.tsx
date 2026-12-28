// SessionListRow.test.tsx — the queue count on a phone session row (Oct 21 2026): how many
// prompts wait in that session's queue, from the shared queueStore as the desktop rail
// counts them; nothing at all when the queue is empty, and the count is in the row's name.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { Session } from '@/types';
import SessionListRow from './SessionListRow';
import { useMcpStore } from '@/stores/mcpStore';
import { useQueueStore, type QueueItem } from '@/stores/queueStore';
import { useRoomStore } from '@/stores/roomStore';
import { useCentralFeatureStore, __resetCentralFeatureForTest } from '@/stores/centralFeatureStore';

const NOW = 1_800_000_000_000;

const session = { sessionId: 's1', title: 'AASC Phone APP', status: 'working', projectName: 'agent-manager', cliSource: 'claude', lastActivityAt: NOW } as unknown as Session;

const items = (n: number): QueueItem[] =>
  Array.from({ length: n }, (_, i) => ({ id: i + 1, sessionId: 's1', text: `prompt ${i + 1}`, position: i, createdAt: NOW }));

const row = () => screen.getByTestId('session-row-s1');
const pill = () => screen.queryByTestId('session-queue-s1');

function renderRow() {
  return render(<ul><SessionListRow session={session} onOpen={vi.fn()} now={NOW} /></ul>);
}

beforeEach(() => {
  useQueueStore.setState({ queues: new Map() });
  useRoomStore.setState({ rooms: [] });
});

describe('SessionListRow — queued prompts', () => {
  it('shows how many prompts are queued, and says so in the row’s name', () => {
    useQueueStore.setState({ queues: new Map([['s1', items(3)]]) });
    renderRow();
    expect(pill()?.textContent).toBe('3');
    expect(row().getAttribute('aria-label')).toContain('3 queued prompts');
  });

  it('says “1 queued prompt” for one', () => {
    useQueueStore.setState({ queues: new Map([['s1', items(1)]]) });
    renderRow();
    expect(row().getAttribute('aria-label')).toContain('1 queued prompt,');
  });

  it('shows nothing when the queue is empty', () => {
    useQueueStore.setState({ queues: new Map([['s1', []]]) });
    renderRow();
    expect(pill()).toBeNull();
    expect(row().getAttribute('aria-label')).not.toContain('queued');
  });

  it('follows the queue as prompts are added and sent', () => {
    renderRow();
    expect(pill()).toBeNull();
    act(() => useQueueStore.setState({ queues: new Map([['s1', items(2)]]) }));
    expect(pill()?.textContent).toBe('2');
    act(() => useQueueStore.setState({ queues: new Map([['s1', []]]) }));
    expect(pill()).toBeNull();
  });

  it('counts only this session’s queue', () => {
    useQueueStore.setState({ queues: new Map([['other', items(4)]]) });
    renderRow();
    expect(pill()).toBeNull();
  });
});

// Oct 23 2026: a session whose last answer asks "Reply proceed…" shows a filled amber P until someone replies.
describe('SessionListRow — asks you to proceed', () => {
  function renderWith(over: Partial<Session>) {
    return render(<ul><SessionListRow session={{ ...session, ...over } as Session} onOpen={vi.fn()} now={NOW} /></ul>);
  }

  it('shows the P ring and says so in the row’s name', () => {
    renderWith({ status: 'idle', pendingProceedAt: NOW - 60_000 });
    const ring = row().querySelector('[data-tone]');
    expect(ring?.getAttribute('data-tone')).toBe('approval');
    expect(ring?.hasAttribute('data-proceed')).toBe(true);
    expect(row().getAttribute('aria-label')).toContain('Asks you to proceed');
  });

  it('shows a turn stopped on the usage limit as an hourglass, not a working spinner or "Interrupted"', () => {
    renderWith({
      status: 'working',
      interruption: { kind: 'usage_limit', line: "You've hit your 5-hour limit · resets 1:30pm (Pacific/Auckland)", detectedAt: NOW },
    });
    const ring = row().querySelector('[data-tone]');
    expect(ring?.getAttribute('data-tone')).toBe('error');
    expect(ring?.hasAttribute('data-spin')).toBe(false);
    expect(ring?.getAttribute('aria-label')).toBe('Limit reached');
    expect(row().getAttribute('aria-label')).toContain('Limit reached · resets 1:30pm');
  });

  it('shows the plain status once nobody owes a reply', () => {
    renderWith({ status: 'idle', pendingProceedAt: null });
    expect(row().querySelector('[data-proceed]')).toBeNull();
    expect(row().getAttribute('aria-label')).toContain('Idle');
  });
});

describe('SessionListRow — a task a central gave it, and an outside session (Dec 29 2026)', () => {
  const task = { taskId: 'T12', centralId: 'c1', sessionId: 's1', state: 'running', title: 'Fix it', createdAt: 1, sentAt: 1, updatedAt: 1, error: null, answerChars: null };
  afterEach(() => useMcpStore.setState({ tasks: new Map(), available: null }));

  it('shows the task’s id and says it in the row’s name; nothing once central sessions are off', () => {
    useMcpStore.setState({ tasks: new Map([['T12', task as never]]), available: true });
    renderRow();
    expect(row().textContent).toContain('T12');
    expect(row().getAttribute('aria-label')).toContain('T12');
    act(() => useMcpStore.setState({ available: false }));
    expect(row().textContent).not.toContain('T12');
  });

  it('marks a session started outside AASC', () => {
    render(<ul><SessionListRow session={{ ...session, isExternal: true } as Session} onOpen={vi.fn()} now={NOW} /></ul>);
    expect(row().textContent).toContain('⌁');
    expect(row().getAttribute('aria-label')).toContain('started outside AASC');
  });
});

describe('SessionListRow — a central session (Oct 27 2026)', () => {
  const star = () => screen.queryByTestId('session-central-s1');

  it('shows the ★ before the title and names its scope in the row’s name', () => {
    render(<ul><SessionListRow session={{ ...session, central: { centralId: 'c1', kind: 'global', scopeRef: null } }} onOpen={vi.fn()} now={NOW} /></ul>);
    expect(star()?.textContent).toBe('★');
    expect(row().getAttribute('aria-label')).toContain('Central session: global');
  });

  it('names a room central’s room', () => {
    useRoomStore.setState({ rooms: [{ id: 'r1', name: 'Backend', sessionIds: [], collapsed: false, createdAt: 0, roomIndex: 0 }] as never });
    render(<ul><SessionListRow session={{ ...session, central: { centralId: 'c1', kind: 'room', scopeRef: 'r1' } }} onOpen={vi.fn()} now={NOW} /></ul>);
    expect(row().getAttribute('aria-label')).toContain('Central session: room Backend');
  });

  it('shows nothing for a plain session', () => {
    renderRow();
    expect(star()).toBeNull();
    expect(row().getAttribute('aria-label')).not.toContain('Central');
  });

  it('shows no ★ and says nothing of it while central sessions are off', () => {
    useCentralFeatureStore.setState({ on: false });
    render(<ul><SessionListRow session={{ ...session, central: { centralId: 'c1', kind: 'global', scopeRef: null } }} onOpen={vi.fn()} now={NOW} /></ul>);
    expect(star()).toBeNull();
    expect(row().getAttribute('aria-label')).not.toContain('Central');
    __resetCentralFeatureForTest();
  });
});
