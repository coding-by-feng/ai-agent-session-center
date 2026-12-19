/**
 * useGlobalQueueScheduler — app-level 1-second scheduler tick that evaluates
 * EVERY session's queue, not just the currently focused one.
 *
 * Why this lives at app level:
 * - Previously the scheduler lived inside `QueueTab.tsx` and was bound to the
 *   selected session. Backgrounded sessions had their `QueueTab` unmounted,
 *   which stopped their `setInterval` and silently paused all loops and
 *   schedule items until the user switched back.
 * - This hook mounts once in `Dashboard` and iterates every session in
 *   `useSessionStore` on each tick, so background sessions keep firing.
 *
 * Per-session state:
 * - `firingRefs` — re-entrance guard so a slow `await` inside one session's
 *   send doesn't block another session's send AND doesn't double-fire its own
 *   queue on the next tick.
 * - `coolDownRefs` — 800ms post-fire buffer per session so a chain of `once`
 *   items doesn't flood the CLI input before the first one's
 *   UserPromptSubmit hook has flipped status away from `waiting`.
 *
 * `autoSend` / `autoEnter` are read PER SESSION from that session's
 * `QueueAutomationConfig` each tick — the SAME reactive value the QueueTab
 * toggle writes (persisted per session to the `queueAutomation` IndexedDB
 * table). It is the single source of truth for AUTOMATIC firing in that
 * session: a visible "Auto-send OFF" halts every auto-fire for THAT session
 * only, leaving other sessions untouched. Two things still run while OFF: a
 * manual force-start (the "⚡ NOW" button — a deliberate user action that hands
 * an item's full before→main→after chain to this scheduler) and an already
 * in-flight chain (chains are atomic and finish what they started). Reading
 * once per tick is cheap and means user toggles take effect on the next tick.
 */

import { useEffect, useRef } from 'react';
import { useSessionStore } from '@/stores/sessionStore';
import {
  useQueueStore,
  DEFAULT_AUTOMATION,
  type QueueItem,
  type QueueImageAttachment,
  type QueueAutomationConfig,
} from '@/stores/queueStore';
import type { Session } from '@/types';
import {
  pickNext,
  advanceAfterFire,
  advanceBlockedLoops,
  chainGateDecision,
  onceGateDecision,
  isGateAtRest,
  isCompactCommand,
  latestSessionStartAt,
  resolveNoWorkFallbackMs,
  localCommandFlush,
  itemType,
  getActiveStep,
  isExecuting,
  isSendableStatus,
  holdsForRest,
  totalChainSteps,
  currentChainStep,
  queueHoldReason,
  trackStatus,
  statusSettled,
  pickWhileHeld,
  type ChainGate,
  type OnceGate,
  type StatusSeen,
} from '@/lib/queueScheduler';
import { sendPromptToTerminal, pressEnterInTerminal, submitDelayFor, withImagePaths } from '@/lib/terminalSend';
import { recordQueueSent } from '@/stores/queueSentStore';
import { mayConfirmSubmit, retriesElapsed, submitRetryDecision, type PendingSubmit } from '@/lib/submitConfirm';
import { isEffortCommand } from '@/lib/queueEffort';
import { isModelCommand } from '@/lib/queueModel';
import { firesQueue } from '@/stores/presenceStore';
import { isStartReleased, setReleaseWindow } from '@/stores/startReleaseStore';
import {
  decideResume,
  faultLabel,
  DEFAULT_RESUME_PROMPT,
  type WatchdogState,
} from '@/lib/resumeWatchdog';
import { showToast } from '@/components/ui/ToastContainer';

// The no-work fallback constants live in queueScheduler.ts next to the gate
// logic and resolveNoWorkFallbackMs() that pick between them, so the gate
// tests can assert against the REAL values. Both lengths are load-bearing —
// NO_WORK_FALLBACK_MS must outlast a hook-less /compact, and
// NO_WORK_FALLBACK_NO_AUTOENTER_MS must outlast a normal human review pause
// when autoEnter is off — and values defined only here would be invisible to
// every test.

