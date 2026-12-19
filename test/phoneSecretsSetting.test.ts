// test/phoneSecretsSetting.test.ts — "Show secret files on my phones" (Dec 18 2026, by request). Off (the default), a
// paired phone sees that an agent touched a secret file but not its content (AASC-41); on, the chat and Changes reach
// the phone whole. Only this Mac reads or changes the switch. Synthetic transcripts in temp dirs.
import { mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import { createChatRouter } from '../server/chat/chatRouter.js';
import { resetTranscriptLocatorCache } from '../server/chat/transcriptLocator.js';
import { HIDDEN_ON_PHONES } from '../server/mobile/phoneChatFilter.js';
import { createPhoneProfile, phoneRuleFor } from '../server/mobile/phoneProfile.js';
import {
  _resetShowSecretsOnPhonesForTests, createPhoneSecretsRouter, isShowSecretsOnPhonesOn, setShowSecretsOnPhones,
} from '../server/mobile/phoneSecretsSetting.js';
import type { ChatPage } from '../src/types/chat.js';
import { claude, tempDir, writeJsonl } from './chatFixtures.js';

const PHONE = { 'X-Test-Phone': '1' };
let tmp = '';
let claudeDir = '';
let server: Server;
let base = '';
const saved: Record<string, string | undefined> = {};
const sessions = new Map<string, Record<string, unknown>>();

beforeAll(async () => {
  saved.HOME = process.env.HOME;
  saved.AASC_PHONE_SECRETS_FILE = process.env.AASC_PHONE_SECRETS_FILE;
  tmp = realpathSync(tempDir('aasc-phone-secrets-'));
  process.env.HOME = join(tmp, 'home');
  process.env.AASC_PHONE_SECRETS_FILE = join(tmp, 'data', 'phone-secrets.json');
  claudeDir = join(tmp, 'home', '.claude', 'projects', '-proj');
  mkdirSync(claudeDir, { recursive: true });
  const app = express();
  app.use(express.json());
  app.use('/api', createPhoneProfile({
    phoneOf: (req) => (req.headers['x-test-phone'] === '1' ? 'dev-phone-test' : null),
    sharedProjectPaths: () => [],
    knownProjectPaths: () => [],
    isOpsTerminal: () => false,
    isSharedSession: () => true,
    sessionOfTerminal: () => null,
    terminalOfSession: () => null,
    foregroundProcess: () => null,
    home: join(tmp, 'home'),
  }), createChatRouter({ getSession: (id) => (sessions.get(id) as never) ?? null }),
  createPhoneSecretsRouter((req) => req.headers['x-test-remote'] !== '1'));
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (addr && typeof addr === 'object') base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  _resetShowSecretsOnPhonesForTests();
  rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  resetTranscriptLocatorCache();
  rmSync(join(tmp, 'data'), { recursive: true, force: true });
  _resetShowSecretsOnPhonesForTests();
});

let n = 0;
function readOfEnv(): string {
  const id = `ps-${n++}`;
  const file = writeJsonl(join(claudeDir, `${id}.jsonl`), [
    claude.user('show me the env'),
    claude.call('t1', 'Read', { file_path: '/proj/.env' }),
    claude.result('t1', 'API_KEY=sk-live-123'),
    claude.call('t2', 'Bash', { command: 'cat ~/.ssh/config' }),
    claude.result('t2', 'Host box'),
  ]);
  sessions.set(id, { sessionId: id, cliSource: 'claude', projectPath: '/proj', transcriptPath: file, remoteVisible: true });
  return id;
}

async function chat(id: string): Promise<ChatPage> {
  const res = await fetch(`${base}/api/sessions/${id}/chat`, { headers: PHONE });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: ChatPage }).data;
}

describe('Show secret files on my phones', () => {
  it('is off by default: the phone gets no secret content', async () => {
    expect(isShowSecretsOnPhonesOn()).toBe(false);
    const page = await chat(readOfEnv());
    const text = JSON.stringify(page);
    expect(text).not.toContain('sk-live-123');
    expect(text).toContain(HIDDEN_ON_PHONES);
  });

  it('on, the phone gets the chat as the Mac does', async () => {
    setShowSecretsOnPhones(true);
    const page = await chat(readOfEnv());
    const text = JSON.stringify(page);
    expect(text).toContain('sk-live-123');
    expect(text).toContain('cat ~/.ssh/config');
    expect(text).not.toContain(HIDDEN_ON_PHONES);
    expect(text).not.toContain('"redacted":true');
  });

  it('is saved, and only this Mac reads or changes it', async () => {
    const put = (body: unknown, headers: Record<string, string> = {}) => fetch(`${base}/api/phone-secrets`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    expect((await put({ showSecretsOnPhones: true }, { 'X-Test-Remote': '1' })).status).toBe(404);
    expect((await fetch(`${base}/api/phone-secrets`, { headers: { 'X-Test-Remote': '1' } })).status).toBe(404);
    expect((await put({ showSecretsOnPhones: 'yes' })).status).toBe(400);
    expect(isShowSecretsOnPhonesOn()).toBe(false);

    expect((await put({ showSecretsOnPhones: true })).status).toBe(200);
    expect(JSON.parse(readFileSync(process.env.AASC_PHONE_SECRETS_FILE as string, 'utf8'))).toEqual({ showSecretsOnPhones: true });
    _resetShowSecretsOnPhonesForTests();
    expect(isShowSecretsOnPhonesOn()).toBe(true);
    expect(await (await fetch(`${base}/api/phone-secrets`)).json()).toEqual({ ok: true, showSecretsOnPhones: true });
  });
});

describe('the switch is never a phone route', () => {
  it('has no rule in the phone allow-list, by any method', () => {
    for (const m of ['GET', 'PUT', 'POST']) expect(phoneRuleFor(m, '/phone-secrets')).toBeNull();
  });

  it('a paired phone gets a 404 and the setting stays off', async () => {
    const res = await fetch(`${base}/api/phone-secrets`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', ...PHONE }, body: JSON.stringify({ showSecretsOnPhones: true }),
    });
    expect(res.status).toBe(404);
    expect(isShowSecretsOnPhonesOn()).toBe(false);
  });
});
