// test/promptOnScreen.test.ts — is the prompt AASC typed still in the agent's input box (Dec 24 2026)?
// An older Claude session answered the first message after an account switch with a question AASC never heard of, and
// AASC's repeated Enter picked an answer in it: five sessions closed in half an hour. The Mac now looks at the screen
// before it presses Enter again. The screens are real (Claude Code 2.1.357 and Codex 0.179.0, recorded against a local
// stand-in model), so a changed drawing shows up here.
import { describe, it, expect } from 'vitest';
import { menuOnScreen, promptOnScreen } from '../server/promptOnScreen.js';
import { agentScreen as screen, plainScreen as rowsOf, screenText } from './helpers/agentScreens.js';

const RULE = '─'.repeat(60);

const LONG = Array.from({ length: 69 }, (_, i) => `word${i + 1} about the queue and the sender`).join(' ');
const MULTI = Array.from({ length: 8 }, (_, i) => `line ${i + 1}: check the sender for case ${i + 1}`).join('\n');
const TALL = Array.from({ length: 60 }, (_, i) => `line ${i + 1}: check the sender for case ${i + 1}`).join('\n');

describe('the prompt is still in the input box', () => {
  it.each([
    ['claude-typed', 'fix the build please'],
    ['claude-classic-typed', 'fix the build please'],
    ['claude-long-paste', LONG],
    ['claude-multi-line', MULTI],
    ['claude-tall-paste', TALL],
    ['claude-narrow-typed', 'fix the build please and tell me what you changed in it'],
    ['claude-slash-typed', '/model'],
    ['claude-shell-mode', '!ls -la'],
    ['claude-at-file', 'read @no'],
    ['claude-busy-typed', 'and also check the queue'],
    // Nine agents running: Claude lists them under the box.
    ['claude-agents-typed', 'and also check the queue'],
    ['claude-agents-narrow', 'and also check the queue'],
    ['claude-question-closed', 'hello there'],
    ['codex-typed', 'fix the build please'],
    ['codex-two-lines', 'fix it\nand then test it'],
    ['codex-slash', '/mod'],
    ['codex-long-paste', LONG],
    ['codex-busy-typed', 'and check the queue'],
    ['codex-tall', TALL],
  ])('%s', (name, text) => {
    expect(promptOnScreen(screen(name), { text })).toBe('in-box');
  });

  it('with the image paths typed under the text, shown as paths or as [Image #N]', () => {
    const shown = screenText('claude-image-path').find((r) => r.includes('pic.png'))!.trim();
    expect(promptOnScreen(screen('claude-image-path'), { text: 'look at this', imagePaths: [shown] })).toBe('in-box');
    const placeholder = rowsOf(RULE, '❯ look at this [Image #3]', RULE, '  ⏸ manual mode on');
    expect(promptOnScreen(placeholder, { text: 'look at this', imagePaths: ['/tmp/q/a.png'] })).toBe('in-box');
    const alone = rowsOf(RULE, '❯ [Image #3]', RULE);
    expect(promptOnScreen(alone, { text: '', imagePaths: ['/tmp/q/a.png'] })).toBe('in-box');
  });

  it('when the whole prompt is folded into a paste marker', () => {
    expect(promptOnScreen(rowsOf(RULE, '❯ [Pasted text #1 +40 lines]', RULE), { text: LONG })).toBe('in-box');
  });

  it('never takes a paste marker for a short prompt, nor an image marker for a prompt without images', () => {
    expect(promptOnScreen(rowsOf(RULE, '❯ [Pasted text #1 +40 lines]', RULE), { text: 'fix it' })).toBe('other-text');
    expect(promptOnScreen(rowsOf(RULE, '❯ [Image #3]', RULE), { text: 'fix it' })).toBe('other-text');
  });

  it('when it holds no letters at all', () => {
    expect(promptOnScreen(rowsOf(RULE, '❯ 👍', RULE), { text: '👍' })).toBe('in-box');
    expect(promptOnScreen(rowsOf(RULE, '❯ ?', RULE), { text: '👍' })).toBe('other-text');
  });

  it('in Chinese, wrapped over two rows', () => {
    expect(promptOnScreen(rowsOf(RULE, '❯ 把队列里暂停的项目', '  改成可以编辑', RULE), { text: '把队列里暂停的项目改成可以编辑' })).toBe('in-box');
  });

  it('in a box that shows only its last lines', () => {
    const scrolled = rowsOf(`─── ↑ 5 more ${'─'.repeat(40)}`, '  line 6: check the sender for case 6', '  line 7: check the sender for case 7', '  line 8: check the sender for case 8', RULE, '  ⏸ manual mode on');
    expect(promptOnScreen(scrolled, { text: MULTI })).toBe('in-box');
    expect(promptOnScreen(scrolled, { text: 'something else' })).toBe('unreadable');
    const tail = rowsOf('  line 6: check the sender for case 6', '  line 7: check the sender for case 7', '  line 8: check the sender for case 8', RULE, '  ⏸ manual mode on');
    expect(promptOnScreen(tail, { text: MULTI })).toBe('in-box');
    expect(promptOnScreen(tail, { text: 'something else' })).toBe('unreadable');
  });

  it('in a Codex box as tall as the screen, which hides its first lines without a mark', () => {
    expect(promptOnScreen(screen('codex-tall'), { text: MULTI })).toBe('other-text');
    // The same end in a box with room above it is all there is: someone typed only that.
    const short = rowsOf('', '', RULE, '› line 7: check the sender for case 7', '  line 8: check the sender for case 8', RULE);
    expect(promptOnScreen(short, { text: MULTI })).toBe('other-text');
  });
});