async function uploadImages(images: QueueImageAttachment[]): Promise<string[]> {
  try {
    const res = await fetch('/api/queue-images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ images }),
    });
    if (res.ok) {
      const data = await res.json();
      return data.paths ?? [];
    }
  } catch {
    /* ignore */
  }
  return [];
}

async function sendToTerminal(
  terminalId: string,
  item: QueueItem,
  autoEnter: boolean,
): Promise<boolean> {
  let textToSend = item.text.replace(/\\n/g, '\n');
  const promptText = textToSend;
  let imageCount = 0;
  if (item.images && item.images.length > 0) {
    const paths = await uploadImages(item.images);
    textToSend = withImagePaths(textToSend, paths);
    imageCount = paths.length;
  }
  // An image-only item whose upload failed has nothing to type: keep it queued rather than press Enter on nothing.
  if (textToSend === '') return false;
  // Auto-Enter submits with a SEPARATE Enter keystroke — concatenating "\r" onto
  // the text makes the TUI insert a newline instead of submitting. See
  // sendPromptToTerminal; image paths need the longer pause (submitDelayFor).
  const sent = await sendPromptToTerminal(terminalId, textToSend, autoEnter, submitDelayFor(imageCount, textToSend.length));
  // Lets the CONVERSATION tab badge this prompt as queue-sent (queueSentLog.ts).
  // With Auto-Enter off the text is only typed, not sent, so it is not recorded.
  if (sent && autoEnter) recordQueueSent(item.sessionId, { text: promptText, sentAt: Date.now() });
  return sent;
}

