// Changing files on the phone (Dec 24 2026): the row's ⋯, the folder's ＋, uploads and the editor.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import FileActions from './FileActions';
import FolderMenu from './FolderMenu';
import FileEditor from './FileEditor';
import { useUploads } from './useUploads';
import { useFullControlStore } from '@/stores/fullControlStore';
import { loadDraft, nameProblem } from '@/lib/phoneFileOps';

const uploadFileToServer = vi.hoisted(() => vi.fn());
const uploadToServer = vi.hoisted(() => vi.fn());
vi.mock('@/lib/fileUpload', async (actual) => ({ ...(await actual<object>()), uploadFileToServer, uploadToServer }));

const ROOT = '/Users/me/proj';
let open = true;
let answers: Record<string, [number, unknown]>;
const calls: Array<{ url: string; method: string; body: unknown; base: string | null }> = [];

beforeEach(() => {
  open = true;
  answers = {};
  calls.length = 0;
  localStorage.clear();
  uploadFileToServer.mockReset().mockResolvedValue({ path: '/x', size: 1 });
  uploadToServer.mockReset().mockResolvedValue({ path: '/x', size: 0 });
  vi.spyOn(useFullControlStore.getState(), 'ask').mockImplementation(async () => open);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.split('?')[0];
    const raw = init.body;
    let body: unknown = raw;
    try { body = JSON.parse(String(raw)); } catch { /* text */ }
    calls.push({ url, method: init.method ?? 'GET', body, base: new Headers(init.headers).get('X-AASC-Base-Mtime') });
    const [status, answer] = answers[path] ?? [200, {}];
    return { ok: status < 400, status, json: async () => answer } as Response;
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const actions = (over: Partial<Parameters<typeof FileActions>[0]> = {}) => {
  const props = { projectPath: ROOT, target: { path: '/src/a.ts', isDir: false }, onClose: vi.fn(), onDownload: vi.fn(), onMoved: vi.fn(), ...over };
  render(<FileActions {...props} />);
  return props;
};
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

describe('a file’s ⋯', () => {
  it('renames, and refuses a taken name instead of picking another', async () => {
    answers['/api/files/move'] = [200, { results: [{ from: '/src/a.ts', ok: false, error: 'Something already has that name' }] }];
    const props = actions();
    tap('Rename…');
    const box = await screen.findByRole('textbox', { name: 'New name' });
    expect(box).toHaveValue('a.ts');
    fireEvent.change(box, { target: { value: 'b/c.ts' } });
    tap('Rename');
    expect(screen.getByRole('alert')).toHaveTextContent('can’t contain a slash');
    fireEvent.change(box, { target: { value: 'b.ts' } });
    tap('Rename');
    expect(await screen.findByText('Something already has that name')).toBeInTheDocument();
    expect(calls.at(-1)!.body).toEqual({ root: ROOT, items: [{ from: '/src/a.ts', to: '/src/b.ts' }], exists: 'fail' });
    expect(props.onMoved).not.toHaveBeenCalled();
    answers['/api/files/move'] = [200, { results: [{ from: '/src/a.ts', to: '/src/b.ts', ok: true }] }];
    tap('Rename');
    await waitFor(() => expect(props.onMoved).toHaveBeenCalledWith(props.target, '/src/b.ts'));
  });

  it('moves into another folder, never a folder into itself', async () => {
    answers['/api/files/list'] = [200, { items: [{ name: 'src', type: 'dir' }, { name: 'docs', type: 'dir' }, { name: 'x.md', type: 'file' }] }];
    answers['/api/files/move'] = [200, { results: [{ from: '/src', to: '/docs/src', ok: true }] }];
    const props = actions({ target: { path: '/src', isDir: true } });
    tap('Move…');
    const docs = await screen.findByRole('button', { name: 'docs' });
    expect(screen.queryByRole('button', { name: 'src' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Move here' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(docs);
    tap('Move here');
    await waitFor(() => expect(props.onMoved).toHaveBeenCalledWith(props.target, '/docs/src'));
  });

  it('asks before the Trash', async () => {
    answers['/api/files/trash'] = [200, { results: [{ path: '/src/a.ts', ok: true }] }];
    const props = actions();
    tap('Move to Trash…');
    const sheet = await screen.findByTestId('confirm-sheet');
    expect(calls).toEqual([]);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Move to Trash' }));
    await waitFor(() => expect(props.onMoved).toHaveBeenCalledWith(props.target, null));
    expect(calls[0].body).toEqual({ root: ROOT, paths: ['/src/a.ts'] });
  });

  it('goes nowhere without Full control, and still downloads', async () => {
    open = false;
    const props = actions({ onEdit: vi.fn() });
    tap('Rename…');
    tap('Edit');
    await act(async () => {});
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(props.onEdit).not.toHaveBeenCalled();
    tap('Download');
    expect(props.onDownload).toHaveBeenCalledWith('/src/a.ts', 'a.ts');
  });
});

describe('the folder’s ＋', () => {
  const menu = () => {
    const props = { projectPath: ROOT, folder: '/src', open: true, onClose: vi.fn(), onDownload: vi.fn(), onUpload: vi.fn(), onChanged: vi.fn() };
    render(<FolderMenu {...props} />);
    return props;
  };

  it('makes a folder, and a file that never replaces one', async () => {
    const props = menu();
    tap('New folder…');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Folder name' }), { target: { value: 'lib' } });
    tap('Create');
    await waitFor(() => expect(props.onChanged).toHaveBeenCalledWith(undefined));
    expect(calls[0]).toMatchObject({ url: '/api/files/mkdir', body: { root: ROOT, path: '/src/lib' } });
    tap('New file…');
    fireEvent.change(await screen.findByRole('textbox', { name: 'File name' }), { target: { value: 'n.md' } });
    tap('Create');
    await waitFor(() => expect(props.onChanged).toHaveBeenLastCalledWith('/src/n.md'));
    expect(uploadToServer).toHaveBeenCalledWith(ROOT, '/src/n.md', expect.any(Blob), { exists: 'fail' });
  });

  it('hands over the picked files, and zips the folder', () => {
    const props = menu();
    const files = [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')];
    fireEvent.change(screen.getByLabelText('Files to upload'), { target: { files } });
    expect(props.onUpload).toHaveBeenCalledWith(files);
    tap('Download as .zip');
    expect(props.onDownload).toHaveBeenCalledWith('/src', 'src.zip');
  });

  it('restores from the Trash', async () => {
    answers['/api/files/trash'] = [200, { items: [{ id: 't1', path: '/src/old.ts', isDir: false, size: 2048, at: 1 }] }];
    answers['/api/files/trash/restore'] = [200, { results: [{ id: 't1', to: '/src/old.ts', ok: true }] }];
    const props = menu();
    tap('Trash');
    fireEvent.click(await screen.findByRole('button', { name: 'Restore old.ts' }));
    expect(await screen.findByText('The Trash is empty')).toBeInTheDocument();
    expect(props.onChanged).toHaveBeenCalled();
  });
});

describe('uploads', () => {
  it('sends one after another and keeps both on a taken name; stops at the first failure', async () => {
    const done = vi.fn();
    const { result } = renderHook(() => useUploads(ROOT, done));
    const files = ['a', 'b', 'c'].map((n) => new File([n], `${n}.txt`));
    uploadFileToServer.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Unlock Full control on this phone first.'));
    await act(() => result.current.upload('/', files));
    expect(uploadFileToServer.mock.calls.map((c) => [c[1], c[3].exists])).toEqual([['/a.txt', 'rename'], ['/b.txt', 'rename']]);
    expect(done).toHaveBeenCalledTimes(1);
    expect(result.current.progress).toBeNull();
  });

  it('sends nothing without Full control', async () => {
    open = false;
    const { result } = renderHook(() => useUploads(ROOT, vi.fn()));
    await act(() => result.current.upload('/', [new File(['a'], 'a.txt')]));
    expect(uploadFileToServer).not.toHaveBeenCalled();
  });
});

describe('the editor', () => {
  const editor = (onDone = vi.fn()) => {
    const view = render(<FileEditor projectPath={ROOT} path="/a.md" name="a.md" content="one" mtimeMs={5} onDone={onDone} />);
    return { onDone, ...view };
  };
  const type = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Contents of a.md' }), { target: { value } });

  it('saves against the time it was opened at', async () => {
    const { onDone } = editor();
    type('two');
    tap('Save');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls[0]).toMatchObject({ method: 'PUT', body: 'two', base: '5' });
    expect(loadDraft(ROOT, '/a.md')).toBeNull();
  });

  it('keeps Windows line ends', async () => {
    render(<FileEditor projectPath={ROOT} path="/a.md" name="a.md" content={'a\r\nb'} mtimeMs={5} onDone={vi.fn()} />);
    expect(screen.getByRole('textbox')).toHaveValue('a\nb');
    type('a\nb\nc');
    tap('Save');
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toBe('a\r\nb\r\nc');
  });

  it('asks before it saves over a file that changed on the Mac', async () => {
    answers['/api/files/content'] = [412, { error: 'changed' }];
    const { onDone } = editor();
    type('two');
    tap('Save');
    expect(await screen.findByText('a.md changed on the Mac')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    answers['/api/files/content'] = [200, { mtimeMs: 9 }];
    tap('Save over it');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls.at(-1)!.base).toBeNull();
  });

  it('keeps what was typed when the tab closes, with the time it was started at', async () => {
    const first = editor();
    type('two');
    first.unmount();
    render(<FileEditor projectPath={ROOT} path="/a.md" name="a.md" content="changed on the Mac" mtimeMs={8} onDone={vi.fn()} />);
    expect(screen.getByRole('textbox')).toHaveValue('two');
    tap('Save');
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].base).toBe('5');
  });

  it('asks before it throws an edit away', () => {
    const { onDone } = editor();
    type('two');
    tap('Cancel');
    expect(onDone).not.toHaveBeenCalled();
    tap('Discard');
    expect(onDone).toHaveBeenCalled();
    expect(loadDraft(ROOT, '/a.md')).toBeNull();
  });
});

it('takes a name, never a path', () => {
  expect(['', '  ', '.', '..', 'a/b', 'a\\b', 'x'.repeat(256)].every((n) => nameProblem(n) !== null)).toBe(true);
  expect(nameProblem('笔记 1.md')).toBeNull();
});
