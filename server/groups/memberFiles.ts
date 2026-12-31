/**
 * @module memberFiles
 * What a team member may do with files and new sessions on this computer (Dec 20 2026, device-parity plan Part E:
 * "Files (none, read, write) and 'can start sessions' are separate switches"). Peer Control's member routes call these
 * after the grant said yes; nothing here decides who may.
 *
 * Files live under one session's project folder, never above it:
 *   - every path is relative, `..`-free and resolved to its real (symlink-free) path inside the real root
 *     (fsSafe `resolveWithin`); a symlink that leads out is refused;
 *   - a credential or secret-looking path (`.env`, keys, `.ssh/`, databases…) is neither listed nor read nor written;
 *   - AASC's own data (its levels, password hash and owner token), the home folder itself, `~/Library` and the home
 *     folder's hidden folders are out of reach whatever session works there, as for the Files tab (fileRoots.ts): a
 *     computer could otherwise raise its own level by writing peer-control.json (security review, Dec 31 2026);
 *   - reads are text only, at most MEMBER_FILE_MAX_BYTES; a folder lists at most MEMBER_LIST_MAX entries;
 *   - a write replaces or creates one text file in a folder that already exists, through a temp file + rename, and
 *     never follows a symlink at the target.
 * A new session starts in a folder its grant covers (`memberMayStart`, compared on real paths), never the home folder
 * itself (Full control: that too), never in AASC's own data, with a fixed agent command: no startup command, no flags.
 */
import { lstat, readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { isCredentialPath, isProbablyBinary, isWithin, PathSafetyError, resolveWithin } from '../fsSafe.js';
import { pathLooksSecret } from '../mobile/secretPaths.js';
import { peerControlDataDir } from '../peerControl/records.js';

/** Half the peer client's 2 MB answer cap (PEER_MAX_BYTES), so a file still fits once JSON-escaped. */
export const MEMBER_FILE_MAX_BYTES = 512 * 1024;
export const MEMBER_LIST_MAX = 500;
export const MEMBER_AGENTS = ['claude', 'codex'] as const;
export type MemberAgent = (typeof MEMBER_AGENTS)[number];

export type MemberFileRefusal = 'invalid' | 'not-found' | 'secret' | 'too-large' | 'binary' | 'not-a-file';
export class MemberFileError extends Error {
  constructor(readonly reason: MemberFileRefusal) {
    super(reason);
  }
}

export type MemberFileView =
  | { kind: 'folder'; path: string; entries: Array<{ name: string; kind: 'file' | 'folder'; size: number | null }>; truncated: boolean }
  | { kind: 'file'; path: string; text: string; size: number };

/** AASC's data folder, wherever this server keeps it, by its real path. */
const dataFolder = async (): Promise<string> => {
  const dir = peerControlDataDir();
  return realpath(dir).catch(() => dir);
};

/** Is this real path one no session's folder opens to another computer? */
async function offLimits(real: string): Promise<boolean> {
  const home = await realpath(homedir()).catch(() => homedir());
  if (isWithin(real, home)) return true;
  if (isWithin(home, real)) {
    const top = relative(home, real).split(sep)[0].toLowerCase();
    if (top.startsWith('.') || top === 'library') return true;
  }
  return isWithin(await dataFolder(), real);
}

const secret = (rel: string): boolean => rel !== '' && (isCredentialPath(rel) || pathLooksSecret(rel));

function cleanRel(rel: unknown): string {
  if (rel === undefined || rel === null || rel === '' || rel === '.') return '';
  if (typeof rel !== 'string' || rel.length > 1024 || rel.includes('\0')) throw new MemberFileError('invalid');
  const trimmed = rel.replace(/^\.\/+/, '').replace(/\/+$/, '');
  if (trimmed.startsWith('/') || trimmed.split(/[\\/]+/).some((s) => s === '..')) throw new MemberFileError('invalid');
  return trimmed;
}

async function resolve(root: string, rel: string): Promise<{ realRoot: string; target: string }> {
  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    throw new MemberFileError('not-found');
  }
  if (await offLimits(realRoot)) throw new MemberFileError('not-found');
  if (rel === '') return { realRoot, target: realRoot };
  let target: string;
  try {
    target = await resolveWithin(realRoot, rel);
  } catch (err) {
    throw new MemberFileError(err instanceof PathSafetyError && err.reason === 'not-found' ? 'not-found' : 'invalid');
  }
  if (await offLimits(target)) throw new MemberFileError('not-found');
  return { realRoot, target };
}

