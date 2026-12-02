import {beforeEach, describe, expect, it, vi} from 'vitest';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import ProjectTab from './ProjectTab';
import {setFileSystemProvider, type FileSystemProvider} from '@/lib/fileSystemProvider';

vi.mock('./FileTree', () => ({default: ({onDirSelect}: {onDirSelect: (path: string) => void}) =>
  <button onClick={() => onDirSelect('/other')}>Select other directory</button>}));

describe('ProjectTab creation destination', () => {
  let writeFile: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('ResizeObserver', class {observe() {} unobserve() {} disconnect() {}});
    writeFile = vi.fn(async () => ({}));
    const readFile = vi.fn(async (_root: string, path: string) => ({path, name: path, content: 'loaded-content', ext: 'txt'}));
    setFileSystemProvider(new Proxy({readFile, writeFile} as unknown as FileSystemProvider, {
      get: (target, key) => key in target ? Reflect.get(target, key) : vi.fn(async () => ({items: [], results: []})),
    }));
  });
  async function open(path: string) {
    render(<MemoryRouter><ProjectTab projectPath="/p" initialPath={path} initialIsFile /></MemoryRouter>);
    await screen.findByText('loaded-content', {exact: false});
  }
  function start(name: string) {
    fireEvent.click(screen.getByRole('button', {name: 'New file'}));
    const input = screen.getByPlaceholderText('filename.ext');
    fireEvent.change(input, {target: {value: name}});
    fireEvent.keyDown(input, {key: 'Enter'});
  }
  async function save(expected: string) {
    fireEvent.change(screen.getByPlaceholderText('Type file content...'), {target: {value: 'new-content'}});
    fireEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(writeFile).toHaveBeenCalledWith('/p', expected, 'new-content'));
  }
  it.each(['/existing.txt', '/docs/existing.txt'])('creates beside a restored file %s', async (path) => {
    await open(path);
    start('new.md');
    await save(path.replace('existing.txt', 'new.md'));
  });
  it('keeps the destination after cancelling a new-file draft', async () => {
    await open('/docs/existing.txt');
    start('cancel.md');
    fireEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    start('new.md');
    await save('/docs/new.md');
  });
  it('uses a selected directory even when a file preview remains open', async () => {
    await open('/docs/existing.txt');
    fireEvent.click(screen.getByRole('button', {name: 'Select other directory'}));
    start('new.md');
    await save('/other/new.md');
  });
});
