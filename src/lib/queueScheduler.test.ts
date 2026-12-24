import { describe, it, expect } from 'vitest';
import {
  pickNext,
  advanceAfterFire,
  advanceBlockedLoops,
  chainGateDecision,
  onceGateDecision,
  isGateAtRest,
  latestSessionStartAt,
  isCompactCommand,
  NO_WORK_FALLBACK_MS,
  NO_WORK_FALLBACK_NO_AUTOENTER_MS,
  LOCAL_COMMAND_RELEASE_MS,
  LOCAL_COMMAND_FLUSH_SETTLE_MS,
  localCommandFlush,
  resolveNoWorkFallbackMs,
  applyTypeDefaults,
  itemType,
  getActiveStep,
  holdsForRest,
  hasChain,
  isBeforeDailyStart,
  isExecuting,
  isInExcludeWindow,
  isItemInQuietHours,
  totalChainSteps,
  currentChainStep,
  queueHoldReason,
  SUBAGENT_HOLD_MAX_IDLE_MS,
  trackStatus,
  statusSettled,
  STATUS_SETTLE_MS,
  pickWhileHeld,
} from './queueScheduler';
import type { ChainStep, ExcludeWindow, QueueItem } from '@/stores/queueStore';

/** Build a unix-ms timestamp for "today at HH:MM" in local time. */
function todayAt(hour: number, minute: number): number {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
}

function win(id: number, start: string, end: string): ExcludeWindow {
  return { id, startHHMM: start, endHHMM: end };
}

function step(id: number, text: string): ChainStep {
  return { id, text };
}

function mkItem(p: Partial<QueueItem>): QueueItem {
  return {
    id: p.id ?? 1,
    sessionId: 'sess',
    text: p.text ?? 'hello',
    position: p.position ?? 0,
    createdAt: p.createdAt ?? 0,
    ...p,
  };
}

