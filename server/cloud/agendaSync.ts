/**
 * @module agendaSync
 * Keeps this Mac's AGENDA tasks in step with its AASC Cloud account (Dec 8 2026, docs/feature/server/cloud-agenda-sync.md),
 * so every AASC computer signed in to that account shows the same tasks.
 *
 * Off until the owner turns it on (no backend request before that). It runs here, in the server, never in a browser:
 * the device token stays in the connector and only `/v1/agenda` is called (client.ts allow-list).
 *
 *   write on this Mac ─▶ row dirty ─▶ push ~2 s later ─▶ POST /v1/agenda/batch { ops ≤ 25 }
 *   every 60 s, at start and after a push ─▶ GET /v1/agenda?since=<cursor> (pages of 50)
 *
 * Each task has a cloud `version`; a write names the one it was made against. A stale write comes back
 * `version_conflict` with the record as it stands, and the two are merged field by field against the body both last
 * agreed on (`base`): a field only one side changed keeps that side's value; one both changed keeps the cloud's, and
 * a lost edit to a field a person types is handed to `onChanged` so the dashboard offers Undo. Deletes are
 * tombstones until the cloud confirms them; an edit on another computer beats a delete here.
 *
 * Signing out pauses it (changes keep queueing); signing back in to the same account resumes. Signing in to a
 * different account turns it off without sending anything there, so the first-time question is asked again.
 * Session links are this Mac's own and never leave it.
 */
import { randomUUID } from 'node:crypto';
import type { AgendaTask } from '../../src/types/agenda.js';
import {
  AGENDA_BODY_FIELDS, AGENDA_EDITED_FIELDS, AgendaPullResultSchema, AgendaPushResultSchema, AgendaRecordSchema, AgendaTaskBodySchema,
  bodyToTask, taskToBody,
  type AgendaMutation, type AgendaRecord, type AgendaSyncConflict, type AgendaSyncMode, type AgendaSyncState,
  type AgendaSyncStatus, type AgendaTaskBody,
} from '../../src/types/agendaSync.js';
import type { AgendaSyncRow, AgendaSyncStore } from './agendaSyncStore.js';
import { CloudError, type CloudConnector } from './types.js';

export const AGENDA_PUSH_DELAY_MS = 2_000;
export const AGENDA_PULL_EVERY_MS = 60_000;
export const AGENDA_PUSH_BATCH = 25;
/** Pages of 50: a full page of 16 KiB records stays under the transport's 1 MiB JSON limit. */
export const AGENDA_PULL_LIMIT = 50;
const BACKOFF_MS = [5_000, 15_000, 45_000, 120_000, 300_000];
/** At most 6 000 records a round (the account holds 5 000 live tasks): a misbehaving backend can't flood the Mac. */
const MAX_PULL_PAGES = 120;

export interface AgendaTaskAccess {
  get(id: string): AgendaTask | null;
  all(): AgendaTask[];
  upsert(task: AgendaTask): void;
  remove(id: string): void;
}

export interface AgendaSyncDeps {
  cloud: Pick<CloudConnector, 'client' | 'status' | 'onStop'>;
  store: AgendaSyncStore;
  tasks: AgendaTaskAccess;
  /** The cloud changed tasks here (announce `agenda_update`); `conflicts` lists edits of this Mac that lost. */
  onChanged(conflicts: AgendaSyncConflict[]): void;
  log: { warn(message: string): void; debug(message: string): void };
  now?: () => number;
  newId?: () => string;
  setTimer?: (fn: () => void, ms: number) => { unref?(): void };
  clearTimer?: (timer: unknown) => void;
}

export interface AgendaSync {
  start(): void;
  stop(): void;
  status(): AgendaSyncStatus;
  /**
   * Sets it up for the account this Mac is signed in to with a chosen start, and runs the first round. Rounds do this
   * on their own (Dec 19 2026: always on while signed in); kept for tests and for a start other than the automatic one.
   */
  enable(mode: AgendaSyncMode): Promise<AgendaSyncStatus>;
  /** One round now (push, then pull). Never rejects. */
  syncNow(): Promise<AgendaSyncStatus>;
  noteWrite(id: string): void;
  noteDelete(id: string): void;
}

