import { describe, it, expect } from 'vitest';
import { CATCH_UP_MAX, PAUSED_NOTES_KEPT, catchUpNote, createTurnGate, holdWhilePaused, QUIET_MS, type TurnUpdate } from '../../server/voice/turnGate.js';

describe('createTurnGate (Nov 22 2026: no spoken update over the person)', () => {
  it('sends at once when nobody has spoken', () => {
    const gate = createTurnGate();
    expect(gate.push({ kind: 'status', finished: ['Image Blaster'], needsUser: [] }, 1_000)).toEqual([
      { delegationId: null, content: 'AASC update: "Image Blaster" has finished.' },
    ]);
    expect(gate.pending()).toBe(0);
  });

  it('holds an update while the person is talking, and through a short hesitation', () => {
    const gate = createTurnGate();
    gate.heard(1_000);
    expect(gate.push({ kind: 'status', finished: ['Image Blaster'], needsUser: [] }, 1_200)).toEqual([]);
    expect(gate.pending()).toBe(1);
    // A one-second pause, then more words: still the same turn.
    expect(gate.due(2_000)).toEqual([]);
    gate.heard(2_100);
    expect(gate.due(2_100 + QUIET_MS - 1)).toEqual([]);
    expect(gate.nextCheckAt()).toBe(2_100 + QUIET_MS);
    expect(gate.due(2_100 + QUIET_MS)).toEqual([{ delegationId: null, content: 'AASC update: "Image Blaster" has finished.' }]);
    expect(gate.pending()).toBe(0);
    expect(gate.nextCheckAt()).toBeNull();
  });

  it('never drops a held update, however long the person talks', () => {
    const gate = createTurnGate();
    gate.heard(0);
    gate.push({ kind: 'status', finished: ['A'], needsUser: [] }, 100);
    for (let t = 1_000; t <= 120_000; t += 1_000) {
      gate.heard(t);
      expect(gate.due(t)).toEqual([]);
    }
    expect(gate.due(120_000 + QUIET_MS)).toHaveLength(1);
  });

  it('gives held answers first, in order, each for its own delegation, then one merged status line', () => {
    const gate = createTurnGate();
    gate.heard(0);
    gate.push({ kind: 'status', finished: ['A'], needsUser: [] }, 10);
    gate.push({ kind: 'answer', delegationId: 'd1', content: 'First answer.' }, 20);
    gate.push({ kind: 'status', finished: [], needsUser: ['B'] }, 30);
    gate.push({ kind: 'answer', delegationId: 'd2', content: 'Second answer.' }, 40);
    gate.push({ kind: 'status', finished: ['B', 'C'], needsUser: [] }, 50);
    expect(gate.due(QUIET_MS)).toEqual([
      { delegationId: 'd1', content: 'First answer.' },
      { delegationId: 'd2', content: 'Second answer.' },
      // B's newest state wins (it finished after needing the person); each title once.
      { delegationId: null, content: 'AASC update: "A", "B", "C" have finished.' },
    ]);
  });

  it('says held notes after the status line, in order (a finished session’s result follows its "finished")', () => {
    const gate = createTurnGate();
    gate.heard(0);
    gate.push({ kind: 'note', content: 'It fixed the redirect.' }, 10);
    gate.push({ kind: 'status', finished: ['A'], needsUser: [] }, 20);
    gate.push({ kind: 'note', content: 'Your central now runs on low effort.' }, 30);
    expect(gate.due(QUIET_MS)).toEqual([
      { delegationId: null, content: 'AASC update: "A" has finished.' },
      { delegationId: null, content: 'It fixed the redirect.' },
      { delegationId: null, content: 'Your central now runs on low effort.' },
    ]);
  });

  it('says both kinds in one line', () => {
    const gate = createTurnGate();
    gate.heard(0);
    gate.push({ kind: 'status', finished: ['A'], needsUser: ['B', 'C'] }, 10);
    expect(gate.due(QUIET_MS)[0].content).toBe('AASC update: "A" has finished. "B", "C" need the user\'s answer.');
  });

  it('forgets nothing it has not said, and clear() drops what is held (the call ended)', () => {
    const gate = createTurnGate();
    gate.heard(0);
    gate.push({ kind: 'answer', delegationId: 'd1', content: 'x' }, 1);
    gate.clear();
    expect(gate.pending()).toBe(0);
    expect(gate.due(QUIET_MS)).toEqual([]);
  });
});

