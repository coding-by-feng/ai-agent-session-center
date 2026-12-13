// Claude's `/btw` from the phone (Dec 14 2026): a side question is asked WHILE Claude works, so it must not wait in
// the queue for the turn to end. Claude only; a waiting card still comes first (typed keys would answer it).
import { describe, expect, it } from 'vitest';
import { composerAction, isBtwText, type ComposerInput } from './composerAction';

const input = (extra: Partial<ComposerInput> = {}): ComposerInput => ({
  status: 'working', cli: 'claude', hasContent: true, spectator: false, card: null, macWindowOpen: true, ...extra,
});

describe('isBtwText', () => {
  it('is a Claude /btw with a question', () => {
    expect(isBtwText('/btw what does this regex do?', 'claude')).toBe(true);
    expect(isBtwText('  /btw\nwhy?', 'claude')).toBe(true);
  });
  it('is not a bare /btw, another command, prose, or Codex', () => {
    expect(isBtwText('/btw', 'claude')).toBe(false);
    expect(isBtwText('/btwx hi', 'claude')).toBe(false);
    expect(isBtwText('btw what is this', 'claude')).toBe(false);
    expect(isBtwText('/btw why?', 'codex')).toBe(false);
    expect(isBtwText('/btw why?', null)).toBe(false);
  });
});

describe('composerAction with a /btw', () => {
  it('asks at once while Claude works, instead of queueing', () => {
    const d = composerAction(input({ btw: true }));
    expect(d).toMatchObject({ action: 'send', label: 'Ask', canSend: true, holdAction: null });
    expect(composerAction(input()).action).toBe('queue');
  });
  it('asks at once ahead of waiting queue items too', () => {
    expect(composerAction(input({ status: 'waiting', queueWaiting: 2, btw: true }))).toMatchObject({ action: 'send', label: 'Ask' });
  });
  it('reads Ask when idle', () => {
    expect(composerAction(input({ status: 'waiting', btw: true }))).toMatchObject({ action: 'send', label: 'Ask' });
  });
  it('leaves a waiting card, a spectator and an ended session as they were', () => {
    expect(composerAction(input({ btw: true, card: { kind: 'permission' } })).action).toBe('deny-and-tell');
    expect(composerAction(input({ btw: true, spectator: true })).canSend).toBe(false);
    expect(composerAction(input({ btw: true, status: 'ended' })).canSend).toBe(false);
  });
});
