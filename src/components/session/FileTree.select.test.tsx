// Choosing several files in the tree (Dec 16 2026, VPS file management P2): ⌘/Ctrl-click and Shift-click choose rows
// without opening them; a plain click opens as before and ends the choice.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import FileTree from './FileTree';
import { setFileSystemProvider, type FileSystemProvider } from '@/lib/fileSystemProvider';

beforeEach(() => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  localStorage.clear();
  setFileSystemProvider({
    kind: 'api',
    listDir: vi.fn(async () => ({ path: '/', items: [
      { name: 'a.txt', type: 'file', size: 1 },
      { name: 'b.txt', type: 'file', size: 1 },
      { name: 'c.txt', type: 'file', size: 1 },
    ] })),
  } as unknown as FileSystemProvider);
});
afterEach(() => cleanup());

const row = (name: string) => screen.getByTitle(name).parentElement as HTMLElement;

describe('FileTree: choosing several', () => {
  it('⌘-click adds rows without opening them, Shift-click takes a range, a plain click opens and clears', async () => {
    const onSelectionChange = vi.fn();
    const onFileSelect = vi.fn();
    render(<FileTree projectPath="/p" onFileSelect={onFileSelect} onSelectionChange={onSelectionChange} height={400} />);
    await waitFor(() => expect(screen.getByTitle('c.txt')).toBeInTheDocument());

    fireEvent.click(row('a.txt'), { metaKey: true });
    await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith(['/a.txt']));
    fireEvent.click(row('c.txt'), { ctrlKey: true });
    await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith(['/a.txt', '/c.txt']));
    expect(onFileSelect).not.toHaveBeenCalled();
    expect(row('a.txt')).toHaveAttribute('aria-selected', 'true');

    // ⌘-click c again takes it out; a is the anchor, so Shift-click c takes a…c.
    fireEvent.click(row('c.txt'), { metaKey: true });
    await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith(['/a.txt']));
    fireEvent.click(row('a.txt'), { metaKey: true });
    fireEvent.click(row('a.txt'), { metaKey: true });
    fireEvent.click(row('c.txt'), { shiftKey: true });
    await waitFor(() => expect(new Set(onSelectionChange.mock.lastCall?.[0])).toEqual(new Set(['/a.txt', '/b.txt', '/c.txt'])));

    fireEvent.click(row('b.txt'));
    expect(onSelectionChange).toHaveBeenLastCalledWith([]);
    await waitFor(() => expect(onFileSelect).toHaveBeenCalledWith('/b.txt'));
  });

  it('without onSelectionChange, a ⌘-click opens the file as before', async () => {
    const onFileSelect = vi.fn();
    render(<FileTree projectPath="/p" onFileSelect={onFileSelect} height={400} />);
    await waitFor(() => expect(screen.getByTitle('a.txt')).toBeInTheDocument());
    fireEvent.click(row('a.txt'), { metaKey: true });
    await waitFor(() => expect(onFileSelect).toHaveBeenCalledWith('/a.txt'));
    expect(row('a.txt')).not.toHaveAttribute('aria-selected');
  });
});
