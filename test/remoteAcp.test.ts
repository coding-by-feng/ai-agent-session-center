import { expect, it } from 'vitest';
import { resolve } from 'node:path';
import express from 'express';
import { once } from 'node:events';
import { remoteAcp } from '../server/remoteAcp.js';

it('streams through stdio, isolates authorized sessions, restricts approvals and handles cancellation and teardown', async () => {
  const app = express();
  const acp = remoteAcp(
    { binary: resolve('test/fixtures/acp-agent.cjs'), project: process.cwd() },
    (req) => req.header('owner') || null,
  );
  app.use(express.json());
  app.post('/logout', (req, res) => {
    acp.closeOwner(req);
    res.sendStatus(204);
  });
  app.use(acp.router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error();
  let id = '';
  const post = (action: string, body: object = {}, owner = 'a') =>
    fetch('http://127.0.0.1:' + addr.port, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', owner },
      body: JSON.stringify({ id, action, ...body }),
    });
  const poll = async () => {
    const res = await post('poll');
    expect(res.status).toBe(200);
    return res.json();
  };
  try {
    expect((await post('start', {}, '')).status).toBe(403);
    const started = await post('start');
    expect(started.status).toBe(200);
    id = (await started.json()).id;
    expect(id).toBeTruthy();
    expect((await post('poll', {}, 'b')).status).toBe(404);
    expect((await post('poll', { revision: 0 })).status).toBe(204);
    expect((await post('prompt', { text: 'hello' })).status).toBe(200);
    await expect.poll(async () => (await poll()).questions.length).toBe(1);
    const snapshot = await poll();
    expect(snapshot.items.map((i: { text: string }) => i.text)).toEqual([
      'hello',
      'First chunk',
      'Read project · pending',
    ]);
    const question = snapshot.questions[0].id;
    expect(snapshot.questions[0].choices).toEqual([{ id: 'yes', label: 'Allow once' }]);
    expect((await post('prompt', { text: 'again' })).status).toBe(409);
    expect((await post('answer', { question, choice: 'forever' })).status).toBe(409);
    expect((await post('answer', { question, choice: 'yes' }, 'b')).status).toBe(404);
    expect((await post('answer', { question, choice: 'yes' })).status).toBe(200);
    await expect.poll(async () => (await poll()).busy).toBe(false);
    expect((await poll()).items.at(-2).text).toBe('Allowed');
    await post('prompt', { text: 'second' });
    await expect.poll(async () => (await poll()).questions.length).toBe(1);
    await post('cancel');
    await expect.poll(async () => (await poll()).busy).toBe(false);
    expect((await poll()).questions.length).toBe(0);
    const logout = (owner: string) =>
      fetch('http://127.0.0.1:' + addr.port + '/logout', { method: 'POST', headers: { owner } });
    expect((await logout('b')).status).toBe(204);
    expect((await post('poll')).status).toBe(200);
    expect((await logout('a')).status).toBe(204);
    expect((await post('poll')).status).toBe(404);
  } finally {
    acp.close();
    server.close();
  }
});