describe('queueScheduler', () => {
  describe('itemType', () => {
    it('defaults to once when type missing', () => {
      expect(itemType(mkItem({}))).toBe('once');
    });
    it('respects explicit type', () => {
      expect(itemType(mkItem({ type: 'loop', intervalMs: 60_000 }))).toBe('loop');
    });
  });

  describe('chainGateDecision', () => {
    const FALLBACK = 12_000;
    // args: (gate, pickId, atRest, sessionSendable, now, fallbackMs)

    it('fires when there is no gate (not mid-chain or gate lost)', () => {
      expect(chainGateDecision(undefined, 7, true, true, 1000, FALLBACK)).toBe('fire');
    });

    it('fires when the gate guards a different item', () => {
      const gate = { itemId: 99, sawWork: false, openedAt: 0 };
      expect(chainGateDecision(gate, 7, true, true, 1000, FALLBACK)).toBe('fire');
    });

    it('holds during the stale-status window (sendable, work not yet seen)', () => {
      // Just sent the prior step; status still reads sendable but the hook
      // hasn't flipped it to working yet. Must NOT fire the next step.
      const gate = { itemId: 7, sawWork: false, openedAt: 1000 };
      expect(chainGateDecision(gate, 7, true, true, 1500, FALLBACK)).toBe('hold');
    });

    it('holds while the prior step is still running (working, not at rest)', () => {
      const gate = { itemId: 7, sawWork: true, openedAt: 1000 };
      // atRest=false (status='working'), sendable=false
      expect(chainGateDecision(gate, 7, false, false, 5000, FALLBACK)).toBe('hold');
    });

    it('fires once work was seen and the session reaches waiting (Stop)', () => {
      const gate = { itemId: 7, sawWork: true, openedAt: 1000 };
      // atRest=true (status='waiting'), sendable=true
      expect(chainGateDecision(gate, 7, true, true, 5000, FALLBACK)).toBe('fire');
    });

    it('HOLDS on decayed idle — a busy step that auto-idled is not done', () => {
      const gate = { itemId: 7, sawWork: true, openedAt: 1000 };
      // status='idle' → sendable=true but atRest=false. Long task that the
      // 3-min working→idle timeout flipped to idle must NOT release, even far
      // past the no-work fallback window.
      expect(chainGateDecision(gate, 7, false, true, 1_000_000, FALLBACK)).toBe('hold');
    });

    it('HOLDS on input — the running agent is asking the user, not finished', () => {
      const gate = { itemId: 7, sawWork: true, openedAt: 1000 };
      // status='input' → sendable=true, atRest=false
      expect(chainGateDecision(gate, 7, false, true, 5000, FALLBACK)).toBe('hold');
    });

    it('fires via the no-work fallback for a step that never goes busy', () => {
      const gate = { itemId: 7, sawWork: false, openedAt: 1000 };
      // Local slash command (e.g. /clear): never observed busy, stays sendable.
      // atRest=false the whole time; only the fallback can release it.
      expect(chainGateDecision(gate, 7, false, true, 1000 + FALLBACK, FALLBACK)).toBe('fire');
      // One ms short of the fallback → still holding.
      expect(chainGateDecision(gate, 7, false, true, 1000 + FALLBACK - 1, FALLBACK)).toBe('hold');
    });

    it('no fallback escape once work was seen (waits strictly for Stop)', () => {
      const gate = { itemId: 7, sawWork: true, openedAt: 1000 };
      // Even way past the fallback, a real running turn (working) must hold.
      expect(chainGateDecision(gate, 7, false, false, 1000 + FALLBACK * 100, FALLBACK)).toBe('hold');
    });

    // The manual override is the ⚡ NOW button pressed on a row that is ALREADY
    // mid-chain. Both hold branches below are unreachable by the user otherwise:
    // the gate only opens on a signal the CLI has to produce, and if that signal
    // never comes the row just sits at "step N/M" with no way out.
    it('a manual override releases a gate stuck in the unacknowledged window', () => {
      // The reported bug: step 1 was typed into the CLI input and the user
      // deleted it by hand, so no hook ever acknowledged it. sawWork stays false
      // and the session sits sendable → held for the whole fallback window.
      const gate = { itemId: 7, sawWork: false, openedAt: 1000 };
      expect(chainGateDecision(gate, 7, true, true, 1500, FALLBACK)).toBe('hold');
      expect(chainGateDecision(gate, 7, true, true, 1500, FALLBACK, undefined, true)).toBe('fire');
    });

    it('a manual override releases a gate that saw work but never reached Stop', () => {
      // working → auto-idle decay: `atRest` never becomes true and this branch
      // has NO time fallback, so the row is parked indefinitely.
      const gate = { itemId: 7, sawWork: true, openedAt: 1000 };
      expect(chainGateDecision(gate, 7, false, true, 1_000_000, FALLBACK)).toBe('hold');
      expect(
        chainGateDecision(gate, 7, false, true, 1_000_000, FALLBACK, undefined, true),
      ).toBe('fire');
    });

    it('override defaults to false — normal gating is unchanged', () => {
      const gate = { itemId: 7, sawWork: false, openedAt: 1000 };
      expect(chainGateDecision(gate, 7, true, true, 1500, FALLBACK, 900, false)).toBe('hold');
    });
  });

  describe('onceGateDecision (sequential once dispatch)', () => {
    const FALLBACK = 12_000;
    // args: (gate, atRest, sessionSendable, now, fallbackMs)

    it('fires when there is no gate (first once, nothing pending before it)', () => {
      expect(onceGateDecision(undefined, true, true, 1000, FALLBACK)).toBe('fire');
    });

    it('holds in the stale-status window right after the prior once was sent', () => {
      // once#1 just sent; status still reads sendable but work has not begun.
      const gate = { sawWork: false, openedAt: 1000 };
      expect(onceGateDecision(gate, true, true, 1500, FALLBACK)).toBe('hold');
    });

    it('holds while the prior once is still running (working)', () => {
      const gate = { sawWork: true, openedAt: 1000 };
      expect(onceGateDecision(gate, false, false, 5000, FALLBACK)).toBe('hold');
    });

    it('fires the next once only after the prior one reaches waiting (Stop)', () => {
      const gate = { sawWork: true, openedAt: 1000 };
      expect(onceGateDecision(gate, true, true, 5000, FALLBACK)).toBe('fire');
    });

    it('HOLDS on decayed idle — a long once task that auto-idled is not done', () => {
      const gate = { sawWork: true, openedAt: 1000 };
      // status='idle' → sendable but atRest=false; must not release the next once.
      expect(onceGateDecision(gate, false, true, 1_000_000, FALLBACK)).toBe('hold');
    });

    it('fires via the no-work fallback for an instant no-op once', () => {
      const gate = { sawWork: false, openedAt: 1000 };
      expect(onceGateDecision(gate, false, true, 1000 + FALLBACK, FALLBACK)).toBe('fire');
      expect(onceGateDecision(gate, false, true, 1000 + FALLBACK - 1, FALLBACK)).toBe('hold');
    });

    // --- Event-driven acceptance (lastActivityAt) ---------------------------
    // `sawWork` is sampled by a 1Hz setInterval, so a prompt whose whole
    // busy phase falls between two ticks is never observed and the gate has to
    // rely on the time fallback. `session.lastActivityAt` is stamped by the
    // server on EVERY hook event (server/sessionStore.ts:594), so it advances
    // on the CLI's own UserPromptSubmit and cannot be missed between ticks.

    it('treats an advanced lastActivityAt as acceptance even if sawWork was never sampled', () => {
      // once#1 sent at t=1000 with lastActivityAt=900. The CLI accepted it
      // (UserPromptSubmit stamped activity=1200) and finished inside one tick,
      // so no tick ever saw a busy status. Session is back at 'waiting'.
      const gate = { sawWork: false, openedAt: 1000, activityAtOpen: 900 };
      expect(onceGateDecision(gate, true, true, 2000, FALLBACK, 1200)).toBe('fire');
    });

    it('holds when lastActivityAt advanced but the session is still working', () => {
      // Accepted (activity moved) but not yet at rest — must not stack.
      const gate = { sawWork: false, openedAt: 1000, activityAtOpen: 900 };
      expect(onceGateDecision(gate, false, false, 2000, FALLBACK, 1200)).toBe('hold');
    });

    // --- The reported bug ---------------------------------------------------
    // Screenshot: "Compacting conversation… 1m 9s" while three once items were
    // queued. Compaction emits NO hooks, so AASC's status stays stale at
    // 'waiting' (sendable) and lastActivityAt never moves. Under the old 12s
    // fallback the gate released twice and all three prompts were dumped into
    // the CLI's own input queue.
    //
    // Uses the REAL shipped constant, not a local copy: the defect was the
    // VALUE of NO_WORK_FALLBACK_MS, so a test with its own fallback would have
    // passed against the buggy build.
    it('REGRESSION: holds through a long hook-less compaction instead of stacking', () => {
      const gate = { sawWork: false, openedAt: 1000, activityAtOpen: 900 };
      const duringCompaction = 1000 + 70_000; // the observed 1m9s compaction
      // Status reads sendable ('waiting') and activity is frozen at 900.
      expect(
        onceGateDecision(gate, true, true, duringCompaction, NO_WORK_FALLBACK_MS, 900),
      ).toBe('hold');
    });

    it('keeps the real fallback longer than a realistic hook-less compaction', () => {
      // Guards the constant itself — the 12s original was shorter than a
      // routine /compact, which is precisely what broke sequential dispatch.
      expect(NO_WORK_FALLBACK_MS).toBeGreaterThan(120_000);
    });

    it('still escapes if the CLI never acknowledges at all (true no-op safety net)', () => {
      const gate = { sawWork: false, openedAt: 1000, activityAtOpen: 900 };
      // Activity NEVER moves and the whole fallback window elapses.
      expect(
        onceGateDecision(gate, false, true, 1000 + FALLBACK, FALLBACK, 900),
      ).toBe('fire');
    });

    it('does not treat a STALE activity stamp as acceptance', () => {
      // lastActivityAt older than the gate (e.g. the last Stop before we sent)
      // must not be mistaken for the CLI accepting this prompt.
      const gate = { sawWork: false, openedAt: 1000, activityAtOpen: 900 };
      expect(onceGateDecision(gate, true, true, 2000, FALLBACK, 900)).toBe('hold');
      expect(onceGateDecision(gate, true, true, 2000, FALLBACK, 800)).toBe('hold');
    });
  });

  describe('resolveNoWorkFallbackMs', () => {
    it('uses the short fallback when autoEnter is on', () => {
      expect(resolveNoWorkFallbackMs(true)).toBe(NO_WORK_FALLBACK_MS);
    });

    it('uses the long fallback when autoEnter is off', () => {
      expect(resolveNoWorkFallbackMs(false)).toBe(NO_WORK_FALLBACK_NO_AUTOENTER_MS);
    });

    it('keeps the autoEnter-off fallback meaningfully longer than the normal one', () => {
      // Guards the constants' own relationship — collapsing them back together
      // silently reopens the concatenation bug below without touching a
      // single line of gate logic.
      expect(NO_WORK_FALLBACK_NO_AUTOENTER_MS).toBeGreaterThan(NO_WORK_FALLBACK_MS * 3);
    });

    // --- The reported bug ----------------------------------------------------
    // Screenshot: autoEnter OFF, four queued items each auto-typed into the
    // terminal's input line but never submitted (Enter is the human's job with
    // autoEnter off) — they concatenated into one unsendable string, because
    // each item's send had been treated as an unacknowledged no-op and the once
    // gate released the next one on top of it. The trigger was passing the same
    // 5-minute NO_WORK_FALLBACK_MS regardless of autoEnter: with it off, NEITHER
    // acceptance signal (sawWork, lastActivityAt) can ever fire until the human
    // actually presses Enter, so a routine review pause looks identical to a
    // true no-op and released the gate far too early.
    //
    // Uses the REAL shipped constants, not local copies — the defect was in
    // which constant the call site chose, so a test with its own fallback
    // value would have passed against the buggy build.
    it('REGRESSION: does not release a once-gate during a normal autoEnter-off review pause', () => {
      const gate = { sawWork: false, openedAt: 0 };
      const twentyMinutesLater = 20 * 60_000; // past the old 5-min fallback, well under 30-min
      // Without the fix, the call site always passed NO_WORK_FALLBACK_MS here —
      // which WOULD already have released by 20 minutes. Demonstrate that explicitly:
      expect(onceGateDecision(gate, true, true, twentyMinutesLater, NO_WORK_FALLBACK_MS)).toBe('fire');
      // With autoEnter correctly resolved, the same tick still holds.
      expect(
        onceGateDecision(gate, true, true, twentyMinutesLater, resolveNoWorkFallbackMs(false)),
      ).toBe('hold');
    });

    it('REGRESSION: does not release a chain-gate during a normal autoEnter-off review pause', () => {
      const gate = { itemId: 7, sawWork: false, openedAt: 0 };
      const twentyMinutesLater = 20 * 60_000;
      expect(
        chainGateDecision(gate, 7, true, true, twentyMinutesLater, NO_WORK_FALLBACK_MS),
      ).toBe('fire');
      expect(
        chainGateDecision(gate, 7, true, true, twentyMinutesLater, resolveNoWorkFallbackMs(false)),
      ).toBe('hold');
    });

    it('still escapes an abandoned autoEnter-off item once the long fallback truly elapses', () => {
      // The fallback exists to keep the queue from stalling forever, not to
      // hold indefinitely — confirm it still eventually fires.
      const gate = { sawWork: false, openedAt: 0 };
      expect(
        onceGateDecision(gate, true, true, NO_WORK_FALLBACK_NO_AUTOENTER_MS, resolveNoWorkFallbackMs(false)),
      ).toBe('fire');
    });

    // --- A silent local command (`/effort <level>`) ----------------------------
    // Probed against Claude Code 2.1.296 in a throwaway tmux session with a hook
    // on every event: three `/effort` commands produced ZERO hook events (only the
    // launch SessionStart and the closing SessionEnd). So neither acceptance
    // signal can ever fire for such a step and the gate looked exactly like an
    // unacknowledged no-op — holding the next step for the full 5 minutes.
    // --- The flush Enter before a silent local command's gate releases --------
    // Oct 20 2026: the queue typed `/effort xhigh` + Enter ~3 s after a Stop; Claude did not
    // take that Enter, and nothing could tell (no hook either way). The gate released blind
    // 3 s later and typed the next prompt onto the same line; Claude ran the `/effort` and
    // the prompt was lost. So before releasing, the scheduler presses Enter once more: an
    // empty input box ignores it, a command still sitting there is submitted.
    describe('localCommandFlush', () => {
      const gate = (over: Record<string, unknown> = {}) => ({
        localCommand: true, sawWork: false, openedAt: 0, activityAtOpen: 100, ...over,
      });
      const seen = (over: Record<string, unknown> = {}) => ({
        status: 'waiting', autoEnter: true, now: LOCAL_COMMAND_RELEASE_MS, activityAt: 100, ...over,
      });

      it('presses Enter once when the release window is reached, before anything else is typed', () => {
        expect(localCommandFlush(gate(), seen())).toBe('flush');
        expect(localCommandFlush(gate(), seen({ status: 'idle' }))).toBe('flush');
      });

      it('not before the release window', () => {
        expect(localCommandFlush(gate(), seen({ now: LOCAL_COMMAND_RELEASE_MS - 1 }))).toBe('none');
      });

      it('then holds while the CLI takes it in, and lets the gate release after that', () => {
        const flushed = gate({ flushedAt: 5_000 });
        expect(localCommandFlush(flushed, seen({ now: 5_000 + LOCAL_COMMAND_FLUSH_SETTLE_MS - 1 }))).toBe('settling');
        expect(localCommandFlush(flushed, seen({ now: 5_000 + LOCAL_COMMAND_FLUSH_SETTLE_MS }))).toBe('none');
      });

      it('never with Auto-Enter off: the human submits, an Enter of ours would send their draft', () => {
        expect(localCommandFlush(gate(), seen({ autoEnter: false }))).toBe('none');
      });

      it('never into a question or approval dialog, where Enter picks an option', () => {
        for (const status of ['input', 'approval', 'working', 'prompting']) {
          expect(localCommandFlush(gate(), seen({ status }))).toBe('none');
        }
      });

      it('not when a hook acknowledged the step (it was taken; the gate waits for its Stop as usual)', () => {
        expect(localCommandFlush(gate(), seen({ activityAt: 101 }))).toBe('none');
        expect(localCommandFlush(gate({ sawWork: true }), seen())).toBe('none');
      });

      it('only for a silent local command gate, and only with a gate', () => {
        expect(localCommandFlush(gate({ localCommand: false }), seen())).toBe('none');
        expect(localCommandFlush(undefined, seen())).toBe('none');
      });

      it('settles long enough for the TUI to answer, briefly enough not to stall the queue', () => {
        expect(LOCAL_COMMAND_FLUSH_SETTLE_MS).toBeGreaterThanOrEqual(1_000);
        expect(LOCAL_COMMAND_FLUSH_SETTLE_MS).toBeLessThanOrEqual(3_000);
      });
    });

    describe('a silent local command', () => {
      it('gets the short release when autoEnter is on', () => {
        expect(resolveNoWorkFallbackMs(true, true)).toBe(LOCAL_COMMAND_RELEASE_MS);
      });

      it('is a few seconds, nowhere near the 5-minute no-op fallback', () => {
        expect(LOCAL_COMMAND_RELEASE_MS).toBeGreaterThanOrEqual(1_000);
        expect(LOCAL_COMMAND_RELEASE_MS).toBeLessThanOrEqual(10_000);
        expect(LOCAL_COMMAND_RELEASE_MS).toBeLessThan(NO_WORK_FALLBACK_MS);
      });

      it('NEVER shortens the autoEnter-off fallback: nothing was submitted, so quiet proves nothing', () => {
        // Same concatenation hazard as the review-pause regression above — the
        // text is only typed, the human decides when (or whether) to press Enter.
        expect(resolveNoWorkFallbackMs(false, true)).toBe(NO_WORK_FALLBACK_NO_AUTOENTER_MS);
      });

      it('leaves every ordinary step on its existing fallback', () => {
        expect(resolveNoWorkFallbackMs(true, false)).toBe(NO_WORK_FALLBACK_MS);
        expect(resolveNoWorkFallbackMs(true)).toBe(NO_WORK_FALLBACK_MS);
        expect(resolveNoWorkFallbackMs(false, false)).toBe(NO_WORK_FALLBACK_NO_AUTOENTER_MS);
      });

      it('REGRESSION: releases the next chain step seconds after `/effort`, not minutes', () => {
        const gate = { itemId: 7, sawWork: false, openedAt: 0, activityAtOpen: 900 };
        const sendable = true;
        const ms = resolveNoWorkFallbackMs(true, true);
        // The CLI is quiet: lastActivityAt never moved past what the gate sampled.
        expect(chainGateDecision(gate, 7, true, sendable, ms - 1, ms, 900)).toBe('hold');
        expect(chainGateDecision(gate, 7, true, sendable, ms, ms, 900)).toBe('fire');
        // Without the carve-out the same quiet gate is still holding after a minute.
        expect(
          chainGateDecision(gate, 7, true, sendable, 60_000, resolveNoWorkFallbackMs(true, false), 900),
        ).toBe('hold');
      });

      it('does not release while the session is busy', () => {
        const gate = { itemId: 7, sawWork: false, openedAt: 0 };
        expect(
          chainGateDecision(gate, 7, false, false, 60_000, resolveNoWorkFallbackMs(true, true)),
        ).toBe('hold');
      });

      it('releases a once-gate after a lone `/effort` item the same way', () => {
        const gate = { sawWork: false, openedAt: 0 };
        const ms = resolveNoWorkFallbackMs(true, true);
        expect(onceGateDecision(gate, true, true, ms - 1, ms)).toBe('hold');
        expect(onceGateDecision(gate, true, true, ms, ms)).toBe('fire');
      });
    });
  });

  describe('pickNext priority rules', () => {
    it('drains once items first when session is waiting', () => {
      const items = [
        mkItem({ id: 10, type: 'loop', intervalMs: 60_000, nextFireAt: 0 }),
        mkItem({ id: 11, type: 'once' }),
        mkItem({ id: 12, type: 'schedule', runAt: 0, nextFireAt: 0 }),
      ];
      expect(pickNext(items, 1000, true, true)?.id).toBe(11);
    });

    it('returns null while session is busy when the only items are once (once needs sessionWaiting)', () => {
      const items = [mkItem({ id: 11, type: 'once' })];
      expect(pickNext(items, 1000, false, true)).toBeNull();
    });

    it('falls through to loop/schedule when session is busy AND idleGuard=false, even with a once item present', () => {
      const items = [
        mkItem({ id: 11, type: 'once' }),
        mkItem({ id: 12, type: 'loop', intervalMs: 60_000, nextFireAt: 0 }),
      ];
      // Session is NOT waiting, idleGuard is OFF — loop item with idleGuard=false
      // must still fire instead of being starved behind the stuck once.
      expect(pickNext(items, 5000, false, false)?.id).toBe(12);
    });

    it('once item still wins when session IS waiting, even if loop is also due', () => {
      const items = [
        mkItem({ id: 11, type: 'once' }),
        mkItem({ id: 12, type: 'loop', intervalMs: 60_000, nextFireAt: 0 }),
      ];
      expect(pickNext(items, 5000, true, true)?.id).toBe(11);
    });

    it('selects earliest-due loop/schedule when no once items', () => {
      const items = [
        mkItem({ id: 10, type: 'loop', intervalMs: 60_000, nextFireAt: 5_000 }),
        mkItem({ id: 11, type: 'schedule', runAt: 1_000, nextFireAt: 1_000 }),
      ];
      expect(pickNext(items, 10_000, true, true)?.id).toBe(11);
    });

    it('skips loop/schedule items that are not yet due', () => {
      const items = [mkItem({ id: 11, type: 'schedule', runAt: 5_000, nextFireAt: 5_000 })];
      expect(pickNext(items, 1_000, true, true)).toBeNull();
    });

    it('idleGuard=true blocks loop/schedule while session is busy', () => {
      const items = [mkItem({ id: 11, type: 'schedule', runAt: 0, nextFireAt: 0 })];
      expect(pickNext(items, 10_000, false, true)).toBeNull();
    });

    it('idleGuard=false allows loop/schedule to fire while busy', () => {
      const items = [mkItem({ id: 11, type: 'schedule', runAt: 0, nextFireAt: 0 })];
      expect(pickNext(items, 10_000, false, false)?.id).toBe(11);
    });
  });

  describe('advanceAfterFire', () => {
    it('removes once items', () => {
      expect(advanceAfterFire(mkItem({ type: 'once' }), 100).action).toBe('remove');
    });
    it('reschedules loop items by intervalMs and increments totalFires', () => {
      const item = mkItem({ type: 'loop', intervalMs: 1000, totalFires: 2 });
      const result = advanceAfterFire(item, 50_000);
      expect(result.action).toBe('reschedule');
      if (result.action !== 'reschedule') throw new Error('unreachable');
      expect(result.patch.nextFireAt).toBe(51_000);
      expect(result.patch.lastFiredAt).toBe(50_000);
      expect(result.patch.totalFires).toBe(3);
    });
    it('keeps a loop alive (reschedule with clamped 60s interval) when intervalMs is missing', () => {
      const r = advanceAfterFire(mkItem({ type: 'loop' }), 100);
      // A loop the user explicitly enabled must NEVER be silently deleted just
      // because its interval is missing — it self-heals to the 60s default.
      expect(r.action).toBe('reschedule');
      if (r.action !== 'reschedule') throw new Error('unreachable');
      expect(r.patch.intervalMs).toBe(60_000);
      expect(r.patch.nextFireAt).toBe(100 + 60_000);
    });
    it('keeps a loop alive when intervalMs is zero or negative (heals to 60s)', () => {
      for (const bad of [0, -5, Number.NaN]) {
        const r = advanceAfterFire(mkItem({ type: 'loop', intervalMs: bad }), 100);
        expect(r.action).toBe('reschedule');
        if (r.action !== 'reschedule') throw new Error('unreachable');
        expect(r.patch.intervalMs).toBe(60_000);
      }
    });
    it('removes one-shot schedule items', () => {
      expect(advanceAfterFire(mkItem({ type: 'schedule', runAt: 5 }), 100).action).toBe('remove');
    });
  });

  describe('applyTypeDefaults', () => {
    const base = {
      id: 1,
      sessionId: 's',
      text: 'x',
      position: 0,
      createdAt: 0,
    };
    it('forces nextFireAt=0 for once', () => {
      const out = applyTypeDefaults(base, 'once', {});
      expect(out.nextFireAt).toBe(0);
      expect(out.type).toBe('once');
    });
    it('falls back to 60s interval for loop when intervalMs missing', () => {
      const out = applyTypeDefaults(base, 'loop', {});
      expect(out.intervalMs).toBe(60_000);
      expect(out.nextFireAt).toBeGreaterThan(0);
    });
    it('sets nextFireAt=runAt for schedule', () => {
      const out = applyTypeDefaults(base, 'schedule', { runAt: 999_999 });
      expect(out.runAt).toBe(999_999);
      expect(out.nextFireAt).toBe(999_999);
    });
  });

  // -----------------------------------------------------------------
  // Chain (before/main/after) execution
  // -----------------------------------------------------------------

  describe('chain execution', () => {
    const loopWithChain = (): QueueItem =>
      mkItem({
        id: 100,
        type: 'loop',
        intervalMs: 60_000,
        nextFireAt: 0,
        text: 'main prompt',
        beforeChain: [step(1, '/context'), step(2, 'git status')],
        afterChain: [step(3, '/compact')],
      });

    it('getActiveStep returns the first before step when item is idle and has a before-chain', () => {
      const it = loopWithChain();
      expect(getActiveStep(it).text).toBe('/context');
    });

    it('getActiveStep returns the in-flight before step', () => {
      const it: QueueItem = { ...loopWithChain(), execState: 'before', execStepIdx: 1 };
      expect(getActiveStep(it).text).toBe('git status');
    });

    it('getActiveStep returns main when execState=main', () => {
      const it: QueueItem = { ...loopWithChain(), execState: 'main', execStepIdx: 0 };
      expect(getActiveStep(it).text).toBe('main prompt');
    });

    it('getActiveStep returns the in-flight after step', () => {
      const it: QueueItem = { ...loopWithChain(), execState: 'after', execStepIdx: 0 };
      expect(getActiveStep(it).text).toBe('/compact');
    });

    it('falls back to main when execStepIdx is out of range', () => {
      const it: QueueItem = { ...loopWithChain(), execState: 'before', execStepIdx: 99 };
      expect(getActiveStep(it).text).toBe('main prompt');
    });

    it('skips the before-chain when empty and idle', () => {
      const it = mkItem({ type: 'loop', intervalMs: 60_000, text: 'main', afterChain: [step(1, 'after-1')] });
      expect(getActiveStep(it).text).toBe('main');
    });

    it('advance from idle into before chain (2 before steps)', () => {
      const it = loopWithChain();
      const r = advanceAfterFire(it, 1000);
      // We've just sent before[0]; next is before[1]
      expect(r.action).toBe('continue');
      if (r.action !== 'continue') throw new Error('unreachable');
      expect(r.patch.execState).toBe('before');
      expect(r.patch.execStepIdx).toBe(1);
    });

    it('advance from before[1] (last before) → main', () => {
      const it: QueueItem = { ...loopWithChain(), execState: 'before', execStepIdx: 1 };
      const r = advanceAfterFire(it, 1000);
      expect(r.action).toBe('continue');
      if (r.action !== 'continue') throw new Error('unreachable');
      expect(r.patch.execState).toBe('main');
      expect(r.patch.execStepIdx).toBe(0);
    });

    it('advance from main → after[0]', () => {
      const it: QueueItem = { ...loopWithChain(), execState: 'main', execStepIdx: 0 };
      const r = advanceAfterFire(it, 1000);
      expect(r.action).toBe('continue');
      if (r.action !== 'continue') throw new Error('unreachable');
      expect(r.patch.execState).toBe('after');
      expect(r.patch.execStepIdx).toBe(0);
    });

    it('advance from last after → reschedule for loop, with execState reset', () => {
      const it: QueueItem = { ...loopWithChain(), execState: 'after', execStepIdx: 0 };
      const r = advanceAfterFire(it, 5000);
      expect(r.action).toBe('reschedule');
      if (r.action !== 'reschedule') throw new Error('unreachable');
      expect(r.patch.execState).toBe('idle');
      expect(r.patch.execStepIdx).toBeUndefined();
      expect(r.patch.nextFireAt).toBe(5000 + 60_000);
      expect(r.patch.totalFires).toBe(1);
    });

    it('schedule item with chain → remove on completion (one-shot)', () => {
      const it: QueueItem = {
        ...loopWithChain(),
        type: 'schedule',
        runAt: 0,
        intervalMs: undefined,
        execState: 'after',
        execStepIdx: 0,
      };
      const r = advanceAfterFire(it, 1000);
      expect(r.action).toBe('remove');
    });

    it('loop with no chain at all → reschedule directly from idle', () => {
      const it = mkItem({ type: 'loop', intervalMs: 1000, nextFireAt: 0, text: 'just main' });
      const r = advanceAfterFire(it, 50_000);
      expect(r.action).toBe('reschedule');
      if (r.action !== 'reschedule') throw new Error('unreachable');
      expect(r.patch.nextFireAt).toBe(51_000);
    });

    it('pickNext returns the in-flight chain item even before its next-fire time', () => {
      const inFlight: QueueItem = {
        ...loopWithChain(),
        nextFireAt: 9_999_999_999_999, // far future
        execState: 'before',
        execStepIdx: 0,
      };
      const due = mkItem({ id: 200, type: 'schedule', runAt: 0, nextFireAt: 0 });
      const r = pickNext([inFlight, due], 1000, true, true);
      expect(r?.id).toBe(100);
    });

    it('pickNext respects idleGuard for in-flight chains (no fire mid-tool)', () => {
      const inFlight: QueueItem = {
        ...loopWithChain(),
        execState: 'main',
        execStepIdx: 0,
      };
      expect(pickNext([inFlight], 1000, false, true)).toBeNull();
    });

    it('isInExcludeWindow: undefined / empty → false', () => {
      expect(isInExcludeWindow(undefined, todayAt(12, 0))).toBe(false);
      expect(isInExcludeWindow([], todayAt(12, 0))).toBe(false);
    });

    it('isInExcludeWindow: same-day window blocks inside, allows outside', () => {
      const windows = [win(1, '09:00', '18:00')];
      expect(isInExcludeWindow(windows, todayAt(8, 59))).toBe(false);
      expect(isInExcludeWindow(windows, todayAt(9, 0))).toBe(true);  // start inclusive
      expect(isInExcludeWindow(windows, todayAt(13, 30))).toBe(true);
      expect(isInExcludeWindow(windows, todayAt(17, 59))).toBe(true);
      expect(isInExcludeWindow(windows, todayAt(18, 0))).toBe(false); // end exclusive
      expect(isInExcludeWindow(windows, todayAt(23, 0))).toBe(false);
    });

    it('isInExcludeWindow: midnight-wrapping window (22:00 → 06:00)', () => {
      const windows = [win(1, '22:00', '06:00')];
      expect(isInExcludeWindow(windows, todayAt(21, 59))).toBe(false);
      expect(isInExcludeWindow(windows, todayAt(22, 0))).toBe(true);
      expect(isInExcludeWindow(windows, todayAt(23, 30))).toBe(true);
      expect(isInExcludeWindow(windows, todayAt(0, 0))).toBe(true);
      expect(isInExcludeWindow(windows, todayAt(5, 59))).toBe(true);
      expect(isInExcludeWindow(windows, todayAt(6, 0))).toBe(false);
    });

    it('isInExcludeWindow: "18:00 → 00:00" interpreted as 18:00 to end-of-day', () => {
      const windows = [win(1, '18:00', '00:00')];
      // start > end (18:00 > 00:00) → wraps. [18:00, 24:00) ∪ [00:00, 00:00)
      // The second range is empty so this effectively blocks only 18:00–24:00.
      expect(isInExcludeWindow(windows, todayAt(17, 59))).toBe(false);
      expect(isInExcludeWindow(windows, todayAt(18, 0))).toBe(true);
      expect(isInExcludeWindow(windows, todayAt(23, 59))).toBe(true);
      expect(isInExcludeWindow(windows, todayAt(0, 0))).toBe(false);
    });

    it('isInExcludeWindow: multiple windows — any match blocks', () => {
      const windows = [win(1, '00:00', '09:00'), win(2, '18:00', '00:00')];
      expect(isInExcludeWindow(windows, todayAt(3, 0))).toBe(true);   // inside first
      expect(isInExcludeWindow(windows, todayAt(20, 0))).toBe(true);  // inside second
      expect(isInExcludeWindow(windows, todayAt(12, 0))).toBe(false); // outside both
      expect(isInExcludeWindow(windows, todayAt(9, 0))).toBe(false);  // end-exclusive boundary
      expect(isInExcludeWindow(windows, todayAt(17, 59))).toBe(false);
      expect(isInExcludeWindow(windows, todayAt(18, 0))).toBe(true);
    });

    it('isInExcludeWindow: invalid window (start === end) is ignored', () => {
      const windows = [win(1, '09:00', '09:00')];
      expect(isInExcludeWindow(windows, todayAt(9, 0))).toBe(false);
      expect(isInExcludeWindow(windows, todayAt(15, 0))).toBe(false);
    });

    it('isInExcludeWindow: malformed strings are ignored', () => {
      const windows = [
        { id: 1, startHHMM: 'abc', endHHMM: '09:00' },
        { id: 2, startHHMM: '25:00', endHHMM: '09:00' },
        { id: 3, startHHMM: '09:60', endHHMM: '10:00' },
      ];
      expect(isInExcludeWindow(windows, todayAt(8, 0))).toBe(false);
    });

    it('pickNext respects exclude window — loop is skipped when inside', () => {
      // Build a loop that's due now but inside an exclusion that covers 00:00–23:59.
      const blockAll = [win(1, '00:00', '23:59')];
      const it = mkItem({
        id: 50,
        type: 'loop',
        intervalMs: 60_000,
        nextFireAt: 0,
        excludeWindows: blockAll,
      });
      // 12:00 is inside [00:00, 23:59).
      const r = pickNext([it], todayAt(12, 0), true, true);
      expect(r).toBeNull();
    });

    it('pickNext ignores exclude window for in-flight chains (chain finishes mid-window)', () => {
      const blockAll = [win(1, '00:00', '23:59')];
      const it = mkItem({
        id: 51,
        type: 'loop',
        intervalMs: 60_000,
        nextFireAt: 0,
        excludeWindows: blockAll,
        execState: 'main',
        execStepIdx: 0,
        beforeChain: [step(1, 'b')],
      });
      // Even inside the exclusion, an in-flight chain (PRIORITY 0) wins.
      const r = pickNext([it], todayAt(12, 0), true, true);
      expect(r?.id).toBe(51);
    });

    it('pickNext: session-level windows block a loop with no per-item windows', () => {
      const sessionWindows = [win(1, '00:00', '09:00')];
      const it = mkItem({
        id: 60,
        type: 'loop',
        intervalMs: 60_000,
        nextFireAt: 0,
      });
      // 03:00 falls in [00:00, 09:00).
      expect(pickNext([it], todayAt(3, 0), true, true, sessionWindows)).toBeNull();
      // 12:00 is outside the session window → fires.
      expect(pickNext([it], todayAt(12, 0), true, true, sessionWindows)?.id).toBe(60);
    });

    it('pickNext: per-item windows still block when session has none', () => {
      const it = mkItem({
        id: 61,
        type: 'loop',
        intervalMs: 60_000,
        nextFireAt: 0,
        excludeWindows: [win(1, '12:00', '13:00')],
      });
      expect(pickNext([it], todayAt(12, 30), true, true)).toBeNull();
      expect(pickNext([it], todayAt(12, 30), true, true, [])).toBeNull();
    });

    it('pickNext: session ∪ per-item — either blocks', () => {
      const sessionWindows = [win(1, '00:00', '09:00')];
      const it = mkItem({
        id: 62,
        type: 'loop',
        intervalMs: 60_000,
        nextFireAt: 0,
        excludeWindows: [win(2, '12:00', '13:00')],
      });
      // 03:00 → session window blocks
      expect(pickNext([it], todayAt(3, 0), true, true, sessionWindows)).toBeNull();
      // 12:30 → per-item window blocks
      expect(pickNext([it], todayAt(12, 30), true, true, sessionWindows)).toBeNull();
      // 10:00 → neither blocks
      expect(pickNext([it], todayAt(10, 0), true, true, sessionWindows)?.id).toBe(62);
    });

    it('pickNext: in-flight chain ignores BOTH window lists', () => {
      const sessionWindows = [win(1, '00:00', '23:59')];
      const it: QueueItem = {
        ...mkItem({
          id: 63,
          type: 'loop',
          intervalMs: 60_000,
          excludeWindows: [win(2, '00:00', '23:59')],
        }),
        execState: 'main',
        execStepIdx: 0,
      };
      // Even with everything blocked, the in-flight chain wins via PRIORITY 0.
      expect(pickNext([it], todayAt(12, 0), true, true, sessionWindows)?.id).toBe(63);
    });

    it('skipWhenPrompting=true blocks ALL fires (even in-flight chains) when blockedByPrompting flag is true', () => {
      const inFlight: QueueItem = {
        ...mkItem({ id: 70, type: 'loop', intervalMs: 60_000 }),
        execState: 'main',
        execStepIdx: 0,
      };
      const onceItem = mkItem({ id: 71, type: 'once' });
      const dueLoop = mkItem({ id: 72, type: 'loop', intervalMs: 60_000, nextFireAt: 0 });
      const items = [inFlight, onceItem, dueLoop];
      // sessionWaiting=true, idleGuard=false (would fire all 3 normally)
      expect(pickNext(items, 1000, true, false, undefined, true)).toBeNull();
    });

    it('advanceBlockedLoops rolls due loops forward to now+intervalMs', () => {
      const dueLoop = mkItem({
        id: 80,
        type: 'loop',
        intervalMs: 60_000,
        nextFireAt: 0, // due immediately
      });
      const futureLoop = mkItem({
        id: 81,
        type: 'loop',
        intervalMs: 60_000,
        nextFireAt: 99_999_999,
      });
      const dueSched = mkItem({
        id: 82,
        type: 'schedule',
        runAt: 0,
        nextFireAt: 0, // due — but schedules should NOT be advanced
      });
      const dueOnce = mkItem({ id: 83, type: 'once' }); // not advanced either
      const inFlightLoop: QueueItem = {
        ...mkItem({ id: 84, type: 'loop', intervalMs: 60_000, nextFireAt: 0 }),
        execState: 'main',
        execStepIdx: 0,
      };
      const patches = advanceBlockedLoops(
        [dueLoop, futureLoop, dueSched, dueOnce, inFlightLoop],
        100_000,
      );
      // Only the idle, due loop is advanced. Future loop, schedule, once,
      // and the in-flight chain are all left untouched.
      expect(patches).toHaveLength(1);
      expect(patches[0].id).toBe(80);
      expect(patches[0].patch.nextFireAt).toBe(100_000 + 60_000);
    });

    it('advanceBlockedLoops returns no patches when nothing is due', () => {
      const items = [
        mkItem({ id: 90, type: 'loop', intervalMs: 1000, nextFireAt: 999_999 }),
      ];
      expect(advanceBlockedLoops(items, 1000)).toEqual([]);
    });

    it('advanceBlockedLoops skips loop with no intervalMs (corrupted row)', () => {
      const items = [
        mkItem({ id: 91, type: 'loop', nextFireAt: 0 }), // intervalMs missing
      ];
      expect(advanceBlockedLoops(items, 1000)).toEqual([]);
    });

    it('skips OTHER due loops while one item is mid-chain, leaving the in-flight item untouched', () => {
      // SKIP-while-running semantics: loop A is executing its chain; loop B
      // comes due. B's cycle must be dropped (nextFireAt rolled forward), and
      // the in-flight A must NOT be advanced — it completes its own cycle.
      const inFlight = mkItem({
        id: 200,
        type: 'loop',
        intervalMs: 60_000,
        nextFireAt: 0, // would be "due" but it's executing
        execState: 'main',
        execStepIdx: 0,
      });
      const dueOther = mkItem({
        id: 201,
        type: 'loop',
        intervalMs: 60_000,
        nextFireAt: 0, // due now
      });
      const patches = advanceBlockedLoops([inFlight, dueOther], 100_000);
      // Only the non-executing due loop is skipped forward.
      expect(patches).toEqual([{ id: 201, patch: { nextFireAt: 160_000 } }]);
    });

    it('pickNext skips per-item disabled items (once)', () => {
      const items = [
        mkItem({ id: 100, type: 'once', disabled: true }),
        mkItem({ id: 101, type: 'once' }),
      ];
      expect(pickNext(items, 1000, true, true)?.id).toBe(101);
    });

    it('pickNext skips per-item disabled items (loop)', () => {
      const items = [
        mkItem({ id: 102, type: 'loop', intervalMs: 60_000, nextFireAt: 0, disabled: true }),
        mkItem({ id: 103, type: 'loop', intervalMs: 60_000, nextFireAt: 500 }),
      ];
      expect(pickNext(items, 1000, true, true)?.id).toBe(103);
    });

    it('pickNext returns null when the only fireable item is disabled', () => {
      const items = [
        mkItem({ id: 104, type: 'once', disabled: true }),
      ];
      expect(pickNext(items, 1000, true, true)).toBeNull();
    });

    it('pickNext does NOT resume an in-flight chain that became disabled', () => {
      // Mid-chain disable: scheduler should respect the user's pause and
      // leave the chain frozen rather than firing the next step.
      const it: QueueItem = {
        ...mkItem({ id: 105, type: 'loop', intervalMs: 60_000, disabled: true }),
        execState: 'main',
        execStepIdx: 0,
      };
      expect(pickNext([it], 1000, true, true)).toBeNull();
    });

    it('advanceBlockedLoops skips disabled loops (does not roll their nextFireAt)', () => {
      const items = [
        mkItem({ id: 106, type: 'loop', intervalMs: 60_000, nextFireAt: 0, disabled: true }),
        mkItem({ id: 107, type: 'loop', intervalMs: 60_000, nextFireAt: 0 }),
      ];
      const patches = advanceBlockedLoops(items, 100_000);
      expect(patches).toHaveLength(1);
      expect(patches[0].id).toBe(107);
    });

    it('skipWhenPrompting=false (or undefined) does not interfere with normal firing', () => {
      const inFlight: QueueItem = {
        ...mkItem({ id: 75, type: 'loop', intervalMs: 60_000 }),
        execState: 'main',
        execStepIdx: 0,
      };
      // With blockedByPrompting=false, in-flight chain fires as before.
      expect(pickNext([inFlight], 1000, true, true, undefined, false)?.id).toBe(75);
      expect(pickNext([inFlight], 1000, true, true)?.id).toBe(75);
    });

    it('isItemInQuietHours: per-item window only', () => {
      const loop = mkItem({
        id: 200, type: 'loop', intervalMs: 60_000,
        excludeWindows: [win(1, '00:00', '23:59')],
      });
      expect(isItemInQuietHours(loop, undefined, todayAt(12, 0))).toBe(true);
    });

    it('isItemInQuietHours: session-level window only', () => {
      const loop = mkItem({ id: 201, type: 'loop', intervalMs: 60_000 });
      expect(
        isItemInQuietHours(loop, [win(2, '00:00', '23:59')], todayAt(12, 0)),
      ).toBe(true);
    });

    it('isItemInQuietHours: neither window blocks now', () => {
      const loop = mkItem({
        id: 202, type: 'loop', intervalMs: 60_000,
        excludeWindows: [win(3, '02:00', '04:00')],
      });
      expect(
        isItemInQuietHours(loop, [win(4, '02:00', '04:00')], todayAt(12, 0)),
      ).toBe(false);
    });

    it('isItemInQuietHours: schedule items ignore windows by design', () => {
      const sched = mkItem({
        id: 203, type: 'schedule', runAt: 0, nextFireAt: 0,
        excludeWindows: [win(5, '00:00', '23:59')],
      });
      expect(
        isItemInQuietHours(sched, [win(6, '00:00', '23:59')], todayAt(12, 0)),
      ).toBe(false);
    });

    it('isItemInQuietHours: once items ignore windows', () => {
      const once = mkItem({ id: 204, type: 'once' });
      expect(
        isItemInQuietHours(once, [win(7, '00:00', '23:59')], todayAt(12, 0)),
      ).toBe(false);
    });

    it('isBeforeDailyStart: returns false when no clamp set', () => {
      const it = mkItem({ id: 300, type: 'loop', intervalMs: 60_000 });
      expect(isBeforeDailyStart(it, todayAt(6, 0))).toBe(false);
    });

    it('isBeforeDailyStart: returns true before clamp time', () => {
      const it = mkItem({ id: 301, type: 'loop', intervalMs: 60_000, firstFireOfDay: '09:00' });
      expect(isBeforeDailyStart(it, todayAt(6, 0))).toBe(true);
      expect(isBeforeDailyStart(it, todayAt(8, 59))).toBe(true);
    });

    it('isBeforeDailyStart: returns false at or after clamp time', () => {
      const it = mkItem({ id: 302, type: 'loop', intervalMs: 60_000, firstFireOfDay: '09:00' });
      expect(isBeforeDailyStart(it, todayAt(9, 0))).toBe(false);
      expect(isBeforeDailyStart(it, todayAt(15, 30))).toBe(false);
    });

    it('isBeforeDailyStart: schedule items ignore clamp', () => {
      const it = mkItem({
        id: 303, type: 'schedule', runAt: 0, nextFireAt: 0,
        firstFireOfDay: '09:00',
      });
      expect(isBeforeDailyStart(it, todayAt(6, 0))).toBe(false);
    });

    it('isBeforeDailyStart: malformed clamp string returns false (no clamp)', () => {
      const it = mkItem({ id: 304, type: 'loop', intervalMs: 60_000, firstFireOfDay: 'banana' });
      expect(isBeforeDailyStart(it, todayAt(6, 0))).toBe(false);
    });

    it('pickNext skips a due loop when before daily start clamp', () => {
      const it = mkItem({
        id: 305, type: 'loop', intervalMs: 60_000, nextFireAt: 0,
        firstFireOfDay: '09:00',
      });
      // 06:00 — clamp blocks
      expect(pickNext([it], todayAt(6, 0), true, true)).toBeNull();
      // 09:00 — clamp passed, loop fires
      expect(pickNext([it], todayAt(9, 0), true, true)?.id).toBe(305);
    });

    it('advanceBlockedLoops skips loops still before their daily start clamp', () => {
      const it = mkItem({
        id: 306, type: 'loop', intervalMs: 60_000, nextFireAt: 0,
        firstFireOfDay: '09:00',
      });
      // 06:00 — clamp blocks; nextFireAt should NOT roll forward
      const patches = advanceBlockedLoops([it], todayAt(6, 0));
      expect(patches).toEqual([]);
    });

    it('pickNext does NOT apply exclude window to schedule items', () => {
      // Schedules carry their own runAt — the user picked that time explicitly,
      // so per-day windows shouldn't second-guess them.
      const blockAll = [win(1, '00:00', '23:59')];
      const it = mkItem({
        id: 52,
        type: 'schedule',
        runAt: 0,
        nextFireAt: 0,
        excludeWindows: blockAll, // present but should be ignored for schedule
      });
      const r = pickNext([it], todayAt(12, 0), true, true);
      expect(r?.id).toBe(52);
    });

    it('isExecuting / totalChainSteps / currentChainStep', () => {
      const idle = loopWithChain();
      expect(isExecuting(idle)).toBe(false);
      expect(totalChainSteps(idle)).toBe(4); // 2 before + main + 1 after
      expect(currentChainStep(idle)).toBe(0);

      const midBefore: QueueItem = { ...idle, execState: 'before', execStepIdx: 1 };
      expect(currentChainStep(midBefore)).toBe(2); // before[1] → step 2 in flat seq

      const midMain: QueueItem = { ...idle, execState: 'main', execStepIdx: 0 };
      expect(currentChainStep(midMain)).toBe(3); // 2 before + 1 main

      const midAfter: QueueItem = { ...idle, execState: 'after', execStepIdx: 0 };
      expect(currentChainStep(midAfter)).toBe(4);
    });
  });

  // The manual "⚡ NOW" button hands the FULL before→main→after chain to the
  // scheduler by setting `forceStart`. The scheduler must start it immediately,
  // ignoring every start-edge timing rule, while still letting an already
  // in-flight chain finish first (chain atomicity).
  describe('chains on `once` items', () => {
    const onceWithChain = (): QueueItem =>
      mkItem({
        id: 200,
        type: 'once',
        nextFireAt: 0,
        text: 'main prompt',
        beforeChain: [step(1, '/context')],
        afterChain: [step(2, '/compact')],
      });

    it('hasChain is false for a plain item and true for either chain alone', () => {
      expect(hasChain(mkItem({ type: 'once' }))).toBe(false);
      expect(hasChain(mkItem({ type: 'once', beforeChain: [] , afterChain: [] }))).toBe(false);
      expect(hasChain(mkItem({ type: 'once', beforeChain: [step(1, 'a')] }))).toBe(true);
      expect(hasChain(mkItem({ type: 'once', afterChain: [step(1, 'z')] }))).toBe(true);
      expect(hasChain(mkItem({ type: 'loop', beforeChain: [step(1, 'a')] }))).toBe(true);
    });

    // The UI now lets a 'once' item carry before/after chains. That is only safe
    // because the execution machinery was already type-agnostic — these lock it
    // in, so a future type-scoped shortcut can't silently drop the chain.
    it('getActiveStep starts a chained once at its first before step', () => {
      expect(getActiveStep(onceWithChain()).text).toBe('/context');
    });

    it('drives a chained once through before → main → after, then removes it', () => {
      const item = onceWithChain();

      const afterBefore = advanceAfterFire({ ...item, execState: 'before', execStepIdx: 0 }, 1000);
      expect(afterBefore.action).toBe('continue');
      if (afterBefore.action !== 'continue') throw new Error('unreachable');
      expect(afterBefore.patch.execState).toBe('main');

      const afterMain = advanceAfterFire({ ...item, execState: 'main', execStepIdx: 0 }, 2000);
      expect(afterMain.action).toBe('continue');
      if (afterMain.action !== 'continue') throw new Error('unreachable');
      expect(afterMain.patch.execState).toBe('after');
      expect(afterMain.patch.execStepIdx).toBe(0);

      // Last after-step done → the once item is consumed, not rescheduled.
      const afterAfter = advanceAfterFire({ ...item, execState: 'after', execStepIdx: 0 }, 3000);
      expect(afterAfter.action).toBe('remove');
    });

    it('counts every chain step for the row badge', () => {
      expect(totalChainSteps(onceWithChain())).toBe(3);
      expect(currentChainStep({ ...onceWithChain(), execState: 'after', execStepIdx: 0 })).toBe(3);
    });

    it('keeps a mid-chain once in flight ahead of other items (PRIORITY 0)', () => {
      const inFlight: QueueItem = { ...onceWithChain(), execState: 'before', execStepIdx: 0 };
      const other = mkItem({ id: 201, type: 'once', text: 'unrelated' });
      const picked = pickNext([other, inFlight], 5000, true, false);
      expect(picked?.id).toBe(200);
    });
  });

  describe('force-start (manual ⚡ NOW)', () => {
    it('fires a force-started loop immediately — bypasses due-time + idle-guard', () => {
      const it = mkItem({
        id: 400, type: 'loop', intervalMs: 60_000,
        nextFireAt: 9_999_999, // not due yet
        forceStart: true,
      });
      // session busy (sessionWaiting=false), idleGuard ON → would normally hold.
      expect(pickNext([it], 1000, false, true)?.id).toBe(400);
    });

    it('fires a force-started loop even inside a quiet-hours window (per-item AND session-level)', () => {
      const it = mkItem({
        id: 401, type: 'loop', intervalMs: 60_000, nextFireAt: 0,
        excludeWindows: [win(1, '00:00', '23:59')],
        forceStart: true,
      });
      expect(pickNext([it], todayAt(12, 0), true, true)?.id).toBe(401);
      expect(
        pickNext([it], todayAt(12, 0), true, true, [win(2, '00:00', '23:59')])?.id,
      ).toBe(401);
    });

    it('fires a force-started loop even before its daily-start clamp', () => {
      const it = mkItem({
        id: 402, type: 'loop', intervalMs: 60_000, nextFireAt: 0,
        firstFireOfDay: '09:00',
        forceStart: true,
      });
      expect(pickNext([it], todayAt(6, 0), true, true)?.id).toBe(402);
    });

    it('a force-started item wins over a due once item', () => {
      const items = [
        mkItem({ id: 410, type: 'once' }),
        mkItem({ id: 411, type: 'loop', intervalMs: 60_000, nextFireAt: 9_999_999, forceStart: true }),
      ];
      expect(pickNext(items, 1000, true, true)?.id).toBe(411);
    });

    it('an in-flight chain still beats a fresh force-started item (no interleaving)', () => {
      const inFlight: QueueItem = {
        ...mkItem({ id: 420, type: 'loop', intervalMs: 60_000 }),
        execState: 'main', execStepIdx: 0,
      };
      const forced = mkItem({
        id: 421, type: 'loop', intervalMs: 60_000, nextFireAt: 0, forceStart: true,
      });
      expect(pickNext([inFlight, forced], 1000, true, true)?.id).toBe(420);
    });

    it('a disabled item is never fired, even with forceStart set', () => {
      const it = mkItem({
        id: 430, type: 'loop', intervalMs: 60_000, nextFireAt: 0,
        disabled: true, forceStart: true,
      });
      expect(pickNext([it], 1000, true, true)).toBeNull();
    });

    it('advanceAfterFire clears forceStart when a no-chain force loop reschedules', () => {
      const it = mkItem({ id: 440, type: 'loop', intervalMs: 60_000, forceStart: true });
      const r = advanceAfterFire(it, 1000);
      expect(r.action).toBe('reschedule');
      if (r.action === 'reschedule') {
        expect('forceStart' in r.patch).toBe(true); // explicitly cleared
        expect(r.patch.forceStart).toBeUndefined();
      }
    });

    it('advanceAfterFire clears forceStart on the first continue of a force-started chain', () => {
      const it = mkItem({
        id: 441, type: 'loop', intervalMs: 60_000,
        beforeChain: [step(1, 'a'), step(2, 'b')],
        forceStart: true,
      });
      const r = advanceAfterFire(it, 1000);
      expect(r.action).toBe('continue');
      if (r.action === 'continue') {
        expect('forceStart' in r.patch).toBe(true);
        expect(r.patch.forceStart).toBeUndefined();
      }
    });

    // ⚡ NOW pressed on a row that is already mid-chain means "unstick the step
    // it is parked on", NOT "start over". The UI sets `forceStart` and leaves
    // execState/execStepIdx alone; these pin what that must produce.
    it('force-resuming a parked chain sends the PARKED step, not step 1', () => {
      const parked = mkItem({
        id: 450, type: 'once', text: 'main prompt',
        beforeChain: [step(1, 'pre')],
        execState: 'main', execStepIdx: 0,
        forceStart: true,
      });
      expect(getActiveStep(parked).text).toBe('main prompt');
      expect(currentChainStep(parked)).toBe(2);
      expect(totalChainSteps(parked)).toBe(2);
    });

    it('a force-resumed in-flight row is still picked by PRIORITY 0', () => {
      // forceStart on an EXECUTING row must not route through PRIORITY 0.5
      // (which is fresh-items-only) — the in-flight branch already returns it,
      // and the gate override is what actually lets it fire.
      const parked = mkItem({
        id: 451, type: 'once', text: 'main prompt',
        beforeChain: [step(1, 'pre')],
        execState: 'main', execStepIdx: 0,
        forceStart: true,
      });
      const other = mkItem({ id: 452, type: 'once', text: 'unrelated' });
      expect(pickNext([other, parked], 1000, true, true)?.id).toBe(451);
    });
  });
});

