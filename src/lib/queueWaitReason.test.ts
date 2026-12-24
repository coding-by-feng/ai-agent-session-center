import { describe, it, expect } from 'vitest';
import { queueWaitReason, type QueueWaitInput } from './queueWaitReason';

const once = (disabled = false, id = 1) => ({ id, type: 'once' as const, disabled });
const base: QueueWaitInput = {
  items: [once(), once(true)],
  autoSend: true,
  automationPaused: false,
  held: false,
  sessionStatus: 'working',
  agent: 'Claude',
  noSender: false,
};

describe('queueWaitReason', () => {
  it('mid-turn: the next prompt goes when the agent finishes (the Nov 28 2026 screenshot)', () => {
    expect(queueWaitReason(base)).toEqual({ kind: 'busy', text: 'Sends the next prompt when Claude finishes this turn.' });
    expect(queueWaitReason({ ...base, sessionStatus: 'prompting' })?.kind).toBe('busy');
  });

  it('an agent it has no name for is "the agent"', () => {
    expect(queueWaitReason({ ...base, agent: null })?.text).toBe('Sends the next prompt when the agent finishes this turn.');
  });

  it('ready to send: no line; an open question is said on the first prompt', () => {
    for (const s of ['waiting', 'idle', 'input', 'approval']) expect(queueWaitReason({ ...base, sessionStatus: s }), s).toBeNull();
  });

  describe('what the Mac answered when it was asked for the next prompt', () => {
    const asked = { ...base, items: [once()], sessionStatus: 'waiting' };
    const refused = { kind: 'refused', text: 'Claude isn’t running in this session’s terminal' };

    it('is said while that prompt is still in the queue', () => {
      const block = { itemId: 1, why: 'no-agent' as const };
      expect(queueWaitReason({ ...asked, block })).toEqual(refused);
      expect(queueWaitReason({ ...asked, agent: null, block })?.text).toBe('The agent isn’t running in this session’s terminal');
      expect(queueWaitReason({ ...asked, block: { itemId: 9, why: 'no-agent' } })).toBeNull();
      expect(queueWaitReason({ ...asked, items: [once(true), once(false, 2)], block })).toBeNull();
    });

    it('for a loop that is due, and for a prompt a person sent with Auto-send off', () => {
      const block = { itemId: 1, why: 'no-agent' as const };
      expect(queueWaitReason({ ...asked, items: [{ id: 1, type: 'loop' }], block })).toEqual(refused);
      expect(queueWaitReason({ ...asked, autoSend: false, block })).toEqual(refused);
    });

    it('not what the prompt says itself, nor what is over in a moment', () => {
      for (const why of ['question', 'photo', 'busy'] as const) expect(queueWaitReason({ ...asked, block: { itemId: 1, why } })).toBeNull();
      const items = [{ ...once(), send: { id: 'a', state: 'not-taken' as const, at: 1 } }];
      expect(queueWaitReason({ ...asked, items, block: { itemId: 1, why: 'no-agent' } })).toBeNull();
    });

    it('comes after the reasons a person can see coming', () => {
      const block = { itemId: 1, why: 'no-agent' as const };
      expect(queueWaitReason({ ...base, block })?.kind).toBe('busy');
      expect(queueWaitReason({ ...asked, noSender: true, block })?.kind).toBe('no-sender');
      expect(queueWaitReason({ ...asked, automationPaused: true, block })).toBeNull();
      expect(queueWaitReason({ ...asked, held: true, block })).toBeNull();
    });
  });

  it('every prompt switched off says so, whatever the session is doing', () => {
    const items = [once(true), once(true), once(true)];
    for (const s of ['working', 'waiting']) {
      expect(queueWaitReason({ ...base, items, sessionStatus: s })).toEqual({
        kind: 'all-off',
        text: 'All 3 prompts are switched off. Turn one on (⏻) to send it.',
      });
    }
    expect(queueWaitReason({ ...base, items: [once(true)] })?.text).toBe('The prompt is switched off. Turn it on (⏻) to send it.');
  });

  it('a phone app with no Mac window to send comes first', () => {
    expect(queueWaitReason({ ...base, noSender: true })).toEqual({
      kind: 'no-sender',
      text: 'Nothing sends until AASC is open on the Mac: the Mac sends queued prompts, not the phone.',
    });
    expect(queueWaitReason({ ...base, noSender: true, sessionStatus: 'waiting' })?.kind).toBe('no-sender');
  });

  it('stays quiet where another notice already speaks, or there is nothing to send', () => {
    expect(queueWaitReason({ ...base, autoSend: false })).toBeNull();
    expect(queueWaitReason({ ...base, automationPaused: true })).toBeNull();
    expect(queueWaitReason({ ...base, held: true })).toBeNull();
    expect(queueWaitReason({ ...base, items: [] })).toBeNull();
    // A Loop or Schedule item brings the automation status row, which covers the wait.
    expect(queueWaitReason({ ...base, items: [once(), { id: 2, type: 'loop' as const, disabled: false }] })).toBeNull();
    // Ended or unknown: nothing to promise.
    expect(queueWaitReason({ ...base, sessionStatus: 'ended' })).toBeNull();
  });
});
