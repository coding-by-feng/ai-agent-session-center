// The Skill suites dialog (Dec 8 2026): cards, Preview, and Add, which asks, starts an agent session in the home
// folder and queues the install prompt there. Nothing is launched or installed for real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { SkillSuite } from '@/lib/skillSuites';

const launchInProjectGroup = vi.fn();
vi.mock('@/lib/projectLaunch', () => ({ launchInProjectGroup: (...a: unknown[]) => launchInProjectGroup(...a) }));
const appendPromptToQueue = vi.fn(() => 1);
vi.mock('@/lib/queueAppend', () => ({ appendPromptToQueue: (...a: unknown[]) => appendPromptToQueue(...(a as [])) }));
const openSessionPanel = vi.fn();
vi.mock('@/lib/liveSession', () => ({ openSessionPanel: (id: string) => openSessionPanel(id) }));

import SkillSuitesDialog, { SKILL_SUITES_MODAL, SkillSuitesList } from './SkillSuitesDialog';
import { useUiStore } from '@/stores/uiStore';
import { useFirstRunGuideStore } from '@/stores/firstRunGuideStore';

const suites: SkillSuite[] = [
  {
    id: 'writing', title: 'Writing', blurb: 'Edit and rewrite.', agents: ['claude', 'codex'],
    skills: [
      { name: 'humanize', what: 'Rewrites stiff text.', source: 'https://github.com/example/skills/humanize' },
      { name: 'grammar', what: 'Fixes grammar.', source: 'https://github.com/example/skills/grammar' },
    ],
  },
];

beforeEach(() => {
  launchInProjectGroup.mockReset();
  appendPromptToQueue.mockClear();
  openSessionPanel.mockClear();
  useUiStore.setState({ activeModal: SKILL_SUITES_MODAL });
});
afterEach(() => useUiStore.setState({ activeModal: null }));

describe('SkillSuitesDialog', () => {
  it('says so when there is no suite yet', () => {
    render(<SkillSuitesList suites={[]} />);
    expect(screen.getByText('No suites yet.')).toBeInTheDocument();
  });

  it('a card per suite: its count and agents; Preview lists each skill with its source', () => {
    render(<SkillSuitesDialog suites={suites} />);
    expect(screen.getByRole('heading', { name: 'Writing' })).toBeInTheDocument();
    expect(screen.getByText('2 skills · Claude, Codex')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Writing skills' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const link = screen.getByRole('link', { name: 'https://github.com/example/skills/humanize' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('Add asks first; Cancel starts nothing', () => {
    render(<SkillSuitesDialog suites={suites} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add with Codex' }));
    expect(screen.getByRole('group', { name: 'Add Writing' })).toHaveTextContent('Start a Codex session in your home folder to install 2 skills?');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(launchInProjectGroup).not.toHaveBeenCalled();
  });

  it('Start launches the agent in the home folder, queues the install prompt, ticks the guide and opens the session', async () => {
    launchInProjectGroup.mockResolvedValue({ ok: true, terminalId: 'term-5', deduplicated: false });
    const markDone = vi.spyOn(useFirstRunGuideStore.getState(), 'markDone');
    render(<SkillSuitesDialog suites={suites} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add with Claude' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start' })); });
    expect(launchInProjectGroup).toHaveBeenCalledWith({ launchPath: '~', sessions: [] }, 'claude');
    expect(appendPromptToQueue).toHaveBeenCalledWith('term-5', expect.stringContaining('- humanize: https://github.com/example/skills/humanize'));
    expect(markDone).toHaveBeenCalledWith('skills');
    expect(openSessionPanel).toHaveBeenCalledWith('term-5');
    expect(useUiStore.getState().activeModal).toBeNull();
  });

  it('a launch that fails says why and queues nothing', async () => {
    launchInProjectGroup.mockResolvedValue({ ok: false, error: 'Too many sessions' });
    render(<SkillSuitesDialog suites={suites} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add with Claude' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Too many sessions');
    expect(appendPromptToQueue).not.toHaveBeenCalled();
  });
});
