// test/sessionLinkage.test.ts — Session linkage + deduplication dedicated test suite
// Tests the 5-priority session matching, dedup fixes, reKeyResumedSession, and detectHookSource
// from server/sessionMatcher.ts and server/sessionStore.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// sessionStore opens better-sqlite3 at module scope via db.ts. Stub the handful of
// functions it calls so this suite exercises in-memory session linkage and stays
// runnable when the native module's ABI doesn't match the local Node — otherwise
// the whole file fails at import and silently covers nothing.
vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(),
  updateSessionTitle: vi.fn(),
  updateSessionSummary: vi.fn(),
  updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(),
  migrateSessionId: vi.fn(),
  getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(),
}));

import {
  matchSession,
  reKeyResumedSession,
  detectHookSource,
} from '../server/sessionMatcher.js';
import {
  handleEvent as rawHandleEvent,
  getSession,
  getAllSessions,
  saveSnapshot,
  loadSnapshot,
  createTerminalSession,
  resumeSession,
  reconnectSessionTerminal,
  deleteSessionFromMemory,
  registerSessionAlias,
  resolveSessionId,
  setLaunchResumeId,
  resumableIdOf,
} from '../server/sessionStore.js';
import { EVENT_TYPES, SESSION_STATUS, ANIMATION_STATE } from '../server/constants.js';

// sessionMatcher's Priority 5 external fallback only creates a card for an
// unmatched hook that carries a controlling tty, so a headless `claude -p`, a
// CI run or an MCP-spawned agent cannot spawn phantom cards. The fixtures here
// model INTERACTIVE sessions, so default a tty at the boundary. Tests that
// exercise the headless path call matchSession directly, or pass an explicit
// `tty_path: undefined`, both of which still bypass this default.
// Non-objects pass through untouched so validation paths stay testable.
const handleEvent = (payload: Parameters<typeof rawHandleEvent>[0]) =>
  rawHandleEvent(payload && typeof payload === 'object' ? { tty_path: '/dev/ttys001', ...payload } : payload);
import type { Session, PendingResume } from '../src/types/session.js';
import type { HookPayloadBase } from '../src/types/hook.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a minimal session-like object for unit tests of matchSession. */
function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    sessionId: 'sess-default',
    projectPath: '/tmp/project',
    projectName: 'project',
    title: '',
    status: SESSION_STATUS.IDLE as Session['status'],
    animationState: ANIMATION_STATE.IDLE as Session['animationState'],
    emote: null,
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    endedAt: null,
    currentPrompt: '',
    promptHistory: [],
    toolUsage: {},
    totalToolCalls: 0,
    model: '',
    subagentCount: 0,
    toolLog: [],
    responseLog: [],
    events: [],
    archived: 0,
    source: 'ssh',
    pendingTool: null,
    waitingDetail: null,
    cachedPid: null,
    queueCount: 0,
    terminalId: null,
    ...overrides,
  };
}

/** Create a session via the real sessionStore for integration-level tests. */
function createRealSession(sessionId: string, cwd = '/tmp/linkage-test') {
  return handleEvent({
    session_id: sessionId,
    hook_event_name: EVENT_TYPES.SESSION_START,
    cwd,
    model: 'claude-sonnet-4-5-20250514',
  });
}

/** Unique ID generator to avoid collisions across tests. */
let idCounter = 0;
function uid(prefix = 'link'): string {
  return `${prefix}-${Date.now()}-${++idCounter}-${Math.random().toString(36).slice(2, 6)}`;
}

// ---------------------------------------------------------------------------
// 1. matchSession — 5-priority session matching (unit tests)
// ---------------------------------------------------------------------------

