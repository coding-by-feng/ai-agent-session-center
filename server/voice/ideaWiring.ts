// ideaWiring.ts — ideaActions.ts with this server's real parts (Dec 15 2026). The writes go through this server's own
// routes over loopback (queue, notes, agenda, terminals, rooms), as `voice:idea`; who may reach which session was
// already decided here (`visibleSessions`, the remote-device rule), so the loopback call adds no rule of its own.

import { homedir } from 'node:os';
import log from '../logger.js';
import { PHONE_TERMINALS_PER_MINUTE, phoneLaunchDecision } from '../mobile/phoneProfile.js';
import { cleanTitle } from '../mcp/titleRule.js';
import type { Session } from '../../src/types/session.js';
import { sessionDisplayTitle } from '../../src/lib/sessionDisplayTitle.js';
import { getAllSessions } from '../sessionStore.js';
import { canSeeSession } from '../sessionVisibility.js';
import { createInternalClient, type InternalClient } from '../mcp/client.js';
import { getMcpPort } from '../mcp/runtime.js';
import { internalAuthToken } from '../mcp/internalAuth.js';
import { pendingFilings } from '../mcp/pendingFiling.js';
import type { PromptRequest, PromptResult } from '../promptSubmit.js';
import { matchSessions, runIdea, type FileOutcome, type IdeaActionDeps, type IdeaSession } from './ideaActions.js';
import type { CallRow } from './callRows.js';
import type { IdeaRoute } from './ideaRoute.js';
import { queueEntries } from './queueRows.js';
import type { IdeaAnswer } from './sessionBrain.js';
import { ancestorsOf } from '../../src/lib/roomTree.js';

/** How long a new session gets to start before its idea goes into its queue instead. */
export const START_WAIT_MS = 90_000;
const START_POLL_MS = 2_000;

const READY: ReadonlySet<string> = new Set(['idle', 'waiting']);

let client: InternalClient | null = null;
function api(): InternalClient {
  client ??= createInternalClient({
    port: () => {
      const port = getMcpPort();
      if (port === null) throw new Error('AASC has not said which port it listens on yet');
      return port;
    },
    clientId: 'voice:idea',
    authToken: internalAuthToken,
  });
  return client;
}

const seg = encodeURIComponent;

async function rooms(): Promise<{ id: string; name: string; parentId?: string; sessionIds: string[] }[]> {
  const { currentRooms } = await import('../apiRouter.js');
  return currentRooms();
}

function cliOf(s: Session): 'claude' | 'codex' | null {
  const source = s.cliSource ?? '';
  const command = s.startupCommand ?? '';
  if (source === 'codex' || /^\s*codex\b/.test(command)) return 'codex';
  if (source === 'claude' || /^\s*claude\b/.test(command)) return 'claude';
  return null;
}

export async function ideaSessionOf(s: Session): Promise<IdeaSession> {
  const all = await rooms().catch(() => []);
  return {
    sessionId: s.sessionId,
    terminalId: s.terminalId ?? null,
    title: sessionDisplayTitle(s),
    status: s.status,
    projectPath: s.projectPath ?? '',
    cli: cliOf(s),
    roomId: all.find((r) => r.sessionIds.includes(s.sessionId))?.id ?? null,
  };
}

const toIdea = (s: Session): IdeaSession => ({
  sessionId: s.sessionId,
  terminalId: s.terminalId ?? null,
  title: sessionDisplayTitle(s),
  status: s.status,
  projectPath: s.projectPath ?? '',
  cli: cliOf(s),
  roomId: null,
});

const byTerminal = (terminalId: string): Session | undefined =>
  Object.values(getAllSessions()).find((s) => s.terminalId === terminalId || s.sessionId === terminalId);

/** New sessions opened from remote calls in the last minute: one budget for every remote call together (a cost bound, kept server-wide on purpose). */
let remoteOpens: number[] = [];
function takeRemoteOpen(now = Date.now()): boolean {
  remoteOpens = remoteOpens.filter((t) => now - t < 60_000);
  if (remoteOpens.length >= PHONE_TERMINALS_PER_MINUTE) return false;
  remoteOpens = [...remoteOpens, now];
  return true;
}

