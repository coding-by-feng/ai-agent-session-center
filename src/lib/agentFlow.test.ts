import { describe, it, expect } from 'vitest';
import type { Session, SubagentRun } from '@/types';
import {
  buildAgentFlow,
  teammatesOf,
  countLiveAgents,
  agentProgress,
  columnsFor,
  chunkRows,
  AGENT_CARD_MIN_PX,
  AGENT_GAP_PX,
  LOG_LIMIT,
  subagentNode,
  subagentLog,
  explainTargetOf,
  isOpenedBy,
  openedSessionsOf,
  openerOf,
  ancestorsOf,
  familyOf,
  FAMILY_MAX_CARDS,
  FAMILY_MAX_DEPTH,
  FAMILY_MAX_FINISHED,
} from './agentFlow';
import { TOOL_DETAIL_KEEP } from '../../server/sessionTrim';

const T0 = 1_791_000_000_000;

/** Children of the leader as family entries (depth 1). */
const kids = (...l: Session[]) => ({ descendants: l.map((session) => ({ session, depth: 1, parentId: 'L' })) });

function makeSession(id: string, overrides: Partial<Session> = {}): Session {
  return {
    sessionId: id,
    status: 'idle',
    animationState: 'Idle',
    emote: null,
    projectName: 'agent-manager',
    projectPath: '/tmp/agent-manager',
    title: `Session ${id}`,
    source: 'terminal',
    model: 'claude-opus-5-5',
    startedAt: T0,
    lastActivityAt: T0,
    endedAt: null,
    currentPrompt: '',
    promptHistory: [],
    toolUsage: {},
    totalToolCalls: 0,
    toolLog: [],
    responseLog: [],
    events: [],
    pendingTool: null,
    waitingDetail: null,
    subagentCount: 0,
    terminalId: null,
    cachedPid: null,
    archived: 0,
    queueCount: 0,
    ...overrides,
  };
}

function makeRun(over: Partial<SubagentRun> = {}): SubagentRun {
  return {
    agentId: 'a1',
    agentType: 'Explore',
    description: 'Find hook files',
    descriptionConfirmed: false,
    status: 'working',
    startedAt: T0 + 10,
    endedAt: null,
    lastActivityAt: T0 + 10,
    toolCount: 2,
    currentTool: 'Grep',
    currentTarget: 'agent_id',
    ...over,
  };
}

describe('buildAgentFlow: leader', () => {
  it('names the leader with its display title and maps a working status', () => {
    const flow = buildAgentFlow(makeSession('L', {
      title: 'fix the queue', status: 'working', cliSource: 'claude',
      toolLog: [{ tool: 'Read', input: 'queue.ts', timestamp: T0 + 1 }],
    }), []);
    expect(flow.leader).toMatchObject({
      kind: 'leader', name: 'fix the queue', state: 'working', tool: 'Read', target: 'queue.ts',
    });
    expect(flow.leader.role).toBe('claude · claude-opus-5-5');
  });

  it('shows the leader\'s own latest call, never one a subagent made', () => {
    const flow = buildAgentFlow(makeSession('L', {
      status: 'working',
      toolLog: [
        { tool: 'Agent', input: 'Find hook files', timestamp: T0 + 1 },
        { tool: 'Grep', input: 'agent_id', timestamp: T0 + 2, agentId: 'a1' },
      ],
      subagents: [makeRun()],
    }), []);
    expect(flow.leader.tool).toBe('Agent');
  });

  it('has no current tool once the leader is not working', () => {
    const flow = buildAgentFlow(makeSession('L', {
      status: 'waiting', toolLog: [{ tool: 'Read', input: 'x', timestamp: T0 }],
    }), []);
    expect(flow.leader).toMatchObject({ state: 'idle', tool: null, target: null });
  });

  it.each([
    ['prompting', 'working'], ['approval', 'attention'], ['input', 'attention'],
    ['idle', 'idle'], ['connecting', 'idle'], ['ended', 'ended'],
  ] as const)('maps status %s to %s', (status, state) => {
    expect(buildAgentFlow(makeSession('L', { status }), []).leader.state).toBe(state);
  });
});

