// test/fullControl.test.ts — Full control for one phone (Dec 24 2026): the switch, the unlock, the gate, the list.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

import { createFullControl, MAX_ENTRIES, NONCE_TTL_MS, UNLOCK_MS, type FullControl } from '../server/mobile/fullControl.js';
import { createFullControlDevicesRouter } from '../server/mobile/fullControlDevicesRouter.js';
import { hasFullControl } from '../server/mobile/fullControlGrant.js';
import { createFullControlRouter, UNLOCK_TRIES_PER_MINUTE } from '../server/mobile/fullControlRouter.js';
import { createPhoneFullGate } from '../server/mobile/phoneFullGate.js';
import { fullRouteFor, PHONE_FULL_ROUTES } from '../server/mobile/phoneFullRoutes.js';
import { createPhoneProfile } from '../server/mobile/phoneProfile.js';
import { createShellLines } from '../server/mobile/shellLines.js';
import { challengeProof, FULL_CONTROL_PREFIX, hashSecret, PATHS_PROOF_PREFIX } from '../server/mobile/deviceProofs.js';

const KEY: Record<string, string> = { p1: hashSecret('token-1'), p2: hashSecret('token-2') };
const proof = (phone: string, nonce: string, prefix = FULL_CONTROL_PREFIX): string => challengeProof(KEY[phone], `${prefix}${nonce}`);

let dir = '';
let clock = 0;
let control: FullControl;
const onLocked = vi.fn();
const make = (): FullControl => createFullControl({
  proofFor: (id, nonce) => (KEY[id] ? proof(id, nonce) : null), onLocked, file: join(dir, 'full.json'), now: () => clock,
});
const unlock = (phone = 'p1'): number | null => {
  const nonce = control.challenge(phone);
  return nonce ? control.unlock(phone, nonce, proof(phone, nonce)) : null;
};

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'aasc-full-')));
  clock = 1_000_000;
  onLocked.mockClear();
  control = make();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the switch and the unlock', () => {
  it('is off for every phone until the Mac turns it on, one phone at a time, and is kept', () => {
    expect(control.stateOf('p1')).toBe('off');
    expect(control.challenge('p1')).toBeNull();
    control.setOn('p1', true);
    expect([control.stateOf('p1'), control.stateOf('p2')]).toEqual(['locked', 'off']);
    expect(make().stateOf('p1')).toBe('locked');
    expect(statSync(join(dir, 'full.json')).mode & 0o777).toBe(0o600);
  });

  it('opens for ten minutes from the unlock, not from the last use, and never survives a restart', () => {
    control.setOn('p1', true);
    expect(unlock()).toBe(clock + UNLOCK_MS);
    expect(control.stateOf('p1')).toBe('open');
    expect(make().stateOf('p1')).toBe('locked');
    clock += UNLOCK_MS - 1;
    control.record('p1', 'Saved a file', 'a.txt');
    expect(control.stateOf('p1')).toBe('open');
    clock += 1;
    expect(control.stateOf('p1')).toBe('locked');
  });

  it('takes a nonce once, in time, from the phone it was made for, with that phone’s key', () => {
    control.setOn('p1', true);
    control.setOn('p2', true);
    const used = control.challenge('p1')!;
    expect(control.unlock('p1', used, proof('p2', used))).toBeNull();
    expect(control.unlock('p1', used, proof('p1', used))).toBeNull(); // spent by the wrong answer
    const other = control.challenge('p1')!;
    expect(control.unlock('p2', other, proof('p2', other))).toBeNull();
    const addressProof = control.challenge('p1')!;
    expect(control.unlock('p1', addressProof, proof('p1', addressProof, PATHS_PROOF_PREFIX))).toBeNull();
    const late = control.challenge('p1')!;
    clock += NONCE_TTL_MS;
    expect(control.unlock('p1', late, proof('p1', late))).toBeNull();
    const older = control.challenge('p1')!;
    control.challenge('p1');
    expect(control.unlock('p1', older, proof('p1', older))).toBeNull();
    expect(control.stateOf('p1')).toBe('locked');
  });

  it('locks at once when switched off or when the phone is removed, and says so', () => {
    control.setOn('p1', true);
    unlock();
    control.setOn('p1', false);
    expect(onLocked).toHaveBeenCalledWith('p1');
    expect(control.stateOf('p1')).toBe('off');
    control.setOn('p1', true);
    expect(control.stateOf('p1')).toBe('locked');
    unlock();
    control.forget('p1');
    expect(control.stateOf('p1')).toBe('off');
    expect(make().stateOf('p1')).toBe('off');
    expect(control.entriesOf('p1').length).toBeGreaterThan(0);
  });

  it('ends what is open when the ten minutes end', () => {
    vi.useFakeTimers();
    try {
      control.setOn('p1', true);
      unlock();
      vi.advanceTimersByTime(UNLOCK_MS);
      expect(onLocked).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the newest entries, one line each', () => {
    for (let i = 0; i < MAX_ENTRIES + 5; i += 1) control.record('p1', 'Ran a command', `echo ${i}\n\u001b[31mx`);
    const kept = control.entriesOf('p1');
    expect(kept).toHaveLength(MAX_ENTRIES);
    expect(kept[0].detail).toBe(`echo ${MAX_ENTRIES + 4} [31mx`);
  });

  it('reads a broken file as off', () => {
    writeFileSync(join(dir, 'full.json'), '{"enabled":["p1"],"entries":7}');
    expect(make().stateOf('p1')).toBe('off');
  });
});

