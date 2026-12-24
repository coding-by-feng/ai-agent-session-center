// callManager.ts — the voice calls of this computer (several since Dec 24 2026; one at a time before).
//
// Calls are kept by id, with no cap on how many (user decision, Dec 24 2026): exactly one is live (not paused) on this
// server, whoever owns it, and any number wait paused. Starting a call pauses the live one, and so does resuming a
// paused call (voiceCall.ts setPaused). A paused call holds no Gemini socket, so it costs nothing at Google; on the Mac
// it keeps its line object, resumption handle, transcript and a bounded set of held updates (turnGate.ts
// holdWhilePaused), and ends itself after PAUSED_MAX_MS. Google's concurrent-session caps (gemini-live-1: 5 on the Free
// tier, 100 / 250 / 1,000 on Paid Tiers 1 to 3, per project; none stated for gemini-4-live; read Dec 24 2026 at
// aistudio.google.com/docs/rate-limits) count open sockets, so one live call is always within them. A phone or a Client
// keeps several calls too (Dec 24 2026; before, its new call ended its previous one). An older phone app hangs up its
// call before it asks for another, and a device that vanished is noticed by its audio socket (callAudioRelay.ts).
//
// A new call is added only once its Gemini line is up (setupComplete): a refused setup (bad key, no access) leaves the
// other calls alone. A second start while one is still being set up is refused (CallBusyError), so two overlapping
// requests can never leave an unowned call billing beside the new one.

import log from '../logger.js';
import { timingSafeEqual } from 'crypto';
import { SETUP_TIMEOUT_MS, type GeminiCall } from './geminiLive.js';
import { TICKET_TTL_MS } from './callAudioRelay.js';
import type { VoiceCall } from './voiceCall.js';
import { frontInstructions, sessionInstructions } from './voiceText.js';
import type { SessionTarget } from './sessionBrain.js';

/**
 * The longest one pause/resume switch may hold the others back: a resume may try the handle and then one fresh line,
 * each up to SETUP_TIMEOUT_MS, plus slack. A switch that never settles must not lock the manager (review, Dec 24 2026).
 */
export const SWITCH_TIMEOUT_MS = 2 * SETUP_TIMEOUT_MS + 5_000;

/** A pause or resume did not finish in SWITCH_TIMEOUT_MS (the router answers 504 `timeout`). */
export class SwitchTimeoutError extends Error {
  constructor() {
    super('The call did not finish pausing or resuming in time');
    this.name = 'SwitchTimeoutError';
  }
}

/** Who a call belongs to: this Mac, or the remote sign-in that started it. Only its owner may see or end it. */
export interface CallOwner {
  isLocal: boolean;
  /** A stable key for the caller (the phone's pairing id, the sign-in lineage); '' for this Mac. */
  key: string;
}

export interface CallManagerDeps {
  /** The Gemini API key calls use (voiceSettings.ts geminiApiKey). */
  apiKey(): string | null;
  voice(): string;
  /** Opens the call's Gemini line (geminiLive.ts openGeminiCall); `ready` settles on setupComplete. */
  openLine(input: { apiKey: string; instructions: string; voice: string }): GeminiCall;
  /** contextPack.instructionsVocabulary for this caller (and the called session), added to the voice's instructions. */
  vocabulary?(owner: CallOwner, target: SessionTarget | null): string;
  /** Starts the call on its line; the owner decides which sessions it may hear about and act on. */
  startCall(input: { sideband: GeminiCall; owner: CallOwner; target: SessionTarget | null }): VoiceCall;
  newId(): string;
  /** The one-time secret the caller's device opens the call's audio socket with (callAudioRelay.ts). */
  newTicket(): string;
  now(): number;
  /** A call ended (Dec 15 2026): saved for review (callRecords.ts). Never in the way of the call itself. */
  onCallEnded?(ended: { callId: string; startedAt: number; endedAt: number; owner: CallOwner; target: SessionTarget | null; reason: string; call: VoiceCall }): void;
}

export class CallBusyError extends Error {
  constructor() {
    super('A call is already being set up');
    this.name = 'CallBusyError';
  }
}

export interface ActiveCall {
  callId: string;
  startedAt: number;
  owner: CallOwner;
  /** The one session this call talks to (Dec 2 2026); null for a call to the Voice central. */
  target: SessionTarget | null;
}

