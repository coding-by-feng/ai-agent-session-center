// test/phoneResourceActions.test.ts — plan 16, P2 (Dec 7 2026): a paired phone runs the desktop's
// project actions (Check, Pull, Push, Clone) through server/mobile/phoneResources.ts.
//
// What it must hold: an action names the connection its read returned, and a changed one is the
// desktop's 409; the desktop's own refusals pass through in its words; Clone's folder obeys the
// phone's home-folder rule before the desktop's; a phone reads back only the jobs it started; a
// finished action puts that project's fresh checkout into the kept list; only these routes open.
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bindingName, createPhoneResources, type PhoneResourcesDeps } from '../server/mobile/phoneResources.js';
import { createPhoneResourcesRouter } from '../server/mobile/phoneResourcesRouter.js';
import { createPhoneProfile, phoneRuleFor } from '../server/mobile/phoneProfile.js';
import { CloudError, type CloudConnector, type CloudStatus } from '../server/cloud/types.js';
import type { CloudJob } from '../src/types/cloudResources.js';

const PROJ = '5bce2a9c-7f8d-4ebc-9bec-d3cebfa0aaaa';
const JOB = '5bce2a9c-7f8d-4ebc-9bec-d3cebfa0bbbb';
const OTHER_JOB = '5bce2a9c-7f8d-4ebc-9bec-d3cebfa0cccc';

let home: string;
let server: Server | null = null;

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'phone-actions-')));
  mkdirSync(join(home, 'code'), { recursive: true });
  mkdirSync(join(home, '.ssh'), { recursive: true });
});
afterAll(() => rmSync(home, { recursive: true, force: true }));
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = null;
});

const connection = { backendOrigin: 'https://api.example.test', accountId: '5bce2a9c-7f8d-4ebc-9bec-d3cebfa00001', deviceId: 'd', deviceName: 'Mac', generation: 2 };
const binding = { backendOrigin: connection.backendOrigin, accountId: connection.accountId, generation: 2 };
const NAME = bindingName(binding);

function fakeCloud(): CloudConnector & { status: () => CloudStatus } {
  const status: CloudStatus = { connection, state: 'connected', lastError: null };
  return { status: () => status } as unknown as CloudConnector & { status: () => CloudStatus };
}

const record = {
  id: PROJ, version: 1, name: 'agent-manager', description: '', resources: [], deleted: false,
  repository: { provider: 'github', owner: 'kason', name: 'agent-manager', url: 'https://github.com/kason/agent-manager', branch: 'main' },
};

function job(state: CloudJob['state'], kind: CloudJob['kind'] = 'pull-project', id = JOB): CloudJob {
  return { id, kind, state, steps: [{ id: 'git', label: 'Fast-forward checkout', state: state === 'complete' ? 'complete' : 'running' }] };
}

function fakeJobs(behind = 2) {
  let local = { state: 'ready', branch: 'main', openUrl: null, localProjectId: 'x', path: join(home, 'code', 'agent-manager'), ahead: 0, behind, account: 'kason', agentActive: false };
  return {
    setBehind: (n: number) => { local = { ...local, behind: n }; },
    listProjects: vi.fn(async () => ({ items: [record], nextCursor: null })),
    githubAccounts: vi.fn(async () => ({ installed: true, accounts: [] })),
    localProject: vi.fn(async () => local),
    checkProject: vi.fn(async () => ({ ...local, behind: 5 })),
    pullProject: vi.fn(async () => job('queued')),
    pushProject: vi.fn(async () => job('queued', 'push-project')),
    getProject: vi.fn(async () => job('queued', 'get-project')),
  };
}

function fakeResourceJobs(states: Record<string, CloudJob>) {
  return {
    accountJob: vi.fn((id: string) => {
      const found = states[id];
      if (!found) throw new CloudError('not_found', 'Cloud job was not found.', 404);
      return found;
    }),
  };
}

