// @vitest-environment jsdom
// ProjectItemScreen.actions.test.tsx — plan 16, P2 (Dec 7 2026): a saved project's actions on the
// phone. The desktop row's one button (Clone, Pull or Push) and Check run on the Mac; a job is read
// back until it ends; a refusal shows in the Mac's words; an older Mac (no `binding`) offers none.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../PhoneFolderBrowser', () => ({
  default: ({ onPick }: { onPick: (path: string, home: string) => void }) => (
    <button type="button" onClick={() => onPick('/Users/me/code', '/Users/me')}>Pick code</button>
  ),
}));

import ProjectItemScreen from './ProjectItemScreen';
import { usePhoneNavStore, defaultStacks } from '@/stores/phoneNavStore';

const ID = '5bce2a9c-7f8d-4ebc-9bec-d3cebfa0aaaa';
const MISSING = '5bce2a9c-7f8d-4ebc-9bec-d3cebfa0dddd';
const JOB = '5bce2a9c-7f8d-4ebc-9bec-d3cebfa0bbbb';
const BINDING = 'a'.repeat(32);

const local = (over = {}) => ({ state: 'ahead', branch: 'main', path: '~/code/agent-manager', ahead: 2, behind: 0, account: 'kason', ...over });
const project = (over = {}) => ({ id: ID, name: 'agent-manager', owner: 'kason', repo: 'agent-manager', branch: 'main', local: local(), ...over });
const PROJECTS = {
  connected: true, state: 'connected', problem: null, readAt: new Date().toISOString(),
  accounts: { installed: true, accounts: [] },
  projects: [project(), project({ id: MISSING, name: 'website', repo: 'website', local: local({ state: 'missing', branch: null, path: null, ahead: null, behind: null, account: null }) })],
  truncated: false,
  binding: BINDING,
};
const job = (state: string) => ({ id: JOB, kind: 'push-project', state, steps: [{ label: 'Push commits to GitHub', state: state === 'complete' ? 'complete' : 'running' }] });

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let routes: Record<string, (init?: RequestInit) => Response>;
let fetchMock: ReturnType<typeof vi.fn>;
const bodyOf = (url: string) => {
  const call = fetchMock.mock.calls.find(([u]) => u === url);
  return call ? JSON.parse((call[1] as RequestInit).body as string) : undefined;
};

beforeEach(() => {
  routes = { '/api/phone-resources/projects': () => reply(PROJECTS) };
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => (routes[url] ? routes[url](init) : reply({ error: 'Not found' }, 404)));
  vi.stubGlobal('fetch', fetchMock);
  usePhoneNavStore.setState({ tab: 'more', stacks: defaultStacks() });
});
afterEach(() => vi.unstubAllGlobals());

describe('a saved project’s actions', () => {
  it('offers the desktop row’s button and Check; an older Mac offers none', async () => {
    const { unmount } = render(<ProjectItemScreen id={ID} />);
    const actions = await screen.findByRole('region', { name: 'Actions' });
    expect(within(actions).getByRole('button', { name: 'Push' })).toBeTruthy();
    expect(within(actions).getByRole('button', { name: 'Check for changes now' })).toBeTruthy();
    expect(screen.queryByText(/run on your Mac: RESOURCES/)).toBeNull();
    unmount();
    routes['/api/phone-resources/projects'] = () => reply({ ...PROJECTS, binding: undefined });
    render(<ProjectItemScreen id={ID} />);
    expect(await screen.findByText(/Clone, Pull, Push and Check run on your Mac/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Actions' })).toBeNull();
  });

  it('Push runs on the Mac and its job is read back until it ends', async () => {
    const user = userEvent.setup();
    let reads = 0;
    routes[`/api/phone-resources/projects/${ID}/push`] = () => reply({ job: job('queued'), project: null });
    routes[`/api/phone-resources/jobs/${JOB}?binding=${BINDING}`] = () =>
      ++reads < 2
        ? reply({ job: job('running'), project: null })
        : reply({ job: job('complete'), project: project({ local: local({ state: 'ready', ahead: 0 }) }) });
    render(<ProjectItemScreen id={ID} />);
    await user.click(await screen.findByRole('button', { name: 'Push' }));
    expect(bodyOf(`/api/phone-resources/projects/${ID}/push`)).toEqual({ binding: BINDING });
    expect((await screen.findByTestId('project-job')).textContent).toContain('Push commits to GitHub');
    await waitFor(() => expect(screen.getByTestId('project-job').textContent).toContain('Done'), { timeout: 5000 });
    expect(screen.getByText('Up to date')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Push' })).toBeNull();
  }, 10_000);

  it('Check shows the project as the Mac re-read it', async () => {
    const user = userEvent.setup();
    routes[`/api/phone-resources/projects/${ID}/check`] = () =>
      reply({ job: null, project: project({ local: local({ state: 'ready', ahead: 0, behind: 3 }) }) });
    render(<ProjectItemScreen id={ID} />);
    await user.click(await screen.findByRole('button', { name: 'Check for changes now' }));
    expect(await screen.findByText('3 behind GitHub')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pull' })).toBeTruthy();
  });

  it('a refusal shows in the Mac’s own words', async () => {
    const user = userEvent.setup();
    routes[`/api/phone-resources/projects/${ID}/push`] = () =>
      reply({ error: 'The cloud connection changed. Refresh and try again.', code: 'connection_changed' }, 409);
    render(<ProjectItemScreen id={ID} />);
    await user.click(await screen.findByRole('button', { name: 'Push' }));
    expect(await screen.findByText('The cloud connection changed. Refresh and try again.')).toBeTruthy();
  });

  it('Clone asks for a folder, confirms the new folder, then runs', async () => {
    const user = userEvent.setup();
    routes[`/api/phone-resources/projects/${MISSING}/clone`] = () =>
      reply({ job: { ...job('queued'), kind: 'get-project', steps: [{ label: 'Clone from GitHub', state: 'pending' }] }, project: null });
    routes[`/api/phone-resources/jobs/${JOB}?binding=${BINDING}`] = () => reply({ job: { ...job('running'), kind: 'get-project' }, project: null });
    render(<ProjectItemScreen id={MISSING} />);
    await user.click(await screen.findByRole('button', { name: 'Clone' }));
    await user.click(await screen.findByRole('button', { name: 'Pick code' }));
    expect(await screen.findByText('~/code/website')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clone here' }));
    expect(bodyOf(`/api/phone-resources/projects/${MISSING}/clone`)).toEqual({
      binding: BINDING, parentPath: '/Users/me/code', directoryName: 'website',
    });
    expect((await screen.findByTestId('project-job')).textContent).toContain('Clone from GitHub');
  });
});
