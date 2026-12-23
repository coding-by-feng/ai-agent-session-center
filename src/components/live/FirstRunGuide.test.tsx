// @vitest-environment jsdom
// FirstRunGuide.test.tsx — the "Getting started" card on the LIVE board: what
// it says, its chips, Show me, and ✕.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const highlight = vi.fn();
vi.mock('@/lib/guideHighlight', () => ({ highlightGuideTarget: (...a: unknown[]) => highlight(...a) }));
const openPanel = vi.fn();
vi.mock('@/lib/liveSession', () => ({ openSessionPanel: (id: string) => openPanel(id) }));

import FirstRunGuide from './FirstRunGuide';
import { useFirstRunGuideStore } from '@/stores/firstRunGuideStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { SKILL_SUITES_MODAL } from '@/lib/skillSuites';
import type { GuideStepId } from '@/lib/firstRunGuide';

function setDone(...ids: GuideStepId[]) {
  act(() => useFirstRunGuideStore.setState({ closed: false, done: new Set(ids) }));
}

beforeEach(() => {
  highlight.mockClear();
  openPanel.mockClear();
  localStorage.clear();
  useSessionStore.setState({ selectedSessionId: null });
  useUiStore.setState({ activeModal: null });
  // Skills (first since Dec 23 2026) and Start done: the steps below are about the rest.
  setDone('skills', 'start');
});

const card = () => screen.getByRole('region', { name: /getting started/i });

describe('FirstRunGuide', () => {
  it('names itself with its progress and shows the next step in one line', () => {
    render(<FirstRunGuide firstSessionId="s1" />);
    expect(card()).toHaveTextContent(/2 of 6/);
    expect(screen.getByText(/click its card/i)).toBeInTheDocument();
  });

  it('shows one chip per step, ticked ones marked done for a screen reader too', () => {
    render(<FirstRunGuide firstSessionId="s1" />);
    const chips = screen.getAllByRole('button', { name: /^(Start|Open|Queue|Room|Tabs)/ });
    expect(chips.map((c) => c.textContent?.replace(/^\d|✓/, '').replace(', done', ''))).toEqual(['Start', 'Open', 'Queue', 'Room', 'Tabs']);
    expect(chips[0]).toHaveAccessibleName(/Start, done/);
    expect(chips[1]).toHaveAttribute('aria-pressed', 'true');
    expect(chips[2]).toHaveAttribute('aria-pressed', 'false');
  });

  it('moves on by itself when a step is done', () => {
    render(<FirstRunGuide firstSessionId="s1" />);
    setDone('skills', 'start', 'open');
    expect(card()).toHaveTextContent(/3 of 6/);
    expect(screen.getByRole('button', { name: /^Queue/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/line up/i)).toBeInTheDocument();
  });

  it('a chip shows that step instead, done or not', () => {
    render(<FirstRunGuide firstSessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: /^Room/ }));
    expect(screen.getByRole('button', { name: /^Room/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/group/i)).toBeInTheDocument();
  });

  it('Show me rings the control the shown step is about', () => {
    render(<FirstRunGuide firstSessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(highlight).toHaveBeenCalledWith('card');
    fireEvent.click(screen.getByRole('button', { name: /^Tabs/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(highlight).toHaveBeenLastCalledWith('tab');
    expect(openPanel).not.toHaveBeenCalled();
  });

  it('Show me on Queue opens a session first: the queue lives in its panel', () => {
    render(<FirstRunGuide firstSessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: /^Queue/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(openPanel).toHaveBeenCalledWith('s1');
    expect(highlight).toHaveBeenCalledWith('queue');
  });

  it('Show me on Queue reopens the session already chosen (a minimized panel)', () => {
    useSessionStore.setState({ selectedSessionId: 's9' });
    render(<FirstRunGuide firstSessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: /^Queue/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(openPanel).toHaveBeenCalledWith('s9');
  });

  it('✕ closes it for good', () => {
    render(<FirstRunGuide firstSessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: /close the getting-started guide/i }));
    expect(useFirstRunGuideStore.getState().closed).toBe(true);
  });

  // Dec 23 2026: Skills comes first on a new install, and its button opens the suites.
  it('a new install starts on Skills, whose button opens the suites', async () => {
    setDone();
    render(<FirstRunGuide firstSessionId="s1" />);
    const chips = screen.getAllByRole('listitem').map((li) => li.textContent?.replace(/^\d/, ''));
    expect(chips[0]).toBe('Skills');
    expect(screen.getByText(/skills for your work/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show me' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Choose skills…' }));
    expect(useUiStore.getState().activeModal).toBe(SKILL_SUITES_MODAL);
    expect(highlight).not.toHaveBeenCalled();
    expect(await screen.findByRole('dialog', { name: 'Skill suites' })).toBeInTheDocument();
  });
});