/** The cloud takes lowercase RFC 4122 ids only (randomUUID's form); version and variant bits as zod's z.uuid() checks them. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** The cloud's per-task limit, in UTF-8 bytes of the body's JSON (CJK text reaches it before the field limits). */
export const AGENDA_BODY_MAX_BYTES = 16 * 1024;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const sameBody = (a: AgendaTaskBody, b: AgendaTaskBody): boolean =>
  AGENDA_BODY_FIELDS.every((f) => same(a[f], b[f]));

/** A completed task holds no Focus or In progress; an open one has no completion time. */
function normalizeBody(body: AgendaTaskBody): AgendaTaskBody {
  return body.completed
    ? { ...body, focusedAt: null, startedAt: null, completedAt: body.completedAt ?? body.updatedAt }
    : { ...body, completedAt: null };
}

/**
 * Merges this Mac's body with the cloud's against the body both last agreed on. With no base (a first turn-on, or a
 * task revived after a delete), every difference counts as changed on both sides: the cloud's value is kept.
 */
export function mergeAgendaBodies(
  base: AgendaTaskBody | null,
  local: AgendaTaskBody,
  remote: AgendaTaskBody,
): { merged: AgendaTaskBody; lost: AgendaSyncConflict['lost'] } {
  const merged = { ...remote } as Record<string, unknown>;
  const lost: Record<string, unknown> = {};
  for (const f of AGENDA_BODY_FIELDS) {
    const lv = local[f], rv = remote[f];
    if (same(lv, rv)) continue;
    if (base && same(rv, base[f])) {
      merged[f] = lv;
      continue;
    }
    if (base && same(lv, base[f])) continue;
    if ((AGENDA_EDITED_FIELDS as readonly string[]).includes(f)) lost[f] = lv;
  }
  merged.updatedAt = local.updatedAt > remote.updatedAt ? local.updatedAt : remote.updatedAt;
  merged.createdAt = remote.createdAt;
  // The undo goes through PUT /agenda, which takes "no date" and "no description" as null / "".
  if ('description' in lost && lost.description === null) lost.description = '';
  return { merged: normalizeBody(merged as AgendaTaskBody), lost: lost as AgendaSyncConflict['lost'] };
}

function errorState(err: unknown): { state: AgendaSyncState; message: string; retry: boolean } {
  if (err instanceof CloudError) {
    if (err.code === 'forbidden' && err.status === 403)
      return { state: 'needs-sign-in', message: 'This Mac signed in before agenda sync existed. Sign out and sign in again to allow it.', retry: false };
    if (err.code === 'not_found' && err.status === 404)
      return { state: 'unsupported', message: 'This AASC Cloud doesn’t sync the agenda yet.', retry: false };
  }
  return { state: 'offline', message: 'Can’t reach AASC Cloud. Retrying.', retry: true };
}

