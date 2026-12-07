// @vitest-environment jsdom
// fileDownload.test.ts — the PROJECT tab's Download button (Dec 7 2026): a Mac file saves through
// the stream route as an attachment; a local folder saves the viewer's blob or text.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadFile, downloadTarget } from './fileDownload';

afterEach(() => vi.restoreAllMocks());

describe('downloadTarget', () => {
  it('asks the Mac for an attachment', () => {
    expect(downloadTarget({ streamUrl: '/api/files/stream?root=%2Fp&path=a.mp4', blobUrl: '/api/x' }))
      .toEqual({ href: '/api/files/stream?root=%2Fp&path=a.mp4&download=1', temporary: false });
  });
  it('a local folder: the blob the viewer holds, else its text', () => {
    expect(downloadTarget({ streamUrl: '', blobUrl: 'blob:abc' })).toEqual({ href: 'blob:abc', temporary: false });
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:text');
    expect(downloadTarget({ streamUrl: '', content: 'hi' })).toEqual({ href: 'blob:text', temporary: true });
    expect(create).toHaveBeenCalledOnce();
  });
  it('nothing to save', () => {
    expect(downloadTarget({ streamUrl: '' })).toBeNull();
  });
});

describe('downloadFile', () => {
  it('clicks a download link named after the file, then removes it', () => {
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this); });
    expect(downloadFile({ streamUrl: '/api/files/stream?root=r&path=v.mp4' }, 'v.mp4')).toBe(true);
    expect(clicked).toHaveLength(1);
    expect(clicked[0].download).toBe('v.mp4');
    expect(clicked[0].getAttribute('href')).toBe('/api/files/stream?root=r&path=v.mp4&download=1');
    expect(document.querySelector('a[download]')).toBeNull();
    expect(downloadFile({ streamUrl: '' }, 'x')).toBe(false);
  });
});