describe('buildAgentFlow: agents', () => {
  it('draws sessions only: a teammate is a card, a subagent run stays in the log (Dec 23 2026)', () => {
    const mate = makeSession('T', {
      teamId: 'team-L', teamRole: 'member', agentName: 'reviewer', agentType: 'code-reviewer',
      status: 'working', startedAt: T0 + 5,
      toolLog: [{ tool: 'Read', input: 'server/db.ts', timestamp: T0 + 6 }],
    });
    const leader = makeSession('L', { teamId: 'team-L', subagents: [makeRun()] });
    const flow = buildAgentFlow(leader, [mate], kids(mate));
    expect(flow.agents.map((a) => [a.kind, a.name])).toEqual([['teammate', 'reviewer']]);
    expect(flow.agents[0]).toMatchObject({ state: 'working', tool: 'Read', target: 'server/db.ts', role: 'teammate' });
    expect(flow.log.some((r) => r.kind === 'subagent' && r.agentId === 'a1')).toBe(true);
  });

  it('shows a finished subagent as done or ended, without a current tool', () => {
    const leader = makeSession('L', {
      subagents: [
        makeRun({ agentId: 'd', status: 'done', endedAt: T0 + 50, currentTool: null, currentTarget: null }),
        makeRun({ agentId: 'e', status: 'ended', endedAt: T0 + 60, currentTool: null, currentTarget: null }),
      ],
    });
    expect([subagentNode(leader, 'd')?.state, subagentNode(leader, 'e')?.state]).toEqual(['done', 'ended']);
    expect(subagentNode(leader, 'd')?.tool).toBeNull();
  });

  it('shows an ended teammate as done', () => {
    const child = makeSession('T', { status: 'ended', agentName: 'r', endedAt: T0 + 9, teamId: 'tm', teamRole: 'member' });
    expect(buildAgentFlow(makeSession('L', { teamId: 'tm' }), [], kids(child)).agents[0].state).toBe('done');
  });

  it('keeps every working child but only the latest finished ones, dimmed, and counts the rest', () => {
    const children = [makeSession('w', { status: 'working', startedAt: T0 })];
    for (let i = 0; i < FAMILY_MAX_FINISHED + 3; i++) {
      children.push(makeSession(`d${i}`, { status: 'ended', startedAt: T0 + 1 + i, endedAt: T0 + 100 + i }));
    }
    const flow = buildAgentFlow(makeSession('L'), [], kids(...children));
    expect(flow.agents).toHaveLength(1 + FAMILY_MAX_FINISHED);
    expect(flow.agents[0].id).toBe('w');
    expect(flow.agents.some((a) => a.id === 'd0')).toBe(false);
    expect(flow.hiddenFinished).toBe(3);
    expect(flow.live).toBe(1);
    expect(flow.finished).toBe(FAMILY_MAX_FINISHED + 3);
  });

  it('says a Codex session reports no subagents', () => {
    expect(buildAgentFlow(makeSession('C', { cliSource: 'codex', model: 'gpt-5.5' }), []).reportsSubagents).toBe(false);
    expect(buildAgentFlow(makeSession('L', { cliSource: 'claude' }), []).reportsSubagents).toBe(true);
  });
});