export function createAgendaSync(deps: AgendaSyncDeps): AgendaSync {
  const { cloud, store, tasks, log } = deps;
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));

  let started = false;
  let running: Promise<void> | null = null;
  let again = false;
  let pushTimer: unknown = null;
  let pullTimer: unknown = null;
  let failures = 0;
  /** The last round's verdict when it failed; null after a success. */
  let failure: { state: AgendaSyncState; message: string } | null = null;
  let limitMessage: string | null = null;
  /** The round in flight, aborted by a turn-off or a stop. */
  let current: AbortController | null = null;

  const accountOf = () => {
    const c = cloud.status().connection;
    return c ? { backendOrigin: c.backendOrigin, accountId: c.accountId } : null;
  };
  const signedIn = (): boolean => {
    const s = cloud.status();
    return s.connection !== null && s.state !== 'disconnected' && s.state !== 'revoked';
  };

  function schedule(ms: number): void {
    if (!started) return;
    if (pullTimer) clearTimer(pullTimer);
    const t = setTimer(() => {
      pullTimer = null;
      void runRound();
    }, ms);
    t.unref?.();
    pullTimer = t;
  }

  function sendable(id: string, task: AgendaTask | null): AgendaTaskBody | null {
    if (!task || !UUID_RE.test(id)) return null;
    const parsed = AgendaTaskBodySchema.safeParse(taskToBody(task));
    if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data), 'utf8') > AGENDA_BODY_MAX_BYTES) return null;
    return parsed.data;
  }

  /** One round's shared state: what it announces even when it fails part way. */
  interface Round {
    signal: AbortSignal;
    conflicts: AgendaSyncConflict[];
    changed: boolean;
  }

  /** After every await: a turn-off, a stop or a sign-in change ends the round before it writes anything more. */
  function stillLive(r: Round): void {
    if (r.signal.aborted || !store.config()) throw new CloudError('cancelled', 'Agenda sync round cancelled.', 409);
  }

  /** The cloud's record of one task, or null for one this Mac won't take (its id isn't a lowercase uuid). */
  function readRecord(raw: unknown): AgendaRecord | null {
    const parsed = AgendaRecordSchema.safeParse(raw);
    if (!parsed.success || !UUID_RE.test(parsed.data.id)) {
      log.debug('agenda-sync: skipped a cloud record this AASC cannot read');
      return null;
    }
    return parsed.data;
  }

  /**
   * Puts the cloud's record on this Mac, merging with a local change still waiting. `resync` (a full read after the
   * cloud lost its history): a clean task the cloud has at an OLDER version keeps this Mac's copy and sends it again.
   */
  function applyRecord(record: AgendaRecord, r: Round, resync = false): void {
    const row = store.get(record.id);
    const local = tasks.get(record.id);
    const takeRemote = () => {
      if (record.deleted || !record.task) {
        if (local) { tasks.remove(record.id); r.changed = true; }
        store.remove(record.id);
        return;
      }
      if (!local || !sameBody(taskToBody(local), record.task)) {
        tasks.upsert(bodyToTask(record.id, record.task, local?.sessions, local?.superfocusedAt, local?.room, local?.parentId));
        r.changed = true;
      }
      store.put({ id: record.id, version: record.version, base: record.task, dirty: false, gen: row?.gen ?? 0, deleted: false, localOnly: false });
    };
    if (resync && row && !row.dirty && !row.localOnly && local && row.version !== null && record.version < row.version) {
      store.put({ ...row, version: record.version, base: null, dirty: true, gen: row.gen + 1 });
      return;
    }
    if (!row || !row.dirty || row.localOnly) {
      takeRemote();
      return;
    }
    if (record.deleted || !record.task) {
      if (row.deleted || !local) { store.remove(record.id); return; }
      // Edited here, deleted elsewhere: the edit wins and revives the task (no base: the next write sends it whole).
      store.put({ ...row, version: record.version, base: null });
      return;
    }
    if (row.deleted || !local) {
      // Deleted here, edited elsewhere: the edit wins.
      takeRemote();
      return;
    }
    const { merged, lost } = mergeAgendaBodies(row.base, taskToBody(local), record.task);
    if (!sameBody(taskToBody(local), merged)) { tasks.upsert(bodyToTask(record.id, merged, local.sessions, local.superfocusedAt, local.room, local.parentId)); r.changed = true; }
    if (Object.keys(lost).length > 0) r.conflicts.push({ taskId: record.id, title: merged.title, lost });
    store.put({ ...row, version: record.version, base: record.task, dirty: !sameBody(merged, record.task), deleted: false });
  }

  /** The first full pull after a turn-on: how this Mac's tasks meet the account's. */
  function applyInitial(record: AgendaRecord, mode: AgendaSyncMode, r: Round): void {
    const local = tasks.get(record.id);
    if (!local || mode === 'account') return applyRecord(record, r);
    const remoteAt = record.task?.updatedAt ?? record.updatedAt;
    if (local.updatedAt > remoteAt) {
      // This Mac's copy is newer: keep it and send it against the cloud's version.
      store.put({ id: record.id, version: record.version, base: record.task, dirty: true, gen: (store.get(record.id)?.gen ?? 0) + 1, deleted: false, localOnly: false });
      return;
    }
    if (record.task && sameBody(taskToBody(local), record.task)) {
      store.put({ id: record.id, version: record.version, base: record.task, dirty: false, gen: store.get(record.id)?.gen ?? 0, deleted: false, localOnly: false });
      return;
    }
    applyRecord(record, r);
  }

  async function pull(r: Round): Promise<void> {
    const config = store.config();
    const initial = config?.initial ?? null;
    let cursor = initial ? null : store.cursor();
    /** Set when the cloud lost its history: tasks it no longer has are sent again, never dropped. */
    let seen: Set<string> | null = null;
    for (let page = 0; page < MAX_PULL_PAGES; page++) {
      const query = new URLSearchParams({ limit: String(AGENDA_PULL_LIMIT), ...(cursor ? { since: cursor } : {}) });
      let raw: unknown;
      try {
        raw = await cloud.client.request('GET', `/v1/agenda?${query}`, undefined, r.signal);
      } catch (err) {
        if (err instanceof CloudError && err.code === 'invalid_cursor' && cursor !== null) {
          // A restored account, or deletes purged past this Mac's place: read everything again.
          log.warn('agenda-sync: the cloud history changed; reading every task again');
          cursor = null;
          seen = new Set();
          store.setCursor(null);
          continue;
        }
        throw err;
      }
      stillLive(r);
      const data = AgendaPullResultSchema.parse(raw);
      store.transaction(() => {
        for (const item of data.records) {
          const record = readRecord(item);
          if (!record) continue;
          seen?.add(record.id);
          if (initial) applyInitial(record, initial, r);
          else applyRecord(record, r, seen !== null);
        }
        store.setCursor(data.cursor);
      });
      cursor = data.cursor;
      if (!data.hasMore) break;
    }
    if (seen) {
      const missing = seen;
      store.transaction(() => {
        // Synced tasks the cloud no longer has (a backup older than them): send them as new.
        for (const row of store.all()) {
          if (row.localOnly || row.version === null || missing.has(row.id) || !tasks.get(row.id)) continue;
          store.put({ ...row, version: null, base: null, dirty: true, gen: row.gen + 1, deleted: false });
        }
      });
    }
    if (initial && config) {
      store.transaction(() => {
        for (const task of tasks.all()) {
          const row = store.get(task.id);
          if (initial === 'merge') {
            // Tasks the account doesn't have go up.
            if (!row) store.markDirty(task.id);
          } else if (!row || row.version === null) {
            // "Use the account's tasks": this Mac's others stay here, unsent, even one edited while the first pull waited.
            store.put({ id: task.id, version: null, base: null, dirty: false, gen: row?.gen ?? 0, deleted: false, localOnly: true });
          }
        }
        store.setConfig({ ...config, initial: null });
      });
    }
  }

  async function push(r: Round): Promise<void> {
    const ops: Array<{ op: AgendaMutation; row: AgendaSyncRow }> = [];
    store.transaction(() => {
      for (const row of store.dirty()) {
        if (row.localOnly) continue;
        const local = row.deleted ? null : tasks.get(row.id);
        if (!local) {
          // A delete (or a task gone without its hook): a tombstone the cloud needs, unless it never had the task.
          if (row.version === null) store.remove(row.id);
          else ops.push({ row, op: { mutationId: newId(), id: row.id, baseVersion: row.version, delete: true } });
          continue;
        }
        const body = sendable(row.id, local);
        if (!body) continue;
        if (row.version !== null && row.base && sameBody(body, row.base)) {
          store.settle(row.id, row.gen, row.version, row.base);
          continue;
        }
        ops.push({ row, op: { mutationId: newId(), id: row.id, baseVersion: row.version, task: body } });
      }
    });
    limitMessage = null;
    for (let i = 0; i < ops.length; i += AGENDA_PUSH_BATCH) {
      const batch = ops.slice(i, i + AGENDA_PUSH_BATCH);
      const raw = await cloud.client.request('POST', '/v1/agenda/batch', { ops: batch.map((b) => b.op) }, r.signal);
      stillLive(r);
      const { results } = AgendaPushResultSchema.parse(raw);
      if (results.length !== batch.length) throw new CloudError('invalid_response', 'Cloud answered a different number of results.');
      store.transaction(() => {
        results.forEach((result, n) => {
          const { row, op } = batch[n];
          if (result.mutationId !== op.mutationId) throw new CloudError('invalid_response', 'Cloud answered out of order.');
          if ('record' in result) {
            const record = readRecord(result.record);
            if (!record || record.id !== row.id) return;
            if (record.deleted) store.settleDelete(row.id, row.gen);
            else store.settle(row.id, row.gen, record.version, record.task);
            return;
          }
          if (result.error.code === 'version_conflict') {
            const current = result.current === undefined ? null : readRecord(result.current);
            if (current && current.id === row.id) {
              applyRecord(current, r);
            } else if (result.current === undefined) {
              // The cloud has never heard of it (a restored account, or a delete purged long ago): an edit here
              // beats that delete, so it goes up as new.
              const stored = store.get(row.id);
              if (stored) store.put({ ...stored, version: null, base: null });
            }
          } else if (result.error.code === 'limit_reached') {
            limitMessage = 'This AASC Cloud account holds as many tasks as it can. Delete some, then sync again.';
          } else {
            log.warn(`agenda-sync: the cloud refused task ${row.id} (${result.error.code})`);
          }
        });
      });
    }
  }

  /** A fresh start for `account`: no rows, no cursor; the first round meets the account's tasks the `mode` way. */
  function setUp(account: { backendOrigin: string; accountId: string }, mode: AgendaSyncMode): void {
    store.transaction(() => {
      store.clearRows();
      store.setLastSyncAt(null);
      store.setAccountChanged(false);
      store.setConfig({ account, mode, initial: mode, enabledAt: now() });
    });
    failure = null;
    failures = 0;
  }

  /**
   * Agenda sync is on whenever this Mac is signed in (Dec 19 2026: no switch). Signed out it waits. The first time it
   * merges (this Mac's tasks go up, the account's come down). Signed in to a different account it starts afresh with
   * that account's tasks and sends it none of this Mac's: one account's tasks never reach another.
   */
  function ready(): 'ready' | 'paused' {
    const account = accountOf();
    if (!signedIn() || !account) return 'paused';
    const config = store.config();
    if (!config) {
      // `accountChanged` survives from before Dec 19 2026, when a new account turned sync off instead.
      setUp(account, store.accountChanged() ? 'account' : 'merge');
      return 'ready';
    }
    if (account.backendOrigin !== config.account.backendOrigin || account.accountId !== config.account.accountId) {
      log.warn('agenda-sync: this Mac signed in to a different account; it syncs that account\'s tasks and sends it none of this Mac\'s');
      setUp(account, 'account');
    }
    return 'ready';
  }

  async function round(): Promise<void> {
    const readiness = ready();
    if (readiness !== 'ready') {
      // Signed out: keep looking, so signing in resumes (or starts) without a click.
      failure = null;
      schedule(AGENDA_PULL_EVERY_MS);
      return;
    }
    const controller = new AbortController();
    current = controller;
    const off = cloud.onStop(() => controller.abort());
    const r: Round = { signal: controller.signal, conflicts: [], changed: false };
    try {
      if (store.config()?.initial) await pull(r);
      await push(r);
      await pull(r);
      // Merges during the pull may have left changes to send (the merged body): one more push.
      if (store.dirty().some((row) => !row.localOnly && !row.deleted && sendable(row.id, tasks.get(row.id)))) await push(r);
      store.setLastSyncAt(now());
      failures = 0;
      failure = null;
      schedule(AGENDA_PULL_EVERY_MS);
    } catch (err) {
      if (controller.signal.aborted || !store.config()) {
        // Turned off, stopped or a sign-in change: the next round (if any) decides afresh.
        if (store.config()) schedule(BACKOFF_MS[0]);
      } else {
        const verdict = errorState(err);
        failure = { state: verdict.state, message: verdict.message };
        if (verdict.retry) {
          log.debug(`agenda-sync: round failed (${err instanceof Error ? err.message : String(err)})`);
          schedule(BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)]);
          failures++;
        } else {
          log.warn(`agenda-sync: ${verdict.message}`);
          schedule(AGENDA_PULL_EVERY_MS * 10);
        }
      }
    } finally {
      off();
      if (current === controller) current = null;
      if (r.changed || r.conflicts.length > 0) {
        try { deps.onChanged(r.conflicts); } catch { /* an announcement never fails a round */ }
      }
    }
  }

  function runRound(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await round();
        } while (again && started);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  function status(): AgendaSyncStatus {
    const config = store.config();
    const lastSyncAt = store.lastSyncAt();
    if (!config) {
      // Not set up yet: the next round does it once this Mac is signed in.
      const on = signedIn();
      return {
        state: on ? 'pending' : 'paused', account: null, lastSyncAt: null, pending: 0, unsendable: 0, accountChanged: false,
        signedIn: on,
        message: on ? null : 'Signed out. The agenda syncs once this Mac signs in to AASC Cloud.',
      };
    }
    let pending = 0, unsendable = 0;
    for (const row of store.dirty()) {
      if (row.localOnly) continue;
      if (!row.deleted && !sendable(row.id, tasks.get(row.id))) unsendable++;
      else pending++;
    }
    let state: AgendaSyncState = pending > 0 ? 'pending' : 'synced';
    let message: string | null = limitMessage;
    if (!signedIn()) {
      state = 'paused';
      message = 'Signed out. Sync resumes when this Mac signs back in to the same account.';
    } else if (failure) {
      state = failure.state;
      message = failure.message;
    } else if (config.initial) {
      state = 'pending';
    }
    if (!message && unsendable > 0)
      message = `${unsendable} ${unsendable === 1 ? 'task' : 'tasks'} can’t sync (an id, tag or date AASC Cloud doesn’t take); ${unsendable === 1 ? 'it stays' : 'they stay'} on this Mac.`;
    return { state, account: config.account, lastSyncAt, pending, unsendable, message, accountChanged: false, signedIn: signedIn() };
  }

  return {
    start() {
      if (started) return;
      started = true;
      schedule(0);
    },
    stop() {
      started = false;
      current?.abort();
      if (pushTimer) clearTimer(pushTimer);
      if (pullTimer) clearTimer(pullTimer);
      pushTimer = pullTimer = null;
    },
    status,
    async enable(mode) {
      const account = accountOf();
      if (!account || !signedIn()) throw new CloudError('disconnected', 'Sign in to AASC Cloud first.', 409);
      const current = store.config();
      if (!current || current.account.backendOrigin !== account.backendOrigin || current.account.accountId !== account.accountId) setUp(account, mode);
      await runRound();
      return status();
    },
    async syncNow() {
      await runRound();
      return status();
    },
    noteWrite(id) {
      if (!store.config()) return;
      store.markDirty(id);
      if (!started) return;
      if (pushTimer) clearTimer(pushTimer);
      const t = setTimer(() => {
        pushTimer = null;
        void runRound();
      }, AGENDA_PUSH_DELAY_MS);
      t.unref?.();
      pushTimer = t;
    },
    noteDelete(id) {
      if (!store.config()) return;
      store.markDeleted(id);
      if (!started) return;
      if (pushTimer) clearTimer(pushTimer);
      const t = setTimer(() => {
        pushTimer = null;
        void runRound();
      }, AGENDA_PUSH_DELAY_MS);
      t.unref?.();
      pushTimer = t;
    },
  };
}