export function useGlobalQueueScheduler(): void {
  const firingRefs = useRef<Map<string, boolean>>(new Map());
  const coolDownRefs = useRef<Map<string, number>>(new Map());
  // Per-session auto-resume watchdog state. Holds the attempt ledger that caps
  // how often a transient fault may be auto-continued — see resumeWatchdog.ts.
  const resumeRefs = useRef<Map<string, WatchdogState>>(new Map());
  // Per-session chain gate: holds the next chain step until the step we just
  // sent has actually finished running (observed go busy → back to sendable).
  const chainGateRefs = useRef<Map<string, ChainGate>>(new Map());
  // Per-session once gate: holds the NEXT 'once' item until the previous once's
  // task has actually finished, so multiple queued once items drain one-at-a-
  // time instead of flooding the CLI in a burst.
  const onceGateRefs = useRef<Map<string, OnceGate>>(new Map());
  /** When each session's current status was first seen — see STATUS_SETTLE_MS. */
  const statusSeenRefs = useRef<Map<string, StatusSeen>>(new Map());
  // Per-session queue send the CLI has not acknowledged yet; its Enter is
  // pressed again until a hook does — see submitConfirm.ts.
  const submitRefs = useRef<Map<string, PendingSubmit>>(new Map());

  useEffect(() => {
    let cancelled = false;

    /**
     * Evaluate (and possibly act on) the auto-resume watchdog for one session.
     * Returns true when a resume prompt was sent, so the caller skips the queue
     * this tick rather than typing a second thing into the same prompt box.
     */
    const maybeAutoResume = async (
      sessionId: string,
      session: Session,
      terminalId: string,
      config: QueueAutomationConfig,
      now: number,
    ): Promise<boolean> => {
      const prev = resumeRefs.current.get(sessionId);
      const decision = decideResume(prev, {
        interruption: session.interruption ?? null,
        status: session.status,
        now,
        enabled: config.autoResume,
        maxRetries: config.resumeMaxRetries,
        // Fresh spread per evaluation so sessions that faulted together in a
        // provider-wide outage don't retry in lockstep.
        jitter: Math.random(),
      });

      if (decision.state) resumeRefs.current.set(sessionId, decision.state);
      else resumeRefs.current.delete(sessionId);

      const sessionName = session.title?.trim() || sessionId.slice(0, 6);

      if (decision.justExhausted) {
        showToast(
          `[${sessionName}] Auto-resume gave up after ${config.resumeMaxRetries} attempts — needs you`,
          'error',
          8000,
        );
        return false;
      }

      if (!decision.send) return false;

      const prompt = config.resumePrompt.trim() || DEFAULT_RESUME_PROMPT;
      const attempt = decision.state?.attempts.length ?? 1;

      firingRefs.current.set(sessionId, true);
      try {
        // Always auto-Enter: a resume prompt typed but not submitted leaves the
        // session exactly as stuck as it was, with the extra confusion of text
        // sitting in the box.
        const sent = await sendPromptToTerminal(terminalId, prompt, true);
        if (!sent) {
          // Undo the ledger entry — nothing was actually delivered, so this
          // must not consume the budget. Re-arm for the next tick.
          resumeRefs.current.set(sessionId, {
            ...decision.state!,
            phase: 'armed',
            attempts: decision.state!.attempts.slice(0, -1),
            nextAttemptAt: now + 5_000,
          });
          return false;
        }
        coolDownRefs.current.set(sessionId, Date.now() + 800);
        const reason = faultLabel(session.interruption?.kind ?? 'api_error');
        showToast(
          `[${sessionName}] Auto-resumed after ${reason} (${attempt}/${config.resumeMaxRetries})`,
          'info',
          4000,
        );
        return true;
      } finally {
        firingRefs.current.set(sessionId, false);
      }
    };

    /**
     * Press Enter again for a queue prompt nothing has acknowledged — a swallowed
     * Enter leaves it sitting in the input box (see submitConfirm.ts). Returns
     * true when it pressed Enter, so the caller skips the queue this tick.
     */
    const maybeConfirmSubmit = async (
      sessionId: string,
      session: Session,
      terminalId: string,
      autoEnter: boolean,
      now: number,
    ): Promise<boolean> => {
      const pending = submitRefs.current.get(sessionId);
      if (!pending) return false;
      const decision = submitRetryDecision(pending, {
        now,
        status: session.status,
        activityAt: session.lastActivityAt,
        terminalId,
        userCancelled: !!session.userCancelledAt,
        autoEnter,
      });
      if (decision === 'done') {
        submitRefs.current.delete(sessionId);
        return false;
      }
      if (decision === 'give-up') {
        submitRefs.current.delete(sessionId);
        const sessionName = session.title?.trim() || sessionId.slice(0, 6);
        showToast(
          `[${sessionName}] The CLI has not taken the queued prompt — if it is still in the input box, press Enter`,
          'error',
          8000,
        );
        return false;
      }
      if (decision === 'wait') return false;

      submitRefs.current.set(sessionId, { ...pending, attempts: retriesElapsed(now - pending.enterAt) });
      firingRefs.current.set(sessionId, true);
      try {
        await pressEnterInTerminal(terminalId);
      } finally {
        firingRefs.current.set(sessionId, false);
      }
      return true;
    };

    /**
     * The extra Enter before a silent local command's gate releases (`/effort <level>`,
     * `/model <name>`; see localCommandFlush). Returns true when this tick must not type
     * the next item: the Enter was just pressed, or the CLI is still answering it.
     */
    const holdForLocalCommandFlush = async <G extends ChainGate | OnceGate>(
      gates: Map<string, G>,
      sessionId: string,
      session: Session,
      terminalId: string,
      autoEnter: boolean,
      now: number,
    ): Promise<boolean> => {
      const gate = gates.get(sessionId);
      const step = localCommandFlush(gate, {
        status: session.status,
        autoEnter,
        now,
        activityAt: session.lastActivityAt,
      });
      if (step === 'none' || !gate) return false;
      if (step === 'settling') return true;
      gates.set(sessionId, { ...gate, flushedAt: now });
      firingRefs.current.set(sessionId, true);
      try {
        await pressEnterInTerminal(terminalId);
      } finally {
        firingRefs.current.set(sessionId, false);
      }
      return true;
    };

    const evaluateSession = async (sessionId: string): Promise<void> => {
      const firing = firingRefs.current.get(sessionId);
      if (firing) return;

      const sessions = useSessionStore.getState().sessions;
      const session = sessions.get(sessionId);
      if (!session) return;

      // Remember when this status first appeared. Tracked before any early
      // return below, so a status change is never missed on a skipped tick.
      const statusSeen = trackStatus(statusSeenRefs.current.get(sessionId), session.status, Date.now(), session.lastActivityAt);
      statusSeenRefs.current.set(sessionId, statusSeen);

      // ── Multi-device gate ─────────────────────────────────────────────────
      // This scheduler ticks on EVERY connected client. Two devices watching
      // the same session would each evaluate it and each fire — the same queue
      // item typed twice into one PTY, and the auto-resume watchdog burning two
      // attempts out of a budget sized for one. Only the workspace writer
      // (normally the Mac; elected by the server, one at a time) fires queued
      // prompts. Every device may still type and send by hand (Oct 2026: no
      // control baton for people).
      //
      // Placed above the auto-resume call below (not just above the queue),
      // because `maybeAutoResume` runs inside this function and sends prompts
      // of its own. A pending Enter retry is dropped too: it must never press
      // Enter once another device fires the queue.
      if (!firesQueue()) {
        submitRefs.current.delete(sessionId);
        return;
      }

      const queueState = useQueueStore.getState();

      const automationConfig =
        queueState.automation.get(sessionId) ?? DEFAULT_AUTOMATION;
      if (automationConfig.paused) {
        submitRefs.current.delete(sessionId);
        return;
      }

      const terminalId = session.terminalId;
      if (!terminalId) return;

      const now = Date.now();
      const cooldownUntil = coolDownRefs.current.get(sessionId) ?? 0;
      if (now < cooldownUntil) return;

      // ── Unacknowledged send ───────────────────────────────────────────────
      // Above every queue bail-out below: the prompt whose Enter was swallowed
      // is often the last one, so the queue is already empty by now. A tick that
      // presses Enter returns before the gate observation further down; that is
      // safe only because a retry needs `waiting`/`idle`, which are sendable, so
      // the observation would not have recorded work on this tick anyway.
      const confirmed = await maybeConfirmSubmit(
        sessionId,
        session,
        terminalId,
        automationConfig.autoEnter,
        now,
      );
      if (confirmed || cancelled) return;

      // ── Held: the user cancelled, or subagents are still running ──────────
      // Both reach `waiting` without the turn being finished (the server ends an
      // Esc-stopped turn as `waiting`), so nothing automatic may send: not the queue below, and not the
      // auto-resume watchdog, which would otherwise "continue" a turn the user
      // stopped on purpose. A fresh ⚡ NOW still forces one item further down.
      const hold = queueHoldReason(
        { ...session, startReleased: isStartReleased({ sessionId, terminalId }) },
        now,
      );

      // ── Auto-resume watchdog ──────────────────────────────────────────────
      // Runs BEFORE the queue and independently of it: a session interrupted by
      // a 529 needs rescuing whether or not it has queued items, so this must
      // sit above the `items.length === 0` bail-out below. It shares
      // `firingRefs` / `coolDownRefs` with the queue so a resume and a queue
      // fire can never interleave into the same PTY.
      const resumed = hold
        ? false
        : await maybeAutoResume(sessionId, session, terminalId, automationConfig, now);
      if (resumed || cancelled) return;

      const items = queueState.queues.get(sessionId);
      if (!items || items.length === 0) return;

      // Auto-send OFF halts all AUTOMATIC firing, but a manual force-start and
      // an already in-flight chain must still run (see header). Bail early when
      // OFF and there is neither, so an idle/disabled queue costs ~nothing per
      // tick (one scan) instead of walking the whole evaluation. Per-session:
      // read off THIS session's automation config, not a global flag.
      const autoSend = automationConfig.autoSend;
      // Read once here (not just at fire time below) so both gate decisions
      // and the eventual send agree on the same toggle state for this tick —
      // see resolveNoWorkFallbackMs in queueScheduler.ts for why the gates
      // need it at all.
      const autoEnter = automationConfig.autoEnter;
      const hasActiveWork = items.some(
        (it) => !it.disabled && (it.forceStart || isExecuting(it)),
      );
      if (!autoSend && !hasActiveWork) return;

      const sessionStatus = session.status;
      // Busy-ness is read from the raw status; readiness also needs the status
      // to have settled (STATUS_SETTLE_MS), so a cancel mark that lands a
      // moment after its Stop is always seen before anything sends.
      const rawSendable = isSendableStatus(sessionStatus);
      const settled = statusSettled(statusSeen, now);
      const sessionWaiting = rawSendable && settled;

      // Chain-gate observation: if a gate is open for this session and the
      // session is currently busy, record that the prior step's work has
      // begun. This MUST run before any early-return below (idle-guard,
      // skip-prompting) so a busy tick is never missed just because no item
      // was picked this cycle.
      const openGate = chainGateRefs.current.get(sessionId);
      if (openGate && !rawSendable && !openGate.sawWork) {
        chainGateRefs.current.set(sessionId, { ...openGate, sawWork: true });
      }

      // Same observation for the once gate: record that the previously-sent
      // once item's task has begun the moment the session goes busy. Must also
      // run before any early-return so a busy tick is never missed.
      const openOnceGate = onceGateRefs.current.get(sessionId);
      if (openOnceGate && !rawSendable && !openOnceGate.sawWork) {
        onceGateRefs.current.set(sessionId, { ...openOnceGate, sawWork: true });
      }

      // A FRESH force-start (manual ⚡ NOW) bypasses skip-prompting too — it is
      // a deliberate user action. Disabled rows never force-fire.
      const hasFreshForce = items.some(
        (it) => !it.disabled && it.forceStart && !isExecuting(it),
      );

      // Held (see above): nothing sends until the user acts — their own next
      // prompt or the queue's Resume clears a cancel; subagents finishing
      // clears the other. Loop cadence is left alone, like a paused queue.
      // Only a row you forced may go — see pickWhileHeld below.
      const heldPick = hold ? pickWhileHeld(items, hold) : null;
      if (hold && !heldPick) return;

      const blockedByPrompting =
        automationConfig.skipWhenPrompting && sessionStatus === 'prompting';

      if (blockedByPrompting && !hasFreshForce) {
        // Only roll loop cadence forward while auto-send is ON — when OFF the
        // loops are frozen and must not silently lose their scheduled offset.
        if (autoSend) {
          const advances = advanceBlockedLoops(items, now);
          for (const a of advances) {
            queueState.updateItem(sessionId, a.id, a.patch);
          }
        }
        return;
      }

      // SKIP-while-running: if ANY chain is mid-flight in this session, the
      // in-flight cycle must finish before any new cycle starts — and a loop
      // cycle that comes due in the meantime is DROPPED, not deferred. Rolling
      // every OTHER due loop's nextFireAt forward each tick (advanceBlockedLoops
      // excludes the executing item) means a blocked loop never fires a stale
      // cycle the instant the session frees up. The in-flight item's own steps
      // are still HELD step-by-step by the chain gate below — they complete the
      // current cycle, they aren't skipped. Cadence is only advanced while
      // auto-send is ON (a force-started chain running with auto-send OFF must
      // not roll other loops forward).
      const hasInFlightChain = items.some(isExecuting);
      if (autoSend && hasInFlightChain) {
        const skips = advanceBlockedLoops(items, now);
        for (const s of skips) {
          queueState.updateItem(sessionId, s.id, s.patch);
        }
      }

      const pick = heldPick ?? pickNext(
        items,
        now,
        sessionWaiting,
        automationConfig.idleGuard,
        automationConfig.loopExcludeWindows,
      );
      if (!pick) return;
      // A `/model` or `/effort` typed mid-turn is declined by the CLI, forced (⚡) or not: wait for rest.
      if (holdsForRest(pick, sessionWaiting)) return;

      // Auto-send OFF gate: only a manual force-start or an in-flight chain may
      // fire. Normal due loops/schedules/once items are held until the user
      // turns auto-send back on.
      if (!autoSend && !pick.forceStart && !isExecuting(pick)) return;

      // Chain gate: a mid-chain step must wait for the PREVIOUS step's work to
      // finish before firing. Fresh (non-executing) picks clear any stale gate
      // and fire immediately.
      if (isExecuting(pick)) {
        // `atRest` (status === 'waiting') is the genuine Stop signal — the only
        // reliable "prior step finished" marker. Decayed `idle` must not count; a
        // finished `/compact` (ends in SessionStart, no Stop) does.
        const chainGate = chainGateRefs.current.get(sessionId);
        // A silent command's Enter may have been swallowed: press it again before the next
        // step is typed onto the same line (gate for this item only).
        if (
          chainGate?.itemId === pick.id &&
          (await holdForLocalCommandFlush(chainGateRefs.current, sessionId, session, terminalId, autoEnter, now))
        ) {
          return;
        }
        const atRest = isGateAtRest(sessionStatus, settled, session.events, chainGate);
        const decision = chainGateDecision(
          chainGate,
          pick.id,
          atRest,
          sessionWaiting,
          now,
          resolveNoWorkFallbackMs(autoEnter, chainGate?.localCommand),
          session.lastActivityAt,
          // ⚡ NOW pressed on an already-executing row: release the gate for
          // this one step. The item keeps its execState/execStepIdx, so it
          // resumes where it is parked instead of re-typing step 1 over a
          // running agent. One-shot — `advanceAfterFire` clears `forceStart`
          // in every branch. The idle-guard still applies (PRIORITY 0), so a
          // genuinely busy session is not typed over.
          pick.forceStart === true,
        );
        if (decision === 'hold') return;
      } else {
        // Fresh (non-executing) pick. Sequence 'once' items: hold the next one
        // until the PREVIOUS once's task has finished (observed busy → back to
        // 'waiting'). Other item types keep their existing pacing.
        if (itemType(pick) === 'once') {
          // As the chain gate above: a silent command before this prompt gets its Enter again.
          if (await holdForLocalCommandFlush(onceGateRefs.current, sessionId, session, terminalId, autoEnter, now)) {
            return;
          }
          const onceDecision = onceGateDecision(
            onceGateRefs.current.get(sessionId),
            isGateAtRest(sessionStatus, settled, session.events, onceGateRefs.current.get(sessionId)),
            sessionWaiting,
            now,
            resolveNoWorkFallbackMs(autoEnter, onceGateRefs.current.get(sessionId)?.localCommand),
            session.lastActivityAt,
          );
          if (onceDecision === 'hold') return;
          onceGateRefs.current.delete(sessionId);
        }
        chainGateRefs.current.delete(sessionId);
      }

      // autoEnter was already read above, in time for both gate decisions.

      firingRefs.current.set(sessionId, true);
      try {
        const active = getActiveStep(pick);
        const send = { ...pick, text: active.text, images: active.images };
        // What a finished `/compact` looks like to the gate this send opens (see isGateAtRest).
        const gateRestMemo = {
          afterCompact: isCompactCommand(active.text),
          // `/effort <level>` and `/model <name>` fire no turn — see LOCAL_COMMAND_RELEASE_MS. Only when
          // Enter was actually pressed: with Auto-Enter off the command is merely TYPED, and
          // the gate must not remember it as a quiet one that switching Auto-Enter on would
          // later release onto the same unsent line.
          localCommand: autoEnter && (isEffortCommand(active.text) || isModelCommand(active.text)),
          sessionStartAtOpen: latestSessionStartAt(session.events) ?? 0,
        };
        const sent = await sendToTerminal(terminalId, send, autoEnter);
        if (!sent || cancelled) return;

        coolDownRefs.current.set(sessionId, Date.now() + 800);
        // Watch for the CLI to take it: a swallowed Enter is pressed again.
        if (mayConfirmSubmit(active.text, autoEnter)) {
          submitRefs.current.set(sessionId, {
            terminalId,
            enterAt: Date.now(),
            activityAtOpen: session.lastActivityAt,
            attempts: 0,
          });
        } else {
          submitRefs.current.delete(sessionId);
        }

        const advance = advanceAfterFire(pick, Date.now());
        if (advance.action === 'remove') {
          useQueueStore.getState().remove(sessionId, pick.id);
          chainGateRefs.current.delete(sessionId);
          // If we just sent a 'once' item, open the once gate so the NEXT once
          // waits for THIS one's task to finish before it fires.
          if (itemType(pick) === 'once') {
            onceGateRefs.current.set(sessionId, {
              sawWork: false,
              openedAt: Date.now(),
              // Pre-send stamp: any later hook event moves lastActivityAt past
              // this, proving the CLI took the prompt.
              activityAtOpen: session.lastActivityAt,
              ...gateRestMemo,
            });
          }
        } else if (advance.action === 'continue') {
          useQueueStore.getState().updateItem(sessionId, pick.id, advance.patch);
          // Open a gate so the NEXT step waits for THIS step's work to finish.
          chainGateRefs.current.set(sessionId, {
            itemId: pick.id,
            sawWork: false,
            openedAt: Date.now(),
            // Pre-send stamp — see the once gate above.
            activityAtOpen: session.lastActivityAt,
            ...gateRestMemo,
          });
        } else {
          // reschedule — chain completed, no gate needed for the next cycle.
          useQueueStore.getState().updateItem(sessionId, pick.id, advance.patch);
          chainGateRefs.current.delete(sessionId);
        }

        // Toast — always prefixed with session name so background fires are
        // attributable. (When this fired inside QueueTab, the user was always
        // looking at the session that fired; now they might not be.)
        const totalSteps = totalChainSteps(pick);
        let label: string;
        if (advance.action === 'continue') {
          const wasExecuting = isExecuting(pick);
          const phaseLabel = wasExecuting
            ? pick.execState === 'main'
              ? 'main'
              : pick.execState === 'after'
                ? `after-step ${(pick.execStepIdx ?? 0) + 1}`
                : `before-step ${(pick.execStepIdx ?? 0) + 1}`
            : (pick.beforeChain?.length ?? 0) > 0
              ? 'before-step 1'
              : 'main';
          label = `Chain ${phaseLabel} sent (${currentChainStep({ ...pick, execState: pick.execState ?? 'idle' })} / ${totalSteps})`;
        } else {
          label =
            itemType(pick) === 'once'
              ? 'Auto-sent queued prompt'
              : itemType(pick) === 'loop'
                ? totalSteps > 1
                  ? 'Loop chain complete'
                  : 'Loop fired'
                : totalSteps > 1
                  ? 'Schedule chain complete'
                  : 'Scheduled prompt fired';
        }
        const sessionName = session.title?.trim() || sessionId.slice(0, 6);
        showToast(`[${sessionName}] ${label}`, 'info', 2000);
      } finally {
        firingRefs.current.set(sessionId, false);
      }
    };

    const evaluateAll = (): void => {
      if (cancelled) return;
      // Offer "It is ready — send anyway" only in the window that fires the queue (Ruling P4-57): a release lives in
      // this window's store, so any other window could only show a button that does nothing.
      setReleaseWindow(firesQueue());
      // The auto-send gate now lives INSIDE evaluateSession: a manual
      // force-start or an in-flight chain must run even while auto-send is OFF,
      // so we no longer short-circuit the whole tick on the toggle here. Each
      // session re-reads `autoSend` and bails early when there's nothing to do.
      const sessionIds = Array.from(useSessionStore.getState().sessions.keys());
      // Fire-and-forget per session — independent firingRefs let multiple
      // sessions fire in parallel without blocking each other.
      for (const sid of sessionIds) {
        void evaluateSession(sid);
      }
    };

    evaluateAll();
    const interval = setInterval(evaluateAll, 1000);
    return () => {
      cancelled = true;
      clearInterval(interval);
      setReleaseWindow(false);
    };
  }, []);
}