/**
 * Two things that look like "turn finished" but must never send the next
 * queued prompt: the user stopping the turn (the server ends it as `waiting`
 * exactly like a clean finish), and subagents that
 * are still running after the main agent's Stop.
 */
describe('queueHoldReason', () => {
  const NOW = 1_800_000_000_000;
  const base = { userCancelledAt: null, subagentCount: 0, lastActivityAt: NOW - 1_000 };

  it('holds after the user cancelled a turn', () => {
    expect(queueHoldReason({ ...base, userCancelledAt: NOW - 500 }, NOW)).toBe('cancelled');
  });

  it('holds while subagents are still running', () => {
    expect(queueHoldReason({ ...base, subagentCount: 2 }, NOW)).toBe('subagents');
  });

  it('holds while a background shell is still running, with no subagents', () => {
    expect(queueHoldReason({ ...base, backgroundTaskCount: 1 }, NOW)).toBe('background');
  });

  it('subagents outrank background shells, and a stale shell count is ignored past the cap', () => {
    expect(queueHoldReason({ ...base, subagentCount: 1, backgroundTaskCount: 1 }, NOW)).toBe('subagents');
    const stale = { ...base, backgroundTaskCount: 1, lastActivityAt: NOW - SUBAGENT_HOLD_MAX_IDLE_MS - 1 };
    expect(queueHoldReason(stale, NOW)).toBeNull();
  });

  it('a cancel outranks running subagents (it is the one that needs your action)', () => {
    expect(queueHoldReason({ ...base, userCancelledAt: NOW - 500, subagentCount: 2 }, NOW)).toBe('cancelled');
  });

  it('ignores a subagent count that has seen no hook activity for the safety cap', () => {
    // SubagentStop can be lost, and nothing else ever resets the count — without
    // the cap one lost event would freeze this queue forever.
    const stale = { ...base, subagentCount: 1, lastActivityAt: NOW - SUBAGENT_HOLD_MAX_IDLE_MS - 1 };
    expect(queueHoldReason(stale, NOW)).toBeNull();
  });

  it('does not hold a normal finished turn', () => {
    expect(queueHoldReason(base, NOW)).toBeNull();
    expect(queueHoldReason({ lastActivityAt: NOW } as never, NOW)).toBeNull(); // fields absent on older sessions
  });

  // Rulings P4-35, P4-41: the connecting timeout turned the card idle before its CLI sent a hook. It may be showing
  // its folder-trust prompt, where a typed prompt (and its Enter) would answer it.
  it('a central’s queued item is not sent to a card that went idle by the connecting timeout', () => {
    expect(queueHoldReason({ ...base, startHeard: false }, NOW)).toBe('not-started');
    // Outranks everything, and no safety cap lets it go: only the CLI's first hook clears it.
    const stale = { ...base, startHeard: false, subagentCount: 1, lastActivityAt: NOW - SUBAGENT_HOLD_MAX_IDLE_MS - 1 };
    expect(queueHoldReason(stale, NOW)).toBe('not-started');
    expect(queueHoldReason({ ...base, startHeard: false, userCancelledAt: NOW - 500 }, NOW)).toBe('not-started');
    // Heard (the marker cleared or never set): no hold.
    expect(queueHoldReason({ ...base, startHeard: true }, NOW)).toBeNull();
    expect(queueHoldReason({ ...base, startHeard: undefined }, NOW)).toBeNull();
  });

  // Ruling P4-54: the person pressed "It is ready — send anyway" in this window.
  it('a card the person released behaves as if it had been heard', () => {
    expect(queueHoldReason({ ...base, startHeard: false, startReleased: true }, NOW)).toBeNull();
    // Only the not-started hold is released: a cancel or running subagents still hold.
    expect(queueHoldReason({ ...base, startHeard: false, startReleased: true, userCancelledAt: NOW - 500 }, NOW)).toBe('cancelled');
    expect(queueHoldReason({ ...base, startHeard: false, startReleased: true, subagentCount: 1 }, NOW)).toBe('subagents');
    expect(queueHoldReason({ ...base, startHeard: false, startReleased: false }, NOW)).toBe('not-started');
  });
});

