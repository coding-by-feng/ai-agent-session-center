import { describe, it, expect } from 'vitest';
import { aascQuestion, leadingRoute, replyRoute, sessionAnswer, trailingReply } from '../../server/voice/ideaRoute.js';

describe('replyRoute: the answer to "it is busy" (Dec 15 2026)', () => {
  it.each([
    ['queue it', { kind: 'queue' }], ['Later.', { kind: 'queue' }], ['park it please', { kind: 'queue' }], ['save that for later', { kind: 'queue' }],
    ['after', { kind: 'send' }], ['when it is done', { kind: 'send' }],
    ['interrupt it', { kind: 'interrupt' }], ['stop the turn', { kind: 'interrupt' }],
    ['New session.', { kind: 'new-session' }], ['start a new session for it', { kind: 'new-session' }], ['spin it off', { kind: 'new-session' }],
    ['send it to the website session', { kind: 'send-to', target: 'website' }], ['pass that to build fix', { kind: 'send-to', target: 'build fix' }],
    ['Queue it. Queue it.Queue it.', { kind: 'queue' }], ['queue it queue it', { kind: 'queue' }], ['Wait, queue it, okay?', { kind: 'queue' }],
    ['send it to this session', { kind: 'send' }], ['Send it to the current feature that we are calling in.', { kind: 'send' }], ['send it here', { kind: 'send' }],
    ['send it to this week reel', { kind: 'send-to', target: 'this week reel' }], ['Send it to, send it to, okay?', { kind: 'which' }],
    ['Yeah, just queue it.', { kind: 'queue' }], ['Okay, please queue it.', { kind: 'queue' }], ['Add it to the queue', { kind: 'queue' }], ['Put it in the queue.', { kind: 'queue' }],
    ['Queue. Queue it.', { kind: 'queue' }], ['Later. Queue it.', { kind: 'queue' }], ['No, cancel that.', { kind: 'cancel' }], ['Queue it. No, cancel that.', { kind: 'cancel' }],
    ['send it to the website one, not this session', { kind: 'send-to', target: 'website' }], ["don't send it", { kind: 'cancel' }],
    ['Cancel that.', { kind: 'cancel' }], ['never mind', { kind: 'cancel' }],
    ['Queue it paste queue it paste', { kind: 'queue' }], ['queue it paste', { kind: 'queue' }], ['queue them all', { kind: 'queue' }], ['Put them in the queue panel', { kind: 'queue' }],
    ['send it now', { kind: 'send' }], ['send them all', { kind: 'send' }], ['send now', { kind: 'send' }], ['send it button send it', { kind: 'send' }], ['cancel them all', { kind: 'cancel' }],
    ['note it', { kind: 'note' }], ['make a note of that', { kind: 'note' }],
    ['add it to my agenda', { kind: 'agenda' }], ['on my agenda', { kind: 'agenda' }],
  ])('%s', (said, route) => {
    expect(replyRoute(said)).toEqual(route);
  });

  it.each(['Wait, wait.', 'Not that colour. Queue it.', "don't queue it", 'queue it tomorrow', 'send it by email', 'Paste the log and queue it somewhere safe', 'what did you change', 'note it down that the build failed and tell me why it broke', 'tell build-fix to queue the deploy', ''])('not a route: %s', (said) => {
    expect(replyRoute(said)).toBeNull();
  });
});

describe('an answer around other words (Dec 27 2026)', () => {
  it('ends a longer request only with an answer that is one beyond doubt', () => {
    expect(trailingReply('Fix the footer. Queue it.')).toEqual({ before: 'Fix the footer.', reply: { kind: 'queue' } });
    expect(trailingReply('Fix the footer. Queue it. Queue it.Queue it.')).toEqual({ before: 'Fix the footer.', reply: { kind: 'queue' } });
    for (const said of ["Write the email to the client. Don't send it.", 'Find the flaky test. Forget it.', 'Format the report. Send it to the website.', 'Call me back. Later.', 'Back up the database. Keep it for later.', 'When a job arrives, validate it. Put it in the queue.', 'Press the button twice. Wait.', 'Run the server. Then stop it.', 'Fix the footer.', 'Queue it']) expect(trailingReply(said)).toBeNull();
  });

  it('reads which session was meant', () => {
    expect(sessionAnswer('This one.')).toEqual({ here: true });
    expect(sessionAnswer('The current feature that we are calling in.')).toEqual({ here: true });
    expect(sessionAnswer('No, not this one, the website session')).toEqual({ name: 'website' });
    expect(sessionAnswer('Also make this button blue, and the footer red')).toBeNull();
  });
});

describe('aascQuestion: about the call and the queue, never for the session (Jan 2 2027)', () => {
  it.each([
    ['Have you queued it?', 'queued'], ['Did you queue them?', 'queued'], ['Is it queued yet?', 'queued'], ['Did you send it?', 'sent'],
    ['Where is the queue?', 'where'], ['Where is the conversation queue here? Is any visualization?', 'where'],
    ["What's waiting?", 'waiting'], ['What is in the queue?', 'waiting'],
  ])('%s', (said, kind) => { expect(aascQuestion(said)).toBe(kind); });

  it.each(['Where is the queue implemented?', 'Did you send the email?', 'Where is the queue? Fix the footer.', 'Did you send it? Can you run the tests?', 'Have you fixed it?', 'queue it', ''])('not one: %s', (said) => {
    expect(aascQuestion(said)).toBeNull();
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