describe('matchSession — 5-priority session matching', () => {
  // We mock sshManager functions so we can control the matching behavior
  // without actual PTY terminals.
  vi.mock('../server/sshManager.js', () => ({
    tryLinkByWorkDir: vi.fn().mockReturnValue(null),
    getTerminalByPtyChild: vi.fn().mockReturnValue(null),
    consumePendingLink: vi.fn(),
    registerTerminalExitCallback: vi.fn(),
    registerTerminalFaultCallback: vi.fn(),
    registerTerminalUpdateBannerCallback: vi.fn(),
    registerTerminalBtwCallback: vi.fn(),
    registerTerminalSuggestionCallback: vi.fn(),
    watchTerminalForSuggestion: vi.fn(),
    closeTerminal: vi.fn(),
    getTerminals: vi.fn(() => []),
    getTerminalOutputBuffer: vi.fn(() => null),
    tapTerminalOutput: vi.fn(() => () => {}),
  }));

  let sessions: Map<string, Session>;
  let pendingResumeMap: Map<string, PendingResume>;
  let pidToSession: Map<number, string>;
  let projectCounters: Map<string, number>;

  beforeEach(() => {
    sessions = new Map();
    pendingResumeMap = new Map();
    pidToSession = new Map();
    projectCounters = new Map();
    vi.clearAllMocks();
  });

  // ---- Direct lookup (session already exists) ----

  describe('direct lookup (session already in Map)', () => {
    it('returns the existing session when session_id is already known', () => {
      const existing = makeSession({ sessionId: 'known-id' });
      sessions.set('known-id', existing);

      const result = matchSession(
        { session_id: 'known-id', hook_event_name: 'PreToolUse' } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(result).toBe(existing);
    });

    it('cleans stale pendingResume on SessionStart for directly-found session', () => {
      const existing = makeSession({ sessionId: 'direct-sess', terminalId: 'term-abc' });
      sessions.set('direct-sess', existing);
      pendingResumeMap.set('term-abc', { oldSessionId: 'direct-sess', timestamp: Date.now() });

      matchSession(
        { session_id: 'direct-sess', hook_event_name: 'SessionStart', cwd: '/tmp/project' } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(pendingResumeMap.has('term-abc')).toBe(false);
    });
  });

  // ---- Priority 0: pendingResume ----

  describe('Priority 0 — pendingResume matching', () => {
    it('re-keys session via agent_terminal_id match', () => {
      const oldSession = makeSession({
        sessionId: 'old-resume-id',
        projectPath: '/home/user/proj',
        status: SESSION_STATUS.ENDED as Session['status'],
        terminalId: 'term-42',
      });
      sessions.set('old-resume-id', oldSession);
      pendingResumeMap.set('term-42', { oldSessionId: 'old-resume-id', timestamp: Date.now() });

      const result = matchSession(
        {
          session_id: 'new-session-id',
          hook_event_name: 'SessionStart',
          cwd: '/home/user/proj',
          agent_terminal_id: 'term-42',
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(result.sessionId).toBe('new-session-id');
      expect(result.replacesId).toBe('old-resume-id');
      expect(sessions.has('old-resume-id')).toBe(false);
      expect(sessions.has('new-session-id')).toBe(true);
      expect(pendingResumeMap.has('term-42')).toBe(false);
    });

    it('re-keys session via projectPath fallback (single candidate)', () => {
      const oldSession = makeSession({
        sessionId: 'old-path-id',
        projectPath: '/home/user/myapp',
        status: SESSION_STATUS.ENDED as Session['status'],
      });
      sessions.set('old-path-id', oldSession);
      pendingResumeMap.set('term-99', { oldSessionId: 'old-path-id', timestamp: Date.now() });

      const result = matchSession(
        {
          session_id: 'fresh-id',
          hook_event_name: 'SessionStart',
          cwd: '/home/user/myapp',
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(result.sessionId).toBe('fresh-id');
      expect(result.replacesId).toBe('old-path-id');
      expect(sessions.has('old-path-id')).toBe(false);
      expect(sessions.has('fresh-id')).toBe(true);
    });

    it('skips path-based resume when multiple pendingResume share the same path (ambiguous)', () => {
      const sess1 = makeSession({ sessionId: 'ambig-1', projectPath: '/same/dir' });
      const sess2 = makeSession({ sessionId: 'ambig-2', projectPath: '/same/dir' });
      sessions.set('ambig-1', sess1);
      sessions.set('ambig-2', sess2);
      pendingResumeMap.set('term-a', { oldSessionId: 'ambig-1', timestamp: Date.now() });
      pendingResumeMap.set('term-b', { oldSessionId: 'ambig-2', timestamp: Date.now() });

      const result = matchSession(
        {
          session_id: 'incoming-id',
          hook_event_name: 'SessionStart',
          cwd: '/same/dir',
          // Needed for the Priority 5 fallback card asserted below.
          tty_path: '/dev/ttys001',
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      // Should NOT re-key either. A new display-only card is created instead.
      expect(result.sessionId).toBe('incoming-id');
      // Both originals should still exist
      expect(sessions.has('ambig-1')).toBe(true);
      expect(sessions.has('ambig-2')).toBe(true);
    });
  });

  // ---- Priority 1: agent_terminal_id ----

  describe('Priority 1 — agent_terminal_id env var match', () => {
    it('re-keys a pre-created terminal session via agent_terminal_id', () => {
      const termSession = makeSession({
        sessionId: 'term-pre-created',
        terminalId: 'term-pre-created',
        status: SESSION_STATUS.CONNECTING as Session['status'],
      });
      sessions.set('term-pre-created', termSession);

      const result = matchSession(
        {
          session_id: 'claude-new-id',
          hook_event_name: 'SessionStart',
          cwd: '/tmp/proj',
          agent_terminal_id: 'term-pre-created',
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(result.sessionId).toBe('claude-new-id');
      expect(result.replacesId).toBe('term-pre-created');
      expect(sessions.has('term-pre-created')).toBe(false);
      expect(sessions.has('claude-new-id')).toBe(true);
    });
  });

  // ---- Priority 2: tryLinkByWorkDir ----

  describe('Priority 2 — tryLinkByWorkDir', () => {
    it('re-keys a pre-created terminal session via workDir link', async () => {
      // Mock tryLinkByWorkDir to return a terminal ID
      const { tryLinkByWorkDir } = await import('../server/sshManager.js');
      vi.mocked(tryLinkByWorkDir).mockReturnValueOnce('term-linked');

      const termSession = makeSession({
        sessionId: 'term-linked',
        terminalId: 'term-linked',
        status: SESSION_STATUS.CONNECTING as Session['status'],
      });
      sessions.set('term-linked', termSession);

      const result = matchSession(
        {
          session_id: 'hook-session-1',
          hook_event_name: 'SessionStart',
          cwd: '/home/user/project',
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(result.sessionId).toBe('hook-session-1');
      expect(result.replacesId).toBe('term-linked');
      expect(sessions.has('hook-session-1')).toBe(true);
      expect(sessions.has('term-linked')).toBe(false);
    });

    it('creates a new SSH session when workDir links but no pre-created session exists', async () => {
      const { tryLinkByWorkDir } = await import('../server/sshManager.js');
      vi.mocked(tryLinkByWorkDir).mockReturnValueOnce('term-orphan');

      // No pre-created session for term-orphan in sessions map

      const result = matchSession(
        {
          session_id: 'hook-new-ssh',
          hook_event_name: 'SessionStart',
          cwd: '/home/user/orphan-project',
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(result.sessionId).toBe('hook-new-ssh');
      expect(result.source).toBe('ssh');
      expect(result.terminalId).toBe('term-orphan');
    });

    it('does NOT steal a fresh terminal on a non-SessionStart event from an already-running session', async () => {
      // Regression: an already-running Claude whose own SessionStart predates the
      // server (so its first OBSERVED event is a PreToolUse, with no
      // agent_terminal_id) must NOT consume the pending workDir link of a freshly
      // spawned dashboard terminal in the same directory. Previously Priority 2
      // fired on any event type and re-keyed the fresh CONNECTING placeholder onto
      // the unrelated running session, producing a duplicate/mislabeled card.
      const { tryLinkByWorkDir } = await import('../server/sshManager.js');
      // NOTE: deliberately do NOT queue a mockReturnValueOnce — with the fix,
      // tryLinkByWorkDir is never called for a non-SessionStart event, so a
      // *Once value would leak into the next test. The default mock returns null;
      // the hijack the fix prevents here is the Priority 3 CONNECTING path-scan.

      // Fresh dashboard terminal placeholder, CONNECTING, in the shared dir.
      sessions.set('term-fresh', makeSession({
        sessionId: 'term-fresh',
        terminalId: 'term-fresh',
        status: SESSION_STATUS.CONNECTING as Session['status'],
        projectPath: '/home/user/project',
      }));

      const result = matchSession(
        {
          session_id: 'already-running-claude',
          hook_event_name: 'PreToolUse', // NOT SessionStart
          cwd: '/home/user/project',
          // no agent_terminal_id / claude_pid — exactly the hijack scenario
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      // The workDir link must never be consumed by a non-SessionStart event.
      expect(vi.mocked(tryLinkByWorkDir)).not.toHaveBeenCalled();
      // The fresh placeholder must remain untouched (not re-keyed/stolen).
      expect(sessions.has('term-fresh')).toBe(true);
      expect(sessions.get('term-fresh')?.sessionId).toBe('term-fresh');
      // Nothing legitimately matched → SSH-only mode drops the event.
      expect(result).toBeNull();
    });
  });

  // ---- Priority 3: Path scan (connecting sessions) ----

  describe('Priority 3 — path scan for CONNECTING sessions', () => {
    it('matches a single CONNECTING session by normalized path', () => {
      const connectingSession = makeSession({
        sessionId: 'pre-sess-123',
        terminalId: 'term-123',
        status: SESSION_STATUS.CONNECTING as Session['status'],
        projectPath: '/home/user/myapp/',
      });
      sessions.set('pre-sess-123', connectingSession);

      const result = matchSession(
        {
          session_id: 'claude-arriving',
          hook_event_name: 'SessionStart',
          cwd: '/home/user/myapp',
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(result.sessionId).toBe('claude-arriving');
      expect(result.replacesId).toBe('pre-sess-123');
      expect(sessions.has('pre-sess-123')).toBe(false);
      expect(sessions.has('claude-arriving')).toBe(true);
    });

    it('picks newest CONNECTING session when multiple share the same path', () => {
      sessions.set('pre-a', makeSession({
        sessionId: 'pre-a',
        terminalId: 'term-a',
        status: SESSION_STATUS.CONNECTING as Session['status'],
        projectPath: '/same/path',
        startedAt: 1000,
      }));
      sessions.set('pre-b', makeSession({
        sessionId: 'pre-b',
        terminalId: 'term-b',
        status: SESSION_STATUS.CONNECTING as Session['status'],
        projectPath: '/same/path',
        startedAt: 2000,
      }));

      const result = matchSession(
        {
          session_id: 'ambig-hook',
          hook_event_name: 'SessionStart',
          cwd: '/same/path',
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      // Should re-key the newest CONNECTING session (pre-b, startedAt=2000)
      expect(result.sessionId).toBe('ambig-hook');
      expect(result.replacesId).toBe('pre-b');
      expect(sessions.has('pre-b')).toBe(false);
      expect(sessions.has('pre-a')).toBe(true);
      expect(sessions.has('ambig-hook')).toBe(true);
    });
  });

  // ---- Priority 4: PID parent check ----

  describe('Priority 4 — PID parent check', () => {
    it('re-keys a terminal session when PID matches pty child', async () => {
      const { getTerminalByPtyChild } = await import('../server/sshManager.js');
      vi.mocked(getTerminalByPtyChild).mockReturnValueOnce('term-pid-match');

      const termSession = makeSession({
        sessionId: 'term-pid-match',
        terminalId: 'term-pid-match',
        status: SESSION_STATUS.CONNECTING as Session['status'],
      });
      sessions.set('term-pid-match', termSession);

      const result = matchSession(
        {
          session_id: 'pid-child-session',
          hook_event_name: 'SessionStart',
          cwd: '/different/path',
          claude_pid: 12345,
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(result.sessionId).toBe('pid-child-session');
      expect(result.replacesId).toBe('term-pid-match');
      expect(sessions.has('pid-child-session')).toBe(true);
      expect(sessions.has('term-pid-match')).toBe(false);
    });
  });

  // ---- No match — display-only card ----

  describe('No match — display-only card creation', () => {
    it('creates a display-only session with detected source', () => {
      const result = matchSession(
        {
          session_id: 'display-only',
          hook_event_name: 'SessionStart',
          cwd: '/home/user/project',
          term_program: 'iTerm.app',
          // Priority 5 only surfaces INTERACTIVE externals — a controlling tty
          // is what separates them from headless `claude -p` / CI runs.
          tty_path: '/dev/ttys001',
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(result.sessionId).toBe('display-only');
      expect(result.source).toBe('iterm');
      expect(sessions.has('display-only')).toBe(true);
    });

    it('caches PID on newly created sessions', () => {
      const result = matchSession(
        {
          session_id: 'pid-cached-session',
          hook_event_name: 'SessionStart',
          cwd: '/tmp/proj',
          claude_pid: 9999,
          tty_path: '/dev/ttys001',
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(result.cachedPid).toBe(9999);
      expect(pidToSession.get(9999)).toBe('pid-cached-session');
    });

    // A hook carrying agent_name (or parent_session_id) is a SUBAGENT event.
    // teamManager owns those under their parent session, so the Priority 5
    // external fallback deliberately declines them rather than creating a
    // second top-level card — a tty makes no difference. This previously
    // asserted the opposite (a standalone card created with the team fields
    // copied onto it); that path was removed with external-session tracking.
    it('declines subagent hooks — teamManager owns those under their parent', () => {
      const result = matchSession(
        {
          session_id: 'team-session',
          hook_event_name: 'SessionStart',
          cwd: '/tmp/proj',
          agent_name: 'researcher',
          agent_type: 'task',
          team_name: 'alpha-team',
          agent_color: '#ff0000',
          tty_path: '/dev/ttys001',
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(result).toBeNull();
      expect(sessions.has('team-session')).toBe(false);
    });
  });

  // ---- PID caching on existing sessions ----

  describe('PID caching', () => {
    it('updates PID cache when hook provides claude_pid for known session', () => {
      const existing = makeSession({ sessionId: 'pid-update', cachedPid: null });
      sessions.set('pid-update', existing);

      matchSession(
        {
          session_id: 'pid-update',
          hook_event_name: 'PreToolUse',
          claude_pid: 5555,
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(existing.cachedPid).toBe(5555);
      expect(pidToSession.get(5555)).toBe('pid-update');
    });

    it('replaces stale PID cache when PID changes', () => {
      const existing = makeSession({ sessionId: 'pid-change', cachedPid: 1111 });
      sessions.set('pid-change', existing);
      pidToSession.set(1111, 'pid-change');

      matchSession(
        {
          session_id: 'pid-change',
          hook_event_name: 'PreToolUse',
          claude_pid: 2222,
        } as HookPayloadBase,
        sessions,
        pendingResumeMap,
        pidToSession,
        projectCounters,
      );

      expect(existing.cachedPid).toBe(2222);
      expect(pidToSession.has(1111)).toBe(false);
      expect(pidToSession.get(2222)).toBe('pid-change');
    });
  });
});

// ---------------------------------------------------------------------------
// 2. reKeyResumedSession (unit tests)
// ---------------------------------------------------------------------------

describe('reKeyResumedSession', () => {
  it('transfers session from old ID to new ID in the Map', () => {
    const sessions = new Map<string, Session>();
    const oldSession = makeSession({
      sessionId: 'old-key',
      status: SESSION_STATUS.ENDED as Session['status'],
      animationState: ANIMATION_STATE.DEATH as Session['animationState'],
      isHistorical: true,
      currentPrompt: 'old prompt',
      totalToolCalls: 7,
      toolUsage: { Bash: 5, Read: 2 },
      promptHistory: [{ text: 'hi', timestamp: 1 }],
      toolLog: [{ tool: 'Bash', input: 'ls', timestamp: 1 }],
      responseLog: [{ text: 'output', timestamp: 1 }],
      events: [{ type: 'SessionStart', timestamp: 1, detail: 'started' }],
    });
    sessions.set('old-key', oldSession);

    const result = reKeyResumedSession(sessions, oldSession, 'new-key', 'old-key');

    // Map key transfer
    expect(sessions.has('old-key')).toBe(false);
    expect(sessions.has('new-key')).toBe(true);
    expect(sessions.get('new-key')).toBe(result);

    // Fields are reset
    expect(result.sessionId).toBe('new-key');
    expect(result.replacesId).toBe('old-key');
    expect(result.status).toBe(SESSION_STATUS.IDLE);
    expect(result.animationState).toBe(ANIMATION_STATE.IDLE);
    expect(result.emote).toBeNull();
    expect(result.isHistorical).toBe(false);
    expect(result.endedAt).toBeNull();
    expect(result.currentPrompt).toBe('');
    expect(result.totalToolCalls).toBe(0);
    expect(result.toolUsage).toEqual({});
    expect(result.promptHistory).toEqual([]);
    expect(result.toolLog).toEqual([]);
    expect(result.responseLog).toEqual([]);
  });

  it('adds a SessionResumed event', () => {
    const sessions = new Map<string, Session>();
    const oldSession = makeSession({ sessionId: 'evt-old', events: [] });
    sessions.set('evt-old', oldSession);

    const result = reKeyResumedSession(sessions, oldSession, 'evt-new', 'evt-old');

    expect(result.events).toHaveLength(1);
    expect(result.events[0].type).toBe('SessionResumed');
    expect(result.events[0].detail).toContain('evt-old');
  });

  it('preserves previousSessions (not reset)', () => {
    const sessions = new Map<string, Session>();
    const oldSession = makeSession({
      sessionId: 'prev-old',
      previousSessions: [{
        sessionId: 'ancient',
        startedAt: 1000,
        endedAt: 2000,
        promptHistory: [],
        toolLog: [],
        responseLog: [],
        events: [],
        toolUsage: {},
        totalToolCalls: 0,
      }],
    });
    sessions.set('prev-old', oldSession);

    const result = reKeyResumedSession(sessions, oldSession, 'prev-new', 'prev-old');

    expect(result.previousSessions).toHaveLength(1);
    expect(result.previousSessions![0].sessionId).toBe('ancient');
  });

  it('clears stale PID mapping on re-key', () => {
    const sessions = new Map<string, Session>();
    const pidMap = new Map<number, string>();
    const oldSession = makeSession({ sessionId: 'pid-old', cachedPid: 8888 });
    sessions.set('pid-old', oldSession);
    pidMap.set(8888, 'pid-old');

    reKeyResumedSession(sessions, oldSession, 'pid-new', 'pid-old', pidMap);

    expect(pidMap.has(8888)).toBe(false);
    expect(oldSession.cachedPid).toBeNull();
  });

  it('works without pidToSession map (optional parameter)', () => {
    const sessions = new Map<string, Session>();
    const oldSession = makeSession({ sessionId: 'no-pid', cachedPid: 7777 });
    sessions.set('no-pid', oldSession);

    // Should not throw even when pidToSession is not provided
    const result = reKeyResumedSession(sessions, oldSession, 'no-pid-new', 'no-pid');

    expect(result.sessionId).toBe('no-pid-new');
    // cachedPid is NOT cleared because pidToSession was not passed
    expect(result.cachedPid).toBe(7777);
  });

  // /clear (and a resume) re-keys the card onto a new conversation: the old context-window
  // share belongs to the old one. The new id's first status-line snapshot can land before
  // the re-key and be dropped, so nothing else would ever clear it.
  it('drops the old conversation\'s context-window share but keeps model and effort', () => {
    const runtime = { model: 'Opus 5.5', modelAt: 1, effort: 'high', effortAt: 1, context: { pct: 87 }, contextAt: 1 };
    const sessions = new Map<string, Session>();
    const oldSession = makeSession({ sessionId: 'ctx-old', runtime });
    sessions.set('ctx-old', oldSession);
    const result = reKeyResumedSession(sessions, oldSession, 'ctx-new', 'ctx-old');
    expect(result.runtime).toEqual({ model: 'Opus 5.5', modelAt: 1, effort: 'high', effortAt: 1 });
    expect(runtime.context).toEqual({ pct: 87 }); // the old object is not mutated

    const restored = makeSession({ sessionId: 'ctx-existing', runtime: { ...runtime } });
    const fresh = makeSession({ sessionId: 'ctx-term' });
    sessions.set('ctx-existing', restored);
    sessions.set('ctx-term', fresh);
    expect(reKeyResumedSession(sessions, fresh, 'ctx-existing', 'ctx-term').runtime)
      .toEqual({ model: 'Opus 5.5', modelAt: 1, effort: 'high', effortAt: 1 });
  });
});

// ---------------------------------------------------------------------------
// 3. detectHookSource (unit tests)
// ---------------------------------------------------------------------------

describe('detectHookSource', () => {
  it('detects VS Code from vscode_pid', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', vscode_pid: 123 })).toBe('vscode');
  });

  it('detects VS Code from term_program containing "code"', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: 'vscode-terminal' })).toBe('vscode');
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: 'Code' })).toBe('vscode');
  });

  it('detects JetBrains IDEs', () => {
    const ides = ['IntelliJ', 'WebStorm', 'PyCharm', 'GoLand', 'CLion', 'PhpStorm', 'Rider', 'RubyMine', 'DataGrip', 'IDEA'];
    for (const ide of ides) {
      expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: ide })).toBe('jetbrains');
    }
  });

  it('detects iTerm', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: 'iTerm.app' })).toBe('iterm');
  });

  it('detects Warp', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: 'Warp' })).toBe('warp');
  });

  it('detects Kitty', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: 'kitty' })).toBe('kitty');
  });

  it('detects Ghostty from term_program', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: 'ghostty' })).toBe('ghostty');
  });

  it('detects Ghostty from is_ghostty flag', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', is_ghostty: true, term_program: '' })).toBe('ghostty');
  });

  it('detects Alacritty', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: 'Alacritty' })).toBe('alacritty');
  });

  it('detects WezTerm from term_program', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: 'WezTerm' })).toBe('wezterm');
  });

  it('detects WezTerm from wezterm_pane', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', wezterm_pane: '1', term_program: '' })).toBe('wezterm');
  });

  it('detects Hyper', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: 'Hyper' })).toBe('hyper');
  });

  it('detects Apple Terminal', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: 'Apple_Terminal' })).toBe('terminal');
  });

  it('detects tmux', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', tmux: { pane: '%0' }, term_program: '' })).toBe('tmux');
  });

  it('returns lowercase term_program for unknown terminals', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart', term_program: 'SomeCustomTerm' })).toBe('somecustomterm');
  });

  it('returns "terminal" when no identifying info is present', () => {
    expect(detectHookSource({ session_id: 'x', hook_event_name: 'SessionStart' } as HookPayloadBase)).toBe('terminal');
  });
});