describe('trackStatus / statusSettled — a status must hold for a moment before the queue acts on it', () => {
  // Esc produces a Stop AND the cancel line in the terminal, milliseconds apart
  // and in either order. Acting on `waiting` the instant it appears could send
  // before the cancel mark lands; one settle period closes that race.
  it('a status seen for the first time is not settled', () => {
    const seen = trackStatus(undefined, 'waiting', 1000);
    expect(statusSettled(seen, 1000)).toBe(false);
  });

  it('settles once it has held for STATUS_SETTLE_MS — i.e. by the next 1 s tick', () => {
    const seen = trackStatus(undefined, 'waiting', 1000);
    const again = trackStatus(seen, 'waiting', 1000 + STATUS_SETTLE_MS);
    expect(again).toBe(seen); // unchanged status keeps its original timestamp
    expect(statusSettled(again, 1000 + STATUS_SETTLE_MS)).toBe(true);
    expect(STATUS_SETTLE_MS).toBeLessThan(1000);
  });

  it('a status change restarts the clock', () => {
    const seen = trackStatus(undefined, 'waiting', 1000);
    const changed = trackStatus(seen, 'prompting', 1500);
    expect(changed.since).toBe(1500);
    expect(statusSettled(trackStatus(changed, 'waiting', 1600), 1700)).toBe(false);
  });

  it('a whole turn between two ticks restarts it too (same status, newer activity)', () => {
    // A prompt and its Esc can both land between two 1 s ticks: the status
    // reads `waiting` before and after, and only the activity time moved.
    const seen = trackStatus(undefined, 'waiting', 1000, 900);
    expect(statusSettled(seen, 5000)).toBe(true);
    const nextTurn = trackStatus(seen, 'waiting', 5000, 4800);
    expect(nextTurn.since).toBe(5000);
    expect(statusSettled(nextTurn, 5100)).toBe(false);
    expect(trackStatus(nextTurn, 'waiting', 6000, 4800)).toBe(nextTurn); // nothing new: kept
  });
});

