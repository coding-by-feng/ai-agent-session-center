// A dialog drawn by hand must take the keyboard like the shared one (Jan 2 2027): Tab walked the page behind it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import KillConfirmModal, { KILL_MODAL_ID } from '@/components/session/KillConfirmModal';
import RoomKillConfirmModal from '@/components/session/RoomKillConfirmModal';
import LoopExcludeWindowsModal from '@/components/session/LoopExcludeWindowsModal';
import RestorePickerModal, { requestRestoreSelection } from '@/components/modals/RestorePickerModal';
import { useSessionStore } from '@/stores/sessionStore';
import { useRoomStore } from '@/stores/roomStore';
import { ROOM_KILL_MODAL_ID, useUiStore } from '@/stores/uiStore';
import type { Session } from '@/types';
import type { WorkspaceSnapshot } from '@/lib/workspaceSnapshot';

const session = { sessionId: 'a', title: 'A', status: 'idle' } as Session;
const saved = { version: 1, exportedAt: 1, rooms: [], sessions: [{ originalSessionId: 'a', title: 'A', sshConfig: { command: 'claude' } }] } as unknown as WorkspaceSnapshot;
const dialogs: Array<[string, ReactNode, () => void]> = [
  ['Kill session', <KillConfirmModal key="k" />, () => useUiStore.setState({ activeModal: KILL_MODAL_ID })],
  ['Kill a room', <RoomKillConfirmModal key="r" />, () => useUiStore.setState({ activeModal: ROOM_KILL_MODAL_ID, roomKillTargetId: 'r' })],
  ['Quiet hours', <LoopExcludeWindowsModal key="l" windows={[]} onClose={vi.fn()} onSave={vi.fn()} />, () => undefined],
  ['Restore', <RestorePickerModal key="p" />, () => void requestRestoreSelection(saved)],
];
beforeEach(() => {
  act(() => {
    useUiStore.setState({ activeModal: null });
    useSessionStore.setState({ sessions: new Map([['a', session]]), selectedSessionId: 'a' });
    useRoomStore.setState({ rooms: [{ id: 'r', name: 'R', sessionIds: ['a'] } as never] });
  });
});

describe.each(dialogs)('%s', (_name, dialog, show) => {
  it('takes the focus, and Tab goes round inside it', async () => {
    const page = render(<button>behind</button>);
    screen.getByText('behind').focus();
    page.rerender(<><button>behind</button>{dialog}</>);
    await act(async () => { show(); });
    const box = screen.getByRole('dialog');
    expect(box.contains(document.activeElement)).toBe(true);
    const inside = [...box.querySelectorAll<HTMLElement>('button, input, select')].filter((e) => !(e as HTMLButtonElement).disabled);
    act(() => inside[inside.length - 1].focus());
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(document.activeElement).toBe(inside[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(inside[inside.length - 1]);
  });
});

it('does not put the focus on a button: Enter must not end anything by surprise', async () => {
  render(<KillConfirmModal />);
  await act(async () => { useUiStore.setState({ activeModal: KILL_MODAL_ID }); });
  expect(document.activeElement).toBe(screen.getByRole('dialog'));
});
