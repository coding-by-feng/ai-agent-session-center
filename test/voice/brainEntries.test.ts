// The Voice central's answer is read from its transcript. OpenCode writes none AASC can read, so its answer (which its
// Stop hook carried into the card's own log) was never spoken: the call said "I could not read its answer".
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Session } from '../../src/types/session.js';

const locate = vi.hoisted(() => vi.fn());
vi.mock('../../server/chat/transcriptLocator.js', () => ({ locateTranscript: locate }));
const claudePage = vi.hoisted(() => vi.fn());
vi.mock('../../server/chat/claudeTranscript.js', () => ({ readClaudeChatPage: claudePage }));
vi.mock('../../server/chat/codexTranscript.js', () => ({ readCodexChatPage: vi.fn() }));

import { readBrainEntries } from '../../server/voice/brainEntries.js';
import { replyAfter } from '../../server/voice/brain.js';

const H = '[AASC · voice q1]';
const card = (over: Partial<Session> = {}): Session => ({
  sessionId: 'ses_0123456789', cliSource: 'opencode', promptHistory: [], responseLog: [], ...over,
}) as unknown as Session;

beforeEach(() => { locate.mockReset().mockResolvedValue(null); claudePage.mockReset(); });

describe('readBrainEntries', () => {
  it('reads an OpenCode answer from the card’s own log when there is no transcript', async () => {
    const entries = await readBrainEntries(card({
      promptHistory: [{ text: 'older', timestamp: 1 }, { text: `${H} what is running?`, timestamp: 10 }],
      responseLog: [{ text: 'old answer', timestamp: 5 }, { text: 'Two sessions are running.', timestamp: 20 }],
    }));
    expect(replyAfter(entries, H)).toBe('Two sessions are running.');
  });

  it('never answers with what was said before the question', async () => {
    const entries = await readBrainEntries(card({
      promptHistory: [{ text: `${H} what is running?`, timestamp: 10 }],
      responseLog: [{ text: 'old answer', timestamp: 5 }],
    }));
    expect(replyAfter(entries, H)).toBeNull();
  });

  it('a prompt and an answer logged in the same millisecond stay in that order', async () => {
    const entries = await readBrainEntries(card({
      promptHistory: [{ text: `${H} hi`, timestamp: 10 }], responseLog: [{ text: 'Hello.', timestamp: 10 }],
    }));
    expect(replyAfter(entries, H)).toBe('Hello.');
  });

  it('a session with a transcript is still read from it', async () => {
    locate.mockResolvedValue({ cli: 'claude', path: '/t.jsonl' });
    claudePage.mockResolvedValue({ entries: [{ kind: 'user', text: `${H} hi` }, { kind: 'assistant', text: 'From the file.' }] });
    const entries = await readBrainEntries(card({ cliSource: 'claude', responseLog: [{ text: 'From the log.', timestamp: 99 }] }));
    expect(replyAfter(entries, H)).toBe('From the file.');
  });
});
