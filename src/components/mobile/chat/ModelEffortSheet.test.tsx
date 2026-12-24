// ModelEffortSheet — pick a model (with its version) and an effort in one visit, then Apply once
// (Oct 2026, by request). Taps select; Apply sends only what changed, model first.
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { Session } from '@/types';
import ModelEffortSheet from './ModelEffortSheet';
import { resetClaudeModelsForTests } from '@/lib/claudeModels';
import { useFullControlStore } from '@/stores/fullControlStore';

function session(over: Partial<Session> = {}): Session {
  return {
    sessionId: 's1', status: 'waiting', projectName: 'p', projectPath: '/p', title: 't',
    model: 'opus', effortLevel: 'medium', startedAt: 1, lastActivityAt: 1,
    sshCommand: 'claude', startupCommand: 'claude',
    ...over,
  } as unknown as Session;
}

function renderSheet(onApply = vi.fn(), s = session()) {
  render(<ModelEffortSheet open onClose={() => {}} session={s} onApply={onApply} />);
  return onApply;
}

const sheet = () => screen.getByTestId('model-sheet');
const row = (name: RegExp) => within(sheet()).getAllByRole('button', { name })[0];
const apply = () => within(sheet()).getByRole('button', { name: /^Apply/ });

describe('ModelEffortSheet', () => {
  it('names the version each "newest" model is today', () => {
    renderSheet();
    expect(row(/^Opus/)).toHaveTextContent('Newest · Opus 5.5');
    expect(row(/^Sonnet/)).toHaveTextContent('Newest · Sonnet 5.5');
    expect(row(/^Fable/)).toHaveTextContent('Newest · Fable 5.2');
  });

  describe('with the Mac\'s CLI list', () => {
    afterEach(() => { resetClaudeModelsForTests(); vi.unstubAllGlobals(); });

    it('names a model shipped after this build, and lets it be pinned', async () => {
      const models = [
        { id: 'fable', resolvedModel: 'claude-fable-5-3', displayName: 'Fable 5.3', description: '' },
        { id: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: '' },
      ];
      const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ models }) }));
      vi.stubGlobal('fetch', fetchMock);
      renderSheet();
      expect(await within(sheet()).findByText('Newest · Fable 5.3')).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledWith('/api/claude/models', { cache: 'no-store' });
      fireEvent.click(within(sheet()).getByRole('button', { name: /Fixed versions/ }));
      const pinned = within(sheet()).getByRole('region', { name: 'Fixed versions' });
      expect(within(pinned).getAllByRole('button')[0]).toHaveTextContent('Fable 5.3');
    });
  });

  it('lists the fixed versions right under the models, today\'s first', () => {
    renderSheet();
    fireEvent.click(within(sheet()).getByRole('button', { name: /Fixed versions/ }));
    const pinned = within(sheet()).getByRole('region', { name: 'Fixed versions' });
    const names = within(pinned).getAllByRole('button').map((b) => b.textContent);
    expect(names.slice(0, 4)).toEqual(['Fable 5.2', 'Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5']);
    expect(names).toContain('Opus 4.8');
  });

  it('selects without sending, and Apply is off until something changes', () => {
    const onApply = renderSheet();
    expect(apply()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(row(/^Sonnet/));
    expect(onApply).not.toHaveBeenCalled();
    expect(apply()).not.toHaveAttribute('aria-disabled');
  });

  it('applies the model, then the effort, in one go', () => {
    const onApply = renderSheet();
    fireEvent.click(row(/^Sonnet/));
    fireEvent.click(row(/^High/));
    expect(apply()).toHaveTextContent('Apply · Sonnet 5.5 · High');
    fireEvent.click(apply());
    expect(onApply).toHaveBeenCalledWith(['/model sonnet', '/effort high']);
  });

  it('sends only what changed', () => {
    const onApply = renderSheet();
    fireEvent.click(row(/^High/));
    fireEvent.click(apply());
    expect(onApply).toHaveBeenCalledWith(['/effort high']);
  });

  it('opens the fixed versions by itself when the session runs one, ticking it', () => {
    renderSheet(vi.fn(), session({ model: 'claude-opus-5-5' }));
    const pinned = within(sheet()).getByRole('region', { name: 'Fixed versions' });
    expect(within(pinned).getByRole('button', { name: /Opus 5\.5/ })).toContainElement(within(pinned).getByLabelText('Current'));
  });

  it('pins a fixed version', () => {
    const onApply = renderSheet();
    fireEvent.click(within(sheet()).getByRole('button', { name: /Fixed versions/ }));
    fireEvent.click(within(within(sheet()).getByRole('region', { name: 'Fixed versions' })).getByRole('button', { name: 'Opus 4.8' }));
    fireEvent.click(apply());
    expect(onApply).toHaveBeenCalledWith(['/model claude-opus-4-8']);
  });
});

