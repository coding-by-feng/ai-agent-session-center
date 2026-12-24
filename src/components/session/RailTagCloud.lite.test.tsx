// RailTagCloud in the Lite build (Dec 24 2026): new rail UI is Full-only (src/lib/edition.ts), so it draws nothing.
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('@/lib/edition', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/edition')>()),
  IS_LITE: true,
}));

import RailTagCloud from './RailTagCloud';
import { useRoomStore } from '@/stores/roomStore';
import type { Session } from '@/types';

describe('RailTagCloud in Lite', () => {
  it('renders nothing, even with rooms and projects to show', () => {
    useRoomStore.setState({
      rooms: [{ id: 'r1', name: 'XCLAUDE', sessionIds: ['a'], collapsed: false, createdAt: 0, roomIndex: 0 }],
    });
    const sessions = [
      { sessionId: 'a', projectPath: '/w/a', status: 'idle' },
      { sessionId: 'b', projectPath: '/w/b', status: 'idle' },
    ] as Session[];
    const { container } = render(<RailTagCloud sessions={sessions} />);
    expect(container).toBeEmptyDOMElement();
  });
});
