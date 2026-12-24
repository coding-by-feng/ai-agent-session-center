/**
 * Peer Control R2 (Dec 10 2026, docs/feature/server/peer-control.md): the asks this computer's centrals sent to other
 * computers, so a voice call can say a remote answer that arrived after its central stopped waiting.
 *
 * computer_session_ask notes each ask here; computer_ask_wait marks the ones it returned finished (the central has
 * already told the person). A voice call watches its Voice central's asks from the call's start: every
 * ASK_WATCH_POLL_MS it reads the others from their computers, and reports each one once, when it ends (answered,
 * superseded, stopped, failed) or when ASK_WATCH_GIVE_UP_MS pass without an answer. An ask younger than
 * ASK_WATCH_GRACE_MS is left to the central's own wait.
 */
import { peerAccess } from './peerAccess.js';
import { peerGet, type PeerResult } from './peerClient.js';
import type { PeerAccess, PeerInfo } from './peerAccess.js';

export const ASK_WATCH_POLL_MS = 15_000;
export const ASK_WATCH_GRACE_MS = 55_000;
export const ASK_WATCH_GIVE_UP_MS = 10 * 60_000;
const ASKS_KEPT = 100;
const END_STATES: ReadonlySet<string> = new Set(['answered', 'superseded', 'stopped', 'failed']);

export interface NotedAsk {
  centralId: string;
  peerId: string;
  computer: string;
  key: string;
  sessionTitle: string;
  at: number;
}

export interface AskOutcome {
  computer: string;
  sessionTitle: string;
  key: string;
  /** An end state, `unknown` when that computer no longer knows the ask, or `no-answer` after the give-up time. */
  state: string;
}

let asks: (NotedAsk & { reported: boolean })[] = [];

export function noteAsk(ask: NotedAsk): void {
  asks = [...asks.filter((a) => !(a.peerId === ask.peerId && a.key === ask.key)), { ...ask, reported: false }].slice(-ASKS_KEPT);
}

/** The central has told the person how this ask ended: no voice call repeats it. */
export function markAskReported(peerId: string, key: string): void {
  asks = asks.map((a) => (a.peerId === peerId && a.key === key ? { ...a, reported: true } : a));
}

/** For tests. */
export function resetAskWatch(): void {
  asks = [];
}

export interface AskWatchDeps {
  access?: () => PeerAccess | null;
  get?: (access: PeerAccess, peer: PeerInfo, path: string) => Promise<PeerResult<unknown>>;
  now?: () => number;
  pollMs?: number;
  /**
   * Which asks are this watcher's, by when they were sent (Dec 24 2026): several voice calls may share one central,
   * and each hears only the asks made during its own questions (voice/askWindows.ts). Absent: every ask from `since`.
   */
  accept?: (at: number) => boolean;
}

/**
 * Watch one central's asks sent from `since` on; `onEnd` hears each one once. Returns the stop function. Polls only
 * while there is something to read.
 */
export function watchAsks(centralId: string, since: number, onEnd: (outcome: AskOutcome) => void, deps: AskWatchDeps = {}): () => void {
  const now = deps.now ?? Date.now;
  const accessOf = deps.access ?? peerAccess;
  const get = deps.get ?? ((access, peer, path) => peerGet<unknown>({ access }, peer, path, 'voice call'));
  let stopped = false;
  let running = false;

  const tick = async (): Promise<void> => {
    if (stopped || running) return;
    running = true;
    try {
      const at = now();
      const mine = asks.filter((a) => a.centralId === centralId && a.at >= since && !a.reported && at - a.at >= ASK_WATCH_GRACE_MS
        && (deps.accept?.(a.at) ?? true));
      const access = mine.length > 0 ? accessOf() : null;
      for (const ask of mine) {
        if (stopped || !access) break;
        const report = (state: string): void => {
          markAskReported(ask.peerId, ask.key);
          onEnd({ computer: ask.computer, sessionTitle: ask.sessionTitle, key: ask.key, state });
        };
        const peer = access.list().find((p) => p.id === ask.peerId);
        if (!peer) {
          report('unknown');
          continue;
        }
        const r = await get(access, peer, `/asks/${encodeURIComponent(ask.key)}`);
        const state = r.ok && r.data && typeof r.data === 'object' ? (r.data as { state?: unknown }).state : null;
        if (!r.ok && r.reason === 'not-found') report('unknown');
        else if (typeof state === 'string' && END_STATES.has(state)) report(state);
        else if (at - ask.at >= ASK_WATCH_GIVE_UP_MS) report('no-answer');
      }
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    tick().catch(() => undefined);
  }, deps.pollMs ?? ASK_WATCH_POLL_MS);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