describe('buildAgentFlow: log', () => {
  it('merges every agent\'s calls and subagent start/finish, newest first', () => {
    const mate = makeSession('T', {
      agentName: 'reviewer', toolLog: [{ tool: 'Read', input: 'db.ts', timestamp: T0 + 30 }],
    });
    const flow = buildAgentFlow(makeSession('L', {
      toolLog: [
        { tool: 'Agent', input: 'Find hook files', timestamp: T0 + 5 },
        { tool: 'Grep', input: 'agent_id', timestamp: T0 + 20, agentId: 'a1', failed: true },
      ],
      subagents: [makeRun({ startedAt: T0 + 10, status: 'done', endedAt: T0 + 40 })],
    }), [mate]);
    expect(flow.log.map((r) => [r.agent, r.action, r.target])).toEqual([
      ['Explore', 'done', '2 tools'],
      ['reviewer', 'Read', 'db.ts'],
      ['Explore', 'Grep', 'agent_id'],
      ['Explore', 'start', 'Find hook files'],
      ['leader', 'Agent', 'Find hook files'],
    ]);
    expect(flow.log[2].failed).toBe(true);
    expect(new Set(flow.log.map((r) => r.key)).size).toBe(flow.log.length);
  });

  it('labels a call from a subagent that fell out of the capped list as "subagent"', () => {
    const flow = buildAgentFlow(makeSession('L', {
      toolLog: [{ tool: 'Read', input: 'x', timestamp: T0, agentId: 'gone' }],
    }), []);
    expect(flow.log[0]).toMatchObject({ agent: 'subagent', kind: 'subagent' });
  });

  it('caps the log', () => {
    const toolLog = Array.from({ length: LOG_LIMIT + 20 }, (_, i) => ({ tool: 'Read', input: `${i}`, timestamp: T0 + i }));
    const flow = buildAgentFlow(makeSession('L', { toolLog }), []);
    expect(flow.log).toHaveLength(LOG_LIMIT);
    expect(flow.log[0].target).toBe(`${LOG_LIMIT + 19}`);
  });
});

describe('one subagent (the detail view)', () => {
  const leader = (over: Partial<Session> = {}) => makeSession('L', {
    status: 'working',
    toolLog: [
      { tool: 'Agent', input: 'Find hook files', timestamp: T0 + 5 },
      { tool: 'Grep', input: 'agent_id', timestamp: T0 + 20, agentId: 'a1' },
      { tool: 'Read', input: 'b.ts', timestamp: T0 + 21, agentId: 'b2' },
    ],
    subagents: [makeRun(), makeRun({ agentId: 'b2', agentType: 'Plan' })],
    ...over,
  });

  it('subagentNode is the run as its card shows it, or null for an unknown id', () => {
    expect(subagentNode(leader(), 'a1')).toMatchObject({ id: 'a1', kind: 'subagent', name: 'Explore', state: 'working' });
    expect(subagentNode(leader(), 'nope')).toBeNull();
  });

  it('subagentNode shows a run still working under an ended leader as ended, like its card', () => {
    expect(subagentNode(leader({ status: 'ended' }), 'a1')?.state).toBe('ended');
  });

  it('subagentLog keeps only that run\'s rows (its calls and its start), newest first', () => {
    expect(subagentLog(leader(), 'a1').map((r) => [r.action, r.target])).toEqual([
      ['Grep', 'agent_id'],
      ['start', 'Find hook files'],
    ]);
  });

  it('subagentLog is not crowded out by other agents\' rows in the capped log', () => {
    const busy = Array.from({ length: LOG_LIMIT + 5 }, (_, i) => ({ tool: 'Read', input: `${i}`, timestamp: T0 + 100 + i, agentId: 'b2' }));
    const rows = subagentLog(leader({ toolLog: [{ tool: 'Grep', input: 'mine', timestamp: T0 + 20, agentId: 'a1' }, ...busy] }), 'a1');
    expect(rows.map((r) => r.target)).toContain('mine');
  });
});

