// A team member's files and start folder on the owner's computer (plan Part E, Dec 20 2026).
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MEMBER_FILE_MAX_BYTES, MemberFileError, memberRead, memberStartFolder, memberWrite } from '../server/groups/memberFiles.js';
import { memberMayStart, withRealProjectPaths, type GroupGrant } from '../server/groups/groupGrants.js';

let base: string;
let root: string;
let outside: string;

const reason = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'resolved';
  } catch (err) {
    return err instanceof MemberFileError ? err.reason : `other: ${String(err)}`;
  }
};

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'aasc-member-files-')));
  root = join(base, 'app');
  outside = join(base, 'elsewhere');
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(join(root, '.ssh'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(root, 'README.md'), '# app\n');
  await writeFile(join(root, 'src', 'index.ts'), 'export {};\n');
  await writeFile(join(root, '.env'), 'TOKEN=x\n');
  await writeFile(join(root, '.ssh', 'config'), 'Host x\n');
  await writeFile(join(root, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 1, 2, 3]));
  await writeFile(join(outside, 'secret.txt'), 'not yours\n');
  await symlink(join(outside, 'secret.txt'), join(root, 'link-out.txt'));
  await symlink(outside, join(root, 'dir-out'));
  await symlink(join(root, '.env'), join(root, 'innocent.txt'));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('memberRead', () => {
  it('lists a folder without secrets or links that leave it, and reads a text file', async () => {
    const top = await memberRead(root, '');
    expect(top.kind).toBe('folder');
    const names = top.kind === 'folder' ? top.entries.map((e) => e.name) : [];
    expect(names).toEqual(expect.arrayContaining(['README.md', 'src', 'logo.png']));
    expect(names).not.toContain('.env');
    expect(names).not.toContain('.ssh');
    // Symlinks are not listed at all (neither file nor folder entries).
    expect(names).not.toContain('link-out.txt');
    expect(names).not.toContain('dir-out');
    const file = await memberRead(root, 'src/index.ts');
    expect(file).toMatchObject({ kind: 'file', path: 'src/index.ts', text: 'export {};\n' });
  });

  it('refuses traversal, absolute paths, secrets, links out, links to secrets, binaries and big files', async () => {
    expect(await reason(memberRead(root, '../elsewhere/secret.txt'))).toBe('invalid');
    expect(await reason(memberRead(root, 'src/../../elsewhere'))).toBe('invalid');
    expect(await reason(memberRead(root, '/etc/hosts'))).toBe('invalid');
    expect(await reason(memberRead(root, '.env'))).toBe('secret');
    expect(await reason(memberRead(root, '.ssh/config'))).toBe('secret');
    expect(await reason(memberRead(root, 'link-out.txt'))).toBe('invalid');
    expect(await reason(memberRead(root, 'dir-out/secret.txt'))).toBe('invalid');
    expect(await reason(memberRead(root, 'innocent.txt'))).toBe('secret');
    expect(await reason(memberRead(root, 'logo.png'))).toBe('binary');
    expect(await reason(memberRead(root, 'missing.md'))).toBe('not-found');
    await writeFile(join(root, 'big.txt'), 'a'.repeat(MEMBER_FILE_MAX_BYTES + 1));
    expect(await reason(memberRead(root, 'big.txt'))).toBe('too-large');
  });
});

describe('memberWrite', () => {
  it('replaces or creates a text file in an existing folder', async () => {
    await memberWrite(root, 'README.md', '# changed\n');
    expect(await readFile(join(root, 'README.md'), 'utf8')).toBe('# changed\n');
    await memberWrite(root, 'src/new.ts', 'export const a = 1;\n');
    expect(await readFile(join(root, 'src', 'new.ts'), 'utf8')).toBe('export const a = 1;\n');
  });

  it('never writes outside, through a link, over a secret, a folder or into a new folder', async () => {
    expect(await reason(memberWrite(root, '../elsewhere/x.txt', 'x'))).toBe('invalid');
    expect(await reason(memberWrite(root, 'dir-out/x.txt', 'x'))).toBe('invalid');
    expect(await reason(memberWrite(root, 'link-out.txt', 'x'))).toBe('not-a-file');
    expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('not yours\n');
    expect(await reason(memberWrite(root, '.env', 'x'))).toBe('secret');
    expect(await reason(memberWrite(root, '.ssh/authorized_keys', 'x'))).toBe('secret');
    expect(await reason(memberWrite(root, 'src', 'x'))).toBe('not-a-file');
    expect(await reason(memberWrite(root, 'newdir/x.txt', 'x'))).toBe('not-found');
    expect(await reason(memberWrite(root, '', 'x'))).toBe('invalid');
    expect(await reason(memberWrite(root, 'big.txt', 'a'.repeat(MEMBER_FILE_MAX_BYTES + 1)))).toBe('too-large');
  });
});

describe('memberStartFolder', () => {
  const grant = (path: string): GroupGrant => ({ groupId: 'g', scope: { kind: 'project', path }, level: 'operate', files: 'none', canStart: true });

  it('starts only in an existing folder the grant covers, compared on real paths', async () => {
    const may = (f: string) => memberMayStart([grant(root)], 'g', f);
    expect(await memberStartFolder(root, may)).toBe(root);
    expect(await memberStartFolder(join(root, 'src'), may)).toBe(join(root, 'src'));
    expect(await memberStartFolder(outside, may)).toBeNull();
    // A link inside the granted folder that leads out is judged by where it leads.
    expect(await memberStartFolder(join(root, 'dir-out'), may)).toBeNull();
    expect(await memberStartFolder(join(root, 'missing'), may)).toBeNull();
    expect(await memberStartFolder('relative/path', may)).toBeNull();
    expect(await memberStartFolder(join(root, '.ssh'), may)).toBeNull();
  });

  it('never starts in the home folder or above it, whatever the grant says', async () => {
    const all = () => true;
    expect(await memberStartFolder(homedir(), all)).toBeNull();
    expect(await memberStartFolder('/', all)).toBeNull();
  });

  it('matches a grant written through a link to the folder it names', async () => {
    const linked = join(base, 'linked-app');
    await symlink(root, linked);
    const grants = withRealProjectPaths([grant(linked)], realpathSync);
    expect(await memberStartFolder(root, (f) => memberMayStart(grants, 'g', f))).toBe(root);
    // Without resolving, the same grant would not match.
    expect(await memberStartFolder(root, (f) => memberMayStart([grant(linked)], 'g', f))).toBeNull();
  });
});
