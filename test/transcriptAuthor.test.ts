// Who wrote each user line of a Claude transcript (Dec 2 2026), for CONVERSATION's USER filter.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readClaudeTranscript, transcriptLineEntries } from '../server/extractPreviousAnswer.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aasc-author-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const user = (text: string, over: object = {}) => ({ type: 'user', timestamp: '2026-12-01T20:00:00Z', message: { role: 'user', content: text }, ...over });
const queued = (over: object) => ({ type: 'attachment', timestamp: '2026-12-01T20:00:00Z', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, ...over } });
const read = (...lines: object[]) => {
  const file = join(dir, 's.jsonl');
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'));
  return readClaudeTranscript('s', dir, file).map((e) => (e.role === 'user' ? [e.text, e.by] : [e.role]));
};

describe('readClaudeTranscript: the author of a user line', () => {
  it('is what Claude recorded, and unknown when it recorded nothing', () => {
    expect(read(
      user('typed', { origin: { kind: 'human' }, promptSource: 'typed' }),
      user('skill body', { isMeta: true }),
      user('summary', { isCompactSummary: true }),
      user('peer', { origin: { kind: 'peer' } }),
      user('old'),
    )).toEqual([['typed', 'person'], ['skill body', 'harness'], ['summary', 'harness'], ['peer', 'harness'], ['old', undefined]]);
  });

  it('includes a prompt the person sent while Claude worked, with its images left out', () => {
    expect(read(
      queued({ prompt: 'mid-turn' }),
      queued({ prompt: [{ type: 'text', text: 'with image' }, { type: 'image', source: {} }] }),
    )).toEqual([['mid-turn', 'person'], ['with image', 'person']]);
  });

  it('leaves out what else Claude queues: notifications, other sessions, other attachments', () => {
    expect(read(
      queued({ prompt: 'n', commandMode: 'task-notification', origin: { kind: 'task-notification' } }),
      queued({ prompt: 'p', origin: { kind: 'peer' }, isMeta: true }),
      queued({ prompt: 'u', origin: undefined }),
      queued({ prompt: ' ' }),
      { type: 'attachment', attachment: { type: 'skill_listing', prompt: 'x', origin: { kind: 'human' } } },
    )).toEqual([]);
  });

  it('skips the copies Claude keeps of what it sent to the API', () => {
    expect(read(
      user('typed', { origin: { kind: 'human' } }),
      { type: 'api-request-blob', hash: 'h', message: { role: 'user', content: [{ type: 'text', text: 'typed' }] } },
      { type: 'api-request-blob', hash: 'i', message: { role: 'assistant', content: [{ type: 'text', text: 'a' }] } },
    )).toEqual([['typed', 'person']]);
  });

  it('marks nothing in a subagent\'s log, whose first prompt is never the person\'s', () => {
    expect(transcriptLineEntries(user('do it', { isMeta: true }), 1)).toEqual([{ role: 'user', text: 'do it', timestamp: 1 }]);
  });
});
