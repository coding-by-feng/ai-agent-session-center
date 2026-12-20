// callManager.ts — at most one voice call at a time.
//
// A new call replaces the one in progress, but only once its Gemini line is up (setupComplete): a refused setup (bad
// key, no access) leaves the current call alone. A second start while one is still being set up is refused (CallBusyError),
// so two overlapping requests can never leave an unowned call billing beside the new one.

import log from '../logger.js';
import { timingSafeEqual } from 'crypto';
import type { GeminiCall } from './geminiLive.js';
import { TICKET_TTL_MS } from './callAudioRelay.js';
import type { VoiceCall } from './voiceCall.js';
import { frontInstructions, sessionInstructions } from './voiceText.js';
import type { SessionTarget } from './sessionBrain.js';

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

export interface CallManager {
  start(input: { owner: CallOwner; target?: SessionTarget | null }): Promise<{ callId: string; ticket: string }>;
  end(callId: string, caller: CallOwner): boolean;
  active(): ActiveCall | null;
  /** The call with this id and when it started, when `caller` may control it (mayControl); else null. */
  callFor(callId: string, caller: CallOwner): { call: VoiceCall; startedAt: number; target: SessionTarget | null } | null;
  /**
   * The line of call `callId` for the device holding its ticket: good once, within TICKET_TTL_MS. Null otherwise. The
   * ticket was given only to the caller that started the call, so holding it is the device's proof.
   */
  claimAudio(callId: string, ticket: string): { line: GeminiCall; call: VoiceCall } | null;
  /** Ends any call (server shutdown) and refuses calls still being set up. */
  close(): void;
}

/** This Mac may end any call; a remote caller only its own. */
export function mayControl(call: ActiveCall, caller: CallOwner): boolean {
  return caller.isLocal || (!call.owner.isLocal && call.owner.key !== '' && call.owner.key === caller.key);
}

export function createCallManager(deps: CallManagerDeps): CallManager {
  let current: (ActiveCall & { call: VoiceCall; line: GeminiCall }) | null = null;
  /** The current call's audio ticket until a device uses it (or it expires). */
  let ticket: { callId: string; value: string; at: number } | null = null;
  /** Ends the call if its ticket runs out unused: a device that never connected leaves no paid line behind. */
  let ticketTimer: ReturnType<typeof setTimeout> | null = null;

  function clearTicketTimer(): void {
    if (ticketTimer !== null) clearTimeout(ticketTimer);
    ticketTimer = null;
  }
  let starting = false;
  let closed = false;

  function endCurrent(): void {
    const c = current;
    current = null;
    c?.call.end();
  }

  return {
    async start({ owner, target = null }) {
      const apiKey = deps.apiKey();
      if (apiKey === null) throw new Error('No Gemini API key is set');
      if (starting) throw new CallBusyError();
      starting = true;
      try {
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
        const call = deps.startCall({ sideband: line, owner, target });
        if (closed) {
          call.end();
          throw new Error('The server is shutting down');
        }
        endCurrent();
        const entry = { callId: deps.newId(), startedAt: deps.now(), owner, target, call, line };
        current = entry;
        call.onEnded((reason) => {
          log.info('voice', `Call ${entry.callId} ended (${reason})`);
          if (current === entry) current = null;
          try {
            deps.onCallEnded?.({ callId: entry.callId, startedAt: entry.startedAt, endedAt: deps.now(), owner, target, reason, call });
          } catch (err) {
            log.warn('voice', `Call ${entry.callId} was not saved for review: ${err instanceof Error ? err.message : String(err)}`);
          }
        });
        log.info('voice', `Call ${entry.callId} started from ${owner.isLocal ? 'this Mac' : 'a remote device'}`);
        ticket = { callId: entry.callId, value: deps.newTicket(), at: deps.now() };
        clearTicketTimer();
        ticketTimer = setTimeout(() => {
          ticketTimer = null;
          if (current !== entry || ticket?.callId !== entry.callId) return;
          log.warn('voice', `Call ${entry.callId}: no device connected its audio in time; ending it`);
          ticket = null;
          endCurrent();
        }, TICKET_TTL_MS + 1_000);
        (ticketTimer as { unref?: () => void }).unref?.();
        return { callId: entry.callId, ticket: ticket.value };
      } finally {
        starting = false;
      }
    },

    end(callId, caller) {
      if (!current || current.callId !== callId || !mayControl(current, caller)) return false;
      endCurrent();
      return true;
    },

    active: () => (current ? { callId: current.callId, startedAt: current.startedAt, owner: current.owner, target: current.target } : null),

    callFor(callId, caller) {
      if (!current || current.callId !== callId || !mayControl(current, caller)) return null;
      return { call: current.call, startedAt: current.startedAt, target: current.target };
    },

    claimAudio(callId, offered) {
      const c = current;
      const t = ticket;
      if (!c || !t || c.callId !== callId || t.callId !== callId || !offered) return null;
      if (deps.now() - t.at > TICKET_TTL_MS) { ticket = null; return null; }
      const a = Buffer.from(offered);
      const b = Buffer.from(t.value);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      ticket = null;
      clearTicketTimer();
      return { line: c.line, call: c.call };
    },

    close() {
      closed = true;
      clearTicketTimer();
      endCurrent();
    },
  };
}