describe('the lines run in Commands', () => {
  const lines = (front: () => string | null) => {
    const record = vi.fn();
    const shell = createShellLines({ control: { record }, foregroundProcess: front });
    return { record, typed: (data: string) => shell.typed('p1', 'ops-1', data) };
  };

  it('lists a whole line, typed at once or key by key', () => {
    const t = lines(() => '-zsh');
    t.typed('npm test');
    t.typed('\r');
    for (const c of 'lz\x7fs\r') t.typed(c);
    expect(t.record.mock.calls).toEqual([['p1', 'Ran a command', 'npm test'], ['p1', 'Ran a command', 'ls']]);
  });

  it('never lists what a program asked for, such as a password', () => {
    let front = 'zsh';
    const t = lines(() => front);
    t.typed('sudo ls\r');
    front = 'sudo';
    t.typed('hunter2\r');
    front = 'zsh';
    t.typed('\r');
    expect(t.record.mock.calls).toEqual([['p1', 'Ran a command', 'sudo ls']]);
  });

  it('says when a line came from the shell’s history, and forgets a cancelled one', () => {
    const t = lines(() => 'bash');
    t.typed('\x1b[A');
    t.typed('\r');
    t.typed('rm -rf x\x03');
    t.typed('\r');
    expect(t.record.mock.calls).toEqual([['p1', 'Ran a command', '(from the shell’s history)']]);
  });
});

