// callSocketAdapter.ts — the shell side of the native call socket (Dec 20 2026, Gemini voice calls): turns the
// CallSocket plugin (CallSocketPlugin.swift / CallSocketPlugin.kt) into native.ts's CallSocket. The plugin is passed
// in, so this runs under vitest without @capacitor/core (callSocketAdapter.test.ts); platform/capacitor.ts wires it.
//   open() is async: sends wait until the socket's `open` event and are dropped once it closed.
//   Events carry the socket's id; each socket listens before it opens and keeps only its own.
//   close() before open() answered closes once the id arrives.
//   onClose is told exactly once: the plugin's `close`, or 1006 when open() or a listener failed.
import type { CallSocket, NativeAudioSocket, OpenCallSocket } from './native.js';

export interface CallSocketListenerHandle {
  remove(): Promise<void>;
}

/** The native plugin (Capacitor plugin name 'CallSocket'). */
export interface CallSocketPlugin {
  open(options: { url: string; pin?: string; audio?: true }): Promise<{ id: string }>;
  send(options: { id: string; text: string }): Promise<void>;
  close(options: { id: string }): Promise<void>;
  /** iOS only: which way sound may go on a socket opened with `audio`. */
  setAudio?(options: { id: string; mic: boolean; voice: boolean }): Promise<void>;
  addListener(event: 'open', listener: (data: { id?: string }) => void): Promise<CallSocketListenerHandle>;
  addListener(event: 'message', listener: (data: { id?: string; text?: string }) => void): Promise<CallSocketListenerHandle>;
  addListener(event: 'close', listener: (data: { id?: string; code?: number }) => void): Promise<CallSocketListenerHandle>;
}

/** Abnormal closure: a failed open, a lost connection, a bridge error. */
export const ABNORMAL_CLOSE = 1006;
/** Events that arrive between open() being called and its id coming back (any socket's); more are dropped. */
const EARLY_EVENTS_MAX = 256;

type SocketEvent =
  | { kind: 'open'; id: string }
  | { kind: 'message'; id: string; text: string }
  | { kind: 'close'; id: string; code: number };

const ignore = (): void => undefined;

export function makeOpenCallSocket(plugin: CallSocketPlugin): OpenCallSocket {
  return (url, pin) => openOne(plugin, url, pin, false);
}

/** The same socket with its sound handled by the app (iOS, Dec 27 2026): only the other frames come to the page. */
export function makeOpenAudioSocket(plugin: CallSocketPlugin): (url: string, pin: string | null) => NativeAudioSocket {
  return (url, pin) => openOne(plugin, url, pin, true);
}

function openOne(plugin: CallSocketPlugin, url: string, pin: string | null, audio: boolean): NativeAudioSocket {
  let state: 'opening' | 'open' | 'closed' = 'opening';
  let id: string | null = null;
  let closeWanted = false;
  /** The last setAudio, for when the id arrives. */
  let sound: { mic: boolean; voice: boolean } | null = null;
  let pending: string[] = [];
  let early: SocketEvent[] = [];
  let handles: CallSocketListenerHandle[] = [];
  const openListeners: Array<() => void> = [];
  const messageListeners: Array<(text: string) => void> = [];
  const closeListeners: Array<(code: number) => void> = [];

  const finish = (code: number): void => {
    if (state === 'closed') return;
    state = 'closed';
    pending = [];
    early = [];
    const toRemove = handles;
    handles = [];
    for (const h of toRemove) void h.remove().catch(ignore);
    for (const l of closeListeners) l(code);
  };

  const handle = (event: SocketEvent): void => {
    if (state === 'closed') return;
    if (id === null) {
      if (early.length < EARLY_EVENTS_MAX) early.push(event);
      return;
    }
    if (event.id !== id) return;
    if (event.kind === 'close') {
      finish(event.code);
    } else if (event.kind === 'open') {
      if (state !== 'opening') return;
      state = 'open';
      const queued = pending;
      pending = [];
      if (!closeWanted) for (const text of queued) void plugin.send({ id, text }).catch(ignore);
      for (const l of openListeners) l();
    } else if (state === 'open') {
      for (const l of messageListeners) l(event.text);
    }
  };

  const start = async (): Promise<void> => {
    try {
      // Listen first: the native socket may report before open()'s answer reaches the page.
      const settled = await Promise.allSettled([
        plugin.addListener('open', (d) => { if (typeof d?.id === 'string') handle({ kind: 'open', id: d.id }); }),
        plugin.addListener('message', (d) => {
          if (typeof d?.id === 'string' && typeof d.text === 'string') handle({ kind: 'message', id: d.id, text: d.text });
        }),
        plugin.addListener('close', (d) => {
          if (typeof d?.id === 'string') handle({ kind: 'close', id: d.id, code: typeof d.code === 'number' ? d.code : ABNORMAL_CLOSE });
        }),
      ]);
      handles = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      if (handles.length < settled.length) throw new Error('listener refused');
      if (closeWanted) {
        finish(ABNORMAL_CLOSE);
        return;
      }
      const res = await plugin.open({ url, ...(pin ? { pin } : {}), ...(audio ? { audio: true as const } : {}) });
      if (typeof res?.id !== 'string' || !res.id) throw new Error('no id');
      id = res.id;
      if (sound && !closeWanted) void plugin.setAudio?.({ id, ...sound }).catch(ignore);
      const replay = early;
      early = [];
      for (const event of replay) handle(event);
      if (closeWanted && state !== 'closed') void plugin.close({ id }).catch(() => finish(ABNORMAL_CLOSE));
    } catch {
      // A refused open, a bad URL, no plugin: the socket never opened (finish removes the listeners).
      finish(ABNORMAL_CLOSE);
    }
  };
  void start();

  return {
    setAudio: (on) => {
      if (state === 'closed' || closeWanted) return;
      sound = on;
      if (id !== null) void plugin.setAudio?.({ id, ...on }).catch(ignore);
    },
    send: (text) => {
      if (state === 'closed' || closeWanted) return;
      if (state === 'opening' || id === null) {
        pending.push(text);
        return;
      }
      void plugin.send({ id, text }).catch(ignore);
    },
    close: () => {
      if (state === 'closed' || closeWanted) return;
      closeWanted = true;
      pending = [];
      // Without an id yet, start() closes once open() answers (or finishes if listening is still under way).
      if (id !== null) void plugin.close({ id }).catch(() => finish(ABNORMAL_CLOSE));
    },
    onOpen: (l) => { openListeners.push(l); },
    onMessage: (l) => { messageListeners.push(l); },
    onClose: (l) => { closeListeners.push(l); },
  };
}
