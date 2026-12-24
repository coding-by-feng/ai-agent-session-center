// sessionWire.ts — what each session looked like the last time it was sent, so the next send can be
// "what changed" instead of the whole session again (Nov 2026; the format is src/lib/sessionPatch.ts).
//
// One state per session, shared by every device: a revision number and the JSON of each field as last
// sent. `encode` turns a `session_update` into two payloads from ONE pass over the session: the whole
// message (for a device that takes no patches, or needs the whole thing) and, when a previous state
// exists, a patch from that state to this one. `refresh` is for a snapshot: it states the sessions as
// they are now and returns their revisions, so the device that gets the snapshot can apply what follows.
//
// The revision moves on every send. A device that was not sent one (a slow socket, a session that was
// hidden from it) holds an older revision, sees a patch that does not apply, and asks for a full copy
// (`current`). Nothing is ever applied to the wrong base.
import type { ListSplice } from '../src/lib/sessionPatch.js';

interface WireState {
  rev: number;
  /** Field name → JSON of its value, in the session's own key order. */
  fields: Map<string, string>;
  /** For a list field: JSON of each entry. */
  items: Map<string, string[]>;
}

export interface EncodedUpdate {
  /** The whole `session_update`, with `rev`. */
  full: string;
  /** The same update as a `session_patch`, or null when the session must go whole. */
  patch: string | null;
  rev: number;
}

export interface SessionWire {
  encode(message: { type: string; [key: string]: unknown }): EncodedUpdate;
  /** State these sessions as they are now; returns each one's revision (sessionId → rev). */
  refresh(sessions: Iterable<unknown>): Record<string, number>;
  /** The session as last sent, as a whole `session_update`; null when it was never sent. */
  current(sessionId: string): string | null;
  forget(sessionId: string): void;
  clear(): void;
}

/** A patch is used only when it is clearly smaller than the whole session. */
const PATCH_WORTH_IT = 0.6;

function serialize(session: Record<string, unknown>): Pick<WireState, 'fields' | 'items'> {
  const fields = new Map<string, string>();
  const items = new Map<string, string[]>();
  for (const [key, value] of Object.entries(session)) {
    if (Array.isArray(value)) {
      // As JSON.stringify writes a list: an entry that has no JSON form is `null`.
      const parts = value.map((entry) => JSON.stringify(entry) ?? 'null');
      items.set(key, parts);
      fields.set(key, `[${parts.join(',')}]`);
      continue;
    }
    const json = JSON.stringify(value);
    if (json !== undefined) fields.set(key, json); // undefined, a function: no key, as JSON.stringify
  }
  return { fields, items };
}

function sameFields(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, json] of a) if (b.get(key) !== json) return false;
  return true;
}

/** `next` as `before` minus `drop` from the front, the next `keep` entries, then `push`; null when unrelated. */
function spliceOf(before: string[], next: string[]): { drop: number; keep: number; push: string[] } | null {
  if (before.length === 0 || next.length === 0) return null;
  const drop = before[0] === next[0] ? 0 : before.indexOf(next[0]);
  if (drop < 0) return null;
  const most = Math.min(before.length - drop, next.length);
  let keep = 0;
  while (keep < most && before[drop + keep] === next[keep]) keep += 1;
  return keep === 0 ? null : { drop, keep, push: next.slice(keep) };
}

/** Everything on the message besides `type` and `session` (the team), as `,"key":value…`. */
function extrasOf(message: Record<string, unknown>): string {
  let out = '';
  for (const [key, value] of Object.entries(message)) {
    if (key === 'type' || key === 'session' || key === 'rev') continue;
    const json = JSON.stringify(value);
    if (json !== undefined) out += `,${JSON.stringify(key)}:${json}`;
  }
  return out;
}

