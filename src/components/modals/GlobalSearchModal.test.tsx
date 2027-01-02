import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import GlobalSearchModal from './GlobalSearchModal';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import type { Session } from '@/types';

afterEach(cleanup);

describe('the search across all sessions', () => {
  // Jan 2 2027: two hook events in one millisecond shared a row key, so a row that no longer matched stayed on screen.
  it('shows exactly the rows it counts while the person types', () => {
    const at = 1_798_849_000_000;
    const session = {
      sessionId: 's1', title: 'Mcp A', status: 'idle', toolLog: [],
      promptHistory: [{ text: 'look around', timestamp: at }], responseLog: [{ text: 'Answer to: look around', timestamp: at + 500 }],
      events: [
        { type: 'UserPromptSubmit', detail: 'look around', timestamp: at },
        { type: 'PreToolUse', detail: 'Agent', timestamp: at + 90 }, { type: 'PreToolUse', detail: 'Read', timestamp: at + 90 }, { type: 'PostToolUse', detail: 'Read', timestamp: at + 90 },
      ],
    } as unknown as Session;
    useSessionStore.setState({ sessions: new Map([['s1', session]]) });
    useUiStore.setState({ activeModal: 'global-search' });
    render(<GlobalSearchModal />);
    const box = screen.getByRole('textbox');
    for (const typed of ['l', 'lo', 'loo', 'look', 'look around']) fireEvent.change(box, { target: { value: typed } });
    expect(screen.getByText('3 hits')).toBeTruthy();
    expect(screen.getAllByText(/^event$/i)).toHaveLength(1);
  });

  it('marks the match without breaking characters like & and <', () => {
    const session = { sessionId: 's1', title: 'A', status: 'idle', toolLog: [], events: [], responseLog: [], promptHistory: [{ text: 'salt & pepper <b>', timestamp: 1 }] } as unknown as Session;
    useSessionStore.setState({ sessions: new Map([['s1', session]]) });
    useUiStore.setState({ activeModal: 'global-search' });
    const { baseElement } = render(<GlobalSearchModal />);
    for (const [typed, marks] of [['a', ['a']], ['<b', ['<b']], ['&', ['&']]] as const) {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: typed } });
      expect([...baseElement.querySelectorAll('mark')].map((m) => m.textContent), typed).toEqual(marks);
      expect(baseElement.querySelector('mark')?.parentElement?.textContent).toBe('salt & pepper <b>');
    }
  });
});
