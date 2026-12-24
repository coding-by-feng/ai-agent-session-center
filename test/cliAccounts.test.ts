// test/cliAccounts.test.ts — who the CLIs are signed in as, and which open sessions belong to someone else.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeAccount, codexEmail, createOwnerReader, sessionsOfOtherAccounts } from '../server/cliAccounts.js';
import type { Session } from '../src/types/session.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'accounts-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const file = (name: string, body: unknown): string => {
  const path = join(dir, name);
  writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body));
  return path;
};
const owner = (id: string): string => JSON.stringify({ type: 'session-owner', accountUuid: id, organizationUuid: 'o', sessionId: 's' });

describe('the accounts', () => {
  it('reads Claude’s', async () => {
    expect(await claudeAccount(file('c.json', { oauthAccount: { accountUuid: 'a1', emailAddress: 'sam@example.com' } }))).toEqual({ id: 'a1', email: 'sam@example.com' });
    expect(await claudeAccount(file('none.json', { numStartups: 1 }))).toBeNull();
    expect(await claudeAccount(join(dir, 'missing.json'))).toBeNull();
  });

  it('reads Codex’s address and nothing else from its token', async () => {
    const token = (claims: unknown) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
    expect(await codexEmail(file('a.json', { tokens: { id_token: token({ email: 'sam@example.com', sub: 'x' }) } }))).toBe('sam@example.com');
    expect(await codexEmail(file('b.json', { tokens: { id_token: 'garbage' } }))).toBeNull();
    expect(await codexEmail(file('k.json', { OPENAI_API_KEY: 'x' }))).toBeNull();
  });
});

describe('a transcript’s owner', () => {
  it('is the last one written, however much came before', async () => {
    const read = createOwnerReader();
    const path = file('t.jsonl', [owner('old'), 'x'.repeat(400_000), owner('new'), JSON.stringify({ type: 'user', text: owner('quoted') }), ''].join('\n'));
    expect(await read(path)).toBe('new');
    writeFileSync(path, [owner('old'), owner('newer'), ''].join('\n'));
    expect(await read(path)).toBe('newer');
  });

  it('is unknown without the line, or the file', async () => {
    const read = createOwnerReader();
    expect(await read(file('u.jsonl', '{"type":"user"}\n'))).toBeNull();
    expect(await read(join(dir, 'gone.jsonl'))).toBeNull();
  });
});

describe('sessionsOfOtherAccounts', () => {
  const s = (sessionId: string, over: Partial<Session> = {}) => ({ sessionId, status: 'waiting', terminalId: `t-${sessionId}`, transcriptPath: sessionId, ...over }) as Session;
  const owners = vi.fn(async (path: string) => ({ mine: 'a1', unknown: null } as Record<string, string | null>)[path] ?? (path === 'unknown' ? null : 'a2'));

  it('lists only open Claude sessions whose owner is known and different', async () => {
    const list = [s('mine'), s('theirs'), s('unknown'), s('ended', { status: 'ended' }), s('codex', { cliSource: 'codex' }), s('no-terminal', { terminalId: null }), s('no-file', { transcriptPath: undefined })];
    expect(await sessionsOfOtherAccounts(list, { id: 'a1', email: null }, owners)).toEqual(['theirs']);
  });

  it('lists none when Claude’s own account is unknown', async () => {
    expect(await sessionsOfOtherAccounts([s('theirs')], null, owners)).toEqual([]);
  });
});
