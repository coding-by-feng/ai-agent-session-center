// The upload list (Dec 9 2026): a folder is one line, a clash asks, progress and cancel per line.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import UploadQueue from './UploadQueue';
import { resetUploadQueue, useUploadQueueStore, type UploadRow } from '@/stores/uploadQueueStore';
import { formatBytes, uploadLines } from '@/lib/uploadLines';

const row = (over: Partial<UploadRow>): UploadRow => ({
  id: over.id ?? 'r', root: '/p', relPath: '/a.txt', file: new File(['abcd'], 'a.txt'), group: null, sent: 0, state: 'queued', exists: 'fail', ...over,
});

beforeEach(() => resetUploadQueue());
afterEach(() => resetUploadQueue());

describe('uploadLines', () => {
  it('folds a folder into one line but keeps its clashes and failures apart', () => {
    const lines = uploadLines([
      row({ id: '1', group: 'data\u00001' }), row({ id: '2', group: 'data\u00001', state: 'done' }),
      row({ id: '3', group: 'data\u00001', state: 'exists' }), row({ id: '4' }),
    ]);
    expect(lines.map((l) => (l.kind === 'group' ? `g:${l.rows.length}` : `f:${l.row.id}`))).toEqual(['g:2', 'f:3', 'f:4']);
  });

  it('formatBytes', () => {
    expect([formatBytes(12), formatBytes(4096), formatBytes(5.5 * 1024 ** 2), formatBytes(3 * 1024 ** 3)]).toEqual(['12 B', '4 KB', '5.5 MB', '3.0 GB']);
  });
});

describe('UploadQueue', () => {
  it('is empty with nothing to upload', () => {
    const { container } = render(<UploadQueue />);
    expect(container.firstChild).toBeNull();
  });

  it('a clash shows its size and three choices that answer it', () => {
    const answerExists = vi.fn();
    useUploadQueueStore.setState({ rows: [row({ id: 'x', relPath: '/notes.md', state: 'exists', existingSize: 4096 })], answerExists });
    render(<UploadQueue />);
    expect(screen.getByText(/already exists/)).toHaveTextContent('notes.md already exists (4 KB)');
    fireEvent.click(screen.getByRole('button', { name: 'Keep both' }));
    expect(answerExists).toHaveBeenCalledWith('x', 'rename');
    expect(screen.getByRole('button', { name: 'Replace' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
  });

  it('a running file shows its percent and a cancel; a folder shows "n of m"', () => {
    const cancel = vi.fn();
    useUploadQueueStore.setState({
      rows: [
        row({ id: 'a', state: 'uploading', sent: 2 }),
        row({ id: 'b', relPath: '/data/1.csv', group: 'data\u00007', state: 'done' }),
        row({ id: 'c', relPath: '/data/2.csv', group: 'data\u00007', state: 'uploading' }),
      ],
      cancel,
    });
    render(<UploadQueue />);
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByText('data/')).toBeInTheDocument();
    expect(screen.getByText('1 of 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel uploading a.txt' }));
    expect(cancel).toHaveBeenCalledWith('a');
  });
});