describe('buildAgentFlow: log rows you can open', () => {
  it('the server keeps the longer detail on every call the log can show', () => {
    // The log shows the newest LOG_LIMIT rows, and a leader's own calls among them are at most that many
    // newest tool-log entries; a smaller window left the older half of the rows with a cut-off "detail".
    expect(TOOL_DETAIL_KEEP).toBeGreaterThanOrEqual(LOG_LIMIT);
  });

  const bash = (input: string, timestamp: number, extra: Record<string, unknown> = {}) => ({ tool: 'Bash', input, timestamp, ...extra });

  it('keys a row by what it is, so it keeps its key when the capped tool log rolls over', () => {
    const entries = [bash('a', T0 + 1), bash('b', T0 + 2), bash('c', T0 + 3)];
    const before = buildAgentFlow(makeSession('L', { toolLog: entries }), []);
    // the server shifts the oldest entry out and appends a new one: every array index moves
    const after = buildAgentFlow(makeSession('L', { toolLog: [...entries.slice(1), bash('d', T0 + 4)] }), []);
    const keyOf = (flow: typeof before, target: string) => flow.log.find((r) => r.target === target)!.key;
    expect(keyOf(after, 'b')).toBe(keyOf(before, 'b'));
    expect(keyOf(after, 'c')).toBe(keyOf(before, 'c'));
  });

  it('tells two calls of one tool in the same millisecond apart', () => {
    const flow = buildAgentFlow(makeSession('L', { toolLog: [bash('first', T0), bash('second', T0)] }), []);
    expect(new Set(flow.log.map((r) => r.key)).size).toBe(2);
  });

  it('keys a teammate\'s rows the same way', () => {
    const mate = makeSession('T', { agentName: 'reviewer', toolLog: [bash('x', T0 + 1), bash('y', T0 + 2)] });
    const before = buildAgentFlow(makeSession('L'), [mate]);
    const rolled = makeSession('T', { agentName: 'reviewer', toolLog: [bash('y', T0 + 2), bash('z', T0 + 3)] });
    const after = buildAgentFlow(makeSession('L'), [rolled]);
    const keyOf = (flow: typeof before, target: string) => flow.log.find((r) => r.target === target)!.key;
    expect(keyOf(after, 'y')).toBe(keyOf(before, 'y'));
  });

  it('carries the longer detail and the error of a call into its row', () => {
    const flow = buildAgentFlow(makeSession('L', {
      toolLog: [bash('cd ~/x && git sta', T0, { detail: 'cd ~/x && git status --short', failed: true, error: 'exit 1' })],
    }), []);
    expect(flow.log[0]).toMatchObject({ target: 'cd ~/x && git sta', detail: 'cd ~/x && git status --short', error: 'exit 1', failed: true });
  });

  it('leaves detail and error off a row that has neither', () => {
    const flow = buildAgentFlow(makeSession('L', { toolLog: [bash('npm test', T0)] }), []);
    expect('detail' in flow.log[0]).toBe(false);
    expect('error' in flow.log[0]).toBe(false);
  });
});

describe('teammatesOf + countLiveAgents', () => {
  const leader = makeSession('L', { teamId: 'team-L', teamRole: 'leader' });
  const sessions = new Map<string, Session>([
    ['L', leader],
    ['T1', makeSession('T1', { teamId: 'team-L', teamRole: 'member', status: 'working' })],
    ['T2', makeSession('T2', { teamId: 'team-L', teamRole: 'member', status: 'approval' })],
    ['T3', makeSession('T3', { teamId: 'team-L', teamRole: 'member', status: 'waiting' })],
    ['X', makeSession('X', { teamId: 'team-X', teamRole: 'member', status: 'working' })],
  ]);

  it('finds the members of the session\'s own team only', () => {
    expect(teammatesOf(leader, sessions).map((s) => s.sessionId)).toEqual(['T1', 'T2', 'T3']);
  });

  it('finds no teammates for a member or a session outside a team', () => {
    expect(teammatesOf(sessions.get('T1')!, sessions)).toEqual([]);
    expect(teammatesOf(makeSession('solo'), sessions)).toEqual([]);
  });

  it('counts sessions only: working or waiting-on-you teammates, never subagent runs', () => {
    const withRuns = { ...leader, subagents: [makeRun(), makeRun({ agentId: 'd', status: 'done' })] };
    expect(countLiveAgents(withRuns, sessions)).toBe(2);
    expect(countLiveAgents(undefined, sessions)).toBe(0);
  });
});