describe('the input box no longer holds it', () => {
  it.each(['claude-empty', 'claude-answered', 'claude-agents', 'claude-agents-list', 'claude-unknown-command', 'claude-busy-queued', 'claude-context', 'codex-empty', 'codex-cleared', 'codex-tall-cleared', 'codex-busy-queued'])('%s is an empty box', (name) => {
    expect(promptOnScreen(screen(name), { text: 'fix the build please' })).toBe('box-empty');
    expect(promptOnScreen(screen(name), { text: 'and also check the queue' })).toBe('box-empty');
  });

  it('reads someone else’s words as other text, also when they only share a part with the prompt', () => {
    expect(promptOnScreen(screen('claude-typed'), { text: 'run the tests' })).toBe('other-text');
    expect(promptOnScreen(rowsOf(RULE, '❯ fix the build', RULE), { text: 'fix the build please' })).toBe('other-text');
  });

  it('tells the prompt with someone else’s words around it from words that aren’t the prompt', () => {
    expect(promptOnScreen(rowsOf(RULE, '❯ fix the build please, and then', RULE), { text: 'fix the build please' })).toBe('mixed');
    expect(promptOnScreen(rowsOf(RULE, '❯ thinklong about alphanow beta', RULE), { text: 'now beta' })).toBe('mixed');
  });

  it('is no place for an Enter while an agent is picked in the list under it: the Enter would open that agent', () => {
    const list = ['  enter to view · x to stop · ctrl+x ctrl+k to stop all agents', '', '  ⏺ main', '❯ ◯ general-purpose  Check part 1'];
    expect(promptOnScreen(rowsOf(RULE, '❯ fix the build please', RULE, ...list), { text: 'fix the build please' })).toBe('mixed');
  });
});

describe('a question or menu is open', () => {
  it.each([
    'claude-question', 'claude-permission', 'claude-write-permission', 'claude-multi-question',
    'claude-narrow-permission', 'claude-model-menu', 'claude-permissions-panel', 'claude-resume-list', 'claude-trust',
    'claude-btw', 'claude-transcript-view', 'codex-approval', 'codex-model-menu',
    // Panels a slash command leaves open: what is typed next is lost in them.
    'claude-status-panel', 'claude-config-panel', 'claude-effort', 'claude-rewind', 'claude-tasks', 'claude-theme',
    'claude-memory', 'codex-status',
  ])('%s', (name) => {
    expect(promptOnScreen(screen(name), { text: 'fix the build please' })).toBe('menu');
    expect(menuOnScreen(screen(name))).toBe(true);
  });

  it('never takes text that landed in the question’s own answer line for the input box', () => {
    expect(promptOnScreen(screen('claude-question-typed'), { text: 'hello there' })).toBe('menu');
  });

  it('is not what a numbered list in the last message looks like', () => {
    const redrawn = rowsOf('❯ 1. fix the build', '  2. run the tests', '⏺ On it.', '┃ ❯ type here');
    expect(menuOnScreen(redrawn)).toBe(false);
    expect(menuOnScreen(rowsOf('❯ 1. fix the build', '  2. run the tests', '⏺ On it.', '❯ '))).toBe(false);
  });

  it('is not seen on an ordinary screen', () => {
    for (const name of ['claude-agents', 'claude-agents-typed', 'claude-agents-list', 'claude-empty', 'claude-slash-typed', 'claude-at-file', 'claude-permission-typed', 'codex-slash', 'claude-typed', 'claude-answered', 'claude-busy-queued', 'claude-shell-mode', 'codex-empty', 'codex-typed', 'codex-busy-queued']) {
      expect(menuOnScreen(screen(name)), name).toBe(false);
    }
    expect(menuOnScreen(rowsOf('$ ls', 'a.txt', '1. a list in some output', '$ '))).toBe(false);
  });
});

describe('anything else', () => {
  it('is unreadable: a shell, a blank screen', () => {
    expect(promptOnScreen(rowsOf('~/app $ fix the build please'), { text: 'fix the build please' })).toBe('unreadable');
    expect(promptOnScreen([], { text: 'x' })).toBe('unreadable');
  });
});
