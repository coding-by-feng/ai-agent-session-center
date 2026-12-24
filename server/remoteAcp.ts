import { Router, type Request } from 'express';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { isAbsolute } from 'node:path';
import { accessSync, constants, statSync } from 'node:fs';
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type RequestPermissionResponse,
} from '@agentclientprotocol/sdk';
import type { AcpSnapshot, AcpQuestion, AcpItem } from '../src/types/remoteAcp.js';

type Settings = { binary: string; project: string };
type Pending = { question: AcpQuestion; answer: (result: RequestPermissionResponse) => void };
const cancelled = { outcome: { outcome: 'cancelled' } } as const;
function start(id: string, settings: Settings, remove: () => void) {
  const { binary, project } = settings;
  // Never pass the hosted signing key, server tokens or an inherited proxy to the agent.
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LANG',
    'TMPDIR',
    'CLAUDE_CONFIG_DIR',
    'ANTHROPIC_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const child = spawn(binary, [], {
    env,
    cwd: project,
    stdio: ['pipe', 'pipe', 'ignore'],
    detached: true,
  });
  const pending = new Map<string, Pending>();
  const state: AcpSnapshot = { id, busy: false, project, revision: 0, items: [], questions: [] };
  let sessionId = '',
    closed = false,
    cancelling = false;
  let lastSeen = Date.now();
  let deadline = lastSeen + 45000;
  const watchdog = setInterval(() => {
    if (Date.now() - lastSeen > 90000 || Date.now() > deadline) stop();
  }, 2000);
  watchdog.unref();
  function rejectAll() {
    for (const entry of pending.values()) entry.answer(cancelled);
    pending.clear();
    state.revision++;
  }
  function stop() {
    if (closed) return;
    closed = true;
    clearInterval(watchdog);
    rejectAll();
    remove();
    connection.close();
    if (child.pid) {
      const pid = child.pid;
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        /* already exited */
      }
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null)
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            /* exited */
          }
      }, 1500).unref();
    }
  }
  function append(kind: AcpItem['kind'], text: string) {
    if (!text) return;
    const tail = state.items.at(-1);
    if (kind === 'agent' && tail?.kind === 'agent' && tail.text.length + text.length < 65536)
      tail.text += text;
    else state.items.push({ kind, text: text.slice(0, 65536) });
    while (state.items.length > 300 || state.items.reduce((n, i) => n + i.text.length, 0) > 256000)
      state.items.shift();
    state.revision++;
  }
  const connection = client({ name: 'xclaude' })
    .onNotification('session/update', ({ params }) => {
      if (!sessionId || params.sessionId !== sessionId || closed) return;
      const u = params.update;
      if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text')
        append('agent', u.content.text);
      if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update')
        append('tool', [u.title || u.toolCallId, u.status].filter(Boolean).join(' · '));
    })
    .onRequest(
      'session/request_permission',
      ({ params }): Promise<RequestPermissionResponse> | RequestPermissionResponse => {
        if (
          !state.busy ||
          closed ||
          cancelling ||
          params.sessionId !== sessionId ||
          pending.size >= 8
        )
          return cancelled;
        const id = randomUUID();
        const choices = params.options
          .filter((o) => o.kind === 'allow_once' || o.kind === 'reject_once')
          .map((o) => ({ id: o.optionId, label: o.name }));
        const detail = JSON.stringify(
          params.toolCall.rawInput ?? params.toolCall.content ?? null,
          null,
          2,
        );
        if (detail.length > 32000) return cancelled;
        return new Promise((answer) => {
          pending.set(id, {
            question: { id, title: params.toolCall.title || 'Tool', detail, choices },
            answer,
          });
          state.revision++;
        });
      },
    )
    .connect(
      ndJsonStream(
        Writable.toWeb(child.stdin),
        Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      ),
    );
  child.once('error', stop);
  child.once('exit', stop);
  child.stdin.on('error', stop);
  void connection.closed.then(stop, stop);
  const agent = connection.agent;
  return {
    stop,
    async init() {
      const hello = await agent.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      if (hello.protocolVersion !== PROTOCOL_VERSION) throw Error('protocol');
      const created = await agent.request('session/new', { cwd: project, mcpServers: [] });
      sessionId = created.sessionId;
      deadline = Infinity;
      if (closed) throw Error('closed');
    },
    snapshot() {
      lastSeen = Date.now();
      return { ...state, questions: [...pending.values()].map((p) => p.question) };
    },
    prompt(text: string) {
      if (state.busy || !sessionId || closed) return false;
      append('user', text);
      state.busy = true;
      deadline = Date.now() + 900000;
      void agent
        .request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
        .then(
          (result) => append('status', result.stopReason),
          () => append('status', 'prompt_failed'),
        )
        .finally(() => {
          rejectAll();
          state.busy = false;
          cancelling = false;
          deadline = Infinity;
        });
      return true;
    },
    cancel() {
      if (!state.busy || cancelling) return;
      cancelling = true;
      deadline = Date.now() + 10000;
      rejectAll();
      void agent.notify('session/cancel', { sessionId }).catch(stop);
    },
    answer(id: string, choice: unknown) {
      const entry = pending.get(id);
      if (!entry || !(choice === null || entry.question.choices.some((o) => o.id === choice)))
        return false;
      pending.delete(id);
      state.revision++;
      entry.answer(
        typeof choice === 'string'
          ? { outcome: { outcome: 'selected', optionId: choice } }
          : cancelled,
      );
      return true;
    },
  };
}

