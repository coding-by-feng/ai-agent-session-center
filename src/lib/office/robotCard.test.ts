import { describe, expect, it } from 'vitest';
import type { Room, Session } from '@/types';
import { runsOnLine, waitingForLine } from './robotCard';

const session = (o: Partial<Session>): Session => ({ sessionId: 's1', status: 'working', ...o }) as Session;
const rooms = [{ id: 'r1', name: 'Storefront', sessionIds: ['s1'] }] as unknown as Room[];

describe('runsOnLine', () => {
  it('names the agent, the model with its effort, and the room', () => {
    expect(runsOnLine(session({ model: 'claude-opus-5-5', effortLevel: 'high' }), rooms)).toBe('Claude Code · Opus 5.5 high · Storefront');
  });
  it('leaves out a room the session is not in', () => {
    expect(runsOnLine(session({ model: 'claude-opus-5-5' }), [])).toBe('Claude Code · Opus 5.5');
  });
});

describe('waitingForLine', () => {
  it('shows the tool and its command while it waits for a permission', () => {
    expect(waitingForLine(session({ status: 'approval', pendingTool: 'Bash', pendingToolDetail: 'npm test' }))).toBe('Bash: npm test');
  });
  it('shows the question while it waits for an answer', () => {
    expect(waitingForLine(session({ status: 'input', waitingDetail: 'Which database?' }))).toBe('Which database?');
  });
  it('says nothing for a session that does not need you, even with an old request left on it', () => {
    expect(waitingForLine(session({ status: 'working', pendingTool: 'Bash', pendingToolDetail: 'npm test', waitingDetail: 'old' }))).toBe('');
  });
});
