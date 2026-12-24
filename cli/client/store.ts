/**
 * What `aasc` keeps on disk (terminal editions plan §9.2):
 *
 *   ~/.config/aasc/            0700 · $XDG_CONFIG_HOME honoured · the same path on macOS
 *   ├── servers.json           0600  the servers, never a key
 *   ├── keys/<id>.key          0600  the device key from pairing
 *   ├── keys/<id>.session      0600  the last sign-in made with that key: its session token, the
 *   │                                one address it is for, and when it ends. Never one made
 *   │                                over the home LAN; one made over Tailscale also names
 *   │                                this computer's own Tailscale address (connect.ts says why)
 *   ├── keys/<id>.checked      0600  when the server was last asked for its Tailscale address
 *   └── last-ls.json           0600  number → session id, for `aasc attach 2`
 *
 * The desktop keeps its device keys in the keychain (safeStorage). A terminal tool can't,
 * so these are 0600 files in a 0700 folder, the way ssh and gh keep theirs. Every write is
 * write-to-temp + rename, and every read goes through a Zod schema: a file that fails it is
 * an error, never a guess.
 *
 * The saved sign-in and the check time are read more leniently, because they can always be made
 * again: one that is a symlink, isn't a plain file, belongs to another user, is open to others
 * or doesn't parse is removed and read as absent. It is never trusted and never an error.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { basename, join } from 'path';
import { randomBytes, randomUUID } from 'crypto';
import { z } from 'zod';
import { isTailnetAddress } from '../../electron/remote/pairingLinkRules.js';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const SERVER_ID = /^[0-9a-f]{32}$/;

/** A server's short name: what `vps:2` and `aasc ls vps` use. No ':' so `name:ref` stays unambiguous. */
export function isValidServerName(name: string): boolean {
  return SERVER_NAME.test(name);
}

const AddressesSchema = z.object({
  lan: z.string().max(64).nullable(),
  tailnet: z.string().max(64).nullable(),
  /** A public address: dialled only over HTTPS by the server's TLS pin (Dec 24 2026). */
  public: z.string().max(64).nullable(),
});

const ServerSchema = z.object({
  name: z.string().regex(SERVER_NAME),
  id: z.string().regex(SERVER_ID),
  mode: z.enum(['paired', 'ssh']),
  /** Paired: the remote's device list entry. Not secret (it travels in every challenge). */
  deviceId: z.string().max(64).optional(),
  addresses: AddressesSchema.optional(),
  /**
   * Paired: the server's TLS pin (SHA-256 of its certificate, 64 lowercase hex) from the pairing link's `fp=` or a
   * `/paths` answer the server proved with this device's key (Dec 24 2026). Without one, only Tailscale is dialled.
   */
  tlsFingerprint: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  port: z.number().int().min(1).max(65535),
  sshTarget: z.string().max(300).optional(),
  remoteDataDir: z.string().max(1024).optional(),
  clientId: z.string().regex(/^aasc-[0-9a-f-]{36}$/),
  pairedAt: z.string().max(64),
});

export type ServerRecord = z.infer<typeof ServerSchema>;
export type NewServer = Omit<ServerRecord, 'id' | 'clientId' | 'pairedAt'>;

const ServersFileSchema = z.array(ServerSchema);

const LastLsSchema = z.array(z.object({
  n: z.number().int().min(1),
  server: z.string().regex(SERVER_NAME),
  sessionId: z.string().min(1).max(256),
}));

export type LastLsEntry = z.infer<typeof LastLsSchema>[number];

/**
 * A paired sign-in kept for the next command. `token` has the shape remoteClient's signIn accepts
 * (so it can never carry a line break into a header); `origin` and `via` are checked against the
 * server's own addresses before any use (connect.ts); `expiresAt` is epoch ms.
 *
 * `via` has no 'lan': a sign-in made over the home LAN is never kept (connect.ts). So one cannot
 * be written here, and a file that claims one (an earlier build's, or planted) fails this schema
 * and is removed unread like any other file that does.
 *
 * One made over Tailscale must also carry `self`: this computer's own Tailscale address when it
 * was made, without which it is never used (connect.ts). A Tailscale file with no `self`, or
 * with one that is not a Tailscale address, fails the schema the same way. The other two carry
 * none: one found on them is not read.
 */
const savedSignIn = {
  token: z.string().regex(/^[A-Za-z0-9_-]{16,512}$/),
  origin: z.string().min(1).max(128),
  expiresAt: z.number().int().positive(),
};
const SavedSignInSchema = z.discriminatedUnion('via', [
  z.object({ ...savedSignIn, via: z.literal('tailnet'), self: z.string().refine(isTailnetAddress) }),
  z.object({ ...savedSignIn, via: z.enum(['public', 'https']) }),
]);

export type SavedSignIn = z.infer<typeof SavedSignInSchema>;

/** `$XDG_CONFIG_HOME/aasc`, else `~/.config/aasc` (macOS too: a terminal tool, not an app). */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg ? xdg : join(env.HOME?.trim() || homedir(), '.config');
  return join(base, 'aasc');
}

export class StoreError extends Error {}