// Codex (Dec 10 2026): each model's own effort levels come from Codex's model/list; taps select,
// Apply sends one `/model <id> --reasoning=<level>` (probed on Codex 0.174: "for this session only").
describe('ModelEffortSheet — Codex effort', () => {
  const lv = (id: string, description = '') => ({ id, description });
  const codexModels = [
    { id: 'gpt-new', displayName: 'GPT New', description: 'Newest', isDefault: true,
      efforts: [lv('low', 'Fast responses'), lv('high'), lv('ultra', 'With delegation')], defaultEffort: 'low' },
    { id: 'gpt-cur', displayName: 'GPT Cur', description: '', isDefault: false,
      efforts: [lv('low'), lv('medium'), lv('high')], defaultEffort: 'medium' },
    { id: 'gpt-old', displayName: 'GPT Old', description: '', isDefault: false },
  ];
  const codexSession = (over: Partial<Session> = {}) => session({
    sshCommand: 'codex', startupCommand: 'codex', model: 'gpt-cur', effortLevel: undefined,
    runtime: { model: 'gpt-cur', effort: 'high', effortAt: 1 },
    ...over,
  } as Partial<Session>);
  const stubModels = (models: unknown[] = codexModels) =>
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ models }) })));
  afterEach(() => { vi.unstubAllGlobals(); });
  const effortRegion = () => within(sheet()).getByRole('region', { name: 'Effort' });

  it('shows the running model’s own levels with the current one ticked, and sends nothing on a tap', async () => {
    stubModels();
    const onApply = renderSheet(vi.fn(), codexSession());
    await within(sheet()).findByText('GPT Cur');
    expect(within(effortRegion()).getAllByRole('button')).toHaveLength(3);
    expect(within(effortRegion()).getByRole('button', { name: /^High/ })).toContainElement(within(effortRegion()).getByLabelText('Current'));
    fireEvent.click(row(/^GPT New/));
    expect(onApply).not.toHaveBeenCalled();
  });

  it('switching model shows that model’s levels (Codex’s descriptions) and Apply sends model and level in one line', async () => {
    stubModels();
    const onApply = renderSheet(vi.fn(), codexSession());
    fireEvent.click(await within(sheet()).findByRole('button', { name: /^GPT New/ }));
    expect(within(effortRegion()).getByRole('button', { name: /^Ultra/ })).toHaveTextContent('With delegation');
    expect(within(effortRegion()).queryByRole('button', { name: /^Medium/ })).toBeNull();
    fireEvent.click(within(effortRegion()).getByRole('button', { name: /^Ultra/ }));
    fireEvent.click(apply());
    expect(onApply).toHaveBeenCalledWith(['/model gpt-new --reasoning=ultra']);
  });

  it('keeps the current level on a model switch when the new model has it', async () => {
    stubModels();
    const onApply = renderSheet(vi.fn(), codexSession());
    fireEvent.click(await within(sheet()).findByRole('button', { name: /^GPT New/ }));
    fireEvent.click(apply());
    expect(onApply).toHaveBeenCalledWith(['/model gpt-new --reasoning=high']);
  });

  it('falls back to the new model’s default when it lacks the picked level', async () => {
    stubModels();
    const onApply = renderSheet(vi.fn(), codexSession({ runtime: { model: 'gpt-cur', effort: 'medium', effortAt: 1 } } as Partial<Session>));
    fireEvent.click(await within(sheet()).findByRole('button', { name: /^GPT New/ }));
    expect(within(effortRegion()).getByRole('button', { name: /^Low/ })).toContainElement(within(effortRegion()).getByLabelText('Current'));
    fireEvent.click(apply());
    expect(onApply).toHaveBeenCalledWith(['/model gpt-new --reasoning=low']);
  });

  it('an effort-only change keeps the model', async () => {
    stubModels();
    const onApply = renderSheet(vi.fn(), codexSession());
    await within(sheet()).findByText('GPT Cur');
    fireEvent.click(within(effortRegion()).getByRole('button', { name: /^Low/ }));
    fireEvent.click(apply());
    expect(onApply).toHaveBeenCalledWith(['/model --reasoning=low']);
  });

  it('a model Codex lists no levels for gets no Effort section, and Apply sends the model alone', async () => {
    stubModels();
    const onApply = renderSheet(vi.fn(), codexSession());
    fireEvent.click(await within(sheet()).findByRole('button', { name: /^GPT Old/ }));
    expect(within(sheet()).queryByRole('region', { name: 'Effort' })).toBeNull();
    fireEvent.click(apply());
    expect(onApply).toHaveBeenCalledWith(['/model gpt-old']);
  });
});

