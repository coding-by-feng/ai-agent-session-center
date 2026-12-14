// ProjectTab.download.test.tsx — Dec 7 2026: the open file's path row has a Download icon that
// saves the file from the Mac as an attachment (`/api/files/stream?…&download=1`).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { setFileSystemProvider, type FileSystemProvider } from '@/lib/fileSystemProvider';
import ProjectTab from './ProjectTab';

describe('ProjectTab — Download file', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    localStorage.clear();
    const provider = {
      readFile: vi.fn(async (_root: string, rel: string) => ({ path: rel, name: 'ep01.mp4', streamable: true, ext: 'mp4', size: 9_000_000 })),
      streamUrl: (root: string, rel: string) => `/api/files/stream?${new URLSearchParams({ root, path: rel })}`,
    };
    setFileSystemProvider(new Proxy(provider as unknown as FileSystemProvider, {
      get: (t, k) => (k in t ? (t as never)[k] : vi.fn(async () => ({ path: '', items: [], results: [], indexing: false, matches: [] }))),
    }));
  });

  it('saves the open video from the Mac as an attachment', async () => {
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this); });
    const view = render(<MemoryRouter><ProjectTab projectPath="/p" initialPath="video/out/ep01.mp4" initialIsFile /></MemoryRouter>);
    const button = await waitFor(() => view.getByRole('button', { name: 'Download file' }));
    fireEvent.click(button);
    expect(clicked).toHaveLength(1);
    expect(clicked[0].download).toBe('ep01.mp4');
    expect(clicked[0].getAttribute('href')).toBe('/api/files/stream?root=%2Fp&path=video%2Fout%2Fep01.mp4&download=1');
  });
});
