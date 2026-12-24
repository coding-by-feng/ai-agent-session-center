// cliAccounts.ts — which account each agent CLI is signed in to on this machine, and the open Claude sessions that
// belong to another one (Dec 24 2026). Such a session sends nothing until somebody chooses its account.
//
// Claude keeps its account in ~/.claude.json and writes a `session-owner` line into every transcript, again and again:
// in 60 transcripts of up to 465 MB the last one was within 41 KB of the end. Codex keeps the address in the id token of
// auth.json; its sessions don't name an owner. Only the address leaves this file: never a token, never an account id.

import { open, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import type { Session } from '../src/types/session.js';
import { SESSION_STATUS } from './constants.js';
import { globalRootPaths } from './resourceRoots.js';

/** How much of a transcript's end is searched for its owner. */
const OWNER_TAIL_BYTES = 256 * 1024;
const MAX_REMEMBERED = 400;
/** A config file past this is not read. */
const MAX_CONFIG_BYTES = 32 * 1024 * 1024;

const ClaudeConfig = z.object({ oauthAccount: z.object({ accountUuid: z.string(), emailAddress: z.string().optional() }) });
const CodexAuth = z.object({ tokens: z.object({ id_token: z.string() }) });
const Email = z.object({ email: z.string().max(320) });
const Owner = z.object({ type: z.literal('session-owner'), accountUuid: z.string() });

export interface ClaudeAccount {
  id: string;
  email: string | null;
}

const paths = () => globalRootPaths(process.env, homedir());

async function readJson(file: string): Promise<unknown> {
  try {
    if ((await stat(file)).size > MAX_CONFIG_BYTES) return null;
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

/** Null when Claude is signed out, or signed in without an account (an API key). */
export async function claudeAccount(file = paths().claudeConfigJson): Promise<ClaudeAccount | null> {
  const parsed = ClaudeConfig.safeParse(await readJson(file));
  if (!parsed.success) return null;
  const { accountUuid, emailAddress } = parsed.data.oauthAccount;
  return { id: accountUuid, email: emailAddress ?? null };
}

/** The address Codex is signed in with, read from its id token's middle part. */
export async function codexEmail(file = join(paths().codexRoot, 'auth.json')): Promise<string | null> {
  const parsed = CodexAuth.safeParse(await readJson(file));
  if (!parsed.success) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(parsed.data.tokens.id_token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    const email = Email.safeParse(claims);
    return email.success ? email.data.email : null;
  } catch {
    return null;
  }
}

function lastOwnerIn(text: string): string | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes('"session-owner"')) continue;
    try {
      const owner = Owner.safeParse(JSON.parse(lines[i]));
      if (owner.success) return owner.data.accountUuid;
    } catch {
      // The first line of the tail is cut, and the last may still be being written.
    }
  }
  return null;
}

/** Reads transcripts' owners, once per change of the file. */
export function createOwnerReader(): (transcript: string) => Promise<string | null> {
  const known = new Map<string, { size: number; mtimeMs: number; owner: string | null }>();
  return async (transcript) => {
    try {
      const { size, mtimeMs } = await stat(transcript);
      const seen = known.get(transcript);
      if (seen && seen.size === size && seen.mtimeMs === mtimeMs) return seen.owner;
      const file = await open(transcript, 'r');
      try {
        const length = Math.min(size, OWNER_TAIL_BYTES);
        const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, size - length);
        const owner = lastOwnerIn(buffer.subarray(0, bytesRead).toString('utf8'));
        if (known.size >= MAX_REMEMBERED) known.clear();
        known.set(transcript, { size, mtimeMs, owner });
        return owner;
      } finally {
        await file.close();
      }
    } catch {
      return null;
    }
  };
}

const isOpenClaude = (s: Session): boolean =>
  !!s.terminalId && !!s.transcriptPath && s.status !== SESSION_STATUS.ENDED && (s.cliSource ?? 'claude').toLowerCase() === 'claude';

/** The open Claude sessions whose conversation belongs to an account other than `current`. */
export async function sessionsOfOtherAccounts(
  sessions: readonly Session[], current: ClaudeAccount | null, ownerOf: (transcript: string) => Promise<string | null>,
): Promise<string[]> {
  if (!current) return [];
  const owners = await Promise.all(sessions.filter(isOpenClaude).map(async (s) => ({ id: s.sessionId, owner: await ownerOf(s.transcriptPath!) })));
  return owners.filter(({ owner }) => owner !== null && owner !== current.id).map(({ id }) => id);
}