describe('agentProgress (the phone Chat agents chip)', () => {
  const PROMPT_AT = T0 + 1_000;
  const solo = (over: Partial<Session>) =>
    makeSession('S', { promptHistory: [{ text: 'go', timestamp: PROMPT_AT }], ...over });
  const only = (s: Session) => new Map([[s.sessionId, s]]);

  it('is nothing when no agent ran this turn', () => {
    expect(agentProgress(undefined, new Map())).toEqual({ running: 0, finished: 0, total: 0 });
    const s = solo({ subagents: [makeRun({ status: 'done', startedAt: T0 + 10, endedAt: T0 + 20 })] });
    expect(agentProgress(s, only(s))).toEqual({ running: 0, finished: 0, total: 0 });
  });

  it('counts this turn\'s runs: running, finished, total', () => {
    const s = solo({
      subagents: [
        makeRun({ agentId: 'old', status: 'done', startedAt: T0 + 10, endedAt: T0 + 20 }),
        makeRun({ agentId: 'w1', startedAt: PROMPT_AT + 1 }),
        makeRun({ agentId: 'w2', startedAt: PROMPT_AT + 2 }),
        makeRun({ agentId: 'd1', status: 'done', startedAt: PROMPT_AT + 3, endedAt: PROMPT_AT + 9 }),
      ],
    });
    expect(agentProgress(s, only(s))).toEqual({ running: 2, finished: 1, total: 3 });
  });

  it('keeps a background run from an earlier turn while it still works', () => {
    const s = solo({ subagents: [makeRun({ agentId: 'bg', startedAt: T0 + 10 })] });
    expect(agentProgress(s, only(s))).toEqual({ running: 1, finished: 0, total: 1 });
  });

  it('counts this turn\'s subagents plus teammates at work', () => {
    const leader = makeSession('L', {
      teamId: 'team-L', teamRole: 'leader', promptHistory: [{ text: 'go', timestamp: PROMPT_AT }],
      subagents: [makeRun({ startedAt: PROMPT_AT + 1 })],
    });
    const sessions = new Map<string, Session>([
      ['L', leader],
      ['T1', makeSession('T1', { teamId: 'team-L', teamRole: 'member', status: 'working' })],
    ]);
    const p = agentProgress(leader, sessions);
    expect(p).toEqual({ running: 2, finished: 0, total: 2 });
  });

  it('shows an ended leader\'s runs as finished, never running', () => {
    const s = solo({ status: 'ended', endedAt: PROMPT_AT + 50, subagents: [makeRun({ startedAt: PROMPT_AT + 1 })] });
    expect(agentProgress(s, only(s))).toEqual({ running: 0, finished: 1, total: 1 });
  });

  it('leaves out helper-fork ghosts', () => {
    const ghost = makeRun({ agentType: 'unknown', toolCount: 0, description: null, status: 'done', startedAt: PROMPT_AT + 1, endedAt: PROMPT_AT + 2 });
    const s = solo({ subagents: [ghost] });
    expect(agentProgress(s, only(s)).total).toBe(0);
  });
});

