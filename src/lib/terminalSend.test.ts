import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  sendPromptToTerminal,
  pressEnterInTerminal,
  submitDelayFor,
  LONG_PASTE_CHARS,
  PASTE_DELAY_PER_1000_MS,
  SUBMIT_ENTER_DELAY_MS,
  IMAGE_SUBMIT_ENTER_DELAY_MS,
  EXTRA_IMAGE_ENTER_DELAY_MS,
  withImagePaths,
} from './terminalSend';

describe('sendPromptToTerminal', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const bodyOf = (call: number): unknown =>
    JSON.parse((fetchMock.mock.calls[call][1] as RequestInit).body as string);

  it('without auto-enter: writes the text once and sends no Enter', async () => {
    const ok = await sendPromptToTerminal('term-1', 'hello world', false, 0);
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/terminals/term-1/write');
    expect(bodyOf(0)).toEqual({ data: 'hello world' });
  });

  it('with auto-enter: writes the text, then a STANDALONE \\r as a separate write', async () => {
    // Regression guard for the "typed but not submitted" bug: the submit carriage
    // return must NEVER be concatenated onto the prompt text (old behaviour was a
    // single write of `text + "\r"`, which CLI TUIs treat as a paste).
    const ok = await sendPromptToTerminal('term-1', 'line1\nline2', true, 0);
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyOf(0)).toEqual({ data: 'line1\nline2' });
    expect(bodyOf(1)).toEqual({ data: '\r' });
  });

  it('does not send the Enter keystroke if the text write fails', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false });
    const ok = await sendPromptToTerminal('term-1', 'hello', true, 0);
    expect(ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports failure when the Enter write fails', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true }) // text
      .mockResolvedValueOnce({ ok: false }); // enter
    const ok = await sendPromptToTerminal('term-1', 'hello', true, 0);
    expect(ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('uses a non-zero default submit delay', () => {
    expect(SUBMIT_ENTER_DELAY_MS).toBeGreaterThan(0);
  });
});

describe('submitDelayFor', () => {
  it('keeps the plain delay for a text-only prompt', () => {
    expect(submitDelayFor(0)).toBe(SUBMIT_ENTER_DELAY_MS);
  });

  it('waits longer before pressing Enter when image paths were appended', () => {
    // Claude Code took ~1.3 s to take in a pasted image path on an idle CLI; an
    // Enter sent at 1 s landed inside that and was swallowed.
    expect(submitDelayFor(1)).toBe(IMAGE_SUBMIT_ENTER_DELAY_MS);
    expect(IMAGE_SUBMIT_ENTER_DELAY_MS).toBeGreaterThan(SUBMIT_ENTER_DELAY_MS);
  });

  // Oct 21 2026: up to 10 photos a prompt; each pasted path takes the CLI a moment more.
  it('waits a little longer for each further image', () => {
    expect(submitDelayFor(3)).toBe(IMAGE_SUBMIT_ENTER_DELAY_MS + 2 * EXTRA_IMAGE_ENTER_DELAY_MS);
    expect(submitDelayFor(10)).toBe(5200);
  });
});

describe('pressEnterInTerminal', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('writes a single standalone \\r', async () => {
    expect(await pressEnterInTerminal('term-9')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/terminals/term-9/write');
    expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toEqual({ data: '\r' });
  });

  it('reports a failed write', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false });
    expect(await pressEnterInTerminal('term-9')).toBe(false);
  });
});

// Nov 8 2026: a photo is a prompt on its own — an image-only prompt types just the paths.
describe('withImagePaths', () => {
  it('lists the image paths under the text', () => {
    expect(withImagePaths('what is this?', ['/q/a.png', '/q/b.jpg'])).toBe('what is this?\n/q/a.png\n/q/b.jpg');
  });
  it('types only the paths when there is no text: no blank first line', () => {
    expect(withImagePaths('', ['/q/a.png'])).toBe('/q/a.png');
  });
  it('leaves the text alone when there are no images', () => {
    expect(withImagePaths('hello', [])).toBe('hello');
  });
});

// Dec 18 2026: a 13.8k-character prompt lost ~900 characters: the CLI was still taking the paste in when Enter landed
// 1 s later, and the rest sat in its input box until the next prompt carried it.
describe('submitDelayFor a long text', () => {
  it('waits longer the longer the text, from the first character past LONG_PASTE_CHARS', () => {
    expect(submitDelayFor(0, LONG_PASTE_CHARS)).toBe(SUBMIT_ENTER_DELAY_MS);
    expect(submitDelayFor(0, LONG_PASTE_CHARS + 1)).toBe(SUBMIT_ENTER_DELAY_MS + PASTE_DELAY_PER_1000_MS);
    expect(submitDelayFor(0, 13_841)).toBe(SUBMIT_ENTER_DELAY_MS + 13 * PASTE_DELAY_PER_1000_MS);
    expect(submitDelayFor(2, 13_841)).toBe(IMAGE_SUBMIT_ENTER_DELAY_MS + EXTRA_IMAGE_ENTER_DELAY_MS + 13 * PASTE_DELAY_PER_1000_MS);
  });
});
