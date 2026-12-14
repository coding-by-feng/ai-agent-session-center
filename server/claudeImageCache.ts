/**
 * @module claudeImageCache
 * The picture behind an `[Image #N]` in Claude Code's input box. Claude (2.1.333) writes each image it is given,
 * when it is given it, to `<tmp>/claude-<uid>/<project>/<conversation>/images/<N>.<ext>`, N being the number it
 * shows. That names the image exactly, however it got there: AASC's paste, Claude's own Ctrl+V, a dropped file.
 */
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
/** One image's cap; the queue box then applies its own. */
const MAX_BYTES = 6 * 1024 * 1024;
/** A conversation id, so it can only name a folder. */
const ID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function claudeTempRoot(): string {
  if (process.platform === 'win32') return join(tmpdir(), 'claude');
  return join(process.env.CLAUDE_CODE_TMPDIR || '/tmp', `claude-${process.getuid?.() ?? 0}`);
}

/** Image `n` of a conversation, or null when Claude keeps none. Only a regular file of this user's, never through a link. */
export async function readClaudeImage(
  conversationId: string,
  n: number,
  root: string = claudeTempRoot(),
): Promise<{ name: string; dataUrl: string } | null> {
  if (!ID_RE.test(conversationId) || !Number.isInteger(n) || n < 1) return null;
  try {
    const base = await realpath(root);
    const uid = process.getuid?.();
    const found: { path: string; name: string; mime: string; mtimeMs: number }[] = [];
    for (const project of await readdir(base)) {
      const dir = join(base, project, conversationId, 'images');
      // A link anywhere below the root makes the real path another one.
      if ((await realpath(dir).catch(() => null)) !== dir) continue;
      for (const ext of Object.keys(MIME)) {
        const path = join(dir, `${n}.${ext}`);
        const info = await lstat(path).catch(() => null);
        if (!info?.isFile() || info.size > MAX_BYTES || (uid !== undefined && info.uid !== uid)) continue;
        found.push({ path, name: `${n}.${ext}`, mime: MIME[ext], mtimeMs: info.mtimeMs });
      }
    }
    // A number reused under another type: the last one written is the one shown.
    const newest = [...found].sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
    if (!newest) return null;
    return { name: newest.name, dataUrl: `data:${newest.mime};base64,${(await readFile(newest.path)).toString('base64')}` };
  } catch {
    return null;
  }
}