function deps(jobs: ReturnType<typeof fakeJobs>, resourceJobs = fakeResourceJobs({}), over: Partial<PhoneResourcesDeps> = {}): PhoneResourcesDeps {
  return {
    catalog: () => null,
    usage: { counts: () => null } as never,
    sharedSessionIds: () => [],
    sharedProjectPaths: () => [],
    cloud: fakeCloud(),
    cloudJobs: () => Promise.resolve(resourceJobs as never),
    cloudProjects: () => Promise.resolve(jobs as never),
    home,
    ...over,
  };
}

describe('project actions (plan 16, P2)', () => {
  it('the projects read names its connection, and never its parts', async () => {
    const answer = await createPhoneResources(deps(fakeJobs())).projects();
    expect(answer.binding).toBe(NAME);
    expect(answer.binding).toMatch(/^[a-f0-9]{32}$/);
    expect(JSON.stringify(answer)).not.toContain(connection.accountId);
    expect(JSON.stringify(answer)).not.toContain('api.example.test');
  });

  it('a changed connection is refused (409) before the desktop’s jobs are called', async () => {
    const jobs = fakeJobs();
    const r = createPhoneResources(deps(jobs));
    const stale = bindingName({ ...binding, generation: 1 });
    await expect(r.projectAction(PROJ, 'pull', stale, 'phone-a')).rejects.toMatchObject({ code: 'connection_changed', status: 409 });
    await expect(r.cloneProject(PROJ, { parentPath: join(home, 'code'), directoryName: 'x' }, stale, 'phone-a')).rejects.toMatchObject({ status: 409 });
    expect(jobs.pullProject).not.toHaveBeenCalled();
    expect(jobs.getProject).not.toHaveBeenCalled();
  });

  it('without a connection an action is refused, not attempted', async () => {
    const jobs = fakeJobs();
    const r = createPhoneResources(deps(jobs, undefined, { cloud: null }));
    await expect(r.projectAction(PROJ, 'check', NAME, 'phone-a')).rejects.toMatchObject({ code: 'not_connected', status: 409 });
  });

  it('Check answers the project as it is now, and the kept list shows it too', async () => {
    const jobs = fakeJobs(0);
    const r = createPhoneResources(deps(jobs));
    await r.projects();
    const result = await r.projectAction(PROJ, 'check', NAME, 'phone-a');
    expect(jobs.checkProject).toHaveBeenCalledWith(PROJ, binding);
    expect(result.job).toBeNull();
    expect(result.project?.local).toMatchObject({ behind: 5, path: '~/code/agent-manager' });
    expect((await r.projects()).projects[0].local?.behind).toBe(5);
  });

  it('Pull and Push answer their job, with the desktop’s steps', async () => {
    const jobs = fakeJobs();
    const r = createPhoneResources(deps(jobs));
    expect(await r.projectAction(PROJ, 'pull', NAME, 'phone-a')).toEqual({
      job: { id: JOB, kind: 'pull-project', state: 'queued', steps: [{ label: 'Fast-forward checkout', state: 'running' }] },
      project: null,
    });
    expect((await r.projectAction(PROJ, 'push', NAME, 'phone-a')).job?.kind).toBe('push-project');
    expect(jobs.pullProject).toHaveBeenCalledWith(PROJ, binding);
    expect(jobs.pushProject).toHaveBeenCalledWith(PROJ, binding);
  });

  it('the desktop’s refusals reach the phone in its words', async () => {
    const jobs = fakeJobs();
    jobs.pushProject.mockRejectedValueOnce(new CloudError('busy', 'Wait for this project job to finish or cancel it first.', 409));
    await expect(createPhoneResources(deps(jobs)).projectAction(PROJ, 'push', NAME, 'phone-a'))
      .rejects.toMatchObject({ code: 'busy', message: 'Wait for this project job to finish or cancel it first.' });
  });

  it('Clone goes to a folder under home, as the real path; never a private folder or outside home', async () => {
    const jobs = fakeJobs();
    const r = createPhoneResources(deps(jobs));
    const result = await r.cloneProject(PROJ, { parentPath: '~/code', directoryName: 'agent-manager' }, NAME, 'phone-a');
    expect(result.job?.kind).toBe('get-project');
    expect(jobs.getProject).toHaveBeenCalledWith(PROJ, { parentPath: join(home, 'code'), directoryName: 'agent-manager' }, binding);
    for (const parentPath of [join(home, '.ssh'), '/etc', join(home, 'missing'), join(home, 'code', '..', '..')]) {
      await expect(r.cloneProject(PROJ, { parentPath, directoryName: 'x' }, NAME, 'phone-a'), parentPath)
        .rejects.toMatchObject({ code: 'invalid_request', status: 400 });
    }
    expect(jobs.getProject).toHaveBeenCalledTimes(1);
  });

  it('Check fetches once per project at a time and not again within 10 s', async () => {
    let t = 1_000_000;
    const jobs = fakeJobs(0);
    const r = createPhoneResources(deps(jobs, undefined, { now: () => t }));
    await Promise.all([r.projectAction(PROJ, 'check', NAME, 'phone-a'), r.projectAction(PROJ, 'check', NAME, 'phone-b')]);
    await r.projectAction(PROJ, 'check', NAME, 'phone-a');
    expect(jobs.checkProject).toHaveBeenCalledTimes(1);
    t += 10_001;
    await r.projectAction(PROJ, 'check', NAME, 'phone-a');
    expect(jobs.checkProject).toHaveBeenCalledTimes(2);
  });

  it('a job started by one phone is missing to another', async () => {
    const jobs = fakeJobs();
    const r = createPhoneResources(deps(jobs, fakeResourceJobs({ [JOB]: job('running') })));
    await r.projectAction(PROJ, 'pull', NAME, 'phone-a');
    expect(await r.projectJob(JOB, NAME, 'phone-b')).toBeNull();
    expect(await r.projectJob(JOB, NAME, 'phone-a')).not.toBeNull();
  });

  it('a phone reads back only the jobs it started; a finished one re-reads that project', async () => {
    const jobs = fakeJobs(2);
    const states: Record<string, CloudJob> = { [JOB]: job('running'), [OTHER_JOB]: job('running', 'pull-project', OTHER_JOB) };
    const r = createPhoneResources(deps(jobs, fakeResourceJobs(states)));
    await r.projects();
    expect(await r.projectJob(OTHER_JOB, NAME, 'phone-a')).toBeNull(); // started on the desktop
    await r.projectAction(PROJ, 'pull', NAME, 'phone-a');
    expect(await r.projectJob(JOB, NAME, 'phone-a')).toMatchObject({ job: { state: 'running' }, project: null });
    states[JOB] = job('complete');
    jobs.setBehind(0);
    const done = await r.projectJob(JOB, NAME, 'phone-a');
    expect(done?.project?.local?.behind).toBe(0);
    expect((await r.projects()).projects[0].local?.behind).toBe(0);
    await expect(r.projectJob(JOB, bindingName({ ...binding, generation: 3 }), 'phone-a')).rejects.toMatchObject({ status: 409 });
  });
});