describe('pickWhileHeld — what ⚡ NOW may send while the queue is held', () => {
  const item = (over: Partial<QueueItem>): QueueItem =>
    ({ id: 1, sessionId: 's1', text: 't', position: 0, createdAt: 0, type: 'once', ...over });

  it('sends the item you forced, not the stopped chain\'s next step', () => {
    const chain = item({ id: 1, execState: 'main', afterChain: [{ text: 'after' } as ChainStep] });
    const forced = item({ id: 2, forceStart: true });
    expect(pickWhileHeld([chain, forced])?.id).toBe(2);
  });

  it('⚡ NOW on the stopped chain itself resumes that chain', () => {
    const chain = item({ id: 1, execState: 'main', forceStart: true, afterChain: [{ text: 'after' } as ChainStep] });
    const forced = item({ id: 2, forceStart: true });
    expect(pickWhileHeld([forced, chain])?.id).toBe(1);
  });

  it('nothing without a force, and never a disabled row', () => {
    expect(pickWhileHeld([item({ id: 1 }), item({ id: 2, execState: 'main' })])).toBeNull();
    expect(pickWhileHeld([item({ id: 3, forceStart: true, disabled: true })])).toBeNull();
  });

  it('nothing at all for a card never heard from: a central can ⚡ NOW too (Ruling P4-41)', () => {
    const forced = item({ id: 2, forceStart: true });
    expect(pickWhileHeld([forced], 'not-started')).toBeNull();
    expect(pickWhileHeld([forced], 'cancelled')?.id).toBe(2);
  });
});

