// callManager.ts — at most one voice call at a time.
//
// A new call replaces the one in progress, but only once its OpenAI session exists: a refused setup (bad SDP, no
// access) leaves the current call alone. A second start while one is still being set up is refused (CallBusyError),
// so two overlapping requests can never leave an unowned call billing beside the new one.

import log from '../logger.js';
import type { LiveSessionCreated, Sideband, CreateLiveInput } from './liveApi.js';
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
  apiKey(): string | null;
  voice(): string;
  createSession(input: CreateLiveInput): Promise<LiveSessionCreated>;
  /** contextPack.instructionsVocabulary for this caller (and the called session), added to the voice's instructions. */
  vocabulary?(owner: CallOwner, target: SessionTarget | null): string;
  attach(apiKey: string, sessionId: string): Sideband;
  /** Starts the call on the attached sideband; the owner decides which sessions it may hear about and act on. */
  startCall(input: { sideband: Sideband; reattach: () => Sideband; owner: CallOwner; target: SessionTarget | null }): VoiceCall;
  newId(): string;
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
  start(input: { sdp: string; owner: CallOwner; target?: SessionTarget | null }): Promise<{ callId: string; sdp: string }>;
  end(callId: string, caller: CallOwner): boolean;
  active(): ActiveCall | null;
  /** The call with this id and when it started, when `caller` may control it (mayControl); else null. */
  callFor(callId: string, caller: CallOwner): { call: VoiceCall; startedAt: number; target: SessionTarget | null } | null;
  /** Ends any call (server shutdown) and refuses calls still being set up. */
  close(): void;
}

/** This Mac may end any call; a remote caller only its own. */
export function mayControl(call: ActiveCall, caller: CallOwner): boolean {
  return caller.isLocal || (!call.owner.isLocal && call.owner.key !== '' && call.owner.key === caller.key);
}

export function createCallManager(deps: CallManagerDeps): CallManager {
  let current: (ActiveCall & { call: VoiceCall }) | null = null;
  let starting = false;
  let closed = false;

  function endCurrent(): void {
    const c = current;
    current = null;
    c?.call.end();
  }

  return {
    async start({ sdp, owner, target = null }) {
      const apiKey = deps.apiKey();
      if (apiKey === null) throw new Error('No OpenAI API key is set');
      if (starting) throw new CallBusyError();
      starting = true;
      try {
        // The words this caller is likely to say (contextPack.ts): a failure costs the vocabulary, never the call.
        let vocabulary = '';
        try { vocabulary = deps.vocabulary?.(owner, target) ?? ''; } catch (err) {
          log.warn('voice', `The call vocabulary failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        const instructions = target ? sessionInstructions(target.title, vocabulary) : frontInstructions(vocabulary);
        const created = await deps.createSession({ apiKey, sdp, instructions, voice: deps.voice() });
        const reattach = (): Sideband => deps.attach(apiKey, created.sessionId);
        const call = deps.startCall({ sideband: reattach(), reattach, owner, target });
        if (closed) {
          call.end();
          throw new Error('The server is shutting down');
        }
        endCurrent();
        const entry = { callId: deps.newId(), startedAt: deps.now(), owner, target, call };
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
        return { callId: entry.callId, sdp: created.sdp };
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

    close() {
      closed = true;
      endCurrent();
    },
  };
}
