// test/inputBoxCapture.test.ts — the queue's "take the text from Claude's input box" (Nov 13 2026):
// read what the user typed or dictated (hold Space) into Claude's ❯ box off the screen, then clear it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  clearInputBox,
  clearKeysFor,
  forgetTerminalWrites,
  forgetTypedInput,
  isSendPending,
  noteTypedInput,
  typedImagePaths,
  noteTerminalWrite,
  parseInputBox,
  peekInputBox,
  SEND_PENDING_MS,
  takeInputBox,
  type InputBoxDeps,
} from '../server/inputBoxCapture.js';
import { renderScreenCells, type ScreenCell } from '../server/headlessScreen.js';
import { agentScreen } from './helpers/agentScreens.js';

/** Screen width: rows are padded with blanks to it, as a real terminal's are. */
const W = 60;
const RULE = '─'.repeat(W);
const row = (text: string, dim: (i: number) => boolean = () => false): ScreenCell[] =>
  [...text.padEnd(W, ' ')].slice(0, W).map((ch, i) => ({ ch, dim: dim(i) }));
const allDim = () => true;
const box = (...lines: string[]) => [row(RULE), row(`❯ ${lines[0]}`), ...lines.slice(1).map((l) => row(`  ${l}`)), row(RULE)];
const FOOTER = row('  ⏸ manual mode on · ? for shortcuts');

