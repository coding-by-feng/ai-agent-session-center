// test/answerNote.test.ts — pressing the digit that answers a note above the input box (Jan 2 2027).
import { describe, it, expect } from 'vitest';
import { answerNote, type AnswerNoteDeps } from '../server/answerNote.js';
import { noteOnScreen } from '../server/screenNote.js';
import { plainScreen } from './helpers/agentScreens.js';

const EDGE = '─'.repeat(50);
const NOTE = ['  Heads up · The price is a day old.', '  1: Learn more   2: Knew this already   0: Dismiss', ''];
const LEARNED = ['  Heads up · The price is a day old.', '', '  It is cached.', '', '  1: Understood   0: Dismiss', ''];
const DIALOG = [EDGE, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' enter to confirm · esc to cancel'];

/** Claude's screen: a note over the box. `does` is what a digit does to it. */
function terminal({ box = '', does = 'closes', open = true }: { box?: string; does?: 'closes' | 'learns' | 'nothing' | 'types'; open?: boolean } = {}) {
  const pressed: string[] = [];
  const state = { note: NOTE as string[], box, dialog: false, mayPress: open, gone: false };
  const rows = () => (state.dialog ? [...state.note, ...DIALOG] : [...state.note, EDGE, `❯ ${state.box}`, EDGE, '  ⏵⏵ auto mode on']);
  const deps: AnswerNoteDeps = {
    read: async () => (state.gone ? null : plainScreen(...rows())),
    mayPress: () => state.mayPress,
    write: (_id, data) => {
      if (state.gone) return false;
      pressed.push(data);
      if (data === '\x7f') state.box = state.box.slice(0, -1);
      else if (does === 'closes') state.note = [];
      else if (does === 'learns') state.note = LEARNED;
      else if (does === 'types') { state.note = []; state.box += data; }
      return true;
    },
    wait: async () => {},
  };
  return { deps, pressed, state, id: noteOnScreen(plainScreen(...NOTE, EDGE, '❯ ', EDGE, '  ⏵⏵ auto mode on'))!.id };
}

describe('answerNote', () => {
  it('presses the one digit, without Enter, and is done when the note is gone', async () => {
    const t = terminal();
    expect(await answerNote('t1', t.id, '2', t.deps)).toBe('answered');
    expect(t.pressed).toEqual(['2']);
  });

  it('is done as well when the note shows its next part', async () => {
    const t = terminal({ does: 'learns' });
    expect(await answerNote('t1', t.id, '1', t.deps)).toBe('answered');
    expect(t.pressed).toEqual(['1']);
  });

  it('presses nothing in a dialog, where the same digit says yes', async () => {
    const t = terminal();
    t.state.dialog = true;
    expect(await answerNote('t1', t.id, '1', t.deps)).toBe('changed');
    expect(t.pressed).toEqual([]);
  });

  it('presses nothing while the session waits for an answer, whatever the screen shows', async () => {
    const t = terminal({ open: false });
    expect(await answerNote('t1', t.id, '1', t.deps)).toBe('changed');
    expect(t.pressed).toEqual([]);
  });

  it('presses nothing beside text in the box', async () => {
    const t = terminal({ box: 'half a prompt' });
    expect(await answerNote('t1', t.id, '1', t.deps)).toBe('box-in-use');
    expect(t.pressed).toEqual([]);
  });

  it('takes a digit out again that was typed beside what it took for a dialog’s leftover', async () => {
    const t = terminal({ does: 'types', box: 'ab to amend · esc to cancel' });
    expect(await answerNote('t1', t.id, '1', t.deps)).toBe('stuck');
    expect(t.pressed).toEqual(['1', '\x7f']);
    expect(t.state.box).toBe('ab to amend · esc to cancel');
  });

  it('presses nothing for another note, or an answer it does not offer', async () => {
    const t = terminal();
    expect(await answerNote('t1', 'another', '1', t.deps)).toBe('changed');
    expect(await answerNote('t1', t.id, '5', t.deps)).toBe('changed');
    expect(t.pressed).toEqual([]);
  });

  it('takes a digit out again that was typed into the box after all', async () => {
    const t = terminal({ does: 'types' });
    expect(await answerNote('t1', t.id, '1', t.deps)).toBe('stuck');
    expect(t.pressed).toEqual(['1', '\x7f']);
    expect(t.state.box).toBe('');
  });

  it('says so when the note stays, and presses once only', async () => {
    const t = terminal({ does: 'nothing' });
    expect(await answerNote('t1', t.id, '1', t.deps)).toBe('stuck');
    expect(t.pressed).toEqual(['1']);
  });

  it('knows a terminal that is gone', async () => {
    const t = terminal();
    t.state.gone = true;
    expect(await answerNote('t1', t.id, '1', t.deps)).toBe('no-terminal');
  });
});
