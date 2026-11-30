// test/forkParent.test.ts — forking a fork must never continue "the newest conversation in this folder".
import { describe, it, expect } from 'vitest';
import { forkParentIdOf as forkParent } from '../server/forkParent.js';

const ORIGIN = '11111111-2222-4333-8444-555555555555';
const OWN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const there = () => true;
const forkParentIdOf = (s: Parameters<typeof forkParent>[0], exists: (path: string) => boolean = there) => forkParent(s, exists);
const path = (id: string) => `/Users/x/.claude/projects/-w/${id}.jsonl`;
const fork = (over: object = {}) => ({ sessionId: 'term-1-a', isFork: true, sshCommand: `claude --resume '${ORIGIN}' --fork-session -n "Fork of A"`, ...over });

describe('forkParentIdOf', () => {
  it('is the session’s own id for a card with one', () => {
    expect(forkParentIdOf({ sessionId: ORIGIN })).toBe(ORIGIN);
    expect(forkParentIdOf(fork({ sessionId: OWN }))).toBe(OWN);
    expect(forkParentIdOf({ sessionId: ORIGIN, isFork: true, sshCommand: 'claude' })).toBe(ORIGIN);
  });
  it('is the resumed session for a restored card still keyed by its terminal', () => {
    expect(forkParentIdOf({ sessionId: 'term-1-a', launchResumeId: ORIGIN })).toBe(ORIGIN);
    expect(forkParentIdOf(fork({ launchResumeId: OWN }))).toBe(OWN);
  });
  it('leaves a card that is not a fork as it was', () => {
    expect(forkParentIdOf({ sessionId: 'term-1-a' })).toBe('term-1-a');
    expect(forkParentIdOf({ sessionId: 'pty-1', transcriptPath: path(OWN) })).toBe('pty-1');
  });
  it('is a fork’s own transcript when that is not its origin’s', () => {
    expect(forkParentIdOf(fork({ transcriptPath: path(OWN) }))).toBe(OWN);
    expect(forkParentIdOf(fork({ transcriptPath: path(OWN.toUpperCase()) }))).toBe(OWN);
  });
  it('is null when the fork’s own conversation is not known', () => {
    expect(forkParentIdOf(fork())).toBeNull();
    expect(forkParentIdOf(fork({ transcriptPath: '' }))).toBeNull();
    expect(forkParentIdOf(fork({ transcriptPath: path(ORIGIN) }))).toBeNull();
    expect(forkParentIdOf(fork({ transcriptPath: '/x/term-1-a.jsonl' }))).toBeNull();
  });
  it('is null for a fork whose line names no conversation', () => {
    expect(forkParentIdOf(fork({ sshCommand: 'claude --continue --fork-session', transcriptPath: path(OWN) }))).toBeNull();
  });
  it('reads the line from any field that holds it', () => {
    const line = `claude --model opus --resume ${ORIGIN} --fork-session`;
    for (const where of [{ startupCommand: line }, { sshCommand: line }, { sshConfig: { command: line } }]) {
      expect(forkParentIdOf(fork({ sshCommand: undefined, ...where, transcriptPath: path(ORIGIN) }))).toBeNull();
      expect(forkParentIdOf(fork({ sshCommand: undefined, ...where, transcriptPath: path(OWN) }))).toBe(OWN);
    }
  });
  it('takes the transcript of a restored fork that resumed its own conversation', () => {
    expect(forkParentIdOf(fork({ sshCommand: `claude --resume '${OWN}'`, transcriptPath: path(OWN) }))).toBe(OWN);
  });
  it('never trusts an id its own line forked from: a fork whose origin card is gone takes the origin’s id', () => {
    expect(forkParentIdOf(fork({ sessionId: ORIGIN }))).toBeNull();
    expect(forkParentIdOf(fork({ sessionId: ORIGIN, transcriptPath: path(ORIGIN) }))).toBeNull();
    expect(forkParentIdOf(fork({ sessionId: ORIGIN, transcriptPath: path(OWN) }))).toBe(OWN);
    expect(forkParentIdOf(fork({ launchResumeId: ORIGIN }))).toBeNull();
    expect(forkParentIdOf(fork({ sessionId: ORIGIN, sshCommand: 'claude --continue --fork-session' }))).toBeNull();
  });
  it('is null when a local fork’s transcript is not on disk; a remote one cannot be checked', () => {
    const gone = () => false;
    expect(forkParentIdOf(fork({ transcriptPath: path(OWN) }), gone)).toBeNull();
    expect(forkParentIdOf(fork({ transcriptPath: path(OWN), sshConfig: { host: 'localhost' } }), gone)).toBeNull();
    expect(forkParentIdOf(fork({ transcriptPath: path(OWN), sshConfig: { host: 'box' } }), gone)).toBe(OWN);
  });
  it('handles Codex forks', () => {
    const rollout = (id: string) => `/x/rollout-2026-12-01T10-00-00-${id}.jsonl`;
    const codex = (id: string) => fork({ sshCommand: `codex --no-daemon --no-alt-screen fork '${ORIGIN}'`, transcriptPath: rollout(id) });
    expect(forkParentIdOf(codex(OWN))).toBe(OWN);
    expect(forkParentIdOf(codex(ORIGIN))).toBeNull();
    expect(forkParentIdOf(fork({ sshCommand: 'codex fork --last', transcriptPath: rollout(OWN) }))).toBeNull();
  });
});
