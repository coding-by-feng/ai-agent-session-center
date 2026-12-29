import { describe, expect, it } from 'vitest';
import type { Session } from '@/types';
import { parentSessionId } from './links';

const session = (sessionId: string, extra: Partial<Session> = {}) => ({ sessionId, status: 'working', ...extra }) as Session;
const all = (...list: Session[]) => new Map(list.map((s) => [s.sessionId, s]));

describe('parentSessionId', () => {
  const lead = session('a', { teamId: 'team-a', teamRole: 'leader' });
  const helper = session('b', { teamId: 'team-a', teamRole: 'member' });
  it('joins a helper to the session that started it', () => {
    expect(parentSessionId(helper, all(lead, helper))).toBe('a');
    expect(parentSessionId(lead, all(lead, helper))).toBeNull();
  });
  it('draws nothing once either has ended or the parent is unknown', () => {
    expect(parentSessionId(helper, all(helper))).toBeNull();
    expect(parentSessionId(helper, all({ ...lead, status: 'ended' }, helper))).toBeNull();
    expect(parentSessionId({ ...helper, status: 'ended' }, all(lead, helper))).toBeNull();
  });
});