describe('layout helpers', () => {
  it('fits as many card columns as the width allows, at least one', () => {
    expect(columnsFor(0)).toBe(1);
    expect(columnsFor(AGENT_CARD_MIN_PX)).toBe(1);
    expect(columnsFor(AGENT_CARD_MIN_PX * 2 + AGENT_GAP_PX)).toBe(2);
    expect(columnsFor(AGENT_CARD_MIN_PX * 3 + AGENT_GAP_PX * 2 - 1)).toBe(2);
  });

  it('chunks cards into rows', () => {
    expect(chunkRows([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkRows([], 3)).toEqual([]);
    expect(chunkRows([1], 0)).toEqual([[1]]);
  });
});

describe('review fixes', () => {
  it('shows no run as working once the leader has ended (a kill or crash sends no more hooks)', () => {
    const leader = makeSession('L', { status: 'ended', endedAt: T0 + 100, subagents: [makeRun()] });
    expect(subagentNode(leader, 'a1')?.state).toBe('ended');
    expect(buildAgentFlow(leader, []).live).toBe(0);
    expect(countLiveAgents(leader, new Map([['L', leader]]))).toBe(0);
  });

  it('does not show a stale tool on the leader when the newest call came from a subagent', () => {
    const flow = buildAgentFlow(makeSession('L', {
      status: 'working',
      toolLog: [
        { tool: 'Edit', input: 'old.ts', timestamp: T0 + 1 },
        { tool: 'Grep', input: 'x', timestamp: T0 + 9, agentId: 'a1' },
      ],
      subagents: [makeRun()],
    }), []);
    expect(flow.leader.tool).toBeNull();
  });

  it('labels a teammate\'s own subagent calls with the subagent\'s type', () => {
    const mate = makeSession('T', {
      agentName: 'reviewer',
      subagents: [makeRun({ agentId: 'm1', agentType: 'Plan' })],
      toolLog: [{ tool: 'Read', input: 'a.ts', timestamp: T0 + 3, agentId: 'm1' }],
    });
    const row = buildAgentFlow(makeSession('L'), [mate]).log.find((r) => r.action === 'Read');
    expect(row).toMatchObject({ agent: 'reviewer › Plan', kind: 'subagent' });
  });

  it('counts agents waiting on the user separately from working ones', () => {
    const mate = makeSession('T', { agentName: 'r', status: 'approval' });
    const busy = makeSession('B', { status: 'working' });
    const flow = buildAgentFlow(makeSession('L', { subagents: [makeRun()] }), [mate], kids(mate, busy));
    expect(flow.live).toBe(1);
    expect(flow.waiting).toBe(1);
  });
});

describe('helper-fork ghosts (unknown type, 0 tools, no task)', () => {
  const ghost = (id: string) => makeRun({
    agentId: id, agentType: 'unknown', description: null, toolCount: 0, status: 'done', endedAt: T0 + 20,
  });

  it('are left out of the log', () => {
    const real = makeRun({ agentId: 'r1', toolCount: 3, status: 'done', endedAt: T0 + 30 });
    const flow = buildAgentFlow(makeSession('L', { subagents: [ghost('g1'), real, ghost('g2')] }), []);
    expect(flow.agents).toEqual([]);
    expect(flow.log.some((row) => row.agentId === 'r1')).toBe(true);
    expect(flow.log.some((row) => row.agentId === 'g1' || row.agentId === 'g2')).toBe(false);
  });

  it('keeps an unknown-type run that did work, has a task, or is still running', () => {
    const runs = [
      makeRun({ agentId: 'tools', agentType: 'unknown', description: null, toolCount: 2, status: 'done', endedAt: T0 + 20 }),
      makeRun({ agentId: 'task', agentType: 'unknown', description: 'Check CI', toolCount: 0, status: 'done', endedAt: T0 + 21 }),
      makeRun({ agentId: 'live', agentType: 'unknown', description: null, toolCount: 0, status: 'working' }),
    ];
    const flow = buildAgentFlow(makeSession('L', { subagents: runs }), []);
    const logged = new Set(flow.log.map((r) => r.agentId).filter(Boolean));
    expect([...logged].sort()).toEqual(['live', 'task', 'tools']);
  });
});

describe('explainTargetOf (✦ Explain, Dec 3 2026)', () => {
  it('a call of this session (or its subagent) is that step; same-millisecond calls of one tool count up', () => {
    const leader = makeSession('L', {
      subagents: [makeRun({ status: 'done', endedAt: T0 + 90 })],
      toolLog: [
        { tool: 'Read', input: 'a.ts', timestamp: T0 + 20 },
        { tool: 'Read', input: 'b.ts', timestamp: T0 + 20 },
        { tool: 'mcp__aasc__ask', input: 'q', timestamp: T0 + 30, agentId: 'a1' },
      ],
    });
    const rows = buildAgentFlow(leader, []).log;
    const target = (input: string) => explainTargetOf(rows.find((r) => r.target === input)!);
    expect(target('a.ts')).toEqual({ kind: 'step', at: T0 + 20, tool: 'Read', nth: 0 });
    expect(target('b.ts')).toEqual({ kind: 'step', at: T0 + 20, tool: 'Read', nth: 1 });
    expect(target('q')).toEqual({ kind: 'step', at: T0 + 30, tool: 'mcp__aasc__ask', nth: 0 });
  });

  it('a subagent’s start and finish rows are that subagent', () => {
    const leader = makeSession('L', { subagents: [makeRun({ status: 'done', endedAt: T0 + 90 })] });
    const rows = buildAgentFlow(leader, []).log;
    expect(rows.map(explainTargetOf)).toEqual([
      { kind: 'subagent', agentId: 'a1' },
      { kind: 'subagent', agentId: 'a1' },
    ]);
  });

  it('a teammate’s rows are not this session’s steps', () => {
    const leader = makeSession('L', { teamId: 't', teamRole: 'leader' });
    const mate = makeSession('M', {
      teamId: 't', teamRole: 'member', agentName: 'reviewer',
      toolLog: [{ tool: 'Bash', input: 'npm run lint', timestamp: T0 + 5 }],
    });
    const row = buildAgentFlow(leader, [mate]).log.find((r) => r.target === 'npm run lint')!;
    expect(row.kind).toBe('teammate');
    expect(explainTargetOf(row)).toBeNull();
  });
});

describe('session family (Session.openedBy)', () => {
  const central = makeSession('C', { central: { centralId: 'c-1', kind: 'global', scopeRef: null } });
  const worker = makeSession('W', { status: 'working', openedBy: { sessionId: 'C-old', centralId: 'c-1', at: T0 + 5 } });
  const viaSeat = makeSession('S2', { openedBy: { sessionId: 'P', centralId: null, at: T0 + 9 } });
  const plain = makeSession('P');
  const map = (...l: Session[]) => new Map(l.map((s) => [s.sessionId, s]));

  it('matches a central opener by its central id across relaunches, a plain one by its card id', () => {
    expect(isOpenedBy(worker, central)).toBe(true);
    expect(isOpenedBy(viaSeat, plain)).toBe(true);
    expect(isOpenedBy(viaSeat, central)).toBe(false);
    expect(isOpenedBy(plain, plain)).toBe(false);
  });

  it('lists what a session opened, oldest first, and finds the opener (live card first)', () => {
    const late = makeSession('W2', { openedBy: { sessionId: 'C', centralId: 'c-1', at: T0 + 1 } });
    expect(openedSessionsOf(central, map(central, worker, late, plain)).map((s) => s.sessionId)).toEqual(['W2', 'W']);
    const endedCard = makeSession('C0', { status: 'ended', central: { centralId: 'c-1', kind: 'global', scopeRef: null } });
    expect(openerOf(worker, map(endedCard, central, worker))?.sessionId).toBe('C');
    expect(openerOf(viaSeat, map(plain, viaSeat))?.sessionId).toBe('P');
  });

  it('draws no opener it cannot see (hidden from this device)', () => {
    expect(openerOf(viaSeat, map(viaSeat))).toBeNull();
    expect(openerOf(plain, map(plain))).toBeNull();
  });

  it('puts opened sessions on the diagram and in the tab badge', () => {
    const flow = buildAgentFlow(central, [], { ancestors: [plain], descendants: [{ session: worker, depth: 1, parentId: 'C' }] });
    expect(flow.ancestors.map((a) => a.kind)).toEqual(['opener']);
    expect(flow.agents.map((a) => [a.id, a.kind])).toEqual([['W', 'opened']]);
    expect(flow.live).toBe(1);
    expect(countLiveAgents(central, map(central, worker))).toBe(1);
    expect(buildAgentFlow(central, []).ancestors).toEqual([]);
  });
});

describe('lineage A → B → C (Dec 23 2026)', () => {
  const link = (parent: string, at: number, via?: 'popup') => ({ openedBy: { sessionId: parent, centralId: null, at, via } });
  const map = (...l: Session[]) => new Map(l.map((s) => [s.sessionId, s]));
  const A = makeSession('A');
  const B = makeSession('B', link('A', T0 + 1));
  const C = makeSession('C', { ...link('B', T0 + 2), status: 'working' });

  it('walks every ancestor up to the root, root first', () => {
    expect(ancestorsOf(C, map(A, B, C)).map((s) => s.sessionId)).toEqual(['A', 'B']);
    expect(ancestorsOf(A, map(A, B, C))).toEqual([]);
  });

  it('stops at a link loop instead of walking forever', () => {
    const X = makeSession('X', link('Y', T0));
    const Y = makeSession('Y', link('X', T0));
    expect(ancestorsOf(X, map(X, Y)).map((s) => s.sessionId)).toEqual(['Y']);
    expect(familyOf(X, map(X, Y)).descendants.map((d) => d.session.sessionId)).toEqual(['Y']);
  });

  it('nests descendants depth first, and counts the grandchild in the badge', () => {
    const { descendants } = familyOf(A, map(A, B, C));
    expect(descendants.map((d) => [d.session.sessionId, d.depth, d.parentId])).toEqual([['B', 1, 'A'], ['C', 2, 'B']]);
    expect(countLiveAgents(A, map(A, B, C))).toBe(1);
  });

  it('caps depth and cards, and says how many lie below which card', () => {
    const chain = [A];
    for (let i = 1; i <= FAMILY_MAX_DEPTH + 2; i++) chain.push(makeSession(`L${i}`, link(i === 1 ? 'A' : `L${i - 1}`, T0 + i)));
    const deep = familyOf(A, map(...chain));
    expect(deep.descendants).toHaveLength(FAMILY_MAX_DEPTH);
    expect(deep.hidden).toBe(2);
    expect(deep.descendants[FAMILY_MAX_DEPTH - 1].hiddenBelow).toBe(2);

    const wide = [A, ...Array.from({ length: FAMILY_MAX_CARDS + 4 }, (_, i) => makeSession(`k${i}`, link('A', T0 + i)))];
    const fam = familyOf(A, map(...wide));
    expect(fam.descendants).toHaveLength(FAMILY_MAX_CARDS);
    expect(fam.hidden).toBe(4);
  });

  it('keeps AI popups off the cards and counts them', () => {
    const pop = makeSession('P1', { ...link('A', T0 + 3, 'popup'), isFloating: true });
    const { descendants } = familyOf(A, map(A, B, pop));
    const flow = buildAgentFlow(A, [], { descendants });
    expect(flow.agents.map((a) => a.id)).toEqual(['B']);
    expect(flow.popups).toBe(1);
  });

  it('hides a popup’s own children with it, at any depth', () => {
    const pop = makeSession('P1', { ...link('A', T0 + 3, 'popup'), isFloating: true });
    const kid = makeSession('PK', link('P1', T0 + 4));
    const grand = makeSession('PG', link('PK', T0 + 5));
    const flow = buildAgentFlow(A, [], { descendants: familyOf(A, map(A, pop, kid, grand)).descendants });
    expect(flow.agents).toEqual([]);
    expect(flow.popups).toBe(1);
  });

  it('badges every working session below, past the diagram’s caps', () => {
    const chain = [A];
    for (let i = 1; i <= FAMILY_MAX_DEPTH + 2; i++) {
      chain.push(makeSession(`L${i}`, { ...link(i === 1 ? 'A' : `L${i - 1}`, T0 + i), status: 'working' }));
    }
    expect(countLiveAgents(A, map(...chain))).toBe(FAMILY_MAX_DEPTH + 2);
  });

  it('a link loop never hangs the badge', () => {
    const X = makeSession('X', { ...link('Y', T0), status: 'working' });
    const Y = makeSession('Y', { ...link('X', T0), status: 'working' });
    expect(countLiveAgents(X, map(X, Y))).toBe(1);
  });
});
