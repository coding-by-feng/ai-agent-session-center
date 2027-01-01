// test/screenNote.test.ts — Claude's "Heads up" note above its input box, read off the screen (Jan 2 2027).
import { describe, it, expect } from 'vitest';
import { noteOnScreen } from '../server/screenNote.js';
import { agentScreen, plainScreen } from './helpers/agentScreens.js';

const EDGE = '─'.repeat(50);
const BOX = [EDGE, '❯ ', EDGE, '  ⏵⏵ auto mode on'];
const TEXT = 'Orders from `place_order` can carry a price up to 24 hours old, because `cache.py` reuses saved prices.';
const ANSWERS = [{ key: '1', label: 'Learn more' }, { key: '2', label: 'Knew this already' }, { key: '0', label: 'Dismiss' }];

describe('noteOnScreen', () => {
  it.each(['claude-note', 'claude-note-60', 'claude-note-34'])('reads the same note at every width: %s', (name) => {
    const note = noteOnScreen(agentScreen(name));
    expect(note).toMatchObject({ label: 'Heads up', text: TEXT, options: ANSWERS, ready: true });
    expect(note?.more).toBeUndefined();
    expect(note?.id).toBe(noteOnScreen(agentScreen('claude-note'))?.id);
  });

  it('reads what Learn more added, and the answers that go with it', () => {
    const note = noteOnScreen(agentScreen('claude-note-more'));
    expect(note).toMatchObject({
      label: 'Heads up',
      text: TEXT,
      options: [{ key: '1', label: 'Understood' }, { key: '2', label: 'Chat in main session' }, { key: '0', label: 'Dismiss' }],
    });
    const lines = note!.more!.split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe('Order prices can be a day old');
    expect(lines[1]).toBe('- cache.py saves each symbol\'s price and reuses it for 24 hours. place_order puts that saved price into the order.');
    expect(note!.id).not.toBe(noteOnScreen(agentScreen('claude-note'))!.id);
  });

  it('is none once the note went into the input box, or none is there', () => {
    for (const name of ['claude-note-chat', 'claude-empty', 'claude-typed', 'claude-busy-typed', 'claude-question', 'claude-permission', 'claude-trust', 'codex-empty', 'codex-approval']) {
      expect(noteOnScreen(agentScreen(name)), name).toBeNull();
    }
  });

  it('is not ready while there is text in the box: a digit would be typed there', () => {
    const rows = ['  You should know · It runs twice.', '  1: Learn more   2: Know this already   0: Dismiss', ''];
    expect(noteOnScreen(plainScreen(...rows, ...BOX))).toMatchObject({ label: 'You should know', ready: true });
    expect(noteOnScreen(plainScreen(...rows, EDGE, '❯ half a prompt', EDGE, '  ⏵⏵ auto mode on'))).toMatchObject({ ready: false });
  });

  it('joins a Chinese note without blanks where a row wraps', () => {
    const note = noteOnScreen(plainScreen('  Heads up · 价格会缓存', '  一整天。', '  1: Learn more   0: Dismiss', '', ...BOX));
    expect(note?.text).toBe('价格会缓存一整天。');
  });

  it.each([
    ['another label', ['  Anything · pick one', '  1: Yes   0: No', '']],
    ['no 0 to dismiss', ['  Heads up · pick one', '  1: Yes   2: No', '']],
    ['text between it and the box', ['  Heads up · note', '  1: Learn more   0: Dismiss', '', '⏺ Done.', '']],
    ['the answer of an agent that quotes one', ['⏺ Heads up · note', '  1: Learn more   0: Dismiss', '']],
    ['a digit twice', ['  Heads up · note', '  1: Learn more   1: More   0: Dismiss', '']],
  ])('leaves alone %s', (_what, rows) => {
    expect(noteOnScreen(plainScreen(...rows, ...BOX))).toBeNull();
  });

  // From a phone's screenshot, Jan 2 2027: Claude had closed a permission dialog and not wiped all of it.
  it('reads past what a closed dialog left on the screen, in the box as well', () => {
    const note = noteOnScreen(plainScreen(
      '· Gitifying… (15m 33s · ↓ 5.6k tokens)', '', '  Heads up · 线上发邮件的后台程序一直没用最新代码。',
      '  1: Learn more   2: Knew this already   0: Dismiss', '   2. No', EDGE,
      '❯ ab to amend · ctrl+x r to report unwanted prompt · esc to cancel', EDGE, '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt',
    ));
    expect(note).toMatchObject({ label: 'Heads up', options: ANSWERS, ready: true });
  });

  it('does not join an agent’s own line to answers further down', () => {
    expect(noteOnScreen(plainScreen('  Heads up · the deploy is ready.', '', '⏺ How did it go?', '  1: Bad   2: Fine   0: Dismiss', '', ...BOX))).toBeNull();
    expect(noteOnScreen(plainScreen('  Heads up · the deploy is ready.', '', '❯ an earlier prompt', '  1: Bad   0: Dismiss', '', ...BOX))).toBeNull();
  });

  it('is quick on a row of blanks that looks like answers', () => {
    const wide = Array.from({ length: 200 }, () => [...`1: a${' '.repeat(490)}x`].map((ch) => ({ ch, dim: false })));
    const started = performance.now();
    expect(noteOnScreen([...wide, ...plainScreen(...BOX)])).toBeNull();
    expect(performance.now() - started).toBeLessThan(250);
  });

  it('is none under a dialog, whose digits mean something else', () => {
    const rows = ['  Heads up · note', '  1: Learn more   0: Dismiss', EDGE, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' enter to confirm · esc to cancel'];
    expect(noteOnScreen(plainScreen(...rows))).toBeNull();
  });
});
