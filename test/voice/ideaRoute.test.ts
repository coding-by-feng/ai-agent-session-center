import { describe, it, expect } from 'vitest';
import { leadingRoute, replyRoute } from '../../server/voice/ideaRoute.js';

describe('replyRoute: the answer to "it is busy" (Dec 15 2026)', () => {
  it.each([
    ['queue it', { kind: 'queue' }], ['Later.', { kind: 'queue' }], ['park it please', { kind: 'queue' }], ['save that for later', { kind: 'queue' }],
    ['after', { kind: 'after' }], ['when it is done', { kind: 'after' }],
    ['interrupt it', { kind: 'interrupt' }], ['stop the turn', { kind: 'interrupt' }],
    ['New session.', { kind: 'new-session' }], ['start a new session for it', { kind: 'new-session' }], ['spin it off', { kind: 'new-session' }],
    ['send it to the website session', { kind: 'send-to', target: 'website' }], ['pass that to build fix', { kind: 'send-to', target: 'build fix' }],
    ['note it', { kind: 'note' }], ['make a note of that', { kind: 'note' }],
    ['add it to my agenda', { kind: 'agenda' }], ['on my agenda', { kind: 'agenda' }],
  ])('%s', (said, route) => {
    expect(replyRoute(said)).toEqual(route);
  });

  it.each(['what did you change', 'note it down that the build failed and tell me why it broke', 'tell build-fix to queue the deploy', ''])('not a route: %s', (said) => {
    expect(replyRoute(said)).toBeNull();
  });
});

describe('leadingRoute: a route said first, then a pause, then the idea', () => {
  it('reads the head and keeps the idea as said', () => {
    expect(leadingRoute('Queue, check the logs')).toEqual({ route: { kind: 'queue' }, text: 'check the logs' });
    expect(leadingRoute('New session. Try the Rust parser.')).toEqual({ route: { kind: 'new-session' }, text: 'Try the Rust parser.' });
    expect(leadingRoute('Send to website, update the footer')).toEqual({ route: { kind: 'send-to', target: 'website' }, text: 'update the footer' });
    expect(leadingRoute('Note: rename the flag')).toEqual({ route: { kind: 'note' }, text: 'rename the flag' });
    expect(leadingRoute('Agenda, book the dentist')).toEqual({ route: { kind: 'agenda' }, text: 'book the dentist' });
  });

  it('needs the pause and some idea after it', () => {
    expect(leadingRoute('note that the build failed')).toBeNull();
    expect(leadingRoute('queue,')).toBeNull();
    expect(leadingRoute('please queue, the logs')).toBeNull();
  });
});