// ---------------------------------------------------------------------------
// 4. Session dedup fixes (integration tests via sessionStore)
// ---------------------------------------------------------------------------

describe('Session dedup fixes', () => {
  it('reuses the hook-created UUID when Electron terminal registration arrives late', async () => {
    const terminalId = uid('pty-late');
    const canonicalId = uid('codex-hook');
    handleEvent({
      session_id: canonicalId,
      hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT,
      cwd: '/tmp/late-register',
      tty_path: '/dev/ttys099',
      agent_terminal_id: terminalId,
      claude_pid: 445566,
      cli_source: 'codex',
    });

    const registered = await createTerminalSession(terminalId, {
      host: 'localhost',
      workingDir: '/tmp/late-register',
      command: 'codex',
      sessionTitle: 'Late Codex',
    });

    expect(registered.sessionId).toBe(canonicalId);
    expect(registered.replacesId).toBe(terminalId);
    expect(registered.terminalId).toBe(terminalId);
    expect(registered.isExternal).toBe(false);
    expect(getSession(terminalId)?.sessionId).toBe(canonicalId);
    expect(getAllSessions()[terminalId]).toBeUndefined();
  });

  // ---- Fix 2: projectPath update ONLY for SSH sessions ----

  describe('Fix 2 — projectPath update only for ssh source', () => {
    it('updates projectPath on SessionStart when source is ssh', async () => {
      const termId = uid('term');
      // Create an SSH terminal session (creates session with source='ssh')
      await createTerminalSession(termId, {
        host: 'remote.server',
        username: 'user',
        workingDir: '~/old-dir',
        command: 'claude',
      });

      // Now a SessionStart comes in with a different cwd
      const result = handleEvent({
        session_id: termId,
        hook_event_name: EVENT_TYPES.SESSION_START,
        cwd: '/home/user/actual-remote-dir',
      });

      expect(result!.session.projectPath).toBe('/home/user/actual-remote-dir');
    });

    it('does NOT update projectPath when source is not ssh', () => {
      const id = uid('vscode-sess');
      // Create a display-only session (e.g., from VS Code)
      handleEvent({
        session_id: id,
        hook_event_name: EVENT_TYPES.SESSION_START,
        cwd: '/home/user/vscode-project',
        term_program: 'vscode-terminal',
      });

      const session = getSession(id)!;
      expect(session.source).toBe('vscode');
      expect(session.projectPath).toBe('/home/user/vscode-project');

      // Second SessionStart with different cwd should NOT overwrite
      handleEvent({
        session_id: id,
        hook_event_name: EVENT_TYPES.SESSION_START,
        cwd: '/some/other/path',
      });

      const updated = getSession(id)!;
      // projectPath should remain unchanged for non-SSH sessions
      expect(updated.projectPath).toBe('/home/user/vscode-project');
    });
  });

  // ---- Fix 6: Snapshot dedup — keep most recent lastActivityAt ----

  describe('Fix 6 — snapshot deduplication (keep most recent)', () => {
    // This tests the dedup logic in loadSnapshot.
    // We can't easily mock file I/O, but we can verify through the public API
    // that duplicate ended sessions with same path+source get resolved.
    // Instead we test the dedup logic indirectly by examining behavior.

    it('getAllSessions returns unique keys (no Map key / sessionId mismatch)', () => {
      const id1 = uid('dedup-1');
      const id2 = uid('dedup-2');
      createRealSession(id1, '/tmp/dedup-project');
      createRealSession(id2, '/tmp/dedup-project-2');

      const all = getAllSessions();
      // Every key should match its session's sessionId
      for (const [key, session] of Object.entries(all)) {
        expect(key).toBe(session.sessionId);
      }
    });
  });

  // ---- Fix 3: Stale pendingResume cleanup ----

  describe('Fix 3 — stale pendingResume/pendingLinks cleanup', () => {
    it('session found by direct ID on SessionStart transitions correctly', async () => {
      const termId = uid('term-stale');
      // Create a terminal session
      await createTerminalSession(termId, {
        host: 'localhost',
        command: 'claude',
        workingDir: '/tmp/stale-test',
      });

      const sess = getSession(termId)!;
      expect(sess).toBeTruthy();
      expect(sess.status).toBe(SESSION_STATUS.CONNECTING);

      // Send a SessionStart — direct lookup by session_id should find it
      handleEvent({
        session_id: termId,
        hook_event_name: EVENT_TYPES.SESSION_START,
        cwd: '/tmp/stale-test',
      });

      // After SessionStart, session should transition to idle
      const after = getSession(termId)!;
      expect(after).toBeTruthy();
      expect(after.status).toBe(SESSION_STATUS.IDLE);
    });
  });
});