/**
 * Refuse a path that is a symlink, isn't the expected kind, or belongs to another user: a
 * planted folder or file could read the keys we write, or feed us servers we never added.
 * A missing path is fine (it's created next). `uid` is undefined where there are no uids (Windows).
 */
function checkOwned(path: string, kind: 'folder' | 'file', uid: number | undefined): void {
  let st;
  try {
    st = lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new StoreError(`${path} is a symlink. aasc keeps its keys only in a real ${kind} it owns; remove the link.`);
  }
  if (kind === 'folder' ? !st.isDirectory() : !st.isFile()) throw new StoreError(`${path} isn’t a ${kind}.`);
  if (uid !== undefined && st.uid !== uid) {
    throw new StoreError(`${path} is owned by another user. aasc won’t use it; remove it, or point XDG_CONFIG_HOME elsewhere.`);
  }
}

function ensureDir(dir: string, uid: number | undefined): void {
  checkOwned(dir, 'folder', uid);
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  checkOwned(dir, 'folder', uid);
  // mkdir's mode is masked by the umask, and an existing folder keeps its old mode.
  chmodSync(dir, DIR_MODE);
}

/** Write-to-temp + rename, 0600 from the first byte. */
function writeAtomic(file: string, contents: string): void {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, contents, { mode: FILE_MODE });
    chmodSync(tmp, FILE_MODE);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function readJson(file: string): unknown {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new StoreError(`${file} isn’t valid JSON. Fix or delete it.`);
  }
}

/** Remove a file that can be made again. A folder in its place, or no right to remove it, is left: it is still never read. */
function discard(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch { /* not ours to remove */ }
}

/**
 * The text of a file that can be made again, or null. The checks are the key's (a real file, ours,
 * closed to others), but a file that fails one is removed and read as absent instead of refused.
 */
