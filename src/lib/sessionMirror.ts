/**
 * sessionMirror.ts — the page's copy of each session as the server last sent it, so a `session_patch`
 * (sessionPatch.ts) can be turned back into the whole `session_update` every consumer already handles.
 *
 * It sits in the socket layer (wsClient.ts): nothing above it knows patches exist. A patch that does not
 * apply to the revision held here is dropped and the session is asked for once (`resync`); the whole
 * copy that comes back makes patches apply again. A new snapshot starts it over.
 */
import { applySessionPatch, type SessionPatch } from './sessionPatch.js';

type Dict = Record<string, unknown>;

export interface MirrorResult {
  /** The message to hand on, or null when there is none (a patch that did not apply). */
  message: unknown;
  /** Ask the server for this session whole. */
  resync?: string;
}

function isObject(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null;
}

/**
 * How long to wait for the whole copy before asking again. The server answers at most once a second
 * per session, and not at all while megabytes wait for this device.
 */
export const RESYNC_RETRY_MS = 5000;

export class SessionMirror {
  private held = new Map<string, { rev: number; session: Dict }>();
  /** Sessions asked for and not yet answered, with when: one request per gap, not one per patch. */
  private asked = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  take(msg: unknown): MirrorResult {
    if (!isObject(msg)) return { message: msg ?? null };
    switch (msg.type) {
      case 'snapshot': {
        this.held.clear();
        this.asked.clear();
        const sessions = isObject(msg.sessions) ? msg.sessions : {};
        const revs = isObject(msg.revs) ? msg.revs : {};
        for (const [id, session] of Object.entries(sessions)) {
          const rev = revs[id];
          if (typeof rev === 'number' && isObject(session)) this.hold(id, rev, session);
        }
        return { message: msg };
      }
      case 'session_update': {
        const session = msg.session;
        if (isObject(session) && typeof session.sessionId === 'string') {
          if (typeof session.replacesId === 'string') this.held.delete(session.replacesId);
          if (typeof msg.rev === 'number') this.hold(session.sessionId, msg.rev, session);
          else this.held.delete(session.sessionId); // a server that numbers nothing sends no patches
          this.asked.delete(session.sessionId);
        }
        return { message: msg };
      }
      case 'session_removed': {
        if (typeof msg.sessionId === 'string') {
          this.held.delete(msg.sessionId);
          this.asked.delete(msg.sessionId);
        }
        return { message: msg };
      }
      case 'session_patch':
        return this.applyPatch(msg as unknown as SessionPatch);
      default:
        return { message: msg };
    }
  }

  private applyPatch(patch: SessionPatch): MirrorResult {
    const mine = this.held.get(patch.sessionId);
    if (!mine || mine.rev !== patch.base) {
      const askedAt = this.asked.get(patch.sessionId);
      const now = this.now();
      if (askedAt !== undefined && now - askedAt < RESYNC_RETRY_MS) return { message: null };
      this.asked.set(patch.sessionId, now);
      return { message: null, resync: patch.sessionId };
    }
    const session = applySessionPatch(mine.session, patch);
    this.hold(patch.sessionId, patch.rev, session);
    return {
      message: { type: 'session_update', session, ...(patch.team !== undefined ? { team: patch.team } : {}) },
    };
  }

  /** Kept as its own shallow copy: the object handed on belongs to the page, which may change it. */
  private hold(id: string, rev: number, session: Dict): void {
    this.held.set(id, { rev, session: { ...session } });
  }
}
