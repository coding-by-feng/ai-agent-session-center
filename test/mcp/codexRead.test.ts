// test/mcp/codexRead.test.ts — reading a Codex config, a conversation's latest turn and session_get's report: a fake
// app-server and files of this test's own. No Codex runs and the real ~/.codex is never read.
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCodexConfig } from '../../server/mcp/codexConfigRead.js';
import { codexAllowRules } from '../../server/mcp/codexMode.js';
import { codexReportOf } from '../../server/mcp/codexReport.js';
import { codexCwdOf, codexTurnOf } from '../../server/mcp/codexTurn.js';
import { makeSession } from './toolHarness.js';

vi.mock('../../server/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false } }));

type Msg = { id?: number; method?: string; params?: { cwd?: string; includeLayers?: boolean } };
function server(answer: (m: Msg, say: (v: unknown) => void, child: EventEmitter) => void) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  child.stdin.on('data', (d: Buffer) => {
    for (const line of String(d).split('\n').filter(Boolean)) answer(JSON.parse(line) as Msg, (v) => child.stdout.write(`${JSON.stringify(v)}\n`), child);
  });
  return { child, start: () => child as unknown as ChildProcessWithoutNullStreams };
}
const good = { config: { approval_policy: 'never', sandbox_mode: 'danger-full-access' }, layers: [] };

describe('readCodexConfig', () => {
  it('asks for the folder with its layers, past a shell banner, and ends the process', async () => {
    const seen: Msg[] = [];
    const s = server((m, say, c) => {
      seen.push(m);
      if (m.id === 1) { (c as unknown as { stdout: PassThrough }).stdout.write('Welcome!\n'); say({ id: 1, result: {} }); }
      if (m.id === 2) say({ id: 2, result: good });
    });
    expect(await readCodexConfig('/a/app', s.start)).toMatchObject({ approval: 'never', sandbox: 'danger-full-access' });
    expect(seen.find((m) => m.id === 2)).toMatchObject({ method: 'config/read', params: { cwd: '/a/app', includeLayers: true } });
    expect(s.child.kill).toHaveBeenCalled();
  });
  it('asks once, however often the handshake is answered', async () => {
    let asked = 0;
    const s = server((m, say) => {
      if (m.id === 2) asked += 1;
      if (asked < 50) say(m.id === 2 ? { id: 2, result: good } : { id: 1, result: {} });
    });
    expect(await readCodexConfig('/a/app', s.start)).not.toBeNull();
    expect(asked).toBe(1);
  });
  it('is null on an error, an early end, a failed start, a timeout and an answer it cannot read', async () => {
    const answer = (result: unknown) => server((m, say) => say(m.id === 2 ? { id: 2, result } : { id: 1, result: {} }));
    expect(await readCodexConfig('/a', server((m, say) => say(m.id === 2 ? { id: 2, error: { message: 'bad' } } : { id: 1, result: {} })).start)).toBeNull();
    expect(await readCodexConfig('/a', server((_m, _s, c) => c.emit('exit', 1)).start)).toBeNull();
    expect(await readCodexConfig('/a', server((_m, _s, c) => c.emit('error', new Error('x'))).start)).toBeNull();
    expect(await readCodexConfig('/a', () => { throw new Error('x'); })).toBeNull();
    expect(await readCodexConfig('/a', server(() => undefined).start, 10)).toBeNull();
    expect(await readCodexConfig('/a', answer({ config: { default_permissions: ':x' }, layers: [] }).start)).toBeNull();
  });
});

const ID = '01a22e0d-b68d-7f92-8779-89dc3935fb91';
let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'aasc-codex-read-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
const rollout = (lines: unknown[]) => {
  const dir = join(root, 'sessions/2026/12/01');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `rollout-2026-12-01T09-03-00-${ID}.jsonl`), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
};
const turn = (approval: string, type: string) => ({ type: 'turn_context', payload: { approval_policy: approval, sandbox_policy: { type } } });

describe('codexTurnOf', () => {
  it('is the last turn’s, however far back, and not a mention of one', async () => {
    rollout([turn('never', 'danger-full-access'), turn('on-request', 'read-only'), { type: 'other', payload: { text: '"turn_context" ' + 'x'.repeat(600_000) } }]);
    expect(await codexTurnOf(ID, root)).toMatchObject({ approval: 'on-request', sandbox: 'read-only' });
  });
  it('is null with no file, no turn, or a last turn it cannot read (never an older one)', async () => {
    expect(await codexTurnOf(ID, root)).toBeNull();
    rollout([{ type: 'session_meta' }]);
    expect(await codexTurnOf(ID, root)).toBeNull();
    rollout([turn('never', 'danger-full-access'), '{"type":"turn_context","payload":{"approval']);
    expect(await codexTurnOf(ID, root)).toBeNull();
    rollout([turn('never', 'read-only'), turn('untrusted', 'read-only')]);
    expect(await codexTurnOf(ID, root)).toBeNull();
  });
});

describe('a project’s own files', () => {
  it.each([['rules/x.rules'], ['hooks.json']])('%s makes it run its own code', async (file) => {
    const dot = join(root, '.codex');
    mkdirSync(join(dot, 'rules'), { recursive: true });
    const layer = { name: { type: 'project', dotCodexFolder: dot }, config: {} };
    const read = () => readCodexConfig('/a', server((m, say) => say(m.id === 2 ? { id: 2, result: { config: {}, layers: [layer] } } : { id: 1, result: {} })).start);
    expect((await read())?.projectCode).toBe(false);
    writeFileSync(join(dot, file), 'x');
    expect((await read())?.projectCode).toBe(true);
  });
});

it('codexCwdOf is the last turn’s folder', async () => {
  expect(await codexCwdOf(ID, root)).toBeNull();
  rollout([{ type: 'turn_context', payload: { cwd: '/old' } }, { type: 'turn_context', payload: { cwd: '/new' } }]);
  expect(await codexCwdOf(ID, root)).toBe('/new');
});

describe('codexAllowRules and codexReportOf', () => {
  const deps = { codexConfig: async () => ({ sandbox: 'danger-full-access', approval: 'never', network: false, extraRoots: false, reviewer: 'user' }) as const, codexTurn: async () => null };
  it('counts the rules files; none without the folder', async () => {
    expect(await codexAllowRules(root)).toBe(0);
    mkdirSync(join(root, 'rules'));
    writeFileSync(join(root, 'rules/default.rules'), 'prefix_rule(pattern=["a"], decision="allow")\n');
    writeFileSync(join(root, 'rules/notes.txt'), 'decision="allow"');
    expect(await codexAllowRules(root)).toBe(1);
  });
  it('is the turn’s, else the launch’s with the config, else unknown', async () => {
    const card = makeSession('s1', { cliSource: 'codex', startupCommand: 'codex' });
    expect(await codexReportOf(card, deps, async () => 31)).toMatchObject({ from: 'launch', rank: 'bypassPermissions', allowRules: 31 });
    const ran = { ...deps, codexTurn: async () => ({ sandbox: 'read-only', approval: 'never', network: false, extraRoots: false, reviewer: 'user' }) as const };
    expect(await codexReportOf(card, ran, async () => 0)).toMatchObject({ from: 'turn', rank: 'plan' });
    expect(await codexReportOf(card, { ...deps, codexConfig: async () => null } as never, async () => null)).toMatchObject({ from: 'unknown', rank: 'unknown', allowRules: null });
    expect(await codexReportOf({ ...card, startupCommand: undefined }, deps, async () => 0)).toMatchObject({ from: 'unknown' });
  });
});