function readDisposable(file: string, uid: number | undefined): string | null {
  let st;
  try {
    st = lstatSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  // lstat: a symlink is not a file here, whatever it points at.
  if (!st.isFile() || (uid !== undefined && st.uid !== uid) || (st.mode & 0o077) !== 0) {
    discard(file);
    return null;
  }
  return readFileSync(file, 'utf8');
}

export interface Store {
  dir: string;
  listServers(): ServerRecord[];
  getServer(name: string): ServerRecord | null;
  /** Adds a server; `deviceKey` (paired mode) goes to keys/<id>.key, never into servers.json. */
  addServer(input: NewServer, deviceKey?: string): ServerRecord;
  /** Replaces a stored server's fields (same id), e.g. a refreshed Tailscale address. */
  updateServer(record: ServerRecord): void;
  removeServer(name: string): boolean;
  readKey(id: string): string | null;
  /** The sign-in kept for a server, or null. A file that can't be trusted is removed, never read. */
  readSignIn(id: string): SavedSignIn | null;
  /** Keep a sign-in for the next command: keys/<id>.session, written like the key beside it. */
  writeSignIn(id: string, signIn: SavedSignIn): void;
  forgetSignIn(id: string): void;
  /** When this server was last asked for its addresses (epoch ms), or null: keys/<id>.checked. */
  readAddressCheck(id: string): number | null;
  writeAddressCheck(id: string, at: number): void;
  writeLastLs(entries: LastLsEntry[]): void;
  readLastLs(): LastLsEntry[];
}

/** Do two versions of a record reach the same server the same way, as the same device? */
function sameReach(a: ServerRecord, b: ServerRecord): boolean {
  const at = (s: ServerRecord): string => JSON.stringify([s.addresses?.lan ?? null, s.addresses?.tailnet ?? null, s.addresses?.public ?? null]);
  return a.port === b.port && a.deviceId === b.deviceId && at(a) === at(b);
}

export interface StoreOptions {
  /** Whose files these must be; default this process's uid. A test seam. */
  uid?: number;
}

export function createStore(dir: string = configDir(), options: StoreOptions = {}): Store {
  const uid = options.uid ?? process.getuid?.();
  const serversFile = join(dir, 'servers.json');
  const keysDir = join(dir, 'keys');
  const lastLsFile = join(dir, 'last-ls.json');
  const perServer = (id: string, suffix: string): string => {
    if (!SERVER_ID.test(id)) throw new StoreError('Invalid server id.');
    return join(keysDir, `${id}.${suffix}`);
  };
  const keyFile = (id: string): string => perServer(id, 'key');
  const signInFile = (id: string): string => perServer(id, 'session');
  const checkedFile = (id: string): string => perServer(id, 'checked');

  /**
   * Remove a server's saved sign-in, and any half-written copy of it: a command killed between
   * writeAtomic's write and its rename leaves `<id>.session.<pid>.<hex>.tmp`, which holds a token
   * as live as the real file's. Only this server's: another's may belong to a command still running.
   */
  const discardSignIn = (id: string): void => {
    const file = signInFile(id);
    discard(file);
    const prefix = `${basename(file)}.`;
    let names: string[];
    try {
      names = readdirSync(keysDir);
    } catch {
      return; // no keys folder: nothing was ever written
    }
    for (const name of names) if (name.startsWith(prefix) && name.endsWith('.tmp')) discard(join(keysDir, name));
  };

  /** Check the folder and `file` before reading `file`. */
  const checkRead = (file: string, ...folders: string[]): void => {
    for (const f of [dir, ...folders]) checkOwned(f, 'folder', uid);
    checkOwned(file, 'file', uid);
  };

  function listServers(): ServerRecord[] {
    checkRead(serversFile);
    const raw = readJson(serversFile);
    if (raw === null) return [];
    const parsed = ServersFileSchema.safeParse(raw);
    if (!parsed.success) throw new StoreError(`${serversFile} doesn’t look like aasc’s servers.json. Fix or delete it.`);
    return parsed.data;
  }

  function writeServers(list: ServerRecord[]): void {
    ensureDir(dir, uid);
    writeAtomic(serversFile, `${JSON.stringify(list, null, 2)}\n`);
  }

  return {
    dir,
    listServers,
    getServer(name) {
      return listServers().find((s) => s.name === name) ?? null;
    },
    addServer(input, deviceKey) {
      if (!isValidServerName(input.name)) {
        throw new StoreError(`"${input.name}" isn’t a usable name: 1–32 letters, digits, - or _, starting with a letter or digit.`);
      }
      const list = listServers();
      if (list.some((s) => s.name === input.name)) {
        throw new StoreError(`A server called "${input.name}" is already added. Pick another with --name, or aasc remove ${input.name}.`);
      }
      const record = ServerSchema.parse({
        ...input,
        id: randomBytes(16).toString('hex'),
        clientId: `aasc-${randomUUID()}`,
        pairedAt: new Date().toISOString(),
      });
      if (deviceKey !== undefined) {
        ensureDir(dir, uid);
        ensureDir(keysDir, uid);
        writeAtomic(keyFile(record.id), `${deviceKey}\n`);
      }
      writeServers([...list, record]);
      return record;
    },
    updateServer(record) {
      const valid = ServerSchema.parse(record);
      const list = listServers();
      const before = list.find((s) => s.id === valid.id);
      if (!before) throw new StoreError(`No server with id ${valid.id}.`);
      writeServers(list.map((s) => (s.id === valid.id ? valid : s)));
      // A sign-in belongs to the addresses, port and device it was made with.
      if (!sameReach(before, valid)) discardSignIn(valid.id);
    },
    removeServer(name) {
      const list = listServers();
      const target = list.find((s) => s.name === name);
      if (!target) return false;
      writeServers(list.filter((s) => s.id !== target.id));
      rmSync(keyFile(target.id), { force: true });
      discardSignIn(target.id);
      discard(checkedFile(target.id));
      return true;
    },
    readKey(id) {
      const file = keyFile(id);
      checkRead(file, keysDir);
      if (!existsSync(file)) return null;
      // Like ssh with a private key: refuse a key file anyone else can read.
      if ((statSync(file).mode & 0o077) !== 0) {
        throw new StoreError(`${file} is readable by other users. Run chmod 0600 on it, or remove and re-add the server.`);
      }
      const key = readFileSync(file, 'utf8').trim();
      return key || null;
    },
    readSignIn(id) {
      const file = signInFile(id);
      // The folders are held to the key's rule: a planted one is refused, not worked around.
      for (const f of [dir, keysDir]) checkOwned(f, 'folder', uid);
      const text = readDisposable(file, uid);
      if (text === null) return null;
      let raw: unknown = null;
      try { raw = JSON.parse(text); } catch { raw = null; }
      const parsed = SavedSignInSchema.safeParse(raw);
      if (parsed.success) return parsed.data;
      discard(file);
      return null;
    },
    writeSignIn(id, signIn) {
      const file = signInFile(id);
      const contents = `${JSON.stringify(SavedSignInSchema.parse(signIn))}\n`;
      ensureDir(dir, uid);
      ensureDir(keysDir, uid);
      // Temp file + rename, like the key: a link planted at this path is replaced, never written through.
      writeAtomic(file, contents);
    },
    forgetSignIn(id) {
      discardSignIn(id);
    },
    readAddressCheck(id) {
      const file = checkedFile(id);
      for (const f of [dir, keysDir]) checkOwned(f, 'folder', uid);
      const text = readDisposable(file, uid)?.trim() ?? null;
      if (text === null) return null;
      if (/^\d{1,16}$/.test(text)) return Number(text);
      discard(file);
      return null;
    },
    writeAddressCheck(id, at) {
      const file = checkedFile(id);
      const contents = `${z.number().int().nonnegative().parse(at)}\n`;
      ensureDir(dir, uid);
      ensureDir(keysDir, uid);
      writeAtomic(file, contents);
    },
    writeLastLs(entries) {
      ensureDir(dir, uid);
      writeAtomic(lastLsFile, `${JSON.stringify(LastLsSchema.parse(entries))}\n`);
    },
    readLastLs() {
      checkRead(lastLsFile);
      const raw = readJson(lastLsFile);
      const parsed = LastLsSchema.safeParse(raw ?? []);
      return parsed.success ? parsed.data : [];
    },
  };
}