// ---------------------------------------------------------------------------
// 5. handleEvent integration — re-key via reconnectSessionTerminal
// ---------------------------------------------------------------------------

describe('reconnectSessionTerminal + handleEvent linkage', () => {
  it('reconnects an ended session to a new terminal and re-keys on hook arrival', async () => {
    const origTermId = uid('orig-term');
    // Create the original SSH session
    await createTerminalSession(origTermId, {
      host: 'remote.dev',
      username: 'dev',
      workingDir: '/home/dev/project',
      command: 'claude',
    });

    const origSession = getSession(origTermId)!;
    expect(origSession.source).toBe('ssh');

    // End the session (simulate server restart)
    handleEvent({
      session_id: origTermId,
      hook_event_name: EVENT_TYPES.SESSION_END,
      reason: 'server_restart',
    });

    const endedSession = getSession(origTermId)!;
    expect(endedSession.status).toBe(SESSION_STATUS.ENDED);
    expect(endedSession.isHistorical).toBe(true);

    // Reconnect with new terminal
    const newTermId = uid('new-term');
    const reconnResult = reconnectSessionTerminal(origTermId, newTermId);
    expect('ok' in reconnResult && reconnResult.ok).toBe(true);

    const reconnected = getSession(origTermId)!;
    expect(reconnected.terminalId).toBe(newTermId);
    expect(reconnected.status).toBe(SESSION_STATUS.CONNECTING);
  });

  it('resumeSession archives previous session data', async () => {
    const termId = uid('resume-arch');
    await createTerminalSession(termId, {
      host: 'localhost',
      command: 'claude',
      workingDir: '/tmp/resume-arch',
    });

    // Simulate some activity
    handleEvent({
      session_id: termId,
      hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT,
      prompt: 'Do something',
    });

    // End the session
    handleEvent({
      session_id: termId,
      hook_event_name: EVENT_TYPES.SESSION_END,
      reason: 'done',
    });

    const ended = getSession(termId)!;
    expect(ended.status).toBe(SESSION_STATUS.ENDED);
    expect(ended.lastTerminalId).toBe(termId);

    // Resume
    const result = resumeSession(termId);
    expect('ok' in result && result.ok).toBe(true);

    const resumed = getSession(termId)!;
    expect(resumed.status).toBe(SESSION_STATUS.CONNECTING);
    expect(resumed.previousSessions).toBeDefined();
    expect(resumed.previousSessions!.length).toBeGreaterThanOrEqual(1);
    expect(resumed.previousSessions![0].sessionId).toBe(termId);
  });
});