export function createIdeaDeps(
  submit: (req: PromptRequest) => Promise<PromptResult>,
  labels: Map<string, string>,
  isLocal = true,
): IdeaActionDeps {
  // Checked before every keystroke, as the prompt route does: a session no longer shared with a phone stops taking it.
  const mayDrive = (id: string): boolean => {
    if (isLocal) return true;
    const s = Object.values(getAllSessions()).find((x) => x.sessionId === id);
    return !!s && canSeeSession(false, s);
  };
  const queue = async (sessionId: string, text: string): Promise<boolean> =>
    (await api().post(`/sessions/${seg(sessionId)}/queue/items`, { text })).ok;
  return {
    visibleSessions: (isLocal) => Object.values(getAllSessions()).filter((s) => canSeeSession(isLocal, s)).map(toIdea),
    queue,
    queueRows: async (sessionId, rows) => {
      const { queueFromCall } = await import('../apiRouter.js');
      return queueFromCall(sessionId, queueEntries(rows), isLocal);
    },
    note: async (sessionId, text) => (await api().post(`/db/sessions/${seg(sessionId)}/notes`, { text })).ok,
    agenda: async (title, description) => (await api().post('/agenda', { title, ...(description ? { description } : {}) })).ok,
    type: async (session, text) => {
      if (session.terminalId === null) return false;
      const result = await submit({ sessionId: session.sessionId, terminalId: session.terminalId, text, mode: 'now', mayDrive });
      return result.outcome === 'submitted' || result.outcome === 'unconfirmed';
    },
    open: async (from, title, isLocal) => {
      if (from.cli === null) return null;
      // A phone's opens count against its terminal budget, as its own New session does (phoneProfile.ts).
      if (!isLocal && !takeRemoteOpen()) return null;
      // The phone's New session rule (phoneProfile.ts), for a call from a phone: a folder under home, never agent config.
      const decision = isLocal ? null : phoneLaunchDecision({ command: from.cli, workingDir: from.projectPath }, [], homedir());
      if (decision && !decision.ok) return null;
      const res = await api().post<{ terminalId?: unknown }>('/terminals', {
        forceNew: true,
        requireExistingDir: true,
        workingDir: decision?.ok ? decision.workingDir : from.projectPath,
        command: from.cli,
        sessionTitle: cleanTitle(title) || 'New idea',
        ...(decision?.ok && !decision.known ? { autoConfirmTrust: false } : {}),
      });
      const id = res.ok ? (res.data as { terminalId?: unknown } | null)?.terminalId : null;
      return typeof id === 'string' && id !== '' ? id : null;
    },
    file: async (terminalId, roomId): Promise<FileOutcome> => {
      const move = async (): Promise<'filed' | 'later' | 'never'> => {
        const res = await api().post('/rooms/ops', { type: 'move', sessionId: terminalId, roomId });
        if (res.ok) return 'filed';
        return res.status === 409 && (res.data as { error?: unknown } | null)?.error === 'no-writer' ? 'later' : 'never';
      };
      const first = await move();
      // Once the session is in any room (the person filed it), its place is theirs; a room gone is 404 (never).
      const retry = async (): Promise<'filed' | 'later' | 'never'> => {
        const card = byTerminal(terminalId);
        const ids = [terminalId, ...(card ? [card.sessionId] : [])];
        if ((await rooms().catch(() => [])).some((r) => r.sessionIds.some((id) => ids.includes(id)))) return 'never';
        return move();
      };
      if (first === 'later') pendingFilings.add(terminalId, roomId, retry);
      return first === 'never' ? 'failed' : first;
    },
    whenStarted: (terminalId, text) => {
      const started = Date.now();
      const step = (): void => {
        const s = byTerminal(terminalId);
        if (s && s.status === 'ended') return;
        if (s?.terminalId && READY.has(s.status)) {
          void submit({ sessionId: s.sessionId, terminalId: s.terminalId, text, mode: 'now', mayDrive }).catch((err: unknown) => {
            log.warn('voice', `A call's idea was not typed into its new session: ${err instanceof Error ? err.message : String(err)}`);
          });
          return;
        }
        if (Date.now() - started > START_WAIT_MS) {
          void queue(s?.sessionId ?? terminalId, text).catch(() => false);
          return;
        }
        setTimeout(step, START_POLL_MS).unref?.();
      };
      setTimeout(step, START_POLL_MS).unref?.();
    },
    roomLabel: (roomId) => labels.get(roomId) ?? null,
  };
}

/** Does a spoken name fit a live session this caller may see? ("Which session?" on a session call.) */
export function sessionNamed(name: string, isLocal: boolean): boolean {
  const live = Object.values(getAllSessions()).filter((s) => canSeeSession(isLocal, s) && s.status !== 'ended');
  return matchSessions(live.map(toIdea), name).length > 0;
}

/** The session call's `idea` (sessionBrain.ts): the called session as it is now, then the route. */
export function ideaHandler(submit: (req: PromptRequest) => Promise<PromptResult>, session: (id: string) => Session | null) {
  return async (route: Exclude<IdeaRoute, { kind: 'send' | 'interrupt' }>, rows: readonly CallRow[], sessionId: string, isLocal: boolean): Promise<IdeaAnswer> => {
    const s = session(sessionId);
    if (!s) return { said: 'That session is gone, so nothing was sent.', done: false };
    const all = await rooms().catch(() => []);
    const labels = new Map(all.map((r) => [r.id, [...ancestorsOf(all, r).reverse(), r].map((x) => x.name).join(' / ')] as const));
    let done = true;
    const deps = { ...createIdeaDeps(submit, labels, isLocal), notTaken: () => { done = false; } };
    const said = await runIdea(route, rows, await ideaSessionOf(s), isLocal, deps);
    return { said, done };
  };
}