/** A call as listed (Dec 24 2026): paused, since when, and whether it is the live one. */
export interface CallInfo extends ActiveCall {
  paused: boolean;
  pausedAt: number | null;
  live: boolean;
}

export interface CallManager {
  start(input: { owner: CallOwner; target?: SessionTarget | null }): Promise<{ callId: string; ticket: string }>;
  end(callId: string, caller: CallOwner): boolean;
  /** Ends every call of a remote sign-in that is gone (a revoked phone). */
  endFor(ownerKey: string): void;
  /** Every call, oldest first (filter with mayControl before showing one to a caller). */
  calls(): CallInfo[];
  /** The call with this id and when it started, when `caller` may control it (mayControl); else null. */
  callFor(callId: string, caller: CallOwner): { call: VoiceCall; startedAt: number; target: SessionTarget | null } | null;
  /**
   * Pauses or resumes that call for a caller who may control it; resuming pauses the call live now. Null when there is
   * no such call for them; `active: false` when a resume could not reopen the line and the call ended.
   */
  setPaused(callId: string, caller: CallOwner, paused: boolean): Promise<{ paused: boolean; active: boolean } | null>;
  /**
   * The line of call `callId` for the device holding its ticket: good once, within TICKET_TTL_MS. Null otherwise. The
   * ticket was given only to the caller that started the call, so holding it is the device's proof.
   */
  claimAudio(callId: string, ticket: string): { line: GeminiCall; call: VoiceCall } | null;
  /** Ends every call (server shutdown) and refuses calls still being set up. */
  close(): void;
}

/** This Mac may end any call; a remote caller only its own. */
export function mayControl(call: ActiveCall, caller: CallOwner): boolean {
  return caller.isLocal || (!call.owner.isLocal && call.owner.key !== '' && call.owner.key === caller.key);
}

interface Entry extends ActiveCall {
  call: VoiceCall;
  line: GeminiCall;
  /** This call's audio ticket until a device uses it (or it expires). */
  ticket: { value: string; at: number } | null;
  /** Ends the call if its ticket runs out unused: a device that never connected leaves no paid line behind. */
  ticketTimer: ReturnType<typeof setTimeout> | null;
}