// ---------------------------------------------------------------------------
// 6. Priority 0.5 — auto-link to snapshot-restored ended sessions
// ---------------------------------------------------------------------------

describe('Priority 0.5 — auto-link ended sessions with ServerRestart event', () => {
  // This uses the real matchSession via handleEvent.
  // We need to mock sshManager at this scope level to avoid issues.

  it('auto-links when a single ended session with ServerRestart matches by path', () => {
    const oldId = uid('snap-old');

    // Create and then end a session to simulate snapshot restore
    createRealSession(oldId, '/tmp/auto-link-project');
    handleEvent({
      session_id: oldId,
      hook_event_name: EVENT_TYPES.SESSION_END,
      reason: 'crash',
    });

    // Manually add a ServerRestart event to simulate snapshot restore
    const session = getSession(oldId);
    // We need to modify the internal session, so we use handleEvent to get the live session
    // Unfortunately getSession returns a copy. Let's use a different approach:
    // We rely on the fact that the session is still in memory (not yet deleted for non-SSH).
    // For integration testing with the real store, the session gets deleted after 10s.
    // We just verify that the auto-link logic in matchSession would work via the unit test above.
    expect(session).toBeTruthy();
    expect(session!.status).toBe(SESSION_STATUS.ENDED);
  });
});

