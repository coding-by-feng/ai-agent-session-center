// phoneSecretsSetting.ts — "Show secret files on my phones" (Dec 18 2026, by request).
//
// Off by default: a paired phone sees that an agent read or edited a secret file (.env, ~/.ssh/…), but not
// what was in it (phoneChatFilter.ts, AASC-41). The owner can turn that off for their own phones: then the
// chat, its Changes and the transcripts reach a phone as they reach this Mac. It covers what the agents did,
// not the project browser, which still refuses a secret file (homeFolders.ts). Only this Mac may change it.
//
// Saved in its own small file beside server-config.json, written atomically (like shareDefault.ts).

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Router, type Request, type Response } from 'express';
import { dirname, join } from 'node:path';
import { databaseDirectory } from '../dbPaths.js';
import log from '../logger.js';

function settingFile(): string {
  if (process.env.AASC_PHONE_SECRETS_FILE) return process.env.AASC_PHONE_SECRETS_FILE;
  return process.env.APP_USER_DATA
    ? join(process.env.APP_USER_DATA, 'phone-secrets.json')
    // The repository's data/ (resolved in server/, so it holds in the bundle too).
    : join(databaseDirectory(), 'phone-secrets.json');
}

let cached: boolean | null = null;

/** Do paired phones see secret files' content in the chat? Read from its file once, then kept in memory. */
export function isShowSecretsOnPhonesOn(): boolean {
  if (cached === null) {
    try {
      cached = (JSON.parse(readFileSync(settingFile(), 'utf8')) as { showSecretsOnPhones?: unknown }).showSecretsOnPhones === true;
    } catch {
      cached = false;
    }
  }
  return cached;
}

/** Turn it on or off and save it (temp file, then rename). */
export function setShowSecretsOnPhones(on: boolean): void {
  const file = settingFile();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ showSecretsOnPhones: on })}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  cached = on;
}

/** Test seam: forget the cached value so the next read goes to the file. */
export function _resetShowSecretsOnPhonesForTests(): void {
  cached = null;
}


/** `GET|PUT /phone-secrets` `{ showSecretsOnPhones }`: this Mac only; any other device gets a 404. */
export function createPhoneSecretsRouter(isLocal: (req: Request) => boolean, onChange?: (on: boolean) => void): Router {
  const router = Router();
  router.get('/phone-secrets', (req: Request, res: Response) => {
    if (!isLocal(req)) { res.status(404).json({ error: 'Not found' }); return; }
    res.json({ ok: true, showSecretsOnPhones: isShowSecretsOnPhonesOn() });
  });
  router.put('/phone-secrets', (req: Request, res: Response) => {
    if (!isLocal(req)) { res.status(404).json({ error: 'Not found' }); return; }
    const on = (req.body as { showSecretsOnPhones?: unknown } | undefined)?.showSecretsOnPhones;
    if (typeof on !== 'boolean') { res.status(400).json({ error: 'showSecretsOnPhones must be true or false' }); return; }
    try {
      setShowSecretsOnPhones(on);
    } catch (err) {
      log.error('mobile', `Saving the show-secrets-on-phones setting failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ error: 'Could not save the setting' });
      return;
    }
    onChange?.(on);
    res.json({ ok: true, showSecretsOnPhones: on });
  });
  return router;
}