describe('parseInputBox', () => {
  it('reads one typed row above its footer', () => {
    expect(parseInputBox([row('header'), ...box('run the tests'), FOOTER])).toEqual({ text: 'run the tests', rows: 1 });
  });

  it('joins word-wrapped rows with one space', () => {
    expect(parseInputBox([...box('fix the queue so a paused item can be edited', 'without losing its schedule'), FOOTER]))
      .toEqual({ text: 'fix the queue so a paused item can be edited without losing its schedule', rows: 2 });
  });

  it('joins a token broken mid-way, and CJK rows, with no space', () => {
    // Text reaches the box's right edge (2 blank cells of margin) and the two fragments are wider than a row.
    const head = `❯ open ${'/a'.repeat(30)}`.slice(0, W - 2);
    const rows = [row(RULE), row(head), row('  /b/c.tsx please'), row(RULE)];
    expect(parseInputBox(rows)?.text).toBe(`${head.slice(2)}/b/c.tsx please`);
    expect(parseInputBox([...box('把队列里暂停的项目', '改成可以编辑')])?.text).toBe('把队列里暂停的项目改成可以编辑');
  });

  it('keeps the space after a word that just fills its row', () => {
    const words = '❯ ' + 'word '.repeat(12);
    const head = words.slice(0, W - 2).trimEnd().padEnd(W - 2, 'x'); // ends in a short word at the edge
    const rows = [row(RULE), row(head), row('  next words here'), row(RULE)];
    expect(parseInputBox(rows)?.text).toBe(`${head.slice(2)} next words here`);
  });

  it('reports an empty box when only dim text is there (placeholder hint or next-prompt suggestion)', () => {
    expect(parseInputBox([row(RULE), row('❯ Try "create a util logging.py that..."', (i) => i >= 2), row(RULE)]))
      .toEqual({ text: '', rows: 1 });
    expect(parseInputBox([row(RULE), row('❯ ', allDim), row(RULE)])).toEqual({ text: '', rows: 1 });
  });

  it('reads no typed letter off a hint whose first letter the cursor draws bright (Dec 24 2026)', () => {
    const hint = [row(RULE), row('❯ Press up to edit queued messages', (i) => i > 2), row(RULE), FOOTER];
    expect(parseInputBox(hint)).toEqual({ text: '', rows: 1 });
    const typed = [row(RULE), row('❯ P'), row(RULE), FOOTER];
    expect(parseInputBox(typed)).toEqual({ text: 'P', rows: 1 });
  });

  it('keeps typed text and drops a dim tail drawn after it', () => {
    expect(parseInputBox([row(RULE), row('❯ run the tests', (i) => i >= 9), row(RULE)]))
      .toEqual({ text: 'run the', rows: 1 });
  });

  it('is null when a dialog sits below an old box: never the leftover box above it', () => {
    const rows = [
      ...box('the prompt that was already sent'),
      row('Bash command'),
      row(RULE),
      row(' Do you want to proceed?'),
      row(' ❯ 1. Yes'),
      row('   2. No, and tell Claude what to do differently: my typed note'),
    ];
    expect(parseInputBox(rows)).toBeNull();
  });

  it('is null when a tall dialog or output fills the bottom of the screen', () => {
    const tail = Array.from({ length: 8 }, (_, i) => row(`option line ${i}`));
    expect(parseInputBox([...box('old'), ...tail])).toBeNull();
    expect(parseInputBox([row('Do you want to proceed?'), row('❯ 1. Yes'), row('  2. No')])).toBeNull();
    expect(parseInputBox([])).toBeNull();
  });

  it('is null when the box is taller than the screen (its top rule scrolled off)', () => {
    expect(parseInputBox([row('  long dictation continues'), row('  and ends here'), row(RULE), FOOTER])).toBeNull();
  });

  it('reads the box at the bottom when an older one is higher up', () => {
    const rows = [...box('old'), row('output'), ...box('new text'), FOOTER];
    expect(parseInputBox(rows)?.text).toBe('new text');
  });

  // Claude Code 2.1.325 draws the session's `-n` name into the box's top rule (tmux probe, Nov 16
  // 2026), and every dashboard Claude session is launched with one: `──── Phonedesk ─`. A name too
  // long for the row pushes every leading dash out: ` Translate → 简体中文 · … th… ─`.
  it('reads a box whose top rule carries the session name', () => {
    const named = row(`${'─'.repeat(W - 12)} Phonedesk ─`);
    expect(parseInputBox([named, row('❯ is the phone wireless?'), row(RULE), FOOTER]))
      .toEqual({ text: 'is the phone wireless?', rows: 1 });
  });

  it('reads a box whose long session name fills the whole top rule', () => {
    const named = row(' Translate → 简体中文 · a very long session ti… ─');
    expect(parseInputBox([row('output'), named, row('❯ hello there box'), row('  second row'), row(RULE), FOOTER])?.text)
      .toBe('hello there box second row');
  });

  it('still refuses a dialog under an old named box', () => {
    const rows = [
      row(`${'─'.repeat(W - 12)} Phonedesk ─`), row('❯ already sent'), row(RULE),
      row(' Do you want to proceed?'), row(' ❯ 1. Yes'), row('   2. No'),
    ];
    expect(parseInputBox(rows)).toBeNull();
  });

  it('reads an empty box off a real Claude Code screen (dim suggestion only)', async () => {
    const fixture = JSON.parse(
      readFileSync(new URL('./fixtures/claude-prompt-suggestion.json', import.meta.url), 'utf8'),
    ) as { cols: number; rows: number; chunks: string[] };
    const rows = await renderScreenCells({ bytes: Buffer.from(fixture.chunks.join('')), cols: fixture.cols, rows: fixture.rows });
    expect(parseInputBox(rows)?.text).toBe('');
  });

  it('reads typed text off a real named box with a background agent listed under it', async () => {
    // Claude Code 2.1.326, mid-turn: `──── Probe box ─` top rule, then `⏺ main` / `◯ general-purpose …` in the footer.
    // The parser before the named-rule fix (still in the Nov 16 10:34 desktop build) returned null on these bytes.
    const fixture = JSON.parse(
      readFileSync(new URL('./fixtures/claude-named-box-background-agent.json', import.meta.url), 'utf8'),
    ) as { cols: number; rows: number; chunks: string[] };
    const rows = await renderScreenCells({ bytes: Buffer.from(fixture.chunks.join('')), cols: fixture.cols, rows: fixture.rows });
    expect(parseInputBox(rows)).toEqual({ text: 'fix the queue so a paused item keeps its place', rows: 1 });
  });

  it('reads it with nine agents listed there: five already made the footer too tall for the old rule', () => {
    expect(parseInputBox(agentScreen('claude-agents-typed'))).toEqual({ text: 'and also check the queue', rows: 1 });
    expect(parseInputBox(agentScreen('claude-agents-narrow'))).toEqual({ text: 'and also check the queue', rows: 1 });
    expect(parseInputBox(agentScreen('claude-agents'))?.text).toBe('');
  });
});