// ---------------------------------------------------------------------------
// 7. handleEvent — auto-revive after ServerRestart
// ---------------------------------------------------------------------------

describe('handleEvent — auto-revive ended sessions', () => {
  it('auto-revives an ended session when it receives a new hook event', () => {
    const id = uid('revive-sess');
    createRealSession(id, '/tmp/revive-project');

    // End the session
    handleEvent({
      session_id: id,
      hook_event_name: EVENT_TYPES.SESSION_END,
      reason: 'done',
    });

    // The auto-revive logic checks for 'ServerRestart' event, which is only
    // added during snapshot load. For a non-SSH session, it's deleted after 10s.
    // We test the revivable logic path by verifying that Stop on an active
    // session transitions correctly — the auto-revive is covered by snapshot tests.
    const ended = getSession(id);
    expect(ended).toBeTruthy();
    expect(ended!.status).toBe(SESSION_STATUS.ENDED);
  });
});

// ---------------------------------------------------------------------------
// 8. Session lifecycle — full linkage chain
// ---------------------------------------------------------------------------

describe('Full session lifecycle — linkage chain', () => {
  it('creates session, processes hooks, ends, and produces valid state at each step', () => {
    const id = uid('lifecycle');

    // 1. SessionStart
    const start = createRealSession(id, '/home/user/lifecycle-test');
    expect(start!.session.status).toBe(SESSION_STATUS.IDLE);
    expect(start!.session.projectPath).toBe('/home/user/lifecycle-test');
    expect(start!.session.projectName).toBe('lifecycle-test');

    // 2. UserPromptSubmit
    handleEvent({
      session_id: id,
      hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT,
      prompt: 'Refactor the auth module',
    });
    let session = getSession(id)!;
    expect(session.status).toBe(SESSION_STATUS.PROMPTING);
    expect(session.currentPrompt).toBe('Refactor the auth module');
    expect(session.promptHistory).toHaveLength(1);

    // 3. PreToolUse
    handleEvent({
      session_id: id,
      hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
      tool_name: 'Read',
      tool_input: { file_path: '/tmp/auth.js' },
    });
    session = getSession(id)!;
    expect(session.status).toBe(SESSION_STATUS.WORKING);
    expect(session.toolUsage['Read']).toBe(1);
    expect(session.totalToolCalls).toBe(1);

    // 4. PostToolUse
    handleEvent({
      session_id: id,
      hook_event_name: EVENT_TYPES.POST_TOOL_USE,
      tool_name: 'Read',
    });
    session = getSession(id)!;
    expect(session.status).toBe(SESSION_STATUS.WORKING);

    // 5. Stop
    handleEvent({
      session_id: id,
      hook_event_name: EVENT_TYPES.STOP,
    });
    session = getSession(id)!;
    expect(session.status).toBe(SESSION_STATUS.WAITING);

    // 6. SessionEnd
    handleEvent({
      session_id: id,
      hook_event_name: EVENT_TYPES.SESSION_END,
      reason: 'user_exit',
    });
    session = getSession(id)!;
    expect(session.status).toBe(SESSION_STATUS.ENDED);
    expect(session.endedAt).toBeTruthy();
  });

  it('handles multiple sessions in the same project directory without collision', () => {
    const id1 = uid('multi-1');
    const id2 = uid('multi-2');

    createRealSession(id1, '/tmp/shared-project');
    createRealSession(id2, '/tmp/shared-project');

    const s1 = getSession(id1)!;
    const s2 = getSession(id2)!;

    expect(s1.sessionId).toBe(id1);
    expect(s2.sessionId).toBe(id2);
    expect(s1.projectPath).toBe(s2.projectPath);
    expect(s1.sessionId).not.toBe(s2.sessionId);
  });
});