// Dec 24 2026: the Mac sends queue items itself and marks them meanwhile (server/queueItemSend.ts).
describe('the Mac’s marks: one prompt at a time, and one that wasn’t taken waits for a person', () => {
  const sending = { id: 'a', state: 'sending' as const, at: 1 };
  const lost = { id: 'a', state: 'not-taken' as const, at: 1 };
  const photo = { id: 'a', state: 'photo' as const, at: 1 };
  const pick = (items: QueueItem[], waiting = true) => pickNext(items, 1_000, waiting, false)?.id ?? null;
  const due = { type: 'loop' as const, intervalMs: 1_000, nextFireAt: 500 };

  it('nothing goes while an item is being sent, forced or not, disabled or not', () => {
    const others = [mkItem({ id: 2 }), mkItem({ id: 3, forceStart: true }), mkItem({ id: 4, ...due })];
    expect(pick([mkItem({ id: 1, send: sending }), ...others])).toBeNull();
    expect(pick([...others, mkItem({ id: 1, send: sending, disabled: true })])).toBeNull();
    expect(pickWhileHeld([mkItem({ id: 1, send: sending }), ...others], 'cancelled')).toBeNull();
  });

  it.each([['not taken', lost], ['with a photo missing', photo]])('a prompt %s keeps its place and holds the ones behind it', (_what, send) => {
    expect(pick([mkItem({ id: 1, send }), mkItem({ id: 2 })])).toBeNull();
    // One in front of it is not behind it.
    expect(pick([mkItem({ id: 2 }), mkItem({ id: 1, send })])).toBe(2);
  });

  it('switched off, it holds nothing', () => {
    expect(pick([mkItem({ id: 1, send: lost, disabled: true }), mkItem({ id: 2 })])).toBe(2);
  });

  it('loops and schedules go on meanwhile', () => {
    expect(pick([mkItem({ id: 1, send: lost }), mkItem({ id: 3, ...due })])).toBe(3);
    expect(pick([mkItem({ id: 1, send: lost }), mkItem({ id: 4, type: 'schedule', runAt: 500, nextFireAt: 500 })])).toBe(4);
  });

  it('a loop that wasn’t taken goes again at its next time; a schedule waits', () => {
    expect(pick([mkItem({ id: 3, ...due, send: lost })])).toBe(3);
    expect(pick([mkItem({ id: 3, ...due, nextFireAt: 2_000, send: lost })])).toBeNull();
    expect(pick([mkItem({ id: 4, type: 'schedule', runAt: 500, nextFireAt: 500, send: lost })])).toBeNull();
  });

  it('a chain waits at the step the agent didn’t take, and only what a person starts goes meanwhile', () => {
    const chain = mkItem({ id: 1, execState: 'after', execStepIdx: 0, afterChain: [step(1, 'then')], send: lost });
    expect(pick([chain, mkItem({ id: 2 }), mkItem({ id: 3, ...due })])).toBeNull();
    expect(pick([chain, mkItem({ id: 5, forceStart: true })])).toBe(5);
    expect(pick([{ ...chain, send: undefined }, mkItem({ id: 5, forceStart: true })])).toBe(1);
  });
});

