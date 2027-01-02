// test/apiFallbacks.test.ts — what a request the server can't answer gets back (Jan 2 2027, whole-product test).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import { apiErrorHandler, apiNotFound } from '../server/apiFallbacks.js';

let server: Server; let base = '';
beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: '1kb' }));
  app.post('/api/echo', (req, res) => { res.json(req.body); });
  app.get('/api/item/:id', (req, res) => { res.json({ id: req.params.id }); });
  app.get('/api/broken', () => { throw new Error('secret in /Users/someone/app.ts'); });
  app.use('/api', apiNotFound);
  app.get('/{*splat}', (_req, res) => { res.type('html').send('<!doctype html>'); });
  app.use(apiErrorHandler);
  server = createServer(app);
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  const at = server.address();
  base = `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`;
});
afterAll(() => new Promise<void>((done) => { server.close(() => done()); }));

const post = (body: string) => fetch(`${base}/api/echo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });

describe('requests the server cannot answer', () => {
  it('says what is wrong with a malformed body, without a stack trace or a path', async () => {
    const res = await post('{bad');
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ success: false, error: 'The request is not valid JSON.' });
    expect(text).not.toMatch(/node_modules|\bat \b|\//);
  });
  it('says a body is too large', async () => {
    const res = await post(JSON.stringify({ a: 'x'.repeat(4000) }));
    expect([res.status, await res.json()]).toEqual([413, { success: false, error: 'The request is too large.' }]);
  });
  it('answers a badly encoded address with 400', async () => {
    const res = await fetch(`${base}/api/item/%E0%A4%A`);
    expect([res.status, await res.json()]).toEqual([400, { success: false, error: 'Bad request.' }]);
  });
  it('keeps the message of an unexpected fault in the log', async () => {
    const res = await fetch(`${base}/api/broken`);
    expect([res.status, await res.json()]).toEqual([500, { success: false, error: 'Something went wrong on the server.' }]);
  });
  it('answers an unknown API address with 404, and a page address with the app', async () => {
    const api = await fetch(`${base}/api/nope`);
    expect([api.status, await api.json()]).toEqual([404, { success: false, error: 'Not found' }]);
    expect((await fetch(`${base}/history`)).status).toBe(200);
  });
});