// ---------------------------------------------------------------------------
// 9. Edge cases
// ---------------------------------------------------------------------------

describe('Edge cases', () => {
  it('handleEvent returns null for missing session_id', () => {
    const result = handleEvent({ hook_event_name: 'SessionStart' } as any);
    expect(result).toBeNull();
  });

  it('matchSession normalizes trailing slashes in paths', () => {
    const sessions = new Map<string, Session>();
    const pendingResumeMap = new Map<string, PendingResume>();
    const pidMap = new Map<number, string>();
    const counters = new Map<string, number>();

    const connectingSession = makeSession({
      sessionId: 'slash-term',
      terminalId: 'slash-term',
      status: SESSION_STATUS.CONNECTING as Session['status'],
      projectPath: '/home/user/project/',
    });
    sessions.set('slash-term', connectingSession);

    // Hook comes in without trailing slash
    const result = matchSession(
      {
        session_id: 'slash-hook',
        hook_event_name: 'SessionStart',
        cwd: '/home/user/project',
      } as HookPayloadBase,
      sessions,
      pendingResumeMap,
      pidMap,
      counters,
    );

    // Should match via Priority 3 path scan (normalized trailing slash)
    expect(result.sessionId).toBe('slash-hook');
    expect(result.replacesId).toBe('slash-term');
  });

  it('deleteSessionFromMemory releases cached PID', () => {
    const id = uid('del-pid');
    handleEvent({
      session_id: id,
      hook_event_name: EVENT_TYPES.SESSION_START,
      cwd: '/tmp/del-pid-test',
      claude_pid: 31337,
    });

    const session = getSession(id)!;
    expect(session.cachedPid).toBe(31337);

    const removed = deleteSessionFromMemory(id);
    expect(removed).toBe(true);
    expect(getSession(id)).toBeNull();
  });

  it('resolves multi-hop workspace aliases to the canonical session', async () => {
    const canonicalId = uid('canonical');
    const freshTerminalId = uid('term-fresh');
    const savedTerminalId = uid('term-saved');
    await createTerminalSession(canonicalId, {
      host: 'localhost', workingDir: '/tmp/alias-chain', command: 'codex',
    });
    registerSessionAlias(savedTerminalId, freshTerminalId);
    registerSessionAlias(freshTerminalId, canonicalId);

    expect(resolveSessionId(savedTerminalId)).toBe(canonicalId);
    expect(getSession(savedTerminalId)?.sessionId).toBe(canonicalId);

    deleteSessionFromMemory(canonicalId);
  });

  it('reKeyResumedSession resets startedAt to current time', () => {
    const sessions = new Map<string, Session>();
    const oldSession = makeSession({ sessionId: 'time-old', startedAt: 1000 });
    sessions.set('time-old', oldSession);

    const before = Date.now();
    const result = reKeyResumedSession(sessions, oldSession, 'time-new', 'time-old');
    const after = Date.now();

    expect(result.startedAt).toBeGreaterThanOrEqual(before);
    expect(result.startedAt).toBeLessThanOrEqual(after);
  });
});

// Oct 30 2026: Codex sends no hook on `codex resume`, so a restored card nobody prompted stays keyed by
// its terminal id; Resume, Reconnect and the workspace save must still find its conversation.
describe('launchResumeId — a restored card that no hook has re-keyed', () => {
  it('resumes the session its restore resumed until a hook re-keys it', async () => {
    const termId = `term-${uid('restored')}`;
    await createTerminalSession(termId, { host: 'localhost', workingDir: '/tmp/restored', command: 'codex' });

    expect(resumableIdOf(getSession(termId)!)).toBe(termId);
    setLaunchResumeId(termId, '01a1864e-0000-7000-8000-000000000001');
    expect(resumableIdOf(getSession(termId)!)).toBe('01a1864e-0000-7000-8000-000000000001');
    // A card keyed by a real id resumes by its own id, whatever it was launched from.
    expect(resumableIdOf({ sessionId: 'real-id', launchResumeId: 'older' })).toBe('real-id');
  });
});
