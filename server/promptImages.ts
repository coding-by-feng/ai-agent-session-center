// promptImages.ts — the images a prompt was sent with, kept by AASC (Dec 4 2026).
//
// A Claude prompt with pasted or queued images reaches the hook as text with `[Image #N]` placeholders; the images
// themselves sit only in Claude Code's temporary cache (claudeImageCache.ts), which it clears. When a prompt is
// recorded (sessionStore → insertFullPrompt), each referenced image is copied here, under
// `<data>/prompt-images/<sessionId>/<timestamp>-<n>.<ext>`, so the queue's History → Sent tab can show it and
// "Queue again" can send it again. Files older than RETAIN_DAYS are swept (at most hourly, on a save).

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import log from './logger.js';
import { readClaudeImage } from './claudeImageCache.js';

const __dirnameHere = dirname(fileURLToPath(import.meta.url));
/** Mirrors db.ts / noteMedia.ts: packaged Electron sets APP_USER_DATA, dev and npm fall back to ./data. */
const DATA_DIR = process.env.APP_USER_DATA
  ? join(process.env.APP_USER_DATA, 'data')
  : join(__dirnameHere, '..', 'data');
export const PROMPT_IMAGES_DIR = process.env.AASC_PROMPT_IMAGES_DIR || join(DATA_DIR, 'prompt-images');

/** At most this many images are kept per prompt. */
export const MAX_IMAGES_PER_PROMPT = 20;
export const RETAIN_DAYS = 90;
/** Claude may write a pasted image a moment after the prompt's hook: one retry after this. */
export const RETRY_MS = 1500;
const SWEEP_EVERY_MS = 60 * 60 * 1000;

const SESSION_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MIME_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const EXT_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

export interface PromptImage {
  n: number;
  name: string;
  dataUrl: string;
}

export interface PromptImageDeps {
  dir?: string;
  read?: (sessionId: string, n: number) => Promise<{ name: string; dataUrl: string } | null>;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** The image numbers a prompt names (`[Image #2]`), in order, each once. */
export function imageNumbersIn(text: string): number[] {
  const seen = new Set<number>();
  for (const m of text.matchAll(/\[Image #(\d{1,4})\]/g)) {
    const n = Number(m[1]);
    if (n >= 1) seen.add(n);
    if (seen.size >= MAX_IMAGES_PER_PROMPT) break;
  }
  return [...seen];
}

const validKey = (sessionId: string, timestamp: number): boolean =>
  SESSION_RE.test(sessionId) && Number.isSafeInteger(timestamp) && timestamp > 0;

let lastSweep = 0;

/** Delete prompt images older than RETAIN_DAYS. Never throws. */
export async function sweepPromptImages(dir = PROMPT_IMAGES_DIR, now = Date.now()): Promise<void> {
  const cutoff = now - RETAIN_DAYS * 24 * 60 * 60 * 1000;
  try {
    for (const session of await readdir(dir)) {
      const sdir = join(dir, session);
      const files = await readdir(sdir).catch(() => [] as string[]);
      let left = files.length;
      for (const f of files) {
        const info = await stat(join(sdir, f)).catch(() => null);
        if (info && info.mtimeMs < cutoff) {
          await rm(join(sdir, f), { force: true });
          left--;
        }
      }
      if (left === 0) await rm(sdir, { recursive: true, force: true });
    }
  } catch {
    // No folder yet.
  }
}

/**
 * Copy the images `text` names from Claude's cache into AASC's folder. Fire and forget: never throws, and a prompt
 * with no placeholders (or not a Claude conversation id) does nothing.
 */
export async function savePromptImages(sessionId: string, text: string, timestamp: number, deps: PromptImageDeps = {}): Promise<number> {
  const numbers = imageNumbersIn(text);
  if (numbers.length === 0 || !validKey(sessionId, timestamp)) return 0;
  const dir = join(deps.dir ?? PROMPT_IMAGES_DIR, sessionId);
  const read = deps.read ?? ((id: string, n: number) => readClaudeImage(id, n));
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let saved = 0;
  try {
    await mkdir(dir, { recursive: true });
    let missing: number[] = [];
    const write = async (n: number): Promise<boolean> => {
      const image = await read(sessionId, n);
      const m = image ? /^data:(image\/[a-z]+);base64,(.+)$/.exec(image.dataUrl) : null;
      const ext = m ? MIME_EXT[m[1]] : undefined;
      if (!m || !ext) return false;
      const target = join(dir, `${timestamp}-${n}.${ext}`);
      const tmp = `${target}.${process.pid}.tmp`;
      await writeFile(tmp, Buffer.from(m[2], 'base64'), { mode: 0o600 });
      await rename(tmp, target);
      saved++;
      return true;
    };
    for (const n of numbers) if (!(await write(n))) missing = [...missing, n];
    if (missing.length > 0) {
      await wait(RETRY_MS);
      for (const n of missing) await write(n);
    }
  } catch (err) {
    log.warn('prompt-images', `Saving a prompt's images failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const now = (deps.now ?? Date.now)();
  if (now - lastSweep > SWEEP_EVERY_MS) {
    lastSweep = now;
    void sweepPromptImages(deps.dir ?? PROMPT_IMAGES_DIR, now);
  }
  return saved;
}

/** The images AASC kept for one prompt, by image number. Empty when there are none. */
export async function listPromptImages(sessionId: string, timestamp: number, dir = PROMPT_IMAGES_DIR): Promise<PromptImage[]> {
  if (!validKey(sessionId, timestamp)) return [];
  const sdir = join(dir, sessionId);
  const files = await readdir(sdir).catch(() => [] as string[]);
  const out: PromptImage[] = [];
  for (const f of files) {
    const m = new RegExp(`^${timestamp}-(\\d{1,4})\\.(png|jpg|gif|webp)$`).exec(f);
    if (!m) continue;
    try {
      const bytes = await readFile(join(sdir, f));
      out.push({ n: Number(m[1]), name: f, dataUrl: `data:${EXT_MIME[m[2]]};base64,${bytes.toString('base64')}` });
    } catch {
      // Swept meanwhile.
    }
  }
  return out.sort((a, b) => a.n - b.n);
}

/** For tests. */
export function __resetPromptImagesSweepForTest(): void {
  lastSweep = 0;
}