/** A folder's entries, or a text file's contents, under `root` (a session's project folder). */
export async function memberRead(root: string, relRaw: unknown): Promise<MemberFileView> {
  const rel = cleanRel(relRaw);
  if (secret(rel)) throw new MemberFileError('secret');
  const { realRoot, target } = await resolve(root, rel);
  // The real path is judged too: a harmless name may be a link to a secret one inside the folder.
  if (secret(relative(realRoot, target))) throw new MemberFileError('secret');
  const info = await stat(target);
  if (info.isDirectory()) {
    const names = (await readdir(target, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    const entries: Extract<MemberFileView, { kind: 'folder' }>['entries'] = [];
    let truncated = false;
    for (const d of names) {
      const childRel = rel ? `${rel}/${d.name}` : d.name;
      if (secret(childRel) || !(d.isFile() || d.isDirectory())) continue;
      if (entries.length >= MEMBER_LIST_MAX) {
        truncated = true;
        break;
      }
      const size = d.isFile() ? await stat(join(target, d.name)).then((s) => s.size, () => null) : null;
      entries.push({ name: d.name, kind: d.isDirectory() ? 'folder' : 'file', size });
    }
    return { kind: 'folder', path: rel, entries, truncated };
  }
  if (!info.isFile()) throw new MemberFileError('not-a-file');
  if (info.size > MEMBER_FILE_MAX_BYTES) throw new MemberFileError('too-large');
  const buf = await readFile(target);
  if (isProbablyBinary(buf)) throw new MemberFileError('binary');
  return { kind: 'file', path: rel, text: buf.toString('utf8'), size: info.size };
}

/** Replace or create one text file under `root`, in a folder that exists there. */
export async function memberWrite(root: string, relRaw: unknown, text: unknown): Promise<{ path: string; size: number }> {
  const rel = cleanRel(relRaw);
  if (rel === '' || secret(rel)) throw new MemberFileError(rel === '' ? 'invalid' : 'secret');
  if (typeof text !== 'string') throw new MemberFileError('invalid');
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MEMBER_FILE_MAX_BYTES) throw new MemberFileError('too-large');
  const parentRel = dirname(rel) === '.' ? '' : dirname(rel);
  const { realRoot, target: parent } = await resolve(root, parentRel);
  if (!(await stat(parent)).isDirectory()) throw new MemberFileError('not-a-file');
  const target = join(parent, basename(rel));
  if (!isWithin(realRoot, target) || secret(relative(realRoot, target))) throw new MemberFileError('secret');
  const existing = await lstat(target).catch(() => null);
  // Never through a link (it could lead out of the folder), never over a folder.
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) throw new MemberFileError('not-a-file');
  const tmp = `${target}.aasc-${process.pid}-${Date.now()}.tmp`;
  await writeFile(tmp, text, { flag: 'wx', mode: existing ? existing.mode & 0o777 : 0o644 });
  await rename(tmp, target);
  return { path: rel, size: bytes };
}

/**
 * The real folder a member may start a session in (`~/…` is this computer's home), or null: it exists, is a folder, is not the home folder or above
 * it (`homeToo`, Full control: the home folder is allowed), isn't AASC's own data, looks secret nowhere, and `mayStart` (the grant)
 * says yes for its real path.
 */
export async function memberStartFolder(folder: unknown, mayStart: (realFolder: string) => boolean, homeToo = false): Promise<string | null> {
  if (typeof folder !== 'string' || folder.length > 4096 || folder.includes('\0')) return null;
  const asked = /^~(\/|$)/.test(folder) ? homedir() + folder.slice(1) : folder;
  if (!asked.startsWith('/')) return null;
  let real: string;
  try {
    real = await realpath(asked);
    if (!(await stat(real)).isDirectory()) return null;
  } catch {
    return null;
  }
  const home = await realpath(homedir()).catch(() => homedir());
  if (real === '/' || (real === home ? !homeToo : isWithin(real, home))) return null;
  if (isWithin(await dataFolder(), real)) return null;
  if (pathLooksSecret(real) || real.split(sep).some((s) => CREDENTIAL_SEGMENT.test(s))) return null;
  return mayStart(real) ? real : null;
}
const CREDENTIAL_SEGMENT = /^\.(ssh|gnupg|aws|kube)$/;