describe('pause and alert levels (Dec 24 2026)', () => {
  it('take() hands over what is held and forgets it', () => {
    const gate = createTurnGate();
    gate.heard(0);
    gate.push({ kind: 'note', content: 'Model set.' }, 10);
    expect(gate.take()).toEqual([{ kind: 'note', content: 'Model set.' }]);
    expect(gate.pending()).toBe(0);
    expect(gate.due(100_000)).toEqual([]);
  });

  it('says an urgent status first, ahead of held answers, still after the person stops', () => {
    const gate = createTurnGate();
    gate.heard(0);
    gate.push({ kind: 'answer', delegationId: 'd1', content: 'Two sessions.' }, 10);
    gate.push({ kind: 'status', finished: ['docs'], needsUser: [] }, 20);
    gate.push({ kind: 'status', finished: [], needsUser: ['deploy'], urgent: true }, 30);
    expect(gate.due(40)).toEqual([]);
    expect(gate.due(QUIET_MS)).toEqual([
      { delegationId: null, content: 'AASC update: "deploy" needs the user\'s answer.' },
      { delegationId: 'd1', content: 'Two sessions.' },
      { delegationId: null, content: 'AASC update: "docs" has finished.' },
    ]);
  });
});

describe('catchUpNote', () => {
  it('is one line of only the held updates, urgent first', () => {
    expect(catchUpNote([
      { kind: 'status', finished: ['build-fix'], needsUser: [] },
      { kind: 'note', content: 'Model set to Opus.' },
      { kind: 'status', finished: [], needsUser: ['api-tests'], urgent: true },
      { kind: 'answer', delegationId: 'd9', content: 'The tests pass.' },
    ])).toBe('While paused: "api-tests" needs the user\'s answer. The tests pass. "build-fix" has finished. Model set to Opus.');
  });

  it('is empty when nothing was held', () => {
    expect(catchUpNote([])).toBe('');
    expect(catchUpNote([{ kind: 'status', finished: [], needsUser: [] }])).toBe('');
  });

  it('keeps a long catch-up to one spoken turn', () => {
    const long = Array.from({ length: 40 }, (_, i) => ({ kind: 'note' as const, content: `Note number ${i} with some words in it.` }));
    expect(catchUpNote(long).length).toBeLessThanOrEqual(CATCH_UP_MAX);
  });
});

describe('holdWhilePaused (Dec 24 2026: any number of paused calls, each paused for hours)', () => {
  it('keeps what a paused call holds bounded however much happens, and the catch-up the same as unmerged', () => {
    let held: TurnUpdate[] = [];
    const all: TurnUpdate[] = [];
    for (let i = 0; i < 2_000; i += 1) {
      const t = `s${i % 7}`;
      const u: TurnUpdate = i % 3 === 0 ? { kind: 'status', finished: [], needsUser: [t], urgent: true }
        : i % 3 === 1 ? { kind: 'status', finished: [t], needsUser: [] }
        : { kind: 'note', content: `note ${i}` };
      held = holdWhilePaused(held, u);
      all.push(u);
    }
    expect(held.length).toBeLessThanOrEqual(2 + PAUSED_NOTES_KEPT);
    const statuses = (h: TurnUpdate[]) => h.filter((u) => u.kind === 'status');
    expect(catchUpNote(statuses(held))).toBe(catchUpNote(statuses(all)));
    expect(held.filter((u) => u.kind === 'note').map((u) => (u as { content: string }).content))
      .toEqual(all.filter((u) => u.kind === 'note').slice(-PAUSED_NOTES_KEPT).map((u) => (u as { content: string }).content));
  });

  it('keeps the newest state per session, in the order the sessions last changed', () => {
    let held: TurnUpdate[] = [];
    held = holdWhilePaused(held, { kind: 'status', finished: ['a'], needsUser: [] });
    held = holdWhilePaused(held, { kind: 'status', finished: [], needsUser: ['b'] });
    held = holdWhilePaused(held, { kind: 'status', finished: ['c'], needsUser: ['a'] });
    expect(catchUpNote(held)).toBe('While paused: "c" has finished. "b", "a" need the user\'s answer.');
  });
});
