// remoteHandlersSender.test.ts — who may call remote:*. Full and Lite keep the local dashboard rule; a Client passes
// its home page's rule, and neither accepts the other's page or a remote's.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';

const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent-test-path', isPackaged: false, on: vi.fn() },
  dialog: {},
  crashReporter: {},
  ipcMain: { handle: (channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => handlers.set(channel, fn) },
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: { getAllWindows: () => [] },
  session: {},
  shell: {},
}));

const NOT_THIS_APP = 'Only this app’s own window can manage remote computers.';
const event = (url: string) => ({ senderFrame: { url } }) as unknown as IpcMainInvokeEvent;

async function registered(options?: { isAppSender?: (url: string) => boolean }) {
  handlers.clear();
  vi.resetModules();
  const { registerRemoteHandlers } = await import('../electron/ipc/remoteHandlers.js');
  registerRemoteHandlers(options);
  return (url: string) => handlers.get('remote:add')!(event(url), 'not a link') as Promise<{ ok: boolean; error?: string }>;
}

const CHANNELS: Array<[string, unknown[]]> = [
  ['remote:xclaude', ['login']],
  ['remote:add', ['not a link']],
  ['remote:check', ['abc']],
  ['remote:open', ['abc']],
  ['remote:remove', ['abc']],
  ['remote:rename', ['abc', 'name']],
  ['remote:accountMachines', []],
  ['remote:accountConnect', ['7c9e6679-7425-40de-944b-e07fc1f90ae7']],
  ['remote:teamConnect', ['7c9e6679-7425-40de-944b-e07fc1f90ae7', '8c9e6679-7425-40de-944b-e07fc1f90ae7']],
];

describe('the sender rule', () => {
  beforeEach(() => handlers.clear());

  describe.each(CHANNELS)('%s', (channel, args) => {
    it.each([
      ['a remote page', { senderFrame: { url: 'http://192.168.1.20:3334/' } }],
      ['the local dashboard, in a Client', { senderFrame: { url: 'http://localhost:3333/' } }],
      ['a frame already gone', { senderFrame: null }],
      ['no frame at all', {}],
    ])('refuses %s', async (_name, sender) => {
      const { isClientHomeSenderUrl } = await import('../electron/remote/clientUi.js');
      await registered({ isAppSender: isClientHomeSenderUrl });
      const answer = await handlers.get(channel)!(sender as unknown as IpcMainInvokeEvent, ...args) as { error?: string };
      expect(answer.error).toBe(NOT_THIS_APP);
    });
  });

  it.each([
    ['a remote page', { senderFrame: { url: 'http://192.168.1.20:3334/' } }],
    ['a frame already gone', { senderFrame: null }],
  ])('remote:list gives %s an empty list', async (_name, sender) => {
    const { isClientHomeSenderUrl } = await import('../electron/remote/clientUi.js');
    await registered({ isAppSender: isClientHomeSenderUrl });
    expect(await handlers.get('remote:list')!(sender as unknown as IpcMainInvokeEvent)).toEqual([]);
  });

  it('stays the local dashboard when nothing is passed (Full and Lite)', async () => {
    const add = await registered();
    expect((await add('http://localhost:3333/')).error).not.toBe(NOT_THIS_APP);
    expect((await add('aasc-client://home/')).error).toBe(NOT_THIS_APP);
    expect((await add('http://192.168.1.20:3334/')).error).toBe(NOT_THIS_APP);
  });

  it('is the one a Client passes, and then a localhost page is refused', async () => {
    const { isClientHomeSenderUrl } = await import('../electron/remote/clientUi.js');
    const add = await registered({ isAppSender: isClientHomeSenderUrl });
    expect((await add('aasc-client://home/')).error).not.toBe(NOT_THIS_APP);
    expect((await add('http://localhost:3333/')).error).toBe(NOT_THIS_APP);
    expect((await add('http://192.168.1.20:3334/')).error).toBe(NOT_THIS_APP);
  });
});

// Plan Part A security review (Dec 19 2026): /api/computers' window key reaches this app's own dashboard only.
describe('remote:windowKey', () => {
  it('answers the local dashboard with this launch’s key, and nobody else', async () => {
    vi.stubEnv('SERVER_PORT', '3333');
    await registered();
    const { computersWindowKey } = await import('../electron/remote/windowKey.js');
    const ask = (sender: unknown) => handlers.get('remote:windowKey')!(sender as IpcMainInvokeEvent);
    const key = await ask(event('http://localhost:3333/'));
    expect(key).toBe(computersWindowKey());
    expect(String(key)).toMatch(/^[0-9a-f]{64}$/);
    expect(await ask(event('http://192.168.1.20:3334/'))).toBeNull();
    expect(await ask({ senderFrame: null })).toBeNull();
  });

  // Dec 24 2026: the key now signs the window in (POST /api/auth/window), so it reaches only pages from this app's own
  // server port: another local server's page in an app window (a dev server, Jupyter) gets nothing.
  it('answers only pages from this app’s own server port', async () => {
    vi.stubEnv('SERVER_PORT', '3333');
    try {
      await registered();
      const ask = (url: string) => handlers.get('remote:windowKey')!(event(url));
      expect(await ask('http://localhost:3333/?popout=queue')).toMatch(/^[0-9a-f]{64}$/);
      expect(await ask('http://127.0.0.1:3333/')).toMatch(/^[0-9a-f]{64}$/);
      expect(await ask('http://localhost:8123/')).toBeNull();
      expect(await ask('http://localhost:5173/')).toBeNull();
      expect(await ask('http://localhost/')).toBeNull();
    } finally { vi.unstubAllEnvs(); }
  });

  it('also answers the dev renderer port the app says it loads (electron:dev)', async () => {
    vi.stubEnv('SERVER_PORT', '3333');
    try {
      handlers.clear();
      vi.resetModules();
      const { registerRemoteHandlers } = await import('../electron/ipc/remoteHandlers.js');
      registerRemoteHandlers({ appPorts: () => ['3333', '3332'] });
      const ask = (url: string) => handlers.get('remote:windowKey')!(event(url));
      expect(await ask('http://localhost:3332/')).toMatch(/^[0-9a-f]{64}$/);
      expect(await ask('http://localhost:3334/')).toBeNull();
    } finally { vi.unstubAllEnvs(); }
  });
});
