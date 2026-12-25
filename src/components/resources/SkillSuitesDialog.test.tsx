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

const fetchCatalog = vi.fn();
const startScan = vi.fn();
vi.mock('@/lib/resourcesApi', () => ({
  fetchCatalog: (...a: unknown[]) => fetchCatalog(...a),
  startScan: (...a: unknown[]) => startScan(...a),
  readExtraRoots: () => ['/extra'],
}));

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
  fetchCatalog.mockReset().mockRejectedValue(new Error('offline'));
  startScan.mockReset().mockResolvedValue({ state: 'scanning' });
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

// Dec 25 2026: what the person already has.
describe('SkillSuitesDialog, installed skills', () => {
  const skill = (name: string, agent = 'claude') => ({ type: 'skill', scope: 'global', agent, name, findingCodes: [] });
  const catalog = (resources: unknown[], over = {}) => ({ state: 'ready', scannedAt: 1, resources, ...over });
  async function show(resources: unknown[], list = suites) {
    fetchCatalog.mockResolvedValue(catalog(resources));
    render(<SkillSuitesDialog suites={list} />);
    await act(async () => {});
  }
  const names = () => Array.from(document.querySelectorAll('li button')).map((b) => b.textContent);

  it('has none: numbered buttons, no installed line', async () => {
    await show([]);
    expect(screen.getByText('2 skills')).toBeInTheDocument();
    expect(names()).toEqual(['Add 2 to Claude', 'Add 2 to Codex', 'Preview']);
    expect(screen.queryByText(/ has /)).toBeNull();
  });

  it('has some: says how many; the question and the prompt cover only the missing ones', async () => {
    launchInProjectGroup.mockResolvedValue({ ok: true, terminalId: 'term-5' });
    await show([skill('humanize'), skill('humanize', 'shared')]);
    expect(screen.getByText('Claude has 1 · Codex has 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 to Claude' }));
    expect(screen.getByRole('group', { name: 'Add Writing' })).toHaveTextContent('to install 1 skill? You already have the other 1. You see each step');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start' })); });
    const prompt = (appendPromptToQueue.mock.calls[0] as unknown[])[1] as string;
    expect(prompt).toContain('- grammar: ');
    expect(prompt).not.toContain('- humanize: ');
  });

  it('one agent has them all: only the other’s button, as the main one', async () => {
    await show([skill('humanize'), skill('grammar')]);
    expect(screen.getByText('✓ Claude has all 2')).toBeInTheDocument();
    expect(names()).toEqual(['Add 2 to Codex', 'Preview']);
  });

  it('both have them all: says so, no Add; Preview ticks each skill by agent', async () => {
    await show(['claude', 'codex'].flatMap((a) => [skill('humanize', a), skill('grammar', a)]));
    expect(screen.getByText('✓ Installed for both')).toBeInTheDocument();
    expect(names()).toEqual(['Preview']);
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getAllByText('✓ Claude, Codex')).toHaveLength(2);
  });

  it('a suite for one agent keeps its name, and its button only a number', async () => {
    await show([], [many[1]]);
    expect(screen.getByText('1 skill · Claude')).toBeInTheDocument();
    expect(names()).toEqual(['Add 1', 'Preview']);
  });

  it('the check fails: the buttons it always had', async () => {
    render(<SkillSuitesDialog suites={suites} />);
    await act(async () => {});
    expect(names()).toEqual(['Add with Claude', 'Add with Codex', 'Preview']);
  });

  it('shows the last scan at once, then reads the skills again, so one just installed counts', async () => {
    vi.useFakeTimers();
    try {
      fetchCatalog
        .mockResolvedValueOnce(catalog([]))
        .mockResolvedValueOnce(catalog([], { state: 'scanning' }))
        .mockResolvedValue(catalog([skill('humanize'), skill('grammar')]));
      render(<SkillSuitesDialog suites={suites} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(startScan).toHaveBeenCalledTimes(1);
      expect(startScan.mock.calls[0][0]).toEqual(['/extra']);
      expect(names()).toContain('Add 2 to Claude');
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(screen.getByText('✓ Claude has all 2')).toBeInTheDocument();
      expect(startScan).toHaveBeenCalledTimes(1);
      const calls = fetchCatalog.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(fetchCatalog).toHaveBeenCalledTimes(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a search with no match, then cleared, does not read the skills again', async () => {
    await show([skill('humanize')]);
    const search = screen.getByRole('textbox', { name: 'Search suites' });
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.getByText('No suite matches.')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: '' } });
    await act(async () => {});
    expect(screen.getByText('Claude has 1')).toBeInTheDocument();
    expect(startScan).toHaveBeenCalledTimes(1);
  });

  it('a scan that failed, is not an answer', async () => {
    fetchCatalog.mockResolvedValue(catalog([], { state: 'error' }));
    render(<SkillSuitesDialog suites={suites} />);
    await act(async () => {});
    expect(names()).toContain('Add with Claude');
  });
});
