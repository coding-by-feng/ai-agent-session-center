// test/promptImages.test.ts — the images a prompt was sent with, kept by AASC (Dec 4 2026, server/promptImages.ts).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  imageNumbersIn,
  listPromptImages,
  savePromptImages,
  sweepPromptImages,
  __resetPromptImagesSweepForTest,
} from '../server/promptImages.js';
import { createPromptImagesRouter } from '../server/promptImagesRouter.js';

const SID = '0123abcd-0000-4000-8000-00000000abcd';
const PNG = `data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}`;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aasc-prompt-images-'));
  __resetPromptImagesSweepForTest();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const noWait = async () => undefined;

describe('promptImages', () => {
  it('reads the image numbers a prompt names, each once', () => {
    expect(imageNumbersIn('[Image #2] [Image #3] look [Image #2]')).toEqual([2, 3]);
    expect(imageNumbersIn('no images here')).toEqual([]);
  });

  it('copies each named image out of the cache and lists them back in order', async () => {
    const read = async (_id: string, n: number) => (n === 4 ? null : { name: `${n}.png`, dataUrl: PNG });
    const saved = await savePromptImages(SID, '[Image #3] [Image #1] [Image #4]', 1700, { dir, read, wait: noWait });
    expect(saved).toBe(2);
    const listed = await listPromptImages(SID, 1700, dir);
    expect(listed.map((i) => i.n)).toEqual([1, 3]);
    expect(listed[0].dataUrl).toBe(PNG);
    expect(statSync(join(dir, SID, '1700-1.png')).mode & 0o777).toBe(0o600);
    expect(await listPromptImages(SID, 1701, dir)).toEqual([]);
  });

  it('retries once for an image Claude writes a moment late', async () => {
    let calls = 0;
    const read = async () => (++calls === 1 ? null : { name: '1.png', dataUrl: PNG });
    expect(await savePromptImages(SID, '[Image #1]', 1800, { dir, read, wait: noWait })).toBe(1);
  });

  it('does nothing for a prompt without images, or a session id that is not a conversation id', async () => {
    const read = async () => ({ name: '1.png', dataUrl: PNG });
    expect(await savePromptImages(SID, 'plain', 1, { dir, read, wait: noWait })).toBe(0);
    expect(await savePromptImages('../etc', '[Image #1]', 1, { dir, read, wait: noWait })).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
    expect(await listPromptImages('../etc', 1, dir)).toEqual([]);
  });

  it('sweeps images older than 90 days', async () => {
    mkdirSync(join(dir, SID));
    const old = join(dir, SID, '5-1.png');
    writeFileSync(old, 'x');
    const longAgo = (Date.now() - 100 * 24 * 3600 * 1000) / 1000;
    utimesSync(old, longAgo, longAgo);
    await sweepPromptImages(dir);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('GET /api/sessions/:id/prompt-images answers the kept images, behind the visibility gate', async () => {
    await savePromptImages(SID, '[Image #1]', 1900, { dir, read: async () => ({ name: '1.png', dataUrl: PNG }), wait: noWait });
    const app = express();
    const gate = ((req, res, next) => (req.params.id === 'hidden' ? res.status(404).json({ error: 'Session not found' }) : next())) as express.RequestHandler;
    app.use('/api', createPromptImagesRouter(gate, dir));
    const server = createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const ok = await (await fetch(`http://127.0.0.1:${port}/api/sessions/${SID}/prompt-images?ts=1900`)).json();
      expect(ok.data.images).toHaveLength(1);
      expect((await fetch(`http://127.0.0.1:${port}/api/sessions/hidden/prompt-images?ts=1900`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${port}/api/sessions/${SID}/prompt-images?ts=abc`)).status).toBe(400);
    } finally {
      server.close();
    }
  });
});
