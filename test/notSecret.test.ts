// notSecret.test.ts — "Not a secret" answers for Save to cloud (Dec 18 2026): a false alarm can be passed
// line by line, an answer covers that exact line of that file only, only ids the server issued are kept,
// answers survive a restart (0600 file), and the route keeps its write gate.
import { describe, it, expect, afterEach, afterAll } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { redactText } from '../server/resourceMask.js';
import { assertNoSecret, SecretRefusalError, SECRET_LINES_MAX } from '../server/resourcePackages/secretHits.js';
import { approveNotSecret, configureNotSecret } from '../server/resourcePackages/notSecret.js';
import { createResourceRouter } from '../server/resourceRouter.js';

const KEY_LINE = 'api_key = "Zx9Qw2Lm4Np6Rt8Vb1Cd3Fg5Hj7Kl0MnPq"';
const TEXT = `# Notes\n\n${KEY_LINE}\nplain line\n`;
const dirs: string[] = [];
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'not-secret-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
afterEach(() => configureNotSecret(null));

function refusal(file: string, path: string, text: string): SecretRefusalError {
  try {
    assertNoSecret(file, path, text, redactText(text));
  } catch (e) {
    if (e instanceof SecretRefusalError) return e;
    throw e;
  }
  throw new Error('expected a refusal');
}

describe('assertNoSecret + not-secret answers', () => {
  it('the fixture really is flagged (the check runs)', () => {
    expect(redactText(TEXT)).not.toBe(TEXT);
  });

  it('passes clean text and refuses a flagged line, naming it with an id but not its value', () => {
    expect(() => assertNoSecret('a.md', '/x/a.md', 'hello\n', redactText('hello\n'))).not.toThrow();
    const e = refusal('SKILL.md', '/x/SKILL.md', TEXT);
    expect(e.message).toMatch(/^Possible secret detected/);
    expect(e.secretLines).toHaveLength(1);
    expect(e.secretLines[0]).toMatchObject({ file: 'SKILL.md', line: 3 });
    expect(e.secretLines[0].id).toMatch(/^[a-f0-9]{32}$/);
    expect(JSON.stringify(e.secretLines)).not.toContain('Zx9Qw2Lm4Np6Rt8Vb1Cd3Fg5Hj7Kl0MnPq');
  });

  it('an answered line passes; a changed line or the same line in another file is flagged again', () => {
    const e = refusal('SKILL.md', '/x/SKILL.md', TEXT);
    expect(approveNotSecret(e.secretLines.map((l) => l.id))).toEqual({ ok: true });
    expect(() => assertNoSecret('SKILL.md', '/x/SKILL.md', TEXT, redactText(TEXT))).not.toThrow();
    const changed = TEXT.replace('Zx9Qw', 'Yx9Qw');
    expect(refusal('SKILL.md', '/x/SKILL.md', changed).secretLines).toHaveLength(1);
    expect(refusal('SKILL.md', '/y/SKILL.md', TEXT).secretLines).toHaveLength(1);
  });

  it('keeps nothing for an id no refusal showed', () => {
    expect(approveNotSecret(['0'.repeat(32)])).toEqual({ ok: false, unknown: ['0'.repeat(32)] });
  });

  it('offers no answers past SECRET_LINES_MAX flagged lines', () => {
    const many = Array.from({ length: SECRET_LINES_MAX + 1 }, (_, i) => KEY_LINE.replace('Zx9', `Z${i}x`)).join('\n');
    const e = refusal('big.md', '/x/big.md', many);
    expect(e.secretLines).toEqual([]);
  });

  it('answers survive a restart in a 0600 file, and the file never holds the line', () => {
    const file = join(scratch(), 'cloud', 'not-secret.json');
    configureNotSecret(file);
    const e = refusal('SKILL.md', '/x/SKILL.md', TEXT);
    approveNotSecret(e.secretLines.map((l) => l.id));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).not.toContain('Zx9Qw');
    configureNotSecret(file);
    expect(() => assertNoSecret('SKILL.md', '/x/SKILL.md', TEXT, redactText(TEXT))).not.toThrow();
  });
});

describe('POST /api/resources/cloud/not-secret', () => {
  const servers: Server[] = [];
  afterAll(() => {
    for (const s of servers) s.close();
  });
  async function listen(): Promise<string> {
    const app = express();
    app.use('/api/resources', createResourceRouter({ sessionProjectPaths: () => [], env: {}, home: scratch(), isLocalRequest: () => true }));
    const server = createServer(app);
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    return addr && typeof addr === 'object' ? `http://127.0.0.1:${addr.port}/api/resources/cloud/not-secret` : '';
  }
  const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('keeps answers for ids a refusal showed, and refuses unknown ids, bad bodies, other sites and non-JSON', async () => {
    const url = await listen();
    const e = refusal('SKILL.md', '/x/SKILL.md', TEXT);
    const ok = await post(url, { ids: e.secretLines.map((l) => l.id) });
    expect(ok.status).toBe(200);
    expect(() => assertNoSecret('SKILL.md', '/x/SKILL.md', TEXT, redactText(TEXT))).not.toThrow();
    expect((await post(url, { ids: ['a'.repeat(32)] })).status).toBe(409);
    expect((await post(url, { ids: ['not-hex'] })).status).toBe(400);
    expect((await post(url, { ids: [] })).status).toBe(400);
    expect((await post(url, { ids: e.secretLines.map((l) => l.id) }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    const form = await fetch(url, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'ids=x' });
    expect(form.status).toBe(415);
  });
});
