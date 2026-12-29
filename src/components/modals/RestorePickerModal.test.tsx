import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import RestorePickerModal, { requestRestoreSelection } from './RestorePickerModal';
import { getContinueWorking, noteContinued } from '@/lib/restoreChoices';
import type { SessionSnapshot, WorkspaceSnapshot } from '@/lib/workspaceSnapshot';
const saved = (id: string, title: string, command: string): SessionSnapshot => ({ originalSessionId: id, title, enableOpsTerminal: false, projectTabs: null, sshConfig: { host: 'localhost', port: 22, username: 'test', authMethod: 'key', command, workingDir: '/workspace/project' } });
const snapshot: WorkspaceSnapshot = { version: 1, exportedAt: Date.now(), rooms: [], sessions: [saved('term-shell', 'VPS Terminal', '/bin/bash'), saved('term-claude', 'Claude', '/usr/local/bin/claude'), saved('existing-conversation', 'Codex', 'codex')] };
afterEach(() => { cleanup(); localStorage.clear(); });
function open(from: WorkspaceSnapshot = snapshot) { render(<RestorePickerModal />); let result!: ReturnType<typeof requestRestoreSelection>; act(() => { result = requestRestoreSelection(from); }); return result; }
it('warns only for agent conversations without a saved identity, not shell terminals', () => {
  void open();
  expect(screen.getAllByTitle('Will start a fresh conversation')).toHaveLength(1);
  expect(screen.getByText(/1 session will start a fresh conversation/)).toHaveTextContent('(Claude)');
});
it('keeps the selection count accurate while filtering and resumes hidden selections too', async () => {
  const result = open();
  fireEvent.change(screen.getByPlaceholderText('Search title or workdir…'), { target: { value: 'Claude' } });
  fireEvent.click(screen.getByRole('button', { name: 'Resume selected (3/3)' }));
  expect(await result).toEqual({ cancelled: false, selectedIds: new Set(['term-shell', 'term-claude', 'existing-conversation']) });
});

const busy = (id: string, title: string, status: string): SessionSnapshot => ({ ...saved(id, title, 'claude'), status });
const atQuit: WorkspaceSnapshot = { ...snapshot, exportedAt: 7, closedCleanly: true, sessions: [busy('a', 'Alpha', 'working'), busy('b', 'Beta', 'approval'), busy('c', 'Gamma', 'idle'), busy('d', 'Delta', 'input')] };
const tick = () => screen.queryByRole('checkbox', { name: /that (was|were) working/ });

it('marks the sessions that were working and offers to continue the ticked ones', async () => {
  const result = open(atQuit);
  expect(screen.getAllByText('was working')).toHaveLength(2);
  expect(screen.getByRole('checkbox', { name: 'Continue the 2 that were working' })).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: /Beta/ }));
  expect(screen.getByRole('checkbox', { name: 'Continue the ones that were working (1 selected, 2 in all)' })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Resume selected (3/4)' }));
  expect(await result).toMatchObject({ continueWorking: true, selectedIds: new Set(['a', 'c', 'd']) });
});
it('remembers a no', async () => {
  const result = open(atQuit);
  fireEvent.click(tick()!);
  fireEvent.click(screen.getByRole('button', { name: 'Resume all (4)' }));
  expect(await result).toMatchObject({ continueWorking: false });
  expect(getContinueWorking()).toBe(false);
});
it('leaves the question for later after a crash, and for a save already gone on from', async () => {
  const result = open({ ...atQuit, closedCleanly: undefined });
  expect(screen.getAllByText('was working')).toHaveLength(2);
  expect(tick()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Resume all (4)' }));
  expect((await result).continueWorking).toBeUndefined();
  cleanup();
  noteContinued(atQuit);
  void open(atQuit);
  expect(tick()).toBeNull();
});