describe('run modes (Dec 24 2026)', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  function stub(reply: { ok: boolean; body?: unknown } = { ok: true }) {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') { calls.push({ url, body: JSON.parse(String(init.body)) }); return { ok: reply.ok, status: reply.ok ? 200 : 422, json: async () => reply.body ?? {} }; }
      return { ok: false, status: 500, json: async () => ({}) };
    }));
    return calls;
  }

  it('shows the running mode first, with a check', () => {
    renderSheet(vi.fn(), session({ permissionMode: 'acceptEdits' }));
    expect(sheet()).toHaveTextContent(/Now Accept edits · /);
    expect(within(row(/^Accept edits/)).getByLabelText('Current')).toBeInTheDocument();
  });

  it('switches the mode before it sends the model', async () => {
    const calls = stub();
    const onApply = renderSheet(vi.fn(), session({ permissionMode: 'default' }));
    fireEvent.click(row(/^Plan/));
    fireEvent.click(row(/^Sonnet/));
    expect(apply()).toHaveTextContent('Apply · Plan · Sonnet 5.5');
    fireEvent.click(apply());
    expect(onApply).not.toHaveBeenCalled();
    await waitFor(() => expect(onApply).toHaveBeenCalledWith(['/model sonnet']));
    expect(calls).toEqual([{ url: '/api/sessions/s1/run-mode', body: { mode: 'plan' } }]);
  });

  it('stays open and sends nothing else when the mode did not change', async () => {
    const calls = stub({ ok: false, body: { error: 'Claude doesn’t offer that run mode in this session' } });
    const onClose = vi.fn();
    const onApply = vi.fn();
    render(<ModelEffortSheet open onClose={onClose} session={session({ permissionMode: 'default' })} onApply={onApply} />);
    fireEvent.click(row(/^Auto/));
    fireEvent.click(row(/^Sonnet/));
    fireEvent.click(apply());
    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(apply()).not.toHaveAttribute('aria-busy', 'true'));
    expect(onClose).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('asks before it restarts in Bypass', async () => {
    const needs = vi.spyOn(useFullControlStore.getState(), 'ask').mockResolvedValue(true);
    const calls = stub();
    renderSheet(vi.fn(), session({ permissionMode: 'default' }));
    fireEvent.click(row(/^Bypass permissions/));
    expect(calls).toEqual([]);
    fireEvent.click(await screen.findByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(calls).toEqual([{ url: '/api/sessions/s1/restart-terminal', body: { confirm: true, permissionMode: 'bypassPermissions' } }]));
    expect(needs).toHaveBeenCalledWith('Bypass permissions');
    needs.mockRestore();
  });

  it('offers no restart in Bypass while Full control stays closed', async () => {
    const needs = vi.spyOn(useFullControlStore.getState(), 'ask').mockResolvedValue(false);
    renderSheet(vi.fn(), session({ permissionMode: 'default' }));
    fireEvent.click(row(/^Bypass permissions/));
    await waitFor(() => expect(needs).toHaveBeenCalled());
    await act(async () => {});
    needs.mockRestore();
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull();
  });

  it('has none for another agent', () => {
    renderSheet(vi.fn(), session({ sshCommand: 'opencode', startupCommand: 'opencode', cliSource: 'opencode' }));
    expect(within(sheet()).queryByRole('button', { name: /^Bypass/ })).toBeNull();
  });
});
