// nativeCallAudio.ts — a call's sound when the app itself records and plays it (Dec 27 2026, iPhone and iPad:
// CallAudioEngine.swift). iOS mutes a web page's microphone once the app leaves the screen, whatever its background
// modes say, so there the page only steers: it opens the call's socket, says which way sound may go, and gets the
// transcript. The sound never passes through the page. Android and the desktop keep voiceAudio.ts createCallAudio.
import type { NativeAudioSocket, NativeCallAudio } from './native.js';
import { CallAudioError, type CallAudioLine } from './voiceAudio.js';

export interface SharedNativeAudio {
  /** One call's line; all lines share the phone's one microphone and speaker. */
  line(): CallAudioLine;
  /** The last call is over: the microphone goes. */
  release(): void;
}

export function shareNativeAudio(native: NativeCallAudio): SharedNativeAudio {
  /** Some call wants the microphone. An answer that comes after the last one hung up turns it off again. */
  let wanted = false;

  async function open(): Promise<void> {
    wanted = true;
    const answer = await native.open().catch(() => 'failed' as const);
    if (answer !== 'on') throw new CallAudioError(answer === 'denied' ? 'microphone' : 'setup');
    if (!wanted) native.close();
  }

  return {
    line: () => createLine(native, open),
    release() {
      wanted = false;
      native.close();
    },
  };
}

function createLine(native: NativeCallAudio, open: () => Promise<void>): CallAudioLine {
  let socket: NativeAudioSocket | null = null;
  let socketOpen = false;
  let muted = false;
  let paused = false;
  let closed = false;
  let told = false;
  let endedByMac = false;
  const events: Array<(e: unknown) => void> = [];
  const drops: Array<() => void> = [];

  const apply = (): void => socket?.setAudio({ mic: !muted && !paused, voice: !paused });

  function onFrame(text: string): void {
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    if ((frame as { t?: unknown }).t === 'closed') endedByMac = true;
    for (const l of events) l(frame);
  }

  return {
    async open() {
      await open();
      if (closed) throw new CallAudioError('setup');
    },

    connect(url, pin) {
      if (closed) return Promise.reject(new CallAudioError('setup'));
      return new Promise<void>((resolve, reject) => {
        const s = native.openSocket(url, pin);
        socket = s;
        apply();
        s.onOpen(() => {
          socketOpen = true;
          resolve();
        });
        s.onMessage(onFrame);
        s.onClose(() => {
          const wasOpen = socketOpen;
          socketOpen = false;
          if (!wasOpen) reject(new CallAudioError('setup'));
          // The Mac said the call ended ({ t: 'closed' }), or this phone hung up: not a drop.
          else if (!endedByMac && !closed && !told) {
            told = true;
            for (const l of drops) l();
          }
        });
      });
    },

    setMuted(next) {
      muted = next;
      apply();
    },

    setPaused(next) {
      paused = next;
      apply();
    },

    onEvent: (l) => { events.push(l); },
    onDropped: (l) => { drops.push(l); },

    close() {
      if (closed) return;
      closed = true;
      if (socketOpen) socket?.send(JSON.stringify({ t: 'end' }));
      socket?.close();
    },
  };
}
