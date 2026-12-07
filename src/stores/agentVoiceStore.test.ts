// agentVoiceStore.test.ts — which terminals have Codex `/voice` on (Dec 3 2026). Stores set directly: no terminal.
import { describe, it, expect, beforeEach } from 'vitest';
import { codexVoiceSessionTitle, endedVoiceTerminals, useAgentVoiceStore } from './agentVoiceStore';
import { useSessionStore } from './sessionStore';
import type { Session } from '@/types';

const session = (id: string, terminalId: string, status = 'waiting', title = id) =>
  ({ sessionId: id, title, terminalId, status, projectName: 'p', cliSource: 'codex', startedAt: 0, lastActivityAt: 0, events: [], promptHistory: [], toolLog: [], responseLog: [] }) as unknown as Session;
const map = (...s: Session[]) => new Map(s.map((x) => [x.sessionId, x]));

beforeEach(() => {
  useAgentVoiceStore.setState({ codexOn: {} });
  useSessionStore.setState({ sessions: new Map() });
});

describe('agentVoiceStore', () => {
  it('turns a terminal on and off without touching the others', () => {
    const { setCodexOn } = useAgentVoiceStore.getState();
    setCodexOn('t1', true);
    setCodexOn('t2', true);
    setCodexOn('t1', false);
    expect(useAgentVoiceStore.getState().codexOn).toEqual({ t2: true });
  });

  it('names the session whose Codex voice is on, and nothing when none is', () => {
    const sessions = map(session('a', 't1', 'waiting', 'Textpier'), session('b', 't2'));
    expect(codexVoiceSessionTitle({}, sessions)).toBeNull();
    expect(codexVoiceSessionTitle({ t1: true }, sessions)).toBe('Textpier');
    expect(codexVoiceSessionTitle({ t9: true }, sessions)).toBe('a Codex session');
  });

  it('forgets a terminal once its session ended, but not when the session is only missing or was taken over', () => {
    expect(endedVoiceTerminals({ t1: true }, map(session('a', 't1', 'ended')))).toEqual(['t1']);
    expect(endedVoiceTerminals({ t1: true }, new Map())).toEqual([]);
    expect(endedVoiceTerminals({ t1: true }, map(session('a', 't1', 'ended'), session('b', 't1')))).toEqual([]);
    useAgentVoiceStore.getState().setCodexOn('t1', true);
    useSessionStore.setState({ sessions: map(session('a', 't1', 'ended')) });
    expect(useAgentVoiceStore.getState().codexOn).toEqual({});
  });
});
