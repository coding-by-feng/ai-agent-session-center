// test/mcp/historyOpen.test.ts — is a conversation running in some process: its arguments, and Claude's own list of its
// running sessions (a plain `claude`, or one switched with /resume, has no id in its arguments).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { conversationRuns } from '../../server/mcp/historyOpen.js';

const ID = '01a22e0d-b68d-7f92-8779-89dc3935fb91';
let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aasc-live-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const live = (pid: number, text: string): void => writeFileSync(join(dir, `${pid}.json`), text);
const ps = (...lines: string[]) => lines.join('\n');

describe('conversationRuns', () => {
  it.each([
    ['a resume', ps('  10 /bin/zsh', `  11 /opt/homebrew/bin/claude --resume ${ID}`), true],
    ['codex', ps(`  11 codex --sandbox read-only resume ${ID}`), true],
    ['someone reading the file', ps(`  11 tail -f /x/${ID}.jsonl`), false],
    ['nothing', ps('  11 claude'), false],
  ])('%s in the process list', async (_n, out, want) => {
    expect(await conversationRuns(ID, out, dir)).toBe(want);
  });

  it('Claude’s own list names it, for a process that is alive', async () => {
    live(11, JSON.stringify({ pid: 11, sessionId: ID }));
    expect(await conversationRuns(ID, ps('  11 claude'), dir)).toBe(true);
    expect(await conversationRuns(ID, ps('  12 claude'), dir)).toBe(false);
  });

  it('a record of a live process that does not read: cannot tell', async () => {
    live(11, '{"pid":11,"sess');
    expect(await conversationRuns(ID, ps('  11 claude'), dir)).toBeNull();
    expect(await conversationRuns(ID, ps('  12 claude'), dir)).toBe(false);
  });

  it('no list at all is no more than the process list says; one that cannot be read cannot tell', async () => {
    expect(await conversationRuns(ID, ps('  11 claude'), join(dir, 'none'))).toBe(false);
    mkdirSync(join(dir, 'd'));
    writeFileSync(join(dir, 'file'), '');
    expect(await conversationRuns(ID, ps('  11 claude'), join(dir, 'file'))).toBeNull();
  });
});
