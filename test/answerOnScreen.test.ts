// test/answerOnScreen.test.ts — pressing the right row of a question in an agent's terminal (Dec 24 2026).
import { describe, it, expect } from 'vitest';
import { answerOnScreen, type AnswerOnScreenDeps } from '../server/answerOnScreen.js';
import { questionOnScreen } from '../server/screenQuestion.js';
import { plainScreen } from './helpers/agentScreens.js';

const EDGE = '─'.repeat(50);
const BOX = [EDGE, '❯ ', EDGE, '  ⏸ manual mode on'];

/** A terminal that shows a menu and answers keys as Claude Code does. */
function terminal({ options = ['Current account', 'Original account', 'Exit'], at = 0, title = 'Which account?', skip = -1, frozen = false, drop = 0 } = {}) {
  const pressed: string[] = [];
  const state = { at, open: true, chosen: null as string | null, dropped: 0, title, gone: false };
  const rows = (): string[] => (state.open
    ? [EDGE, ` ${state.title}`, '', ...options.map((o, i) => ` ${i === state.at ? '❯' : ' '} ${i + 1}. ${o}`), '', ' enter to confirm · esc to cancel']
    : BOX);
  const deps: AnswerOnScreenDeps = {
    read: async () => (state.gone ? null : plainScreen(...rows())),
    write: (_id, key) => {
      if (state.gone) return false;
      pressed.push(key);
      if (frozen) return true;
      if (state.dropped < drop) { state.dropped += 1; return true; }
      const step = (by: number): void => {
        do state.at = (state.at + by + options.length) % options.length; while (state.at === skip);
      };
      if (key === '\x1b[B') step(1);
      if (key === '\x1b[A') step(-1);
      if (key === '\r') { state.chosen = options[state.at]; state.open = false; }
      if (key === '\x1b') state.open = false;
      return true;
    },
    wait: async () => {},
  };
  return { deps, pressed, state, id: questionOnScreen(plainScreen(...rows()))!.id };
}

describe('answerOnScreen', () => {
  it('moves to the row and presses Enter once', async () => {
    const t = terminal();
    expect(await answerOnScreen('t1', t.id, 2, t.deps)).toBe('answered');
    expect(t.pressed).toEqual(['\x1b[B', '\x1b[B', '\r']);
    expect(t.state.chosen).toBe('Exit');
  });

  it('goes up as well, and presses only Enter when the row is already picked', async () => {
    const up = terminal({ at: 2 });
    expect(await answerOnScreen('t1', up.id, 0, up.deps)).toBe('answered');
    expect(up.state.chosen).toBe('Current account');
    const there = terminal({ at: 1 });
    await answerOnScreen('t1', there.id, 1, there.deps);
    expect(there.pressed).toEqual(['\r']);
  });

  it('follows the pointer over a row the menu skips', async () => {
    const t = terminal({ options: ['One', 'Two', 'Three', 'Four'], skip: 1 });
    expect(await answerOnScreen('t1', t.id, 3, t.deps)).toBe('answered');
    expect(t.state.chosen).toBe('Four');
  });

  it('never presses Enter on another row: a pointer that does not move ends it', async () => {
    const t = terminal({ frozen: true });
    expect(await answerOnScreen('t1', t.id, 1, t.deps)).toBe('stuck');
    expect(t.pressed).toEqual(['\x1b[B']);
    // A row that can't be reached at all: the pointer goes round, and nothing is chosen.
    const round = terminal({ skip: 1 });
    expect(await answerOnScreen('t1', round.id, 1, round.deps)).toBe('stuck');
    expect(round.state.chosen).toBeNull();
    expect(round.pressed).not.toContain('\r');
  });

  it('presses nothing for a question that is no longer there, or has changed', async () => {
    const t = terminal();
    t.state.title = 'Another question?';
    expect(await answerOnScreen('t1', t.id, 0, t.deps)).toBe('changed');
    const closed = terminal();
    closed.state.open = false;
    expect(await answerOnScreen('t1', closed.id, 0, closed.deps)).toBe('changed');
    const outside = terminal();
    expect(await answerOnScreen('t1', outside.id, 7, outside.deps)).toBe('changed');
    expect([...t.pressed, ...closed.pressed, ...outside.pressed]).toEqual([]);
  });

  it('stops when another question takes its place while the pointer moves', async () => {
    const t = terminal();
    const write = t.deps.write;
    t.deps.write = (id, key) => { const ok = write(id, key); t.state.title = 'Trust this folder?'; return ok; };
    expect(await answerOnScreen('t1', t.id, 2, t.deps)).toBe('changed');
    expect(t.pressed).toEqual(['\x1b[B']);
  });

  it('closes with Esc, and only what says Esc closes it', async () => {
    const t = terminal();
    expect(await answerOnScreen('t1', t.id, 'close', t.deps)).toBe('answered');
    expect(t.pressed).toEqual(['\x1b']);
    const stay = plainScreen(EDGE, ' Pick one', '', ' ❯ A', '   B', '', ' enter to confirm');
    const id = questionOnScreen(stay)!.id;
    const keys: string[] = [];
    expect(await answerOnScreen('t1', id, 'close', { read: async () => stay, write: (_t, k) => { keys.push(k); return true; }, wait: async () => {} })).toBe('stuck');
    expect(keys).toEqual([]);
  });

  it('says so when the question stays, or the terminal goes', async () => {
    const t = terminal({ at: 1, drop: 99 });
    expect(await answerOnScreen('t1', t.id, 1, t.deps)).toBe('stuck');
    const gone = terminal();
    gone.deps.write = () => false;
    expect(await answerOnScreen('t1', gone.id, 1, gone.deps)).toBe('no-terminal');
  });
});
