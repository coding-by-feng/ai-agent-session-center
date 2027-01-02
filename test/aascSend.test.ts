import { describe, it, expect, vi } from 'vitest';
import { ASK_FOR_MS, sendNow, queuePrompt, type SendDeps, type SendTarget } from '../cli/client/send.js';
import { createRequester, unixSocketFetch, type Requester } from '../cli/client/http.js';
import { createServer, type IncomingMessage } from 'http';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { FetchLike } from '../electron/remote/remoteClient.js';

type Step = { kind: 'request'; method: string; path: string; body: unknown } | { kind: 'sleep'; ms: number };
type Answer = { status: number; data?: unknown };

/** A fake server answering every request with `answer`, and a log of requests and sleeps in order. */
function harness(answer: (method: string, path: string, body: unknown) => Answer = () => ({ status: 200, data: { ok: true } })) {
  const steps: Step[] = [];
  const out: string[] = [];
  const confirm = vi.fn(async (_q: string) => false);
  const request: Requester = async (method, path, body) => {
    steps.push({ kind: 'request', method, path, body });
    const a = answer(method, path, body);
    return { status: a.status, data: a.data ?? null };
  };
  const deps: SendDeps = {
    request,
    sleep: async (ms: number) => { steps.push({ kind: 'sleep', ms }); },
    confirm,
    out: (line: string) => { out.push(line); },
  };
  const requests = (method?: string) => steps.filter((s): s is Extract<Step, { kind: 'request' }> => s.kind === 'request' && (!method || s.method === method));
  return { deps, steps, out, confirm, requests };
}

const accepted: Answer = { status: 202, data: { success: true, data: { accepted: true } } };
/** A server that takes the prompt and then answers each question about it with the next of `states`, the last one for good. */
const promptServer = (...states: ({ state: string; why?: string } | number)[]) => {
  let asked = 0;
  return (method: string): Answer => {
    if (method === 'POST') return accepted;
    const said = states[Math.min(asked++, states.length - 1)];
    return typeof said === 'number' ? { status: said } : { status: 200, data: { success: true, data: said } };
  };
};

const idle: SendTarget = { ref: 'vps:2', session: { sessionId: 'sess-2', status: 'waiting', terminalId: 'term-9' } };
const withStatus = (status: string): SendTarget => ({ ...idle, session: { ...idle.session, status } });
const busy = withStatus('working');

