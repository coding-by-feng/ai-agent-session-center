// Dec 14 2026: the Reader linked `ai-video/…/x.mp4` from a message that said "All paths are under
// ~/notes/ai/" against the session folder, where it isn't: all three chooser actions failed.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { resetFileRefCacheForTest } from '@/lib/fileRefResolve';
import ChatMarkdown from './items/ChatMarkdown';
import { FileLinkContext, type OpenFileOptions } from './fileLinkContext';

const ROOT = '/Users/me/proj';
const onMac: Record<string, string> = { '~/notes/ai/ai-video/x.mp4': '/Users/me/notes/ai/ai-video/x.mp4' };
let open: ReturnType<typeof vi.fn<(p: string, o?: OpenFileOptions) => void>>;

beforeEach(() => {
  resetFileRefCacheForTest();
  open = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo) => {
    const url = new URL(String(input), 'http://x');
    const path = url.searchParams.get('path') ?? '';
    if (url.pathname === '/api/files/resolve' && onMac[path]) return new Response(JSON.stringify({ absolute: onMac[path], kind: 'file' }), { status: 200 });
    return new Response(JSON.stringify({ error: 'Path does not exist' }), { status: 404 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const draw = (text: string, openOutside = true) =>
  render(<FileLinkContext.Provider value={{ projectPath: ROOT, open, openOutside }}><ChatMarkdown text={text} /></FileLinkContext.Provider>);

describe('a relative path in a message that names a folder', () => {
  it('opens the file under that folder, outside the project', async () => {
    draw('All paths are under `~/notes/ai/`.\n\n- **Video:** `ai-video/x.mp4`');
    await waitFor(() => expect(screen.getByText('ai-video/x.mp4').closest('a')).toHaveAttribute('data-file-link', '/Users/me/notes/ai/ai-video/x.mp4'));
    fireEvent.click(screen.getByText('ai-video/x.mp4'));
    expect(open).toHaveBeenCalledWith('/Users/me/notes/ai/ai-video/x.mp4', expect.objectContaining({ outside: true }));
  });

  it('keeps the session-folder target when the file is not under the named folder', async () => {
    draw('All paths are under `~/notes/ai/`.\n\n- `docs/plan.md`');
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    fireEvent.click(screen.getByText('docs/plan.md'));
    expect(open).toHaveBeenCalledWith('/docs/plan.md', expect.not.objectContaining({ outside: true }));
  });

  it('asks nothing when the message names no folder', () => {
    draw('See `docs/plan.md`.');
    expect(screen.getByText('docs/plan.md').closest('a')).toHaveAttribute('data-file-link', '/docs/plan.md');
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it('on a phone (no outside files) keeps the session-folder target, still a link', async () => {
    draw('All paths are under `~/notes/ai/`.\n\n- `ai-video/x.mp4`', false);
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('ai-video/x.mp4').closest('a')).toHaveAttribute('data-file-link', '/ai-video/x.mp4'));
  });
});
