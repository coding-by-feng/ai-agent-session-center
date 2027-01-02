// test/sessionStore.test.js — Tests for server/sessionStore.js
import { describe, it, expect, vi } from 'vitest';

// sessionStore opens better-sqlite3 at module scope via db.ts. Stub the handful of
// functions it calls so this suite exercises in-memory behaviour and stays runnable
// when the native module's ABI doesn't match the local Node — otherwise the whole
// file fails at import and silently covers nothing.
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

import { upsertSession as dbUpsertSession } from '../server/db.js';
import {
  handleEvent as rawHandleEvent, getAllSessions, getSession, setSessionTitle,
  getEventSeq,
  killSession, archiveSession, deleteSessionFromMemory,
  setSummary, setSessionAccentColor, setSessionCharacterModel,
  updateQueueCount, linkTerminalToSession,
} from '../server/sessionStore.js';
import * as sessionStoreModule from '../server/sessionStore.js';
import { EVENT_TYPES, SESSION_STATUS, ANIMATION_STATE, EMOTE } from '../server/constants.js';
import { TOOL_DETAIL_KEEP } from '../server/sessionTrim.js';

// sessionMatcher's Priority 5 external fallback only creates a card for an
// unmatched hook when it carries a controlling tty — a headless `claude -p`, a
// CI run or an MCP-spawned agent must not spawn phantom cards. Every test here
// models an INTERACTIVE session, so default a tty at the boundary rather than
// repeating it across 38 payloads. A test can still override it (or pass
// `tty_path: undefined`) to assert the headless path.
// Non-objects pass through untouched so validation paths stay testable.
const handleEvent = (payload) =>
  rawHandleEvent(payload && typeof payload === 'object' ? { tty_path: '/dev/ttys001', ...payload } : payload);

// Helper to create a session via SessionStart event
function createSession(sessionId, cwd = '/tmp/test-project') {
  return handleEvent({
    session_id: sessionId,
    hook_event_name: EVENT_TYPES.SESSION_START,
    cwd,
    model: 'claude-sonnet-4-5-20250514',
  });
}