describe('the gate', () => {
  let server: Server;
  let base = '';
  let encrypted = true;
  let front = 'claude';
  let phone: string | null = 'p1';
  let home = '';
  let project = '';
  const reached = vi.fn();

  beforeEach(async () => {
    encrypted = true;
    front = 'claude';
    phone = 'p1';
    reached.mockClear();
    home = join(dir, 'home');
    project = join(home, 'proj');
    mkdirSync(join(project, 'src'), { recursive: true });
    mkdirSync(join(home, '.ssh'));
    mkdirSync(join(home, 'hidden'));
    writeFileSync(join(project, '.env'), 'A=1');
    symlinkSync(join(home, '.ssh'), join(project, 'keys'));
    const rules = { home, sharedProjectPaths: () => [project], isOpsTerminal: (id: string) => id.startsWith('ops-'), foregroundProcess: () => front };
    const app = express();
    app.use(express.json());
    app.use('/api/mobile', createFullControlDevicesRouter({
      control,
      devices: () => [
        { id: 'p1', label: 'Phone', platform: 'ios', status: 'active' },
        { id: 'mac', label: 'Mac', platform: 'desktop', status: 'active' },
        { id: 'new', label: 'New', platform: 'ios', status: 'pending' },
      ],
    }));
    app.use('/api', createPhoneProfile({
      ...rules,
      full: createPhoneFullGate({ ...rules, control, isEncrypted: () => encrypted }),
      phoneOf: () => phone,
      knownProjectPaths: () => [project],
      isSharedSession: () => true,
      sessionOfTerminal: () => 's1',
      terminalOfSession: () => 't1',
    }), createFullControlRouter({ control, phoneOf: () => phone, isEncrypted: () => encrypted, now: () => clock }), (req, res) => {
      reached({ path: req.path, full: hasFullControl(req), body: req.body });
      res.status(req.headers['x-fail'] ? 500 : 200).json({ ok: true });
    });
    server = createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}/api${path}`, {
      method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() as Record<string, any> };
  }
  async function unlockOver() {
    const { body } = await call('POST', '/phone-control/challenge');
    return call('POST', '/phone-control/unlock', { nonce: body.data.nonce, proof: proof('p1', body.data.nonce) });
  }
  const trash = () => ({ root: project, paths: ['/src'] });

  it('says off, plain or locked, and opens once unlocked', async () => {
    expect((await call('POST', '/files/trash', trash())).body.code).toBe('FULL_CONTROL_OFF');
    control.setOn('p1', true);
    expect((await call('POST', '/files/trash', trash())).body.code).toBe('FULL_CONTROL_LOCKED');
    expect((await unlockOver()).status).toBe(200);
    encrypted = false;
    expect((await call('POST', '/files/trash', trash())).body.code).toBe('FULL_CONTROL_PLAIN');
    expect(reached).not.toHaveBeenCalled();
    encrypted = true;
    expect((await call('POST', '/files/trash', trash())).status).toBe(200);
    expect(reached).toHaveBeenCalledWith(expect.objectContaining({ full: true }));
    expect(control.entriesOf('p1')[0]).toMatchObject({ action: 'Moved to the Trash', detail: '/src' });
  });

  it('keeps every route it does not name closed, unlocked or not', async () => {
    control.setOn('p1', true);
    await unlockOver();
    for (const [method, path] of [
      ['POST', '/files/delete'], ['POST', '/files/write'], ['POST', '/files/trash/empty'], ['POST', '/files/reveal'],
      ['PUT', '/sessions/a/remote-visible'], ['POST', '/hooks/install'], ['POST', '/reset'], ['POST', '/sessions/clear-all'], ['GET', '/db/sessions'],
    ]) expect((await call(method, path, method === 'GET' ? undefined : {})).status, `${method} ${path}`).toBe(404);
    expect(reached).not.toHaveBeenCalled();
  });

  it('changes files only in a shared project, never a private one, by any field that names a path', async () => {
    control.setOn('p1', true);
    await unlockOver();
    const refused: Array<[string, string, unknown]> = [
      ['POST', '/files/trash', { root: join(home, 'hidden'), paths: ['/x'] }],
      ['POST', '/files/trash', { root: project, paths: ['/src', '/.env'] }],
      ['POST', '/files/move', { root: project, items: [{ from: '/.env', to: '/env.txt' }] }],
      ['POST', '/files/copy', { root: project, items: [{ from: '/src', to: '/../hidden/src' }] }],
      ['POST', '/files/mkdir', { root: project, path: '/keys/new' }],
      ['POST', '/files/uploads', { root: project, path: '/server.pem', size: 1 }],
      ['PUT', `/files/content?root=${encodeURIComponent(project)}&path=%2F.git%2Fhooks%2Fpre-commit`, {}],
      ['PUT', `/files/content?root=${encodeURIComponent(project)}&path=%2F.env&path=%2Fa.txt`, {}],
      ['POST', '/files/trash', { paths: ['/src'] }],
      ['POST', '/files/trash', { root: project, paths: '/src' }],
    ];
    for (const [method, path, body] of refused) expect((await call(method, path, body)).status, `${path} ${JSON.stringify(body)}`).toBe(403);
    expect(reached).not.toHaveBeenCalled();
    expect((await call('POST', '/files/move', { root: project, items: [{ from: '/src', to: '/lib' }] })).status).toBe(200);
  });

  it('refuses a change another site’s page asks for, and lists only what worked', async () => {
    control.setOn('p1', true);
    await unlockOver();
    expect((await call('POST', '/files/trash', trash(), { origin: 'https://evil.example' })).status).toBe(403);
    expect((await call('POST', '/files/trash', trash(), { 'x-fail': '1' })).status).toBe(500);
    expect(control.entriesOf('p1').map((e) => e.action)).toEqual(['Unlocked Full control']);
  });

  it('restarts in Bypass only unlocked; a plain restart stays a normal phone action', async () => {
    expect((await call('POST', '/sessions/a/restart-terminal', {})).status).toBe(200);
    expect((await call('POST', '/sessions/a/restart-terminal', { permissionMode: 'bypassPermissions' })).body.code).toBe('FULL_CONTROL_OFF');
  });

  it('starts SSH, tmux, a command of one’s own and Bypass, and nothing a launch may never carry', async () => {
    expect((await call('POST', '/terminals', { workingDir: project, command: 'claude' })).status).toBe(200);
    expect((await call('POST', '/terminals', { workingDir: project, command: 'npm run dev' })).body.code).toBe('FULL_CONTROL_OFF');
    control.setOn('p1', true);
    await unlockOver();
    reached.mockClear();
    expect((await call('POST', '/terminals', { workingDir: '~/x', command: 'htop', host: 'box', username: 'me', password: 'secret-pw' })).status).toBe(200);
    expect((await call('POST', '/terminals', { workingDir: project, command: 'claude', permissionMode: 'bypassPermissions' })).status).toBe(200);
    expect(reached.mock.calls[1][0].body.command).toBe('claude --dangerously-skip-permissions');
    expect((await call('POST', '/terminals', { workingDir: project, command: 'claude', host: 'box', permissionMode: 'plan' })).status).toBe(200);
    expect(reached.mock.calls[2][0].body.command).toBe('claude --permission-mode plan');
    expect(readFileSync(join(dir, 'full.json'), 'utf8')).not.toContain('secret-pw');
    for (const extra of [{ apiKey: 'k' }, { central: {} }, { remoteVisible: false }, { resumeSessionId: 'x' }, { startupCommand: 'x' }, { originalSessionId: 'x' }]) {
      expect((await call('POST', '/terminals', { workingDir: project, command: 'npm run dev', ...extra })).status, JSON.stringify(extra)).toBe(403);
    }
    expect((await call('POST', '/terminals', { workingDir: project, command: 'htop', permissionMode: 'plan' })).status).toBe(403);
    expect(reached).toHaveBeenCalledTimes(3);
  });

  it('opens a plain shell, and the agent’s terminal as before', async () => {
    expect((await call('POST', '/terminals/t1/write', { data: 'x' })).status).toBe(200);
    expect((await call('POST', '/terminals/ops-1/write', { data: 'x' })).body.code).toBe('FULL_CONTROL_OFF');
    control.setOn('p1', true);
    await unlockOver();
    expect((await call('POST', '/terminals/ops-1/write', { data: 'x' })).status).toBe(200);
    expect((await call('POST', '/sessions/a/reconnect-ops-terminal')).status).toBe(200);
  });

  it('types into a session that runs a command of its own only while open; the normal rule answers otherwise', async () => {
    front = 'htop';
    expect((await call('POST', '/terminals/t1/write', { data: 'x' })).body.code).toBe('AGENT_NOT_RUNNING');
    control.setOn('p1', true);
    await unlockOver();
    await call('POST', '/terminals/t1/write', { data: 'x' });
    expect(reached).toHaveBeenLastCalledWith(expect.objectContaining({ full: true }));
    encrypted = false;
    expect((await call('POST', '/terminals/t1/write', { data: 'x' })).body.code).toBe('AGENT_NOT_RUNNING');
    encrypted = true;
    front = 'claude';
    await call('POST', '/terminals/t1/write', { data: 'x' });
    expect(reached).toHaveBeenLastCalledWith(expect.objectContaining({ full: false }));
  });

  it('leaves a password sign-in alone, and answers the unlock routes to phones only', async () => {
    phone = null;
    expect((await call('POST', '/files/trash', trash())).status).toBe(200);
    expect(reached).toHaveBeenCalledWith(expect.objectContaining({ full: false }));
    expect((await call('GET', '/phone-control')).status).toBe(404);
  });

  it('stops guessing', async () => {
    control.setOn('p1', true);
    const guess = () => call('POST', '/phone-control/unlock', { nonce: 'x', proof: 'a'.repeat(64) });
    for (let i = 0; i < UNLOCK_TRIES_PER_MINUTE; i += 1) expect((await guess()).status).toBe(401);
    expect((await guess()).status).toBe(429);
  });

  it('gives the Mac a switch for an approved phone, not for a computer or one still waiting', async () => {
    expect((await call('PUT', '/mobile/devices/p1/full-control', { on: true })).body.data).toEqual({ on: true });
    expect(control.isOn('p1')).toBe(true);
    for (const id of ['mac', 'new', 'nope']) expect((await call('PUT', `/mobile/devices/${id}/full-control`, { on: true })).status).toBe(404);
    expect((await call('PUT', '/mobile/devices/p1/full-control', { on: 'yes' })).status).toBe(400);
    await unlockOver();
    expect((await call('GET', '/mobile/devices/p1/full-control')).body.data.entries).toEqual([{ at: clock, action: 'Unlocked Full control', detail: '' }]);
  });
});

it('names what each change is, for the Mac’s list', () => {
  const quiet = PHONE_FULL_ROUTES.filter((r) => !r.action && !r.method.test('GET')).map((r) => r.path.source.replaceAll('\\', ''));
  // Steps of something already listed, a list of tmux sessions, and typing (shellLines.ts lists the commands).
  expect(quiet).toEqual(['^/terminals/[^/]+/write/?$', '^/terminals/[^/]+/write/?$', '^/files/uploads/[^/]+/complete/?$', '^/tmux-sessions/?$']);
  expect(fullRouteFor({ method: 'GET', query: {}, body: undefined } as never, '/nothing', { sharedProjectPaths: () => [], isOpsTerminal: () => false })).toBeNull();
});