export function createCallManager(deps: CallManagerDeps): CallManager {
  const entries = new Map<string, Entry>();
  let starting = false;
  let closed = false;
  /**
   * Pausing and resuming run one after another: a call still reopening its line reads as paused, so a second resume
   * (or a start) running beside it would leave two calls live.
   */
  let switching: Promise<unknown> = Promise.resolve();
  function serial<T>(step: () => Promise<T>): Promise<T> {
    const run = switching.then(() => withTimeout(step()));
    switching = run.catch(() => undefined);
    return run;
  }

  /** The step, or SwitchTimeoutError once it has taken SWITCH_TIMEOUT_MS: the next switch never waits longer. */
  function withTimeout<T>(step: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SwitchTimeoutError()), SWITCH_TIMEOUT_MS);
      (timer as { unref?: () => void }).unref?.();
    });
    return Promise.race([step, late]).finally(() => clearTimeout(timer));
  }

  function clearTicket(entry: Entry): void {
    if (entry.ticketTimer !== null) clearTimeout(entry.ticketTimer);
    entry.ticketTimer = null;
    entry.ticket = null;
  }

  function endEntry(entry: Entry): void {
    entries.delete(entry.callId);
    clearTicket(entry);
    entry.call.end();
  }

  const isLive = (e: Entry): boolean => e.call.isActive() && !e.call.pauseState().paused;

  /** Pauses every live call but `keep`: one live call per computer. */
  async function pauseOthers(keep: string): Promise<void> {
    const live = [...entries.values()].filter((e) => e.callId !== keep && isLive(e));
    for (const e of live) {
      log.info('voice', `Call ${e.callId} paused: another call is live`);
      await e.call.setPaused(true);
    }
  }

  function add(owner: CallOwner, target: SessionTarget | null, call: VoiceCall, line: GeminiCall): Entry {
    const entry: Entry = { callId: deps.newId(), startedAt: deps.now(), owner, target, call, line, ticket: null, ticketTimer: null };
    entries.set(entry.callId, entry);
    call.onEnded((reason) => {
      log.info('voice', `Call ${entry.callId} ended (${reason})`);
      if (entries.get(entry.callId) === entry) entries.delete(entry.callId);
      clearTicket(entry);
      try {
        deps.onCallEnded?.({ callId: entry.callId, startedAt: entry.startedAt, endedAt: deps.now(), owner, target, reason, call });
      } catch (err) {
        log.warn('voice', `Call ${entry.callId} was not saved for review: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    entry.ticket = { value: deps.newTicket(), at: deps.now() };
    entry.ticketTimer = setTimeout(() => {
      entry.ticketTimer = null;
      if (entries.get(entry.callId) !== entry || entry.ticket === null) return;
      log.warn('voice', `Call ${entry.callId}: no device connected its audio in time; ending it`);
      endEntry(entry);
    }, TICKET_TTL_MS + 1_000);
    (entry.ticketTimer as { unref?: () => void }).unref?.();
    return entry;
  }

  /** The Gemini line for a new call, up and set (setupComplete); a refused setup is closed and thrown. */
  async function openReadyLine(apiKey: string, owner: CallOwner, target: SessionTarget | null): Promise<GeminiCall> {
    // The words this caller is likely to say (contextPack.ts): a failure costs the vocabulary, never the call.
    let vocabulary = '';
    try { vocabulary = deps.vocabulary?.(owner, target) ?? ''; } catch (err) {
      log.warn('voice', `The call vocabulary failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const instructions = target ? sessionInstructions(target.title, vocabulary) : frontInstructions(vocabulary);
    const line = deps.openLine({ apiKey, instructions, voice: deps.voice() });
    try {
      await line.ready;
    } catch (err) {
      line.close();
      throw err;
    }
    return line;
  }

  return {
    async start({ owner, target = null }) {
      const apiKey = deps.apiKey();
      if (apiKey === null) throw new Error('No Gemini API key is set');
      if (starting) throw new CallBusyError();
      starting = true;
      try {
        const line = await openReadyLine(apiKey, owner, target);
        const call = deps.startCall({ sideband: line, owner, target });
        if (closed) {
          call.end();
          throw new Error('The server is shutting down');
        }
        const entry = add(owner, target, call, line);
        // The new call is up whatever happens here: a stuck switch only leaves another call unpaused, logged.
        await serial(() => pauseOthers(entry.callId)).catch((err: unknown) => {
          log.warn('voice', `Pausing the other calls failed: ${err instanceof Error ? err.message : String(err)}`);
        });
        log.info('voice', `Call ${entry.callId} started from ${owner.isLocal ? 'this Mac' : 'a remote device'}`);
        return { callId: entry.callId, ticket: (entry.ticket as { value: string }).value };
      } finally {
        starting = false;
      }
    },

    end(callId, caller) {
      const entry = entries.get(callId);
      if (!entry || !mayControl(entry, caller)) return false;
      endEntry(entry);
      return true;
    },

    endFor(ownerKey) {
      if (ownerKey === '') return;
      for (const e of [...entries.values()]) if (!e.owner.isLocal && e.owner.key === ownerKey) endEntry(e);
    },

    calls: () => [...entries.values()].map((e) => {
      const { paused, pausedAt } = e.call.pauseState();
      return { callId: e.callId, startedAt: e.startedAt, owner: e.owner, target: e.target, paused, pausedAt, live: e.call.isActive() && !paused };
    }),

    callFor(callId, caller) {
      const entry = entries.get(callId);
      if (!entry || !mayControl(entry, caller)) return null;
      return { call: entry.call, startedAt: entry.startedAt, target: entry.target };
    },

    setPaused(callId, caller, paused) {
      const entry = entries.get(callId);
      if (!entry || !mayControl(entry, caller)) return Promise.resolve(null);
      return serial(async () => {
        // Ended (or replaced) while an earlier switch ran: no such call any more.
        if (entries.get(callId) !== entry) return null;
        if (!paused) await pauseOthers(callId);
        await entry.call.setPaused(paused);
        const active = entry.call.isActive();
        return { paused: active ? entry.call.pauseState().paused : false, active };
      });
    },

    claimAudio(callId, offered) {
      const entry = entries.get(callId);
      const t = entry?.ticket ?? null;
      if (!entry || !t || !offered) return null;
      // A late ticket opens nothing; the ticket timer still ends the call.
      if (deps.now() - t.at > TICKET_TTL_MS) return null;
      const a = Buffer.from(offered);
      const b = Buffer.from(t.value);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      clearTicket(entry);
      return { line: entry.line, call: entry.call };
    },

    close() {
      closed = true;
      for (const e of [...entries.values()]) endEntry(e);
    },
  };
}