function fullOf(fields: Map<string, string>, rev: number, extras = '', skip?: string): string {
  const body: string[] = [];
  for (const [key, json] of fields) if (key !== skip) body.push(`${JSON.stringify(key)}:${json}`);
  return `{"type":"session_update","session":{${body.join(',')}}${extras},"rev":${rev}}`;
}

function patchOf(sessionId: string, before: WireState, next: Pick<WireState, 'fields' | 'items'>, rev: number, extras: string): string {
  const set: string[] = [];
  const splice: string[] = [];
  for (const [key, json] of next.fields) {
    if (before.fields.get(key) === json) continue;
    const was = before.items.get(key);
    const now = next.items.get(key);
    const change = was && now ? spliceOf(was, now) : null;
    if (change) {
      const text = `${JSON.stringify(key)}:{"drop":${change.drop},"keep":${change.keep},"push":[${change.push.join(',')}]}`;
      if (text.length < json.length) { splice.push(text); continue; }
    }
    set.push(`${JSON.stringify(key)}:${json}`);
  }
  const del: string[] = [];
  for (const key of before.fields.keys()) if (!next.fields.has(key)) del.push(JSON.stringify(key));
  return `{"type":"session_patch","sessionId":${JSON.stringify(sessionId)},"base":${before.rev},"rev":${rev}`
    + (set.length ? `,"set":{${set.join(',')}}` : '')
    + (del.length ? `,"del":[${del.join(',')}]` : '')
    + (splice.length ? `,"splice":{${splice.join(',')}}` : '')
    + `${extras}}`;
}

export function createSessionWire(): SessionWire {
  const states = new Map<string, WireState>();

  function idOf(session: unknown): string | null {
    const id = session && typeof session === 'object' ? (session as { sessionId?: unknown }).sessionId : null;
    return typeof id === 'string' && id !== '' ? id : null;
  }

  return {
    encode(message) {
      const sessionId = idOf(message.session);
      if (sessionId === null) return { full: JSON.stringify(message), patch: null, rev: 0 };
      const next = serialize(message.session as Record<string, unknown>);
      // A card that moved to this id leaves its old id behind for good: no `session_removed` follows.
      const movedFrom = (message.session as { replacesId?: unknown }).replacesId;
      if (typeof movedFrom === 'string' && movedFrom !== sessionId) states.delete(movedFrom);
      const before = states.get(sessionId);
      const rev = (before?.rev ?? 0) + 1;
      const extras = extrasOf(message);
      const full = fullOf(next.fields, rev, extras);
      states.set(sessionId, { rev, ...next });
      // Whole when a device may not hold the session at all: its first send, a card that moved to this id
      // (`replacesId` is a one-shot the page acts on), or one that just became shared or hidden.
      const whole = !before
        || next.fields.has('replacesId')
        || before.fields.get('remoteVisible') !== next.fields.get('remoteVisible');
      if (whole) return { full, patch: null, rev };
      const patch = patchOf(sessionId, before, next, rev, extras);
      return { full, patch: patch.length < full.length * PATCH_WORTH_IT ? patch : null, rev };
    },

    refresh(sessions) {
      const revs: Record<string, number> = {};
      for (const session of sessions) {
        const sessionId = idOf(session);
        if (sessionId === null) continue;
        const next = serialize(session as Record<string, unknown>);
        const before = states.get(sessionId);
        if (before && sameFields(before.fields, next.fields)) {
          revs[sessionId] = before.rev;
          continue;
        }
        const rev = (before?.rev ?? 0) + 1;
        states.set(sessionId, { rev, ...next });
        revs[sessionId] = rev;
      }
      return revs;
    },

    current(sessionId) {
      const state = states.get(sessionId);
      // Without `replacesId`: the page acts on a move once, when the update that announced it arrived.
      // (It stays in the state so the next patch removes it from the devices that got it.)
      return state ? fullOf(state.fields, state.rev, '', 'replacesId') : null;
    },

    forget(sessionId) {
      states.delete(sessionId);
    },

    clear() {
      states.clear();
    },
  };
}

export type { ListSplice };
