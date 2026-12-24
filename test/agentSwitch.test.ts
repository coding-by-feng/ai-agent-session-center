// agentSwitch.test.ts — Switch agent (Dec 11 2026): when a card may switch, the line it is relaunched with, what
// `agentHistory` remembers (switching back resumes that agent's own conversation), and the handoff file.
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Session } from '../src/types/session.js';
import { AGENT_HISTORY_MAX, currentAgentOf, planSwitch, prepareHandoff, switchRefusal, type LineBuilder } from '../server/agentSwitch.js';

const UUID = '11111111-2222-3333-4444-555555555555';

function card(extra: Partial<Session> = {}): Session {
  return {
    sessionId: UUID, status: 'waiting', cliSource: 'claude', startupCommand: 'claude --model opus', projectPath: '/p/app',
    title: 'Fix the bar', model: 'claude-opus-5-5', promptHistory: [{ text: 'Centre the bar', timestamp: 1 }],
    responseLog: [{ text: 'Done: centred.', timestamp: 2 }], toolLog: [], sshConfig: { host: 'localhost' },
    ...extra,
  } as unknown as Session;
}

/** Records what it was asked: `<cmd> @<id>`. */
const line: LineBuilder = (s, id) => `${s.startupCommand} @${id}`;

describe('switchRefusal', () => {
  it('allows a waiting local Claude card to go to Codex, even before Codex is enabled', () => {
    expect(switchRefusal(card(), 'codex', ['claude'])).toBeNull();
  });
  it.each([
    ['an unknown agent', card(), 'gemini', 400],
    ['the same agent', card(), 'claude', 409],
    ['a busy card', card({ status: 'working' }), 'codex', 409],
    ['an ended card', card({ status: 'ended' }), 'codex', 409],
    ['a fork', card({ isFork: true }), 'codex', 409],
    ['a remote SSH card', card({ sshConfig: { host: 'box.example' } as Session['sshConfig'] }), 'codex', 409],
    ['a disabled agent', card(), 'opencode', 409],
  ])('refuses %s', (_name, session, to, status) => {
    expect(switchRefusal(session, to, ['claude'])).toMatchObject({ ok: false, status });
  });
  it('reads the agent from the launch line before the hooks', () => {
    expect(currentAgentOf({ startupCommand: 'codex --yolo', cliSource: 'claude' })).toBe('codex');
    expect(currentAgentOf({ startupCommand: '', cliSource: 'codex' })).toBe('codex');
  });
});

describe('planSwitch', () => {
  it('starts the target fresh and remembers the agent it leaves', () => {
    const plan = planSwitch(card(), 'codex', UUID, line, 100);
    expect(plan).toMatchObject({ from: 'claude', to: 'codex', line: 'codex @fresh', startupCommand: 'codex @fresh', resumed: false });
    expect(plan.agentHistory).toEqual([{ kind: 'claude', sessionId: UUID, command: 'claude --model opus', at: 100 }]);
  });

  it('remembers Claude in the run mode it is left in, not the Bypass it was started in', () => {
    const plan = planSwitch(card({ startupCommand: 'claude --dangerously-skip-permissions', permissionMode: 'default' }), 'codex', UUID, line, 100);
    expect(plan.agentHistory?.[0].command).toBe('claude --allow-dangerously-skip-permissions --permission-mode default');
  });

  it('switching back resumes that agent’s own conversation and drops it from the history', () => {
    const codexId = '99999999-2222-3333-4444-555555555555';
    const onCodex = card({ sessionId: codexId, cliSource: 'codex', startupCommand: 'codex',
      agentHistory: [{ kind: 'claude', sessionId: UUID, command: 'claude --model opus', at: 100 }] });
    const plan = planSwitch(onCodex, 'claude', codexId, line, 200);
    expect(plan).toMatchObject({ line: `claude --model opus @${UUID}`, startupCommand: 'claude --model opus @fresh', resumed: true });
    expect(plan.agentHistory).toEqual([{ kind: 'codex', sessionId: codexId, command: 'codex', at: 200 }]);
  });

  it('keeps the last few agents only', () => {
    const history = Array.from({ length: AGENT_HISTORY_MAX }, (_, i) => ({ kind: 'opencode', sessionId: `s${i}`, command: 'opencode', at: i }));
    const plan = planSwitch(card({ agentHistory: history }), 'codex', UUID, line);
    expect(plan.agentHistory).toHaveLength(AGENT_HISTORY_MAX);
    expect(plan.agentHistory.at(-1)?.kind).toBe('claude');
  });

  it('never carries the old agent’s model, effort or permission mode', () => {
    const seen: Array<Record<string, unknown>> = [];
    planSwitch(card({ effortLevel: 'high' }), 'codex', UUID, (s, id) => { seen.push({ ...s }); return id; });
    for (const s of seen) {
      expect(s.model).toBeUndefined();
      expect(s.effortLevel).toBeUndefined();
      expect(s.permissionMode).toBeNull();
    }
  });
});

describe('prepareHandoff', () => {
  it('writes a private handoff under the data folder and names it in a one-line prompt', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aasc-switch-'));
    try {
      const plan = planSwitch(card(), 'codex', UUID, line);
      const { path, prompt } = prepareHandoff(card(), plan, dir, new Date(5_000));
      expect(path.startsWith(join(dir, 'handoffs'))).toBe(true);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      const text = readFileSync(path, 'utf8');
      expect(text).toContain('You are Codex, taking over this work from Claude Code');
      expect(text).toContain('1. Centre the bar');
      expect(text).toContain('Done: centred.');
      expect(prompt).toBe(`You're taking over this session from Claude Code. Read the handoff at ${path} first, then continue the work.`);
      expect(prompt).not.toContain('\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