describe('aasc send', () => {
  it('hands the prompt to the server, asks until it says how it went, and says that', async () => {
    const h = harness(promptServer({ state: 'pending' }, 500, { state: 'submitted' }));
    await expect(sendNow(h.deps, idle, 'yes, apply the migration', { force: false })).resolves.toBe(0);
    const [post, ...asks] = h.requests();
    expect(post).toMatchObject({ method: 'POST', path: '/api/sessions/sess-2/prompt', body: { text: 'yes, apply the migration', mode: 'now' } });
    const { key } = post.body as { key: string };
    expect(key).toMatch(/^aasc-[A-Za-z0-9._:-]{8,}$/);
    expect(asks.map((a) => `${a.method} ${a.path}`)).toEqual(Array(3).fill(`GET /api/sessions/sess-2/prompt/${key}`));
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.out).toEqual(['✓ sent to vps:2']);
  });

  it.each([
    ['gave-up', 'in-box', 'Typed, but vps:2 hasn’t taken it. Look at it:  aasc attach vps:2'],
    ['stopped', 'question', 'Not sent: vps:2 is asking you something. Answer it first:  aasc attach vps:2'],
    ['stopped', undefined, 'Not sent: vps:2 changed before it could be typed (a question, a stop or another device).'],
    ['unknown-command', undefined, 'Not sent: vps:2 has no such command or skill.'],
    ['failed', undefined, 'Not sent: no agent is running in vps:2.'],
  ])('a prompt that ended %s (%s) is not called sent', async (state, why, words) => {
    const h = harness(promptServer({ state, why }));
    await expect(sendNow(h.deps, idle, '/x', { force: false })).resolves.toBe(1);
    expect(h.out).toEqual([words]);
  });

  it('says so when it can’t know: the server forgot the prompt, or never said', async () => {
    const forgot = harness(promptServer(404));
    await expect(sendNow(forgot.deps, idle, 'hi', { force: false })).resolves.toBe(1);
    expect(forgot.out.join('\n')).toMatch(/lost track of the prompt.*before you send it again/);

    const silent = harness(promptServer({ state: 'pending' }));
    await expect(sendNow(silent.deps, idle, 'hi', { force: false })).resolves.toBe(1);
    expect(silent.out[0]).toBe('Waiting for the agent in vps:2 to take it…');
    expect(silent.out.at(-1)).toMatch(/No word.*before you send it again/);
    expect(silent.steps.reduce((ms, s) => ms + (s.kind === 'sleep' ? s.ms : 0), 0)).toBeGreaterThanOrEqual(ASK_FOR_MS);
  });

  it('a lost connection is tried once more with the same key, which the server sends once', async () => {
    const h = harness(promptServer({ state: 'submitted' }));
    const real = h.deps.request;
    let lost = 1;
    h.deps.request = async (...args) => {
      const answer = await real(...args);
      if (args[0] === 'POST' && lost-- > 0) throw new Error('socket hang up');
      return answer;
    };
    await expect(sendNow(h.deps, idle, 'hi', { force: false })).resolves.toBe(0);
    const [first, second] = h.requests('POST');
    expect(second.body).toEqual(first.body);

    lost = 2;
    await expect(sendNow(h.deps, idle, 'hi', { force: false })).rejects.toMatchObject({ code: 2, message: expect.stringMatching(/may have the prompt/) });
  });

  it('asks before sending to a busy session, and sends nothing on N', async () => {
    const h = harness();
    await expect(sendNow(h.deps, busy, 'hi', { force: false })).resolves.toBe(1);
    expect(h.confirm).toHaveBeenCalledWith('vps:2 is working. Send anyway?');
    // A script has nobody to ask and never sees the question: the refusal itself names the reason.
    expect(h.out).toEqual(['Not sent: vps:2 is working. (--force sends without asking.)']);
    expect(h.steps).toEqual([]);
  });

  it('sends after a y; --force skips the question', async () => {
    const h = harness(promptServer({ state: 'submitted' }));
    h.confirm.mockResolvedValueOnce(true);
    await expect(sendNow(h.deps, busy, 'hi', { force: false })).resolves.toBe(0);
    const forced = harness(promptServer({ state: 'submitted' }));
    await expect(sendNow(forced.deps, busy, 'hi', { force: true })).resolves.toBe(0);
    expect(forced.confirm).not.toHaveBeenCalled();
  });

  it('asks nothing for an idle or waiting session, like the queue', async () => {
    for (const status of ['idle', 'waiting']) {
      const h = harness(promptServer({ state: 'submitted' }));
      await sendNow(h.deps, withStatus(status), 'x', { force: false });
      expect(h.confirm, status).not.toHaveBeenCalled();
    }
  });

  it('never types into an open question, --force or not', async () => {
    for (const status of ['input', 'approval']) {
      const h = harness();
      await expect(sendNow(h.deps, withStatus(status), 'yes', { force: true })).resolves.toBe(1);
      expect(h.steps, status).toEqual([]);
      expect(h.out).toEqual(['Not sent: vps:2 is asking you something. Answer it first:  aasc attach vps:2']);
    }
  });

  it.each([
    [409, { code: 'awaiting_answer' }, 1, /asking you something/],
    [409, { code: 'AGENT_NOT_RUNNING' }, 1, /no agent is running/],
    [409, { code: 'busy' }, 1, /another prompt is still being typed/],
    [400, { code: 'needs_argument' }, 1, /opens a menu/],
    [423, { code: 'control_held', error: 'This device was not recognised.' }, 1, /refused \(423\): This device was not recognised/],
    [401, {}, 3, /didn’t accept this computer’s sign-in/],
    [404, { error: 'Session not found' }, 4, /isn’t there any more, or isn’t shared/],
  ])('a refusal (%i %o) says why and asks nothing more', async (status, data, code, words) => {
    const h = harness(() => ({ status, data }));
    await expect(sendNow(h.deps, idle, 'hi', { force: false })).resolves.toBe(code);
    expect(h.requests()).toHaveLength(1);
    expect(h.out.join('\n')).toMatch(words);
  });

  it('a session without a terminal is exit 4', async () => {
    const h = harness();
    const code = await sendNow(h.deps, { ...idle, session: { ...idle.session, terminalId: null } }, 'hi', { force: false });
    expect(code).toBe(4);
    expect(h.steps).toEqual([]);
  });

  it('refuses empty text as a usage error', async () => {
    const h = harness();
    await expect(sendNow(h.deps, idle, '', { force: false })).resolves.toBe(1);
    expect(h.steps).toEqual([]);
  });

  it('escapes the session id in the path', async () => {
    const h = harness(promptServer({ state: 'submitted' }));
    await sendNow(h.deps, { ...idle, session: { ...idle.session, sessionId: 'a/b?c' } }, 'x', { force: true });
    expect(h.requests()[0].path).toBe('/api/sessions/a%2Fb%3Fc/prompt');
  });
});

