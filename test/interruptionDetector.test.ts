import { describe, it, expect, beforeEach } from 'vitest';
import {
  matchFault,
  scanChunk,
  clearFaultState,
  resetFaultStates,
} from '../server/interruptionDetector.js';

/** The exact banner Claude Code printed in the reported incident. */
const BANNER_529 =
  'API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment. If it persists, check';

describe('matchFault', () => {
  it('classifies Codex’s start-up failure as startup_failed, not network (Dec 11 2026)', () => {
    const m = matchFault('› Error: account/read failed: account/read failed: workspace routing discovery timed out (code -32603)\n');
    expect(m?.kind).toBe('startup_failed');
    expect(m?.line).toContain('account/read failed');
  });

  it('classifies the real 529 Overloaded banner as an api_error', () => {
    const m = matchFault(`\n⏺ ${BANNER_529}\nhttps://status.claude.com.\n`);
    expect(m?.kind).toBe('api_error');
    expect(m?.line).toContain('529');
  });

  it('matches through ANSI colour codes', () => {
    const m = matchFault('\x1b[33m● API Error: 500 Internal Server Error\x1b[0m\n');
    expect(m?.kind).toBe('api_error');
  });

  it('classifies rate limiting ahead of the generic api_error shape', () => {
    expect(matchFault('API Error: 429 Too Many Requests')?.kind).toBe('rate_limit');
    expect(matchFault('Rate limited by the provider, usage limit reached for this hour')?.kind).toBe(
      'rate_limit',
    );
  });

  it('tells a plan usage limit apart, in the words Claude Code and Codex print today', () => {
    // Claude Code 2.1.3xx (recorded in real transcripts, Nov 2026), drawn under its ⎿ gutter.
    const claude = matchFault("  ⎿  You've hit your 5-hour limit · resets 1:30pm (Pacific/Auckland)\n");
    expect(claude).toEqual({ kind: 'usage_limit', line: "⎿  You've hit your 5-hour limit · resets 1:30pm (Pacific/Auckland)" });
    expect(matchFault("You've hit your weekly limit · resets Nov 21 at 7pm (Pacific/Auckland)")?.kind).toBe('usage_limit');
    expect(matchFault("You’ve hit your session limit · resets 7pm (Pacific/Auckland)")?.kind).toBe('usage_limit');
    // Codex, and Claude Code's older wording.
    expect(matchFault('■ You\'ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again in 2 days 3 hours.')?.kind).toBe('usage_limit');
    expect(matchFault('Claude AI usage limit reached|1794920000')?.kind).toBe('usage_limit');
    expect(matchFault('You have hit your usage limit reached for this hour')?.kind).toBe('usage_limit');
  });

  it('does not take prose that quotes the limit message for the message itself', () => {
    expect(matchFault("● When a session prints You've hit your 5-hour limit, the rail shows an hourglass.")).toBeNull();
  });

  it('does not take a sketch, a table, a list or code that shows the limit message for the message itself (Jan 1 2027)', () => {
    // The first is the line that put "Limit reached" on a Codex card whose turn had finished normally.
    for (const line of [
      '| | * Claude usage limit reached         | |',
      '│ You\'ve hit your 5-hour limit · resets 1:30pm │',
      '| Claude usage limit reached | Email the customer |',
      '- Claude usage limit reached',
      '* You\'ve hit your weekly limit',
      '"You\'ve hit your usage limit."',
      '> Claude usage limit reached',
      '⏺ Claude usage limit reached emails go to the order\'s customer.',
      'Subject: Claude usage limit reached',
      '│ API Error: 529 Overloaded │ retried │',
    ]) expect(matchFault(line), line).toBeNull();
    // The CLIs' own lines, whatever gutter they draw.
    for (const line of ['■ You\'ve hit your usage limit. Try again at 11:04 AM.', '⏺ You\'ve hit your Fable limit · resets 10am', '● Claude usage limit reached', 'Claude usage limit reached. Your limit will reset at 7pm.']) {
      expect(matchFault(line)?.kind, line).toBe('usage_limit');
    }
  });

  it('classifies connection failures as network', () => {
    expect(matchFault('Connection error. Retrying...')?.kind).toBe('network');
    expect(matchFault('  fetch failed  ')?.kind).toBe('network');
    expect(matchFault('read ECONNRESET')?.kind).toBe('network');
  });

  it('returns null for ordinary output', () => {
    expect(matchFault('✓ 42 tests passed\n$ ')).toBeNull();
    expect(matchFault('')).toBeNull();
    expect(matchFault(null)).toBeNull();
  });

  it('ignores a long prose line that merely mentions an error code', () => {
    const prose =
      'The retry helper in src/net/client.ts wraps every outbound call so that a transient ' +
      'API Error: 529 from the upstream provider is retried with exponential backoff and jitter, ' +
      'instead of surfacing the raw failure to the caller directly.';
    expect(prose.length).toBeGreaterThan(200);
    expect(matchFault(prose)).toBeNull();
  });

  it('returns the most recent banner when a chunk holds several', () => {
    const m = matchFault('API Error: 500 oops\nsome work\nConnection error\n');
    expect(m?.kind).toBe('network');
  });
});

describe('scanChunk', () => {
  beforeEach(() => resetFaultStates());

  it('reports a fault exactly once — the redraw of the same banner is silent', () => {
    expect(scanChunk('t1', `⏺ ${BANNER_529}\n`, 1000)?.kind).toBe('api_error');
    // TUI repaints the same screen a moment later.
    expect(scanChunk('t1', `⏺ ${BANNER_529}\n`, 2000)).toBeNull();
    expect(scanChunk('t1', `⏺ ${BANNER_529}\n`, 30_000)).toBeNull();
  });

  it('does not re-fire from carried-over text once the dedupe window lapses', () => {
    expect(scanChunk('t1', `⏺ ${BANNER_529}\n`, 1000)?.kind).toBe('api_error');
    // Unrelated output long after the banner: the carry was dropped on report,
    // so there is nothing left to re-match even though dedupe has expired.
    expect(scanChunk('t1', 'npm test\n', 200_000)).toBeNull();
  });

  it('matches a banner split across two PTY reads', () => {
    expect(scanChunk('t1', 'API Err', 1000)).toBeNull();
    expect(scanChunk('t1', 'or: 529 Overloaded\n', 1001)?.kind).toBe('api_error');
  });

  it('reports a genuinely new fault after the dedupe window', () => {
    expect(scanChunk('t1', 'Connection error\n', 1000)?.kind).toBe('network');
    expect(scanChunk('t1', 'Connection error\n', 1000 + 61_000)?.kind).toBe('network');
  });

  it('reports a different banner immediately, without waiting out the dedupe', () => {
    expect(scanChunk('t1', 'Connection error\n', 1000)?.kind).toBe('network');
    expect(scanChunk('t1', `${BANNER_529}\n`, 1500)?.kind).toBe('api_error');
  });

  it('keeps per-terminal state isolated', () => {
    expect(scanChunk('t1', 'fetch failed\n', 1000)?.kind).toBe('network');
    expect(scanChunk('t2', 'fetch failed\n', 1000)?.kind).toBe('network');
  });

  it('forgets state on clearFaultState so a reused id starts clean', () => {
    expect(scanChunk('t1', 'fetch failed\n', 1000)?.kind).toBe('network');
    clearFaultState('t1');
    expect(scanChunk('t1', 'fetch failed\n', 1200)?.kind).toBe('network');
  });

  it('ignores empty chunks', () => {
    expect(scanChunk('t1', '', 1000)).toBeNull();
  });
});