describe('sessionStore', () => {
  describe('handleEvent - SessionStart', () => {
    it('creates a session with idle status', () => {
      const result = createSession('store-test-start-1');
      expect(result).toBeTruthy();
      expect(result.session.sessionId).toBe('store-test-start-1');
      expect(result.session.status).toBe(SESSION_STATUS.IDLE);
      expect(result.session.animationState).toBe(ANIMATION_STATE.IDLE);
    });

    it('stores the model from hook data', () => {
      const result = createSession('store-test-start-2');
      expect(result.session.model).toBe('claude-sonnet-4-5-20250514');
    });

    it('sets projectPath from cwd', () => {
      const result = handleEvent({
        session_id: 'store-test-cwd',
        hook_event_name: EVENT_TYPES.SESSION_START,
        cwd: '/home/user/my-project',
      });
      expect(result.session.projectPath).toBe('/home/user/my-project');
      expect(result.session.projectName).toBe('my-project');
    });
  });

  describe('handleEvent - state transitions', () => {
    it('transitions to prompting on UserPromptSubmit', () => {
      createSession('store-test-prompt-1');
      const result = handleEvent({
        session_id: 'store-test-prompt-1',
        hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT,
        prompt: 'Fix the bug in auth.js',
      });
      expect(result.session.status).toBe(SESSION_STATUS.PROMPTING);
      expect(result.session.animationState).toBe(ANIMATION_STATE.WALKING);
      expect(result.session.emote).toBe(EMOTE.WAVE);
      expect(result.session.currentPrompt).toBe('Fix the bug in auth.js');
    });

    it('transitions to working on PreToolUse', () => {
      createSession('store-test-tool-1');
      handleEvent({
        session_id: 'store-test-tool-1',
        hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT,
        prompt: 'Read file',
      });
      const result = handleEvent({
        session_id: 'store-test-tool-1',
        hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
        tool_name: 'Read',
        tool_input: { file_path: '/tmp/file.js' },
      });
      expect(result.session.status).toBe(SESSION_STATUS.WORKING);
      expect(result.session.animationState).toBe(ANIMATION_STATE.RUNNING);
    });

    it('stays working on PostToolUse', () => {
      createSession('store-test-post-tool');
      handleEvent({
        session_id: 'store-test-post-tool',
        hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
        tool_name: 'Read',
      });
      const result = handleEvent({
        session_id: 'store-test-post-tool',
        hook_event_name: EVENT_TYPES.POST_TOOL_USE,
        tool_name: 'Read',
      });
      expect(result.session.status).toBe(SESSION_STATUS.WORKING);
    });

    it('transitions to waiting on Stop', () => {
      createSession('store-test-stop-1');
      const result = handleEvent({
        session_id: 'store-test-stop-1',
        hook_event_name: EVENT_TYPES.STOP,
      });
      expect(result.session.status).toBe(SESSION_STATUS.WAITING);
    });

    it('transitions to ended on SessionEnd', () => {
      createSession('store-test-end-1');
      const result = handleEvent({
        session_id: 'store-test-end-1',
        hook_event_name: EVENT_TYPES.SESSION_END,
        reason: 'user_exit',
      });
      expect(result.session.status).toBe(SESSION_STATUS.ENDED);
      expect(result.session.animationState).toBe(ANIMATION_STATE.DEATH);
    });

    it('full lifecycle: idle -> prompting -> working -> waiting -> idle (via new prompt)', () => {
      createSession('store-test-lifecycle');

      // UserPromptSubmit -> prompting
      handleEvent({
        session_id: 'store-test-lifecycle',
        hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT,
        prompt: 'Do something',
      });
      let session = getSession('store-test-lifecycle');
      expect(session.status).toBe(SESSION_STATUS.PROMPTING);

      // PreToolUse -> working
      handleEvent({
        session_id: 'store-test-lifecycle',
        hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
        tool_name: 'Bash',
      });
      session = getSession('store-test-lifecycle');
      expect(session.status).toBe(SESSION_STATUS.WORKING);

      // Stop -> waiting
      handleEvent({
        session_id: 'store-test-lifecycle',
        hook_event_name: EVENT_TYPES.STOP,
      });
      session = getSession('store-test-lifecycle');
      expect(session.status).toBe(SESSION_STATUS.WAITING);
    });
  });

  describe('handleEvent - tool tracking', () => {
    it('increments tool usage counters', () => {
      createSession('store-test-tools-1');
      handleEvent({
        session_id: 'store-test-tools-1',
        hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
        tool_name: 'Read',
        tool_input: { file_path: '/tmp/a.js' },
      });
      handleEvent({
        session_id: 'store-test-tools-1',
        hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
        tool_name: 'Read',
        tool_input: { file_path: '/tmp/b.js' },
      });
      handleEvent({
        session_id: 'store-test-tools-1',
        hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
        tool_name: 'Edit',
        tool_input: { file_path: '/tmp/c.js' },
      });
      const session = getSession('store-test-tools-1');
      expect(session.toolUsage.Read).toBe(2);
      expect(session.toolUsage.Edit).toBe(1);
    });

    it('adds to tool log', () => {
      createSession('store-test-toollog');
      handleEvent({
        session_id: 'store-test-toollog',
        hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
        tool_name: 'Bash',
        tool_input: { command: 'npm install' },
      });
      const session = getSession('store-test-toollog');
      expect(session.toolLog.length).toBeGreaterThan(0);
      expect(session.toolLog[0].tool).toBe('Bash');
      expect(session.toolLog[0].input).toContain('npm install');
    });

    it('caps tool log at 200 entries', () => {
      createSession('store-test-toollog-cap');
      for (let i = 0; i < 210; i++) {
        handleEvent({
          session_id: 'store-test-toollog-cap',
          hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
          tool_name: 'Read',
          tool_input: { file_path: `/tmp/file${i}.js` },
        });
      }
      const session = getSession('store-test-toollog-cap');
      expect(session.toolLog.length).toBeLessThanOrEqual(200);
    });

    // The AGENTS log's click-to-open reads `detail`: the fuller text behind `input`'s cut summary.
    describe('detail for the AGENTS log', () => {
      const bash = (id, command) => handleEvent({
        session_id: id, hook_event_name: EVENT_TYPES.PRE_TOOL_USE, tool_name: 'Bash', tool_input: { command },
      });

      it('keeps the whole of a Bash command that the summary cut', () => {
        createSession('store-test-detail-long');
        const command = `cd ~/Documents/exmouth && ${'git status --short | head -3; '.repeat(8)}echo done`;
        bash('store-test-detail-long', command);
        const entry = getSession('store-test-detail-long').toolLog[0];
        expect(entry.input).toBe(command.substring(0, 120));
        expect(entry.detail).toBe(command);
      });

      it('adds no detail when the summary already holds the command', () => {
        createSession('store-test-detail-short');
        bash('store-test-detail-short', 'npm test');
        expect('detail' in getSession('store-test-detail-short').toolLog[0]).toBe(false);
      });

      it('survives a hook payload with no tool_input, or one that is not an object', () => {
        createSession('store-test-detail-odd');
        handleEvent({ session_id: 'store-test-detail-odd', hook_event_name: EVENT_TYPES.PRE_TOOL_USE, tool_name: 'Bash' });
        handleEvent({ session_id: 'store-test-detail-odd', hook_event_name: EVENT_TYPES.PRE_TOOL_USE, tool_name: 'Mystery', tool_input: 'a string' });
        handleEvent({ session_id: 'store-test-detail-odd', hook_event_name: EVENT_TYPES.PRE_TOOL_USE, tool_name: 'Bash', tool_input: { command: 42 } });
        expect(getSession('store-test-detail-odd').toolLog).toHaveLength(3);
      });

      it('keeps the detail of only the newest calls, however long the session runs', () => {
        createSession('store-test-detail-window');
        const long = (i) => `echo ${i} ${'x'.repeat(200)}`;
        for (let i = 0; i < 250; i++) bash('store-test-detail-window', long(i));
        const log = getSession('store-test-detail-window').toolLog;
        expect(log).toHaveLength(200);
        expect(log.filter((e) => e.detail !== undefined)).toHaveLength(TOOL_DETAIL_KEEP);
        expect(log[log.length - 1].detail).toBe(long(249));
        expect(log[0].detail).toBeUndefined();
        expect(log[0].input).toContain('echo 50 '); // the summary stays
      });
    });
  });

  describe('handleEvent - prompt history', () => {
    it('stores prompt history', () => {
      createSession('store-test-prompts');
      handleEvent({
        session_id: 'store-test-prompts',
        hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT,
        prompt: 'First prompt',
      });
      handleEvent({
        session_id: 'store-test-prompts',
        hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT,
        prompt: 'Second prompt',
      });
      const session = getSession('store-test-prompts');
      expect(session.promptHistory.length).toBe(2);
      expect(session.promptHistory[0].text).toBe('First prompt');
      expect(session.promptHistory[1].text).toBe('Second prompt');
    });

    it('caps prompt history at 50', () => {
      createSession('store-test-prompt-cap');
      for (let i = 0; i < 55; i++) {
        handleEvent({
          session_id: 'store-test-prompt-cap',
          hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT,
          prompt: `Prompt ${i}`,
        });
      }
      const session = getSession('store-test-prompt-cap');
      expect(session.promptHistory.length).toBeLessThanOrEqual(50);
    });
  });

  describe('handleEvent - special events', () => {
    it('handles SubagentStart', () => {
      createSession('store-test-subagent');
      const result = handleEvent({
        session_id: 'store-test-subagent',
        hook_event_name: EVENT_TYPES.SUBAGENT_START,
        agent_type: 'code-reviewer',
      });
      expect(result.session.subagentCount).toBe(1);
      expect(result.session.emote).toBe(EMOTE.JUMP);
    });

    it('handles SubagentStop (decrements count)', () => {
      createSession('store-test-subagent-stop');
      handleEvent({
        session_id: 'store-test-subagent-stop',
        hook_event_name: EVENT_TYPES.SUBAGENT_START,
      });
      const result = handleEvent({
        session_id: 'store-test-subagent-stop',
        hook_event_name: EVENT_TYPES.SUBAGENT_STOP,
      });
      expect(result.session.subagentCount).toBe(0);
    });

    it('SubagentStop does not go below 0', () => {
      createSession('store-test-subagent-min');
      const result = handleEvent({
        session_id: 'store-test-subagent-min',
        hook_event_name: EVENT_TYPES.SUBAGENT_STOP,
      });
      expect(result.session.subagentCount).toBe(0);
    });

    it('handles PermissionRequest', () => {
      createSession('store-test-perm');
      handleEvent({
        session_id: 'store-test-perm',
        hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
        tool_name: 'Bash',
      });
      const result = handleEvent({
        session_id: 'store-test-perm',
        hook_event_name: EVENT_TYPES.PERMISSION_REQUEST,
        tool_name: 'Bash',
      });
      expect(result.session.status).toBe(SESSION_STATUS.APPROVAL);
    });

    it('handles PostToolUseFailure', () => {
      createSession('store-test-fail');
      handleEvent({
        session_id: 'store-test-fail',
        hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf /' },
      });
      const result = handleEvent({
        session_id: 'store-test-fail',
        hook_event_name: EVENT_TYPES.POST_TOOL_USE_FAILURE,
        tool_name: 'Bash',
        error: 'Permission denied',
      });
      expect(result.session.status).toBe(SESSION_STATUS.WORKING);
    });

    it('handles TaskCompleted', () => {
      createSession('store-test-task');
      const result = handleEvent({
        session_id: 'store-test-task',
        hook_event_name: EVENT_TYPES.TASK_COMPLETED,
        task_description: 'Fix auth bug',
      });
      expect(result.session.emote).toBe(EMOTE.THUMBS_UP);
    });

    it('handles Notification', () => {
      createSession('store-test-notif');
      const result = handleEvent({
        session_id: 'store-test-notif',
        hook_event_name: EVENT_TYPES.NOTIFICATION,
        message: 'Build succeeded',
      });
      expect(result).toBeTruthy();
      expect(result.session).toBeTruthy();
    });

    it('handles PreCompact', () => {
      createSession('store-test-compact');
      const result = handleEvent({
        session_id: 'store-test-compact',
        hook_event_name: EVENT_TYPES.PRE_COMPACT,
      });
      expect(result).toBeTruthy();
    });

    describe('compacting (phone hint)', () => {
      const compact = (id, extra = {}) =>
        handleEvent({ session_id: id, hook_event_name: EVENT_TYPES.PRE_COMPACT, ...extra });

      it('marks a session compacting on PreCompact, with its trigger', () => {
        createSession('cmp-start');
        const before = Date.now();
        const { session } = compact('cmp-start', { trigger: 'auto' });
        expect(session.compacting).toEqual({ since: expect.any(Number), trigger: 'auto' });
        expect(session.compacting.since).toBeGreaterThanOrEqual(before);
      });

      it('keeps the trigger null when the CLI sends none or an unknown one', () => {
        createSession('cmp-notrigger');
        expect(compact('cmp-notrigger').session.compacting.trigger).toBeNull();
        expect(compact('cmp-notrigger', { trigger: 'weird' }).session.compacting.trigger).toBeNull();
        expect(compact('cmp-notrigger', { trigger: 'manual' }).session.compacting.trigger).toBe('manual');
      });

      it('does not change the status: an idle compaction stays idle', () => {
        createSession('cmp-status');
        expect(compact('cmp-status').session.status).toBe(SESSION_STATUS.IDLE);
      });

      it.each([
        ['PostCompact (Codex)', { hook_event_name: EVENT_TYPES.POST_COMPACT }],
        ["Claude's SessionStart after a compaction", { hook_event_name: EVENT_TYPES.SESSION_START, source: 'compact' }],
        ['the next prompt', { hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT, prompt: 'go on' }],
        ['a tool call', { hook_event_name: EVENT_TYPES.PRE_TOOL_USE, tool_name: 'Bash', tool_input: { command: 'ls' } }],
        ['Stop', { hook_event_name: EVENT_TYPES.STOP }],
        ['SessionEnd', { hook_event_name: EVENT_TYPES.SESSION_END }],
      ])('clears it on %s', (_name, payload) => {
        const id = `cmp-clear-${payload.hook_event_name}`;
        createSession(id);
        compact(id, { trigger: 'manual' });
        const { session } = handleEvent({ session_id: id, ...payload });
        expect(session.compacting).toBeNull();
      });
    });
  });

  describe('handleEvent - returns null for missing session_id', () => {
    it('returns null when session_id is missing', () => {
      const result = handleEvent({ hook_event_name: 'SessionStart' });
      expect(result).toBe(null);
    });
  });

  describe('handleEvent - events list', () => {
    it('keeps events on session (max 50)', () => {
      createSession('store-test-events-cap');
      for (let i = 0; i < 55; i++) {
        handleEvent({
          session_id: 'store-test-events-cap',
          hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
          tool_name: 'Read',
        });
      }
      const session = getSession('store-test-events-cap');
      // SessionStart adds 1 event, plus 55 PreToolUse = 56 total, capped to 50
      expect(session.events.length).toBeLessThanOrEqual(50);
    });
  });

  describe('getAllSessions / getSession / deleteSessionFromMemory', () => {
    it('getAllSessions returns object with session data', () => {
      createSession('store-test-getall-1');
      const all = getAllSessions();
      expect(all['store-test-getall-1']).toBeTruthy();
      expect(all['store-test-getall-1'].sessionId).toBe('store-test-getall-1');
    });

    it('getSession returns session copy', () => {
      createSession('store-test-get-1');
      const session = getSession('store-test-get-1');
      expect(session).toBeTruthy();
      expect(session.sessionId).toBe('store-test-get-1');
    });

    it('getSession returns null for non-existent session', () => {
      const session = getSession('non-existent-session-xyz');
      expect(session).toBe(null);
    });

    it('deleteSessionFromMemory removes session', () => {
      createSession('store-test-delete-1');
      expect(getSession('store-test-delete-1')).toBeTruthy();
      const removed = deleteSessionFromMemory('store-test-delete-1');
      expect(removed).toBe(true);
      expect(getSession('store-test-delete-1')).toBe(null);
    });

    it('deleteSessionFromMemory returns false for non-existent session', () => {
      const removed = deleteSessionFromMemory('non-existent-delete-xyz');
      expect(removed).toBe(false);
    });
  });

  describe('setSessionTitle / setSessionLabel / setSummary', () => {
    it('setSessionTitle updates title', () => {
      createSession('store-test-title-1');
      const result = setSessionTitle('store-test-title-1', 'My Custom Title');
      expect(result).toBeTruthy();
      expect(result.title).toBe('My Custom Title');
    });

    it('setSessionTitle returns null for non-existent session', () => {
      const result = setSessionTitle('non-existent-title', 'title');
      expect(result).toBe(null);
    });

    // Session labels are no longer server state. They live entirely in the
    // client (src/stores/labelStore.ts, persisted to localStorage under
    // 'session-label-map'), and setSessionLabel / PUT /api/sessions/:id/label
    // were removed with that move. Coverage lives in src/stores/labelStore.test.ts.

    it('setSummary updates summary', () => {
      createSession('store-test-summary-1');
      const result = setSummary('store-test-summary-1', 'This session did X and Y');
      expect(result).toBeTruthy();
      expect(result.summary).toBe('This session did X and Y');
    });
  });

  describe('killSession', () => {
    it('marks session as ended', () => {
      createSession('store-test-kill-1');
      const result = killSession('store-test-kill-1');
      expect(result).toBeTruthy();
      expect(result.status).toBe(SESSION_STATUS.ENDED);
      expect(result.animationState).toBe(ANIMATION_STATE.DEATH);
      expect(result.archived).toBe(1);
    });

    it('is saved as ended at once, so History does not say "Waiting" until a restart', () => {
      createSession('store-test-kill-saved');
      dbUpsertSession.mockClear();
      killSession('store-test-kill-saved');
      expect(dbUpsertSession).toHaveBeenCalledTimes(1);
      expect(dbUpsertSession.mock.calls[0][0]).toMatchObject({ sessionId: 'store-test-kill-saved', status: 'ended', endedAt: expect.any(Number) });
    });

    it('returns null for non-existent session', () => {
      const result = killSession('non-existent-kill');
      expect(result).toBe(null);
    });
  });

  describe('archiveSession', () => {
    it('sets archived flag', () => {
      createSession('store-test-archive-1');
      const result = archiveSession('store-test-archive-1', true);
      expect(result).toBeTruthy();
      expect(result.archived).toBe(1);
    });

    it('unsets archived flag', () => {
      createSession('store-test-archive-2');
      archiveSession('store-test-archive-2', true);
      const result = archiveSession('store-test-archive-2', false);
      expect(result).toBeTruthy();
      expect(result.archived).toBe(0);
    });
  });

  describe('event sequence', () => {
    it('counts each session update', () => {
      createSession('store-test-seq-1');
      const before = getEventSeq();
      handleEvent({ session_id: 'store-test-seq-1', hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT, prompt: 'hi' });
      expect(getEventSeq()).toBe(before + 1);
    });

    // The reconnect replay is gone (Nov 2026): every new socket gets a full snapshot, and the replayed frames
    // carried no `type`, so no client ever read them. Keeping 500 whole-session copies cost memory for nothing.
    it('keeps no copy of past updates', () => {
      expect(sessionStoreModule.getEventsSince).toBeUndefined();
      expect(sessionStoreModule.pushEvent).toBeUndefined();
    });
  });

  describe('updateQueueCount', () => {
    it('updates queue count on session', () => {
      createSession('store-test-queue-1');
      const result = updateQueueCount('store-test-queue-1', 5);
      expect(result).toBeTruthy();
      expect(result.queueCount).toBe(5);
    });

    it('returns null for non-existent session', () => {
      const result = updateQueueCount('non-existent-queue', 5);
      expect(result).toBe(null);
    });
  });

  describe('setSessionAccentColor', () => {
    it('sets accent color on session', () => {
      createSession('store-test-color-1');
      setSessionAccentColor('store-test-color-1', '#ff0000');
      const session = getSession('store-test-color-1');
      expect(session.accentColor).toBe('#ff0000');
    });
  });

  describe('setSessionCharacterModel', () => {
    it('sets character model on session', () => {
      createSession('store-test-char-1');
      const result = setSessionCharacterModel('store-test-char-1', 'CustomRobot');
      expect(result).toBeTruthy();
      expect(result.characterModel).toBe('CustomRobot');
    });

    it('returns null for non-existent session', () => {
      const result = setSessionCharacterModel('non-existent-char', 'CustomRobot');
      expect(result).toBe(null);
    });
  });

  describe('Stop event - heavy work detection', () => {
    it('plays Dance animation after heavy work (>10 tool calls)', () => {
      createSession('store-test-heavy');
      // Set working status and accumulate >10 tool calls
      for (let i = 0; i < 12; i++) {
        handleEvent({
          session_id: 'store-test-heavy',
          hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
          tool_name: 'Read',
        });
      }
      const result = handleEvent({
        session_id: 'store-test-heavy',
        hook_event_name: EVENT_TYPES.STOP,
      });
      expect(result.session.animationState).toBe(ANIMATION_STATE.DANCE);
    });

    it('plays Waiting animation for light work', () => {
      createSession('store-test-light');
      handleEvent({
        session_id: 'store-test-light',
        hook_event_name: EVENT_TYPES.PRE_TOOL_USE,
        tool_name: 'Read',
      });
      const result = handleEvent({
        session_id: 'store-test-light',
        hook_event_name: EVENT_TYPES.STOP,
      });
      expect(result.session.animationState).toBe(ANIMATION_STATE.WAITING);
      expect(result.session.emote).toBe(EMOTE.THUMBS_UP);
    });
  });

  describe('auto-generated title', () => {
    it('names a session started without a title from its first prompt, not its folder address', () => {
      createSession('store-test-folder-title');
      const made = getSession('store-test-folder-title');
      setSessionTitle('store-test-folder-title', `localhost:${made.projectPath}`);
      handleEvent({ session_id: 'store-test-folder-title', hook_event_name: 'UserPromptSubmit', prompt: 'fix the login page' });
      expect(getSession('store-test-folder-title').title).toMatch(/ #\d+ — Fix the login page$/);
    });

    it('generates title from project name and prompt', () => {
      createSession('store-test-autotitle');
      handleEvent({
        session_id: 'store-test-autotitle',
        hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT,
        prompt: 'Fix the authentication bug',
      });
      const session = getSession('store-test-autotitle');
      expect(session.title.length).toBeGreaterThan(0);
      expect(session.title).toContain('test-project');
    });
  });

  // Claude Code renamed its Task tool to Agent: the log and the card showed the call's raw JSON (Jan 2 2027).
  it('names a subagent call by its description, under both of its tool names', () => {
    for (const tool of ['Agent', 'Task']) {
      const session_id = `sub-${tool}`;
      handleEvent({ session_id, hook_event_name: 'SessionStart', cwd: '/tmp/p' });
      handleEvent({ session_id, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { description: 'Look at files', prompt: 'look', subagent_type: 'Explore' } });
      expect(getSession(session_id).toolLog.at(-1).input).toBe('Look at files');
    }
  });
});
