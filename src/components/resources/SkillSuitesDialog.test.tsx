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

import SkillSuitesDialog, { SkillSuitesList } from './SkillSuitesDialog';
import { SKILL_SUITES_MODAL } from '@/lib/skillSuites';
import { useUiStore } from '@/stores/uiStore';
import { useFirstRunGuideStore } from '@/stores/firstRunGuideStore';

const suites: SkillSuite[] = [
  {
    id: 'writing', industry: 'media', title: 'Writing', blurb: 'Edit and rewrite.', agents: ['claude', 'codex'],
    skills: [
      { name: 'humanize', what: 'Rewrites stiff text.', source: 'https://github.com/example/skills/humanize' },
      { name: 'grammar', what: 'Fixes grammar.', source: 'https://github.com/example/skills/grammar' },
    ],
  },
];

const many: SkillSuite[] = [
  ...suites,
  {
    id: 'code', industry: 'software', title: 'Code', blurb: 'Tests and reviews.', agents: ['claude'],
    skills: [{ name: 'tdd', what: 'Test first.', source: 'https://github.com/example/skills/tdd' }],
  },
  {
    id: 'law', industry: 'legal', title: 'Law', blurb: 'Contracts.', agents: ['claude'],
    skills: [{ name: 'draft-nda', what: 'Drafts an NDA.', source: 'https://github.com/example/skills/draft-nda' }],
  },
];

/** The suite cards' titles, in order (the modal's own title is a heading too, outside the cards). */
const cardTitles = () => Array.from(document.querySelectorAll('li h3')).map((h) => h.textContent);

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
    expect(launchInProjectGroup).toHaveBeenCalledWith({ launchPath: '~', sessions: [] }, 'claude --permission-mode default');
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

  // Dec 23 2026: suites by industry.
  it('a chip per industry that has a suite, in INDUSTRIES order, after All; a chip shows only that industry', () => {
    render(<SkillSuitesDialog suites={many} />);
    const chips = screen.getByRole('group', { name: 'Industry' });
    const names = Array.from(chips.querySelectorAll('button')).map((b) => b.textContent);
    expect(names).toEqual(['All', 'Software', 'Legal', 'Media']);
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(cardTitles()).toEqual(['Writing', 'Code', 'Law']);
    fireEvent.click(screen.getByRole('button', { name: 'Legal' }));
    expect(screen.getByRole('button', { name: 'Legal' })).toHaveAttribute('aria-pressed', 'true');
    expect(cardTitles()).toEqual(['Law']);
  });

  it('search narrows the cards by suite or skill words, and says so when nothing matches', () => {
    render(<SkillSuitesDialog suites={many} />);
    const search = screen.getByRole('textbox', { name: 'Search suites' });
    fireEvent.change(search, { target: { value: 'nda' } });
    expect(cardTitles()).toEqual(['Law']);
    fireEvent.click(screen.getByRole('button', { name: 'Software' }));
    expect(cardTitles()).toEqual([]);
    expect(screen.getByText('No suite matches.')).toBeInTheDocument();
  });

  it('one industry only: no chips', () => {
    render(<SkillSuitesDialog suites={suites} />);
    expect(screen.queryByRole('group', { name: 'Industry' })).toBeNull();
  });
});
