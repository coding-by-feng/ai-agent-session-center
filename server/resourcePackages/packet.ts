import { createHash } from 'crypto';
import { lstat, readdir, open, realpath } from 'fs/promises';
import { constants } from 'fs';
import { basename, dirname, join, relative, resolve } from 'path';
import { safeParents } from '../cloud/installFs.js';
import { isCredentialPath, isWithin, PACKAGE_SKIP } from '../fsSafe.js';
import { redactText } from '../resourceMask.js';
import { assertNoSecret } from './secretHits.js';
import { cloudPublicationBlocker } from './policy.js';
import { ALIAS_MARKER } from '../resourceAliases.js';
import { PackageManifestSchema } from '../../src/types/cloudResources.js';
import type { InternalResource } from '../resourceScanner.js';
/** Case-insensitive disks: `.GIT` or `Node_Modules` is still excluded data. */
const SKIP_FOLDED = new Set([...PACKAGE_SKIP].map((name) => name.toLowerCase()));

export interface PacketFile {
  path: string;
  content: string;
  mode: number;
  hash: string;
}
export interface TransferPacket {
  kind: 'file' | 'package';
  hash: string;
  files: PacketFile[];
  relativePath: string;
  dependencies: string[];
}
const pathExists = (p: string): Promise<boolean> =>
  lstat(p).then(
    () => true,
    () => false,
  );
export const digest = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
export function packetHash(files: PacketFile[]): string {
  return digest(
    [...files]
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map((f) => `${f.path}\0${f.hash}\0${f.mode}\n`)
      .join(''),
  );
}
/** Raw bytes stay server-side. Refuse a whole package rather than silently omit credentials or links. */
export async function readPublicationPacket(r: InternalResource): Promise<TransferPacket> {
  await safeParents(dirname(r.entry.absPath));
  const blocked = cloudPublicationBlocker(r.summary);
  if (blocked) throw new Error(blocked);
  if (
    !r.realPath ||
    !r.rootReal ||
    (await realpath(r.entry.absPath)) !== r.realPath ||
    (await realpath(r.entry.rootAbs)) !== r.rootReal ||
    !isWithin(r.rootReal, r.realPath) ||
    r.rootReal === r.realPath
  )
    throw new Error('Resource moved since the scan. Rescan before copying.');
  const kind = r.entry.kind;
  if (kind !== 'file' && kind !== 'package') throw new Error('Unsupported resource shape.');
  const files: PacketFile[] = [];
  const dependencies = new Set<string>();
  let bytes = 0;
  const walk = async (abs: string, rel: string, depth: number): Promise<void> => {
    if (depth > 12 || files.length >= 2000) throw new Error('Package exceeds the transfer limits.');
    const st = await lstat(abs);
    const expected = resolve(r.realPath!, relative(r.entry.absPath, abs));
    if ((await realpath(abs)) !== expected)
      throw new Error('Resource path changed or contains a link. Rescan.');
    if (st.isSymbolicLink())
      throw new Error('Package contains a symbolic link. Copy its owner explicitly instead.');
    if (isCredentialPath(relative(r.entry.rootAbs, abs)))
      throw new Error('Package contains a credential file; it cannot be transferred.');
    if (st.isDirectory()) {
      for (const name of (await readdir(abs)).sort()) {
        if (SKIP_FOLDED.has(name.toLowerCase()))
          throw new Error('Package contains excluded managed/config data.');
        await walk(join(abs, name), rel ? `${rel}/${name}` : name, depth + 1);
      }
      return;
    }
    if (!st.isFile()) throw new Error('Package contains a non-regular file.');
    if (st.nlink !== 1) throw new Error('Package contains a hard-link alias.');
    bytes += st.size;
    if (bytes > 64 * 1024 * 1024 || st.size > 16 * 1024 * 1024)
      throw new Error('Resource exceeds the transfer size limit.');
    const handle = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW);
    let body: Buffer;
    try {
      const opened = await handle.stat();
      if (opened.dev !== st.dev || opened.ino !== st.ino || !opened.isFile() || opened.nlink !== 1)
        throw new Error('Resource changed while reading.');
      const chunks: Buffer[] = [];
      let count = 0;
      for (;;) {
        const buffer = Buffer.alloc(65536);
        const { bytesRead } = await handle.read(buffer);
        if (!bytesRead) break;
        count += bytesRead;
        if (count > 16 * 1024 * 1024) throw new Error('Resource exceeds the transfer size limit.');
        chunks.push(buffer.subarray(0, bytesRead));
      }
      body = Buffer.concat(chunks);
      const after = await handle.stat();
      if (after.mtimeMs !== st.mtimeMs || after.size !== st.size || after.nlink !== 1)
        throw new Error('Resource changed while reading.');
    } finally {
      await handle.close();
    }
    if (body.length !== st.size) throw new Error('Resource changed while reading. Compare again.');
    if (!body.includes(0)) {
      const text = body.toString('utf8');
      if (text.includes(ALIAS_MARKER))
        throw new Error(
          'Managed alias: publish its real target and sync the notes intent instead.',
        );
      // Names the lines (masked) so the owner can find the value, or mark a false alarm "not a secret"
      // (notSecret.ts: an answer covers that exact line of this file only).
      assertNoSecret(rel || basename(abs), expected, text, redactText(text));
      for (const match of text.matchAll(
        /(?:\.\.\/)+([A-Za-z0-9_.-]+)\/(?:SKILL\.md|[^\s)"'`]*_shared[^\s)"'`]*|[^\s)"'`]+)/g,
      )) {
        const target = resolve(abs, '..', match[0]);
        // A path that doesn't exist is a broken link or prose example, not something to ship.
        if (!isWithin(r.realPath!, target) && (await pathExists(target))) dependencies.add(target);
      }
    }
    files.push({
      path: rel || basename(abs),
      content: body.toString('base64'),
      mode: st.mode & 0o111 ? 0o755 : 0o644,
      hash: digest(body),
    });
  };
  await walk(r.entry.absPath, kind === 'file' ? basename(r.entry.absPath) : '', 0);
  if (
    (await realpath(r.entry.absPath)) !== r.realPath ||
    (await realpath(r.entry.rootAbs)) !== r.rootReal
  )
    throw new Error('Resource root changed while reading.');
  if (!files.length) throw new Error('Resource has no transferable files.');
  PackageManifestSchema.parse({
    resourceId: '00000000-0000-4000-8000-000000000000',
    agent: r.summary.agent,
    kind: r.summary.type === 'instructions' ? 'instruction' : r.summary.type,
    name: r.summary.name,
    scope: 'global',
    projectId: null,
    dependencies: [],
    files: files.map((f) => ({
      path: f.path,
      sha256: f.hash,
      bytes: Buffer.from(f.content, 'base64').length,
      mode: f.mode,
    })),
  });
  return {
    kind,
    files,
    hash: packetHash(files),
    relativePath: relative(r.entry.rootAbs, r.entry.absPath).split('\\').join('/'),
    dependencies: [...dependencies],
  };
}
