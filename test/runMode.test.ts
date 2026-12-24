// test/runMode.test.ts — switching a running Claude's run mode (Dec 24 2026), on screens recorded from Claude Code 2.1.357.
import { describe, expect, it, vi } from 'vitest';
import type { ScreenCell } from '../server/headlessScreen.js';
import { modeOnScreen, switchRunMode } from '../server/runMode.js';
import { agentScreen } from './helpers/agentScreens.js';

const CYCLE = ['claude-mode-manual', 'claude-mode-edits', 'claude-mode-plan', 'claude-mode-auto'];

const BYPASS = 'bypass';
/** The recorded screen with the words of a session started in Bypass. */
const bypassScreen = (): ScreenCell[][] => agentScreen('claude-mode-auto').map((row) => {
  const text = row.map((c) => c.ch).join('').replace(/auto mode on/u, 'bypass permissions on');
  return [...text].slice(0, row.length).map((ch) => ({ ch, dim: false }));
});

/** A terminal that moves one screen on per Shift+Tab, `lag` reads after the key. */
function terminal(screens: readonly string[], lag = 0) {
  let at = 0;
  let due = -1;
  const write = vi.fn((_id: string, _data: string) => { due = lag; return true; });
  const read = async (): Promise<ScreenCell[][]> => {
    if (due === 0) at = (at + 1) % screens.length;
    if (due >= 0) due -= 1;
    return screens[at] === BYPASS ? bypassScreen() : agentScreen(screens[at]);
  };
  return { write, read, wait: async () => {}, shown: () => screens[at] };
}

describe('modeOnScreen', () => {
  it.each([
    ['claude-mode-manual', 'default'], ['claude-mode-edits', 'acceptEdits'], ['claude-mode-plan', 'plan'], ['claude-mode-auto', 'auto'],
  ])('reads %s', (screen, mode) => {
    expect(modeOnScreen(agentScreen(screen))).toBe(mode);
  });

  it.each(['claude-permission', 'claude-write-permission', 'claude-question', 'claude-trust', 'claude-bypass-ask', 'claude-model-menu', 'claude-transcript-view'])('says nothing on %s', (screen) => {
    expect(modeOnScreen(agentScreen(screen))).toBeNull();
  });
});

describe('switchRunMode', () => {
  it('presses Shift+Tab until the line names the mode', async () => {
    const t = terminal(CYCLE, 3);
    expect(await switchRunMode('t', 'plan', t)).toMatchObject({ result: 'switched' });
    expect(t.write.mock.calls).toEqual([['t', '\x1b[Z'], ['t', '\x1b[Z']]);
    expect(t.shown()).toBe('claude-mode-plan');
  });

  it('presses nothing when it already runs that way', async () => {
    const t = terminal(CYCLE);
    expect(await switchRunMode('t', 'default', t)).toMatchObject({ result: 'switched' });
    expect(t.write).not.toHaveBeenCalled();
  });

  it('stops when the mode never comes by', async () => {
    const t = terminal(CYCLE.slice(0, 3));
    expect(await switchRunMode('t', 'auto', t)).toMatchObject({ result: 'not-offered' });
    // One full turn: it ends on the mode it started in.
    expect(t.write).toHaveBeenCalledTimes(3);
    expect(t.shown()).toBe('claude-mode-manual');
  });

  it.each([0, 1, 2])('a session started in Bypass is never left there by a mode Claude does not offer (from mode %i)', async (from) => {
    const modes = [...CYCLE.slice(0, 3), BYPASS];
    const t = terminal([...modes.slice(from), ...modes.slice(0, from)]);
    const outcome = await switchRunMode('t', 'auto', t);
    expect(outcome).toEqual({ result: 'not-offered', mode: ['default', 'acceptEdits', 'plan'][from] });
    expect(t.shown()).toBe(CYCLE[from]);
  });

  it('names the mode it was left in when a switch fails halfway', async () => {
    const t = terminal(['claude-mode-manual', 'claude-mode-edits', 'claude-write-permission']);
    expect(await switchRunMode('t', 'auto', t)).toEqual({ result: 'unreadable', mode: 'acceptEdits' });
  });

  it('presses nothing in a permission dialog, where the key would allow every edit', async () => {
    const t = terminal(['claude-write-permission']);
    expect(await switchRunMode('t', 'acceptEdits', t)).toMatchObject({ result: 'unreadable' });
    expect(t.write).not.toHaveBeenCalled();
  });

  it('stops when a dialog comes up between two keys', async () => {
    const t = terminal(['claude-mode-manual', 'claude-write-permission']);
    expect(await switchRunMode('t', 'plan', t)).toMatchObject({ result: 'unreadable' });
    expect(t.write).toHaveBeenCalledTimes(1);
  });

  it('stops when a key changes nothing, or the terminal is gone', async () => {
    const stuck = terminal(['claude-mode-manual']);
    expect(await switchRunMode('t', 'plan', stuck)).toMatchObject({ result: 'unreadable' });
    expect(stuck.write).toHaveBeenCalledTimes(1);
    expect(await switchRunMode('t', 'plan', { ...stuck, read: async () => null })).toMatchObject({ result: 'no-terminal' });
    expect(await switchRunMode('t', 'plan', { ...stuck, write: () => false })).toMatchObject({ result: 'no-terminal' });
  });
});