describe('aasc queue', () => {
  it('posts the text to /queue/items as a paused item', async () => {
    const h = harness();
    await expect(queuePrompt(h.deps, idle, 'then deploy to test')).resolves.toBe(0);
    expect(h.steps).toEqual([
      { kind: 'request', method: 'POST', path: '/api/sessions/sess-2/queue/items', body: { text: 'then deploy to test' } },
    ]);
    expect(h.out.join('\n')).toContain('✓ queued (paused)');
  });

  it('a 404 is exit 4', async () => {
    const h = harness(() => ({ status: 404, data: { error: 'Session not found' } }));
    await expect(queuePrompt(h.deps, idle, 'x')).resolves.toBe(4);
  });
});

describe('REST identity headers', () => {
  it('every call carries the bearer, X-AASC-Client-Id, X-AASC-Role: cli, and never follows a redirect', async () => {
    const seen: { url: string; init: Parameters<FetchLike>[1] }[] = [];
    const fetch: FetchLike = async (url, init) => {
      seen.push({ url, init });
      return { status: 200, text: async () => JSON.stringify({ ok: true }) };
    };
    const request = createRequester({ fetch }, {
      origin: 'http://127.0.0.1:41234', bearer: 'tok_abcdefghijklmnop', clientId: 'aasc-1234', label: 'aasc on box',
    });
    const a = await request('POST', '/api/terminals/t/write', { data: 'x' });
    expect(a).toEqual({ status: 200, data: { ok: true } });
    expect(seen[0].url).toBe('http://127.0.0.1:41234/api/terminals/t/write');
    expect(seen[0].init.redirect).toBe('manual');
    expect(seen[0].init.headers).toMatchObject({
      Authorization: 'Bearer tok_abcdefghijklmnop',
      'X-AASC-Client-Id': 'aasc-1234',
      'X-AASC-Client-Label': 'aasc on box',
      'X-AASC-Role': 'cli',
      'Content-Type': 'application/json',
    });
    expect(seen[0].init.body).toBe(JSON.stringify({ data: 'x' }));
  });

  it('cuts off an oversized answer instead of buffering it', async () => {
    const fetch: FetchLike = async () => ({ status: 200, text: async () => 'x'.repeat(2048) });
    const request = createRequester({ fetch, maxBytes: 1024 }, { origin: 'http://127.0.0.1:1', bearer: 'b', clientId: 'c', label: 'l' });
    await expect(request('GET', '/api/sessions')).rejects.toThrow(/too large/);
  });
});

describe('HTTP over the tunnel’s Unix socket', () => {
  it('sends the request to the socket with Host: localhost and reads the answer, capped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aasc-http-'));
    const sock = join(dir, 's.sock');
    const seen: { req: IncomingMessage; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        seen.push({ req, body });
        res.setHeader('Content-Type', 'application/json');
        res.end(req.url === '/big' ? JSON.stringify({ pad: 'x'.repeat(4096) }) : JSON.stringify({ ok: true, url: req.url }));
      });
    });
    await new Promise<void>((r) => server.listen(sock, () => r()));
    try {
      const auth = { origin: 'http://localhost', bearer: 'tok_abcdefghijklmnop', clientId: 'aasc-1', label: 'aasc on box' };
      const request = createRequester({ fetch: unixSocketFetch(sock) }, auth);
      await expect(request('POST', '/api/terminals/t/write', { data: 'x' })).resolves.toEqual({ status: 200, data: { ok: true, url: '/api/terminals/t/write' } });
      expect(seen[0].req.headers.host).toBe('localhost');
      expect(seen[0].req.headers.authorization).toBe('Bearer tok_abcdefghijklmnop');
      expect(seen[0].req.headers['x-aasc-role']).toBe('cli');
      expect(seen[0].body).toBe(JSON.stringify({ data: 'x' }));
      const capped = createRequester({ fetch: unixSocketFetch(sock), maxBytes: 1024 }, auth);
      await expect(capped('GET', '/big')).rejects.toThrow(/too large/);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