describe('clearInputBox', () => {
  const W32 = '\x15'.repeat(32);
  /** A box that loses two rows' worth per four presses, as Claude's does. */
  function fakeBox(rows: number) {
    let left = rows;
    const writes: string[] = [];
    return {
      writes,
      deps: {
        readScreen: async () => (left > 0 ? [...box(...Array.from({ length: left }, (_, i) => `row ${i}`)), FOOTER] : [row(RULE), row('❯ '), row(RULE), FOOTER]),
        write: (_t: string, data: string) => { writes.push(data); left = Math.max(0, left - Math.floor(data.length / 2)); },
        wait: async () => {},
      },
    };
  }

  it('clears a tall box in several short runs: Claude takes 124 presses at once for a paste', async () => {
    const tall = fakeBox(50);
    await expect(clearInputBox('t1', tall.deps)).resolves.toBe(true);
    expect(tall.writes.length).toBeGreaterThan(1);
    expect(tall.writes.every((w) => w.length <= W32.length)).toBe(true);
  });

  it('presses nothing into an empty box, or where no box is', async () => {
    const empty = fakeBox(0);
    await expect(clearInputBox('t1', empty.deps)).resolves.toBe(true);
    const write = vi.fn();
    await expect(clearInputBox('t1', { readScreen: async () => [row(' Proceed?'), row(' ❯ 1. Yes'), row('   2. No')], write, wait: async () => {} })).resolves.toBe(false);
    expect(empty.writes).toEqual([]);
    expect(write).not.toHaveBeenCalled();
  });

  it('gives up on a box that will not clear', async () => {
    const write = vi.fn();
    await expect(clearInputBox('t1', { readScreen: async () => [...box('stuck'), FOOTER], write, wait: async () => {} })).resolves.toBe(false);
    expect(write.mock.calls.length).toBeLessThan(12);
  });
});

describe('clearKeysFor', () => {
  it('sends enough Ctrl+U for every row and the line breaks between them, plus a margin', () => {
    // Claude's Ctrl+U deletes to the start of the visual row; on an empty row it eats the line break.
    expect(clearKeysFor(1)).toBe('\x15'.repeat(4));
    expect(clearKeysFor(3)).toBe('\x15'.repeat(8));
    expect(clearKeysFor(60)).toBe('\x15'.repeat(32));
  });
});

describe('a send between its text and its Enter', () => {
  beforeEach(() => forgetTerminalWrites());

  it('is pending after a text write until its Enter, or until it is too old to be one', () => {
    noteTerminalWrite('t1', 'queued prompt', 1_000);
    expect(isSendPending('t1', 2_000)).toBe(true);
    noteTerminalWrite('t1', '\r', 2_100);
    expect(isSendPending('t1', 2_200)).toBe(false);
    noteTerminalWrite('t1', 'typed only', 3_000);
    expect(isSendPending('t1', 3_000 + SEND_PENDING_MS)).toBe(false);
  });

  it('ignores keys and escape sequences (toolbar arrows, Esc, Ctrl+U)', () => {
    for (const key of ['\x1b', '\x1b[A', '\x15\x15', '\t']) noteTerminalWrite('t1', key, 1_000);
    expect(isSendPending('t1', 1_001)).toBe(false);
  });
});