describe('isGateAtRest / latestSessionStartAt (the state /compact leaves behind)', () => {
  const evs = (...pairs: Array<[string, number]>) => pairs.map(([type, timestamp]) => ({ type, timestamp }));
  const memo = { afterCompact: true, sessionStartAtOpen: 100 };

  it('waiting is at rest once settled, whatever the events or gate say', () => {
    expect(isGateAtRest('waiting', true, evs(['PreToolUse', 200]))).toBe(true);
    expect(isGateAtRest('waiting', false, evs(['Stop', 200]), memo)).toBe(false);
  });

  it('idle is at rest only for a /compact gate, on a SessionStart newer than the one at open', () => {
    expect(isGateAtRest('idle', true, evs(['Stop', 90], ['SessionStart', 200]), memo)).toBe(true);
    // The gate guards an ordinary prompt: an automatic mid-turn compaction must not release it.
    expect(isGateAtRest('idle', true, evs(['PreToolUse', 90], ['SessionStart', 200]), { sessionStartAtOpen: 100 })).toBe(false);
    expect(isGateAtRest('idle', true, evs(['SessionStart', 200]))).toBe(false);
    // The SessionStart was already there when the gate opened (a fresh or resumed session).
    expect(isGateAtRest('idle', true, evs(['SessionStart', 100]), memo)).toBe(false);
    // A turn that decayed to idle: its last event is the work, not a start.
    expect(isGateAtRest('idle', true, evs(['SessionStart', 200], ['PreToolUse', 300]), memo)).toBe(false);
    expect(isGateAtRest('idle', true, [], memo)).toBe(false);
    expect(isGateAtRest('idle', true, undefined, memo)).toBe(false);
    expect(isGateAtRest('idle', false, evs(['SessionStart', 200]), memo)).toBe(false);
  });

  it('a trailing idle-prompt Notification or PostCompact does not hide the SessionStart', () => {
    expect(latestSessionStartAt(evs(['SessionStart', 7], ['PostCompact', 8], ['Notification', 9]))).toBe(7);
    expect(latestSessionStartAt(evs(['SessionStart', 7], ['PreCompact', 8]))).toBeNull();
    expect(latestSessionStartAt(evs(['SessionStart', 7], ['UserPromptSubmit', 8], ['Notification', 9]))).toBeNull();
  });

  it('busy and approval states are never at rest', () => {
    for (const status of ['working', 'prompting', 'approval', 'ended', 'connecting']) {
      expect(isGateAtRest(status, true, evs(['SessionStart', 200]), memo)).toBe(false);
    }
  });

  it('recognises a queued /compact, with or without arguments, and nothing else', () => {
    expect(isCompactCommand('/compact')).toBe(true);
    expect(isCompactCommand('  /compact keep the plan')).toBe(true);
    expect(isCompactCommand('/compactify')).toBe(false);
    expect(isCompactCommand('please /compact')).toBe(false);
    expect(isCompactCommand('/clear')).toBe(false);
  });
});

