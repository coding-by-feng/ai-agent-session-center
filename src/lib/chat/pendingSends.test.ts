// A prompt sent from the chat composer shows at once, until the transcript has it (Dec 14 2026).
import { describe, it, expect } from 'vitest';
import type { ChatEntry } from '@/types/chat';
import { visiblePendingSends, type PendingSend } from './pendingSends';

const T = 1_000_000;
const send = (id: string, text: string, over: Partial<PendingSend> = {}): PendingSend => ({ id, text, images: 0, how: 'send', at: T, ...over });
const user = (key: string, text: string, timestamp = T + 500, images?: number): ChatEntry => ({ kind: 'user', key, text, timestamp, ...(images ? { images } : {}) });

describe('visiblePendingSends', () => {
  it('shows a send until a newer user row with the same text arrives', () => {
    expect(visiblePendingSends([send('a', 'fix the bug')], [], new Set(), T + 100).map((p) => p.id)).toEqual(['a']);
    expect(visiblePendingSends([send('a', 'fix the  bug\n')], [user('k', 'fix the bug')], new Set(), T + 900)).toEqual([]);
  });

  it('an older row with the same text does not count', () => {
    expect(visiblePendingSends([send('a', 'go on')], [user('k', 'go on', T - 120_000)], new Set(), T + 900)).toHaveLength(1);
  });

  it('two sends of the same text each wait for their own row, in order', () => {
    const two = [send('a', 'go on'), send('b', 'go on', { at: T + 10 })];
    expect(visiblePendingSends(two, [user('k1', 'go on')], new Set(), T + 900).map((p) => p.id)).toEqual(['b']);
  });

  it('matches a slash command row and an images-only prompt', () => {
    expect(visiblePendingSends([send('a', '/compact keep the plan')], [{ kind: 'command', key: 'c', name: '/compact', args: 'keep the plan', timestamp: T + 1 }], new Set(), T + 2)).toEqual([]);
    expect(visiblePendingSends([send('a', '', { images: 1 })], [user('k', '', T + 1, 1)], new Set(), T + 2)).toEqual([]);
    expect(visiblePendingSends([send('a', 'look [Image #1]')], [user('k', 'look')], new Set(), T + 900)).toEqual([]);
  });

  it('a send gives up after 10 minutes; a queued one stays while the queue holds it', () => {
    expect(visiblePendingSends([send('a', 'x')], [], new Set(), T + 10 * 60_000 + 1)).toEqual([]);
    const q = send('q', 'later', { how: 'queue' });
    expect(visiblePendingSends([q], [], new Set(['later']), T + 60 * 60_000)).toHaveLength(1);
    // Left the queue a while ago (sent, removed or edited) and never reached the chat: gone.
    expect(visiblePendingSends([{ ...q, seenInQueueAt: T + 1000 }], [], new Set(), T + 1000 + 60_001)).toEqual([]);
    expect(visiblePendingSends([{ ...q, seenInQueueAt: T + 1000 }], [], new Set(), T + 1000 + 30_000)).toHaveLength(1);
  });
});

// Dec 16 2026: Claude Code writes a long pasted prompt wrapped in <pasted_content>: the bubble still finds its row.
describe('a pasted prompt’s row', () => {
  it('answers its bubble through the <pasted_content> wrapper', async () => {
    const { visiblePendingSends } = await import('./pendingSends');
    const send = { id: 's1', text: 'Kason, I watched the entire video.\n\nMy honest impression…', images: 0, how: 'send' as const, at: 1000 };
    const row = { kind: 'user', timestamp: 2000, text: '<pasted_content id="6cfb">\nKason, I watched the entire video.\n\nMy honest impression…\n</pasted_content>' };
    expect(visiblePendingSends([send], [row as never], new Set(), 3000)).toEqual([]);
  });
});

// Dec 18 2026: a 13.8k-character phone prompt stayed "Sending…" for good: its row was cut into pastes with
// id-carrying closing tags.
describe('a long prompt the CLI cut into pastes', () => {
  it('is answered by its row', () => {
    const text = 'Design tokens and prompt templates.\n\nlist the current skills';
    const row = '\n\n<pasted_content id="f54a">\nDesign tokens and p\n</pasted_content id="f54a">\n\n\n<pasted_content id="f54a">\nrompt templates.\n</pasted_content id="f54a">\n\nlist the current skills';
    expect(visiblePendingSends([send('a', text)], [user('u1', row)], new Set(), T + 1_000)).toEqual([]);
  });
});

describe('a prompt sent with photos', () => {
  // The Mac types each photo's file path after the text, so the CLI's row carries them (Dec 18 2026: the bubble
  // stayed on "Sending…" for 10 minutes beside the delivered row).
  it('is answered by its row, image paths and all', () => {
    const row = user('k', 'we only want these two\n/tmp/claude-queue-images/queue-img-1797575544203-nqqtls.jpg\n/tmp/claude-queue-images/queue-img-1797575544204-y9hgr9.jpg');
    expect(visiblePendingSends([send('a', 'we only want these two', { images: 2 })], [row], new Set(), T + 900)).toEqual([]);
    const photoOnly = user('k', '/private/tmp/claude-queue-images/queue-img-1797575544203-nqqtls.png');
    expect(visiblePendingSends([send('a', '', { images: 1 })], [photoOnly], new Set(), T + 900)).toEqual([]);
  });

  it('a row that only mentions the folder in other words still has to match', () => {
    const row = user('k', 'look at /tmp/claude-queue-images/notes.txt');
    expect(visiblePendingSends([send('a', 'look at')], [row], new Set(), T + 900)).toHaveLength(1);
  });
});
