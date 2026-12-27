import { describe, it, expect, vi } from 'vitest';
import { ideaTitle, matchSessions, runIdea, type IdeaActionDeps, type IdeaSession } from '../../server/voice/ideaActions.js';

const s = (id: string, over: Partial<IdeaSession> = {}): IdeaSession => ({
  sessionId: id, terminalId: `term-${id}`, title: id, status: 'waiting', projectPath: '/home/me/app', cli: 'claude', roomId: null, ...over,
});

function deps(over: Partial<IdeaActionDeps> = {}, sessions: IdeaSession[] = []): IdeaActionDeps {
  return {
    visibleSessions: () => sessions,
    queue: vi.fn(async () => true),
    note: vi.fn(async () => true),
    agenda: vi.fn(async () => true),
    type: vi.fn(async () => true),
    open: vi.fn(async () => 'term-new'),
    file: vi.fn(async () => 'filed' as const),
    whenStarted: vi.fn(),
    roomLabel: (id) => (id === 'r1a' ? 'Backend / API' : null),
    ...over,
  };
}

const FROM = s('build-fix', { roomId: 'r1a' });

describe('runIdea (Dec 15 2026)', () => {
  it('queues, notes and adds to the agenda, and says so', async () => {
    const d = deps();
    expect(await runIdea({ kind: 'queue' }, 'add dark mode', FROM, true, d)).toMatch(/^Queued for build-fix, paused/);
    expect(d.queue).toHaveBeenCalledWith('build-fix', 'add dark mode');
    expect(await runIdea({ kind: 'note' }, 'rename the flag', FROM, true, d)).toBe('Noted on build-fix.');
    expect(await runIdea({ kind: 'agenda' }, 'book the dentist', FROM, true, d)).toBe('Added to your agenda.');
    expect(d.agenda).toHaveBeenCalledWith('book the dentist', null);
  });

  it('a new session opens beside the called one, filed into its room, and gets the idea once it is up', async () => {
    const d = deps();
    expect(await runIdea({ kind: 'new-session' }, 'add dark mode to settings', FROM, false, d)).toBe('Started a new session in Backend / API. It gets the idea once it is up.');
    expect(d.open).toHaveBeenCalledWith(FROM, 'add dark mode to settings', false);
    expect(d.file).toHaveBeenCalledWith('term-new', 'r1a');
    expect(d.whenStarted).toHaveBeenCalledWith('term-new', 'add dark mode to settings');
    const later = deps({ file: vi.fn(async () => 'later' as const) });
    expect(await runIdea({ kind: 'new-session' }, 'x', FROM, true, later)).toMatch(/once AASC's window is open/);
    const refused = deps({ open: vi.fn(async () => null) });
    expect(await runIdea({ kind: 'new-session' }, 'x', FROM, true, refused)).toMatch(/did not start/);
    expect(refused.whenStarted).not.toHaveBeenCalled();
  });

  it('sends to an idle session, queues for a busy one, and asks when the name fits several', async () => {
    const website = s('website'), busy = s('api-server', { status: 'working' });
    const d = deps({}, [FROM, website, busy, s('website-blog'), s('website-certs')]);
    expect(await runIdea({ kind: 'send-to', target: 'website' }, 'update the footer', FROM, true, d)).toBe('Sent to website.');
    expect(d.type).toHaveBeenCalledWith(website, 'update the footer');
    expect(await runIdea({ kind: 'send-to', target: 'api' }, 'x', FROM, true, d)).toBe('api-server is busy, so I queued it there, paused.');
    expect(await runIdea({ kind: 'send-to', target: 'web' }, 'x', FROM, true, d)).toMatch(/^Which one: website, website-blog or website-certs\? Nothing was sent/);
    expect(await runIdea({ kind: 'send-to', target: 'billing' }, 'x', FROM, true, d)).toMatch(/can't find/);
  });

  it('reaches only the sessions the caller may see', async () => {
    const d = deps({ visibleSessions: (isLocal) => (isLocal ? [s('secret')] : []) });
    expect(await runIdea({ kind: 'send-to', target: 'secret' }, 'x', FROM, false, d)).toMatch(/can't find/);
  });

  it('says a failure instead of throwing', async () => {
    const d = deps({ queue: vi.fn(async () => { throw new Error('down'); }) });
    expect(await runIdea({ kind: 'queue' }, 'x', FROM, true, d)).toMatch(/went wrong/);
  });

  it('tells the call when an idea went nowhere, so it keeps the words (Dec 27 2026)', async () => {
    const notTaken = vi.fn();
    await runIdea({ kind: 'queue' }, 'x', FROM, true, deps({ notTaken }));
    expect(notTaken).not.toHaveBeenCalled();
    await runIdea({ kind: 'queue' }, 'x', FROM, true, deps({ notTaken, queue: vi.fn(async () => false) }));
    await runIdea({ kind: 'send-to', target: 'billing' }, 'x', FROM, true, deps({ notTaken }));
    expect(notTaken).toHaveBeenCalledTimes(2);
  });

  it('titles and matching', () => {
    expect(ideaTitle('a '.repeat(50))).toMatch(/…$/);
    expect(matchSessions([s('Website'), s('website-blog')], 'website').map((x) => x.sessionId)).toEqual(['Website']);
  });
});
