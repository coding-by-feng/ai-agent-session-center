import { describe, expect, it } from 'vitest';
import type { QueueItem } from '@/stores/queueStore';
import { mergeQueueDraft, splitTrailingCommands, unmergeableReason } from './queueMergeDraft';
import { MAX_QUEUE_IMAGES } from './queueImageLimits';

const item = (id: number, text: string, extra: Partial<QueueItem> = {}): QueueItem => ({
  id,
  sessionId: 's1',
  text,
  position: id,
  createdAt: 0,
  ...extra,
});
const img = (name: string, size = 10) => ({ name, dataUrl: 'x'.repeat(size) }) as NonNullable<QueueItem['images']>[number];

describe('splitTrailingCommands', () => {
  it('pulls every trailing command off, in order', () => {
    expect(splitTrailingCommands('optimize the buttons /skill-finder /rar')).toEqual({
      body: 'optimize the buttons',
      commands: ['/skill-finder', '/rar'],
    });
  });
  it('keeps a mid-text command and a path in the body', () => {
    expect(splitTrailingCommands('run /rar on src/a.ts please')).toEqual({ body: 'run /rar on src/a.ts please', commands: [] });
  });
  it('takes a command on its own last line and a Codex $skill', () => {
    expect(splitTrailingCommands('fix it\n$review')).toEqual({ body: 'fix it', commands: ['$review'] });
  });
});

describe('unmergeableReason', () => {
  it('allows a plain Once item, paused or not', () => {
    expect(unmergeableReason(item(1, 'a'))).toBeNull();
    expect(unmergeableReason(item(1, 'a', { disabled: true }))).toBeNull();
  });
  it.each([
    [{ type: 'loop' as const }, /Loop/],
    [{ type: 'schedule' as const }, /Scheduled/],
    [{ afterChain: [{ id: 1, text: 'b' }] }, /chain/],
    [{ execState: 'main' as const }, /being sent/],
    [{ forceStart: true }, /being sent/],
  ])('refuses %o', (extra, re) => {
    expect(unmergeableReason(item(1, 'a', extra as Partial<QueueItem>))).toMatch(re);
  });
  it('refuses a prompt that starts with a command', () => {
    expect(unmergeableReason(item(1, '/clear then go'))).toMatch(/starts with a command/);
  });
});

describe('mergeQueueDraft', () => {
  it('joins texts in order, dedupes trailing commands onto the last line, combines images', () => {
    const draft = mergeQueueDraft([
      item(4, 'suggest gaming patterns /rar'),
      item(5, 'help me finish these', { images: [img('a')] }),
      item(6, 'optimize the buttons /skill-finder /rar', { images: [img('b'), img('c')] }),
    ]);
    expect(draft).toEqual({
      ok: true,
      text: 'suggest gaming patterns\n\nhelp me finish these\n\noptimize the buttons\n\n/rar /skill-finder',
      images: [img('a'), img('b'), img('c')],
    });
  });
  it('needs at least two prompts', () => {
    expect(mergeQueueDraft([item(1, 'a')])).toMatchObject({ ok: false });
  });
  it('refuses when one item cannot merge', () => {
    expect(mergeQueueDraft([item(1, 'a'), item(2, 'b', { type: 'loop' })])).toEqual({ ok: false, reason: 'Loop prompts can’t be merged' });
  });
  it('refuses more images than one prompt holds', () => {
    const many = Array.from({ length: MAX_QUEUE_IMAGES }, (_, i) => img(`i${i}`));
    const draft = mergeQueueDraft([item(1, 'a', { images: many }), item(2, 'b', { images: [img('z')] })]);
    expect(draft).toMatchObject({ ok: false, reason: expect.stringMatching(/at most 10 images/) });
  });
  it('merges command-only parts into the command line', () => {
    expect(mergeQueueDraft([item(1, 'do x'), item(2, 'more  /rar')])).toMatchObject({ ok: true, text: 'do x\n\nmore\n\n/rar' });
  });
});