// Nov 16 2026: a ⚡-forced `/model sonnet` was typed while Claude was mid-turn; Claude Code ran it
// and declined ("Kept model as `Opus 5.5`"). A forced row may skip every timing rule, but a local
// command still needs the session at rest.
describe('holdsForRest (a local command never fires mid-turn)', () => {
  it('holds a forced /model or /effort row while the session is busy', () => {
    expect(holdsForRest(mkItem({ type: 'once', text: '/model sonnet', forceStart: true }), false)).toBe(true);
    expect(holdsForRest(mkItem({ type: 'once', text: '/effort high', forceStart: true }), false)).toBe(true);
  });

  it('lets the same row go once the session is at rest', () => {
    expect(holdsForRest(mkItem({ type: 'once', text: '/model sonnet', forceStart: true }), true)).toBe(false);
  });

  it('never holds an ordinary prompt (Claude queues a prompt typed mid-turn itself)', () => {
    expect(holdsForRest(mkItem({ type: 'once', text: 'fix the tests', forceStart: true }), false)).toBe(false);
    expect(holdsForRest(mkItem({ type: 'once', text: '/model', forceStart: true }), false)).toBe(false);
  });

  it('reads the step the row would type next: a chain starting with /model holds', () => {
    const chained = mkItem({ type: 'once', text: 'main', forceStart: true, beforeChain: [step(1, '/model opus')] });
    expect(holdsForRest(chained, false)).toBe(true);
    expect(holdsForRest({ ...chained, execState: 'main', execStepIdx: 0 }, false)).toBe(false);
    const after = mkItem({ type: 'loop', text: 'main', afterChain: [step(2, '/effort low')], execState: 'after', execStepIdx: 0 });
    expect(holdsForRest(after, false)).toBe(true);
  });
});