describe('takeInputBox', () => {
  const screens = (...seq: ScreenCell[][][]) => {
    let i = 0;
    return () => seq[Math.min(i++, seq.length - 1)];
  };

  function deps(read: () => ScreenCell[][] | null, over: Partial<InputBoxDeps> = {}) {
    const write = vi.fn();
    const d: InputBoxDeps = {
      readScreen: async () => read(),
      write,
      wait: async () => {},
      agentInFront: () => true,
      sendPending: () => false,
      typedImages: () => [],
      loadImage: async (path) => ({ name: path.split('/').pop() ?? path, dataUrl: `data:image/png;base64,${path.length}` }),
      ...over,
    };
    return { d, write };
  }
  const EMPTY = [row(RULE), row('❯ ', allDim), row(RULE), FOOTER];

  it('takes the text, clears the box with Ctrl+U and confirms it is empty', async () => {
    const { d, write } = deps(screens([...box('hello there', 'second row'), FOOTER], EMPTY));
    expect(await takeInputBox('t1', d)).toEqual({ ok: true, text: 'hello there second row', cleared: true, images: [] });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith('t1', clearKeysFor(2));
  });

  it('writes nothing when the box is empty', async () => {
    const { d, write } = deps(screens(EMPTY));
    expect(await takeInputBox('t1', d)).toEqual({ ok: true, text: '', cleared: true, images: [] });
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses, writing nothing, when a dialog replaced the box', async () => {
    const { d, write } = deps(screens([...box('already sent'), row(RULE), row(' Proceed?'), row(' ❯ 1. Yes')]));
    expect(await takeInputBox('t1', d)).toEqual({ ok: false, reason: 'no-input-box' });
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses a box holding pasted text (it is not on screen), writing nothing', async () => {
    const { d, write } = deps(screens([...box('[Pasted text #1 +40 lines] and look at this'), FOOTER]));
    expect(await takeInputBox('t1', d)).toEqual({ ok: false, reason: 'has-paste' });
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses an image AASC did not attach (Claude\'s own Ctrl+V), writing nothing', async () => {
    const { d, write } = deps(screens([...box('see [Image #2]'), FOOTER]));
    expect(await takeInputBox('t1', d)).toEqual({ ok: false, reason: 'unknown-image' });
    expect(write).not.toHaveBeenCalled();
  });

  it('moves the text and the images AASC typed, dropping the placeholders (Nov 28 2026)', async () => {
    const shot = '/tmp/claude-terminal-files-501/1795835060206-ab12cd/clipboard-1.png';
    const { d, write } = deps(screens([...box('for all manual action, we have', 'supplement as well [Image #5] /raab enhance'), FOOTER], EMPTY), {
      typedImages: () => [shot],
    });
    expect(await takeInputBox('t1', d)).toEqual({
      ok: true,
      text: 'for all manual action, we have supplement as well /raab enhance',
      cleared: true,
      images: [{ name: 'clipboard-1.png', dataUrl: `data:image/png;base64,${shot.length}` }],
    });
    expect(write).toHaveBeenCalledWith('t1', clearKeysFor(2));
  });

  it('matches images by count: Claude numbers them per conversation, so #N is not an index', async () => {
    const a = '/tmp/q/a.png';
    const b = '/tmp/q/b.jpg';
    const { d } = deps(screens([...box('[Image #7] [Image #8] compare these'), FOOTER], EMPTY), { typedImages: () => [a, b] });
    const out = await takeInputBox('t1', d);
    expect(out).toMatchObject({ ok: true, text: 'compare these' });
    expect(out.ok && out.images.map((i) => i.name)).toEqual(['a.png', 'b.jpg']);
  });

  it('refuses when the counts differ (an image was deleted in Claude, or one came from elsewhere)', async () => {
    const { d, write } = deps(screens([...box('one [Image #3]'), FOOTER]), { typedImages: () => ['/tmp/q/a.png', '/tmp/q/b.png'] });
    expect(await takeInputBox('t1', d)).toEqual({ ok: false, reason: 'unknown-image' });
    expect(write).not.toHaveBeenCalled();
  });

  it('reads each image by its number from Claude first, whatever AASC remembers typing (Dec 2 2026)', async () => {
    const asked: number[] = [];
    const { d } = deps(screens([...box('[Image #3] then [Image #2]'), FOOTER], EMPTY), {
      typedImages: () => [],
      claudeImage: async (_t, n) => { asked.push(n); return { name: `${n}.png`, dataUrl: 'data:image/png;base64,AA' }; },
    });
    expect(await takeInputBox('t1', d)).toMatchObject({ ok: true, text: 'then', images: [{ name: '3.png' }, { name: '2.png' }] });
    expect(asked).toEqual([3, 2]);
  });

  it('falls back to what AASC typed when Claude no longer has one of them', async () => {
    const { d } = deps(screens([...box('see [Image #2]'), FOOTER], EMPTY), { typedImages: () => ['/tmp/q/a.png'], claudeImage: async () => null });
    expect(await takeInputBox('t1', d)).toMatchObject({ ok: true, images: [{ name: 'a.png' }] });
  });

  it('leaves a typed path that is still literal text in the box as text (it is not a placeholder)', async () => {
    const p = '/tmp/q/raw.png';
    const { d } = deps(screens([...box(`look ${p} and [Image #4]`), FOOTER], EMPTY), { typedImages: () => [p, '/tmp/q/real.png'] });
    const out = await takeInputBox('t1', d);
    expect(out).toMatchObject({ ok: true, text: `look ${p} and` });
    expect(out.ok && out.images.map((i) => i.name)).toEqual(['real.png']);
  });

  it('refuses, writing nothing, when an image file can no longer be read (swept after 24 h)', async () => {
    const { d, write } = deps(screens([...box('see [Image #2]'), FOOTER]), { typedImages: () => ['/tmp/q/gone.png'], loadImage: async () => null });
    expect(await takeInputBox('t1', d)).toEqual({ ok: false, reason: 'unknown-image' });
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses while a send waits for its Enter, without reading the screen', async () => {
    const read = vi.fn(() => [...box('queued prompt text'), FOOTER]);
    const { d, write } = deps(read, { sendPending: () => true });
    expect(await takeInputBox('t1', d)).toEqual({ ok: false, reason: 'send-in-progress' });
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses when Claude is no longer the program in front (its old box still on screen)', async () => {
    const { d, write } = deps(screens([...box('stale text'), FOOTER]), { agentInFront: () => false });
    expect(await takeInputBox('t1', d)).toEqual({ ok: false, reason: 'not-agent' });
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses when the terminal has no screen', async () => {
    const { d } = deps(() => null);
    expect(await takeInputBox('gone', d)).toEqual({ ok: false, reason: 'no-terminal' });
  });

  it('still returns the text but says so when the box did not clear', async () => {
    const full = [...box('stuck text'), FOOTER];
    const { d } = deps(screens(full, full));
    expect(await takeInputBox('t1', d)).toEqual({ ok: true, text: 'stuck text', cleared: false, images: [] });
  });
});

describe('image files typed into a terminal since its last Enter', () => {
  const ROOTS = ['/tmp/claude-terminal-files-501', '/tmp/claude-queue-images'];
  beforeEach(() => forgetTypedInput());

  it('finds AASC\'s image paths in what was typed, oldest first, and forgets them on Enter', () => {
    noteTypedInput('t1', 'look ');
    noteTypedInput('t1', '/tmp/claude-terminal-files-501/17958-ab/clipboard-1.png ');
    noteTypedInput('t1', '/tmp/claude-queue-images/queue-img-1-x.JPG');
    expect(typedImagePaths('t1', ROOTS)).toEqual([
      '/tmp/claude-terminal-files-501/17958-ab/clipboard-1.png',
      '/tmp/claude-queue-images/queue-img-1-x.JPG',
    ]);
    noteTypedInput('t1', '\r');
    expect(typedImagePaths('t1', ROOTS)).toEqual([]);
  });

  it('keeps them across a bracketed paste and Alt+Enter (new lines in the same prompt)', () => {
    noteTypedInput('t1', '\x1b[200~/tmp/claude-queue-images/queue-img-2-y.png\r\nmore\x1b[201~');
    noteTypedInput('t1', '\x1b\r');
    expect(typedImagePaths('t1', ROOTS)).toEqual(['/tmp/claude-queue-images/queue-img-2-y.png']);
  });

  it('ignores files outside AASC\'s folders, other file types, and other terminals', () => {
    noteTypedInput('t1', '/etc/passwd.png /tmp/claude-queue-images/notes.txt /tmp/claude-queue-images-evil/x.png');
    noteTypedInput('t2', '/tmp/claude-queue-images/queue-img-3-z.png');
    expect(typedImagePaths('t1', ROOTS)).toEqual([]);
  });

  it('a long dictation (Space, over and over) does not push an image out', () => {
    noteTypedInput('t1', '/tmp/claude-queue-images/a.png ');
    for (let i = 0; i < 20_000; i++) noteTypedInput('t1', ' ');
    expect(typedImagePaths('t1', ROOTS)).toEqual(['/tmp/claude-queue-images/a.png']);
  });

  it('a path split across two writes still counts (sends are chunked)', () => {
    noteTypedInput('t1', '/tmp/claude-terminal-files-501/1-a/clip');
    noteTypedInput('t1', 'board-9.webp');
    expect(typedImagePaths('t1', ROOTS)).toEqual(['/tmp/claude-terminal-files-501/1-a/clipboard-9.webp']);
  });
});

// Dec 2 2026: the CLI-update restart (cliUpdateRestart.ts) must not throw away a half-written prompt.
describe('hasTypedSinceEnter', () => {
  it('is true for typed text still in the box, false once it is sent or deleted', async () => {
    const { noteTypedInput, hasTypedSinceEnter, forgetTypedInput } = await import('../server/inputBoxCapture.js');
    forgetTypedInput();
    expect(hasTypedSinceEnter('t1')).toBe(false);
    noteTypedInput('t1', 'fix the');
    expect(hasTypedSinceEnter('t1')).toBe(true);
    noteTypedInput('t1', '\r');
    expect(hasTypedSinceEnter('t1')).toBe(false);
    noteTypedInput('t1', 'ab');
    noteTypedInput('t1', '\x7f\x7f');
    expect(hasTypedSinceEnter('t1')).toBe(false);
    noteTypedInput('t1', '\x1b[A');
    expect(hasTypedSinceEnter('t1')).toBe(false);
    forgetTypedInput();
  });
});

describe('peekInputBox', () => {
  it('reads the typed text and writes nothing', async () => {
    const screen = [row('header'), ...box('hihihi'), FOOTER];
    const deps = { readScreen: vi.fn(async () => screen), agentInFront: () => true };
    await expect(peekInputBox('t1', deps)).resolves.toBe('hihihi');
    expect(Object.keys(deps)).not.toContain('write');
  });

  it("leaves out Claude's dim suggestion, and is empty when the agent isn't in front or no box shows", async () => {
    const dimSuggestion = [row(RULE), row('❯ merge to main and deploy', (i) => i > 1), row(RULE), FOOTER];
    await expect(peekInputBox('t1', { readScreen: async () => dimSuggestion, agentInFront: () => true })).resolves.toBe('');
    await expect(peekInputBox('t1', { readScreen: async () => [...box('x'), FOOTER], agentInFront: () => false })).resolves.toBe('');
    await expect(peekInputBox('t1', { readScreen: async () => null, agentInFront: () => true })).resolves.toBe('');
  });
});