async function serve(d: PhoneResourcesDeps): Promise<string> {
  const app = express();
  app.use(express.json());
  const profile = createPhoneProfile({
    phoneOf: (req) => (req.get('x-phone') ? 'phone-1234567890' : null),
    sharedProjectPaths: () => [],
    knownProjectPaths: () => [],
    isOpsTerminal: () => false,
    isSharedSession: () => false,
    sessionOfTerminal: () => null,
    terminalOfSession: () => null,
    foregroundProcess: () => null,
  });
  app.use('/api', profile, createPhoneResourcesRouter(createPhoneResources(d), (req) => !req.get('x-phone') && !req.get('x-remote'), (req) => (req.get('x-phone') ? 'phone-1234567890' : null)));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
  server = createServer(app);
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
}

const post = (body: unknown) => ({ method: 'POST', headers: { 'x-phone': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('POST /api/phone-resources/projects/:id/* from a paired phone', () => {
  it('runs an action and reads back its job', async () => {
    const jobs = fakeJobs();
    const base = await serve(deps(jobs, fakeResourceJobs({ [JOB]: job('running') })));
    const res = await fetch(`${base}/api/phone-resources/projects/${PROJ}/pull`, post({ binding: NAME }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(((await res.json()) as { job: { id: string } }).job.id).toBe(JOB);
    const read = await fetch(`${base}/api/phone-resources/jobs/${JOB}?binding=${NAME}`, { headers: { 'x-phone': '1' } });
    expect(read.status).toBe(200);
    expect(await (await fetch(`${base}/api/phone-resources/jobs/${OTHER_JOB}?binding=${NAME}`, { headers: { 'x-phone': '1' } })).json())
      .toEqual({ error: 'Not found' });
  });

  it('refuses any other signed-in client: only this Mac or a paired phone acts', async () => {
    const jobs = fakeJobs();
    const base = await serve(deps(jobs));
    const remote = { method: 'POST', headers: { 'x-remote': '1', 'content-type': 'application/json' }, body: JSON.stringify({ binding: NAME }) };
    const res = await fetch(`${base}/api/phone-resources/projects/${PROJ}/push`, remote);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Only this Mac or a paired phone can do this.', code: 'forbidden' });
    expect((await fetch(`${base}/api/phone-resources/jobs/${JOB}?binding=${NAME}`, { headers: { 'x-remote': '1' } })).status).toBe(403);
    expect(jobs.pushProject).not.toHaveBeenCalled();
    const mac = await fetch(`${base}/api/phone-resources/projects/${PROJ}/push`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ binding: NAME }) });
    expect(mac.status).toBe(200);
  });

  it('answers a refusal as the desktop’s words, code and status', async () => {
    const base = await serve(deps(fakeJobs()));
    const res = await fetch(`${base}/api/phone-resources/projects/${PROJ}/push`, post({ binding: bindingName({ ...binding, generation: 9 }) }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'The cloud connection changed. Refresh and try again.', code: 'connection_changed' });
  });

  it('validates its inputs', async () => {
    const base = await serve(deps(fakeJobs()));
    const bad: [string, unknown, number][] = [
      [`/projects/${PROJ}/pull`, {}, 400],
      [`/projects/${PROJ}/pull`, { binding: NAME, extra: 1 }, 400],
      [`/projects/${PROJ}/pull`, { binding: 'x' }, 400],
      [`/projects/${PROJ}/clone`, { binding: NAME, parentPath: '~/code', directoryName: '../up' }, 400],
      [`/projects/${PROJ}/clone`, { binding: NAME, parentPath: '~/code' }, 400],
      [`/projects/not-a-uuid-not-a-uuid-not-a-uuid-1234/pull`, { binding: NAME }, 404],
    ];
    for (const [path, body, status] of bad) {
      expect((await fetch(`${base}/api/phone-resources${path}`, post(body))).status, path).toBe(status);
    }
  });

  it('opens exactly these actions to a phone', () => {
    for (const action of ['check', 'pull', 'push', 'clone']) {
      expect(phoneRuleFor('POST', `/phone-resources/projects/${PROJ}/${action}`), action).toBe('allow');
    }
    expect(phoneRuleFor('GET', `/phone-resources/jobs/${JOB}`)).toBe('allow');
    for (const [method, path] of [
      ['POST', `/phone-resources/projects/${PROJ}/remove`],
      ['POST', `/phone-resources/projects/${PROJ}/account`],
      ['PUT', `/phone-resources/projects/${PROJ}/pull`],
      ['POST', `/phone-resources/jobs/${JOB}/cancel`],
      ['POST', '/resources/projects/x/pull'],
    ]) {
      expect(phoneRuleFor(method, path), `${method} ${path}`).toBeNull();
    }
  });
});