export function remoteAcp(settings: Settings, scope: (req: Request) => string | null) {
  const router = Router();
  const sessions = new Map<string, ReturnType<typeof start>>();
  function available() {
    try {
      if (!isAbsolute(settings.binary) || !isAbsolute(settings.project)) return false;
      accessSync(settings.binary, constants.X_OK);
      return statSync(settings.binary).isFile() && statSync(settings.project).isDirectory();
    } catch {
      return false;
    }
  }
  router.post('/', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const owner = scope(req);
    if (!owner) {
      res.sendStatus(403);
      return;
    }
    const { action, id, text, question, choice, revision } = req.body ?? {};
    if (action === 'available') {
      res.json({ available: available() });
      return;
    }
    if (action === 'start') {
      if (!available()) {
        res.sendStatus(503);
        return;
      }
      if (sessions.size >= 4) {
        res.sendStatus(429);
        return;
      }
      const sid = randomUUID();
      const key = owner + ':' + sid;
      const session = start(sid, settings, () => sessions.delete(key));
      sessions.set(key, session);
      try {
        await session.init();
        if (scope(req) !== owner || res.destroyed) throw Error('expired');
        res.json(session.snapshot());
      } catch {
        session.stop();
        res.sendStatus(502);
      }
      return;
    }
    if (typeof id !== 'string') {
      res.sendStatus(400);
      return;
    }
    const key = owner + ':' + id;
    const session = sessions.get(key);
    if (!session) {
      res.sendStatus(404);
      return;
    }
    switch (action) {
      case 'close':
        session.stop();
        res.json({});
        return;
      case 'poll':
        if (session.snapshot().revision === revision) {
          res.status(204).end();
          return;
        }
        break;
      case 'prompt':
        if (typeof text !== 'string' || !text.trim() || text.length > 65536) {
          res.sendStatus(400);
          return;
        }
        if (!session.prompt(text)) {
          res.sendStatus(409);
          return;
        }
        break;
      case 'cancel':
        session.cancel();
        break;
      case 'answer':
        if (!session.answer(question, choice)) {
          res.sendStatus(409);
          return;
        }
        break;
      default:
        res.sendStatus(400);
        return;
    }
    res.json(session.snapshot());
  });
  return {
    router,
    closeOwner(req: Request) {
      const owner = scope(req);
      if (owner)
        for (const [key, session] of sessions) if (key.startsWith(owner + ':')) session.stop();
    },
    close: () => {
      for (const s of sessions.values()) s.stop();
      sessions.clear();
    },
  };
}
