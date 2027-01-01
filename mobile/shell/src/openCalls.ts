// openCalls.ts — the phone's voice calls as data (Dec 24 2026, several calls): one call as the wiring keeps it, the
// rows of the call page's list, and the one microphone all calls share. callWiring.ts runs them.
import type { CallWaiting } from './callControl.js';
import type { SavedMac } from './savedMacs.js';
import type { Screen } from './ui/screen.js';
import { formatDuration, type CallLine, type CallSession, type CentralCli } from './voiceCall.js';
import type { AudioEnv, CallAudioLine, MediaStreamLike } from './voiceAudio.js';

export type CallScreen = Extract<Screen, { name: 'call' }>;

/**
 * One call of this phone. `view` is what the call page shows while this is the current call; it keeps changing while
 * another call is on screen (its transcript, its end). A call that is over stays only while its page is on screen.
 */
export interface PhoneCall {
  readonly key: string;
  readonly mac: SavedMac;
  view: CallScreen;
  /** Set once signed in, and once the Mac gave the call its id. */
  line: CallLine | null;
  callId: string | null;
  audio: CallAudioLine | null;
  /** The replies already shown as Central lines (by the Mac's `at`). */
  seen: readonly number[];
  /** The CLI that answers, from the last progress read: the ＋ Add sheet lists its commands. */
  cli: CentralCli;
  /** Bumped by each add or removal here, so a progress read that started before it can't undo it. */
  edits: number;
  /** The same for the "Not sent yet" rows: bumped when a change starts and when the Mac answers it. */
  rowEdits: number;
  waiting: CallWaiting | null;
  /** When it was paused, on this phone's clock. */
  pausedAt: number | null;
  /** The Mac has listed this call: only then does its absence, or a 404, mean it ended (an older Mac has no list). */
  listed: boolean;
  /** Last pause, resume or connection here: a list asked for before it can't undo it. */
  changedAt: number;
  /** Pause / resume requests still on their way to the Mac. */
  switching: number;
  /** A spoken "pause the call": the Mac pauses its own side a few seconds later (SPOKEN_PAUSE_HOLD_MS). */
  holdUntil: number;
}

export const isOpen = (c: PhoneCall): boolean => c.view.phase === 'starting' || c.view.phase === 'live';
export const isLive = (c: PhoneCall): boolean => c.view.phase === 'live' && !c.view.paused;

let seq = 0;

export function newCall(mac: SavedMac, back: string, session: CallSession | undefined, now: number): PhoneCall {
  seq += 1;
  return {
    key: `call-${seq}`, mac, line: null, callId: null, audio: null, seen: [], cli: 'claude', edits: 0, rowEdits: 0,
    waiting: null, pausedAt: null, listed: false, changedAt: now, switching: 0, holdUntil: 0,
    view: {
      name: 'call', macId: mac.id, back, session, phase: 'starting', message: null, muted: false, paused: false, minimized: false,
      lines: [], central: null, tasks: [], pending: [], adding: 0, addNotice: null, startedAt: null, now, calls: [],
    },
  };
}

/** One line of the call page's list. */
export interface CallRow {
  key: string;
  title: string;
  state: 'live' | 'starting' | 'paused' | 'approval' | 'input';
  /** "Live · 1:10", "Paused 4 min", "Needs your OK". */
  text: string;
  /** The call the page below is about. */
  current: boolean;
  /** The paused call can be switched to now (not while another call is still starting). */
  canResume: boolean;
  /** The session waits for an answer, and this app can show its page over the call. */
  canHandle: boolean;
}

function rowText(c: PhoneCall, now: number): Pick<CallRow, 'state' | 'text'> {
  if (c.view.phase === 'starting') return { state: 'starting', text: 'Calling…' };
  if (c.waiting === 'approval') return { state: 'approval', text: 'Needs your OK' };
  if (c.waiting === 'input') return { state: 'input', text: 'Waiting for you' };
  if (c.view.paused) {
    const min = Math.floor((now - (c.pausedAt ?? now)) / 60_000);
    return { state: 'paused', text: min >= 1 ? `Paused ${min} min` : 'Paused' };
  }
  return { state: 'live', text: `${c.view.lineDown ? 'Reconnecting' : c.view.muted ? 'Muted' : 'Live'} · ${formatDuration(now - (c.view.startedAt ?? now))}` };
}

/** The open calls for the page's list: the live one first, then in the order they were started. */
export function callRows(calls: readonly PhoneCall[], currentKey: string | null, now: number, canShowPage: boolean): CallRow[] {
  const open = calls.filter(isOpen);
  const starting = open.some((c) => c.view.phase === 'starting');
  return [...open.filter(isLive), ...open.filter((c) => !isLive(c))].map((c) => ({
    key: c.key,
    title: c.view.session?.title ?? 'AASC',
    ...rowText(c, now),
    current: c.key === currentKey,
    canResume: c.view.phase === 'live' && c.view.paused && !starting,
    canHandle: c.waiting !== null && canShowPage && !!c.view.session && !starting,
  }));
}

/**
 * One microphone for every call: it opens with the first and stays open until the last one ends, whichever call is
 * live. A second getUserMedia would end the first one's track on iOS, and the background audio session needs the mic
 * open across a pause. A track the system ended meanwhile is replaced on the next ask.
 */
export function shareMicrophone(inner: AudioEnv): { env: AudioEnv; release(): void } {
  let real: Promise<MediaStreamLike> | null = null;
  let stream: MediaStreamLike | null = null;
  const stop = (s: MediaStreamLike): void => { for (const t of s.getTracks()) t.stop(); };
  const open = (): Promise<MediaStreamLike> => {
    if (stream?.getAudioTracks().some((t) => t.readyState === 'ended')) {
      stop(stream);
      real = null;
      stream = null;
    }
    if (real) return real;
    const asked: Promise<MediaStreamLike> = inner.getMicrophone().then((s) => {
      // Released while the phone was still asking: nobody is left to use it.
      if (real !== asked) stop(s);
      else stream = s;
      return s;
    }, (err: unknown) => {
      if (real === asked) real = null;
      throw err;
    });
    real = asked;
    return asked;
  };
  return {
    env: {
      ...inner,
      // A call may mute and unmute the track; it never stops it.
      getMicrophone: async () => {
        const s = await open();
        return { getAudioTracks: () => s.getAudioTracks(), getTracks: () => [] };
      },
      capture: (view, onChunk) => inner.capture(stream ?? view, onChunk),
    },
    release() {
      if (stream) stop(stream);
      stream = null;
      real = null;
    },
  };
}
