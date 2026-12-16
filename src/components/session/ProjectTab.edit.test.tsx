// Editing any text file in the PROJECT tab (Dec 16 2026, VPS file management P3): the save carries the mtime the file
// was read at; a file changed since is not saved over without asking (Overwrite / Reload).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import ProjectTab from './ProjectTab';
import { FileChangedError, setFileSystemProvider, type FileSystemProvider } from '@/lib/fileSystemProvider';

vi.mock('./FileTree', () => ({ default: () => null }));

describe('ProjectTab: editing a text file', () => {
  let writeFile: ReturnType<typeof vi.fn>;
  let readFile: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    writeFile = vi.fn(async () => ({ mtimeMs: 200 }));
    readFile = vi.fn(async (_root: string, path: string) => ({ path, name: 'app.ts', content: 'const a = 1;', ext: 'ts', size: 12, mtimeMs: 100 }));
    setFileSystemProvider(new Proxy({ readFile, writeFile } as unknown as FileSystemProvider, {
      get: (target, key) => (key in target ? Reflect.get(target, key) : vi.fn(async () => ({ items: [], results: [] }))),
    }));
  });

  const openAndEdit = async () => {
    render(<MemoryRouter><ProjectTab projectPath="/p" initialPath="/src/app.ts" initialIsFile /></MemoryRouter>);
    await screen.findByText('const a = 1;', { exact: false });
    const edit = screen.getByRole('button', { name: 'Edit file' });
    expect(edit).not.toBeDisabled();
    fireEvent.click(edit);
    fireEvent.change(screen.getByDisplayValue('const a = 1;'), { target: { value: 'const a = 2;' } });
  };

  it('a .ts file can be edited, and the save names the mtime it was read at', async () => {
    await openAndEdit();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writeFile).toHaveBeenCalledWith('/p', '/src/app.ts', 'const a = 2;', { baseMtimeMs: 100 }));
  });

  it('a change since it was opened asks; Overwrite saves without the check', async () => {
    writeFile.mockRejectedValueOnce(new FileChangedError('changed'));
    await openAndEdit();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Changed on this computer since you opened it.');
    fireEvent.click(screen.getByRole('button', { name: 'Overwrite' }));
    await waitFor(() => expect(writeFile).toHaveBeenLastCalledWith('/p', '/src/app.ts', 'const a = 2;', {}));
  });

  it('Reload drops the edits and reads the file again', async () => {
    writeFile.mockRejectedValueOnce(new FileChangedError('changed'));
    await openAndEdit();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(readFile).toHaveBeenCalledTimes(2));
    expect(screen.queryByDisplayValue('const a = 2;')).toBeNull();
  });
});
