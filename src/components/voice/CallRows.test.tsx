// CallRows.test.tsx — the "Not sent yet" rows in the CALL tab (Jan 2 2027). The store's actions are spies.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import CallTranscript from './CallTranscript';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { LIFT_SCALE } from '@/hooks/useQueueDragReorder';

const row = (id: string, text: string, over = {}) => ({ id, text, sending: false, files: [], ...over });
const ROWS = [
  row('row1', 'Rename follows the call', { files: [{ id: 'att1', kind: 'photo' as const, name: 'shot.png' }] }),
  row('row2', 'Make the button blue'),
  row('row3', 'Add a dark mode'),
];
const spies = { editRow: vi.fn(), removeRow: vi.fn(), reorderRows: vi.fn(), sendRows: vi.fn(async () => {}), addFiles: vi.fn(async () => {}) };

beforeEach(() => {
  vi.clearAllMocks();
  useVoiceCallStore.setState({
    phase: 'live', target: { sessionId: 's1', title: 'Core' }, callId: 'c1', message: null, startedAt: Date.now(), lines: [], sessionState: 'working',
    added: [], unsent: 'Rename follows the call', rows: ROWS, rowsNotice: null, rowsSending: null, ...spies,
  });
});

const list = () => within(screen.getByRole('region', { name: 'Not sent yet · 3' }));

describe('CallRows', () => {
  it('one row for each thing said, its picture with it; the one cut-off line is gone', () => {
    render(<CallTranscript />);
    expect(list().getByText('Make the button blue')).toBeTruthy();
    expect(list().getByText('shot.png')).toBeTruthy();
    expect(screen.queryByText(/Not sent yet: /)).toBeNull();
    // ＋ Add sits with the buttons, once.
    expect(screen.getAllByRole('button', { name: '＋ Add' })).toHaveLength(1);
  });

  it('✎ edits in place: Enter saves, Escape leaves it, nothing can not be saved', () => {
    render(<CallTranscript />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit row 2' }));
    const box = screen.getByRole('textbox', { name: 'What to send' });
    fireEvent.change(box, { target: { value: '  ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(spies.editRow).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: 'Make the button green ' } });
    // The words in the box are not in the row yet, so neither button may send it.
    expect(screen.getByRole('button', { name: 'Queue all' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send now' })).toBeDisabled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(spies.editRow).toHaveBeenCalledWith('row2', 'Make the button green', null);
    fireEvent.click(screen.getByRole('button', { name: 'Edit row 1' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'What to send' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(spies.editRow).toHaveBeenCalledTimes(1);
  });

  it('✕ deletes, the arrow keys on ≡ move, the two buttons send', () => {
    render(<CallTranscript />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete row 3' }));
    expect(spies.removeRow).toHaveBeenCalledWith('row3', null);
    fireEvent.keyDown(screen.getByRole('button', { name: /Move row 2/ }), { key: 'ArrowUp' });
    expect(spies.reorderRows).toHaveBeenCalledWith(['row2', 'row1', 'row3'], null);
    fireEvent.keyDown(screen.getByRole('button', { name: /Move row 1/ }), { key: 'ArrowUp' });
    expect(spies.reorderRows).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Queue all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    expect(spies.sendRows.mock.calls).toEqual([['queue', null], ['session', null]]);
  });

  it('a mouse drags a row by its handle', () => {
    render(<CallTranscript />);
    const items = list().getAllByRole('listitem').filter((li) => li.querySelector('[role="button"]'));
    items.forEach((li, i) => { li.getBoundingClientRect = () => ({ left: 0, right: 300, top: i * 40, bottom: i * 40 + 36, width: 300, height: 36, x: 0, y: i * 40, toJSON: () => ({}) }); });
    fireEvent.pointerDown(screen.getByRole('button', { name: /Move row 1/ }), { button: 0, pointerType: 'mouse', clientX: 10, clientY: 10 });
    const move = (y: number) => act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 10, clientY: y, bubbles: true })); });
    move(40);
    move(110);
    act(() => { window.dispatchEvent(new MouseEvent('pointerup', { clientX: 10, clientY: 110 })); });
    expect(spies.reorderRows).toHaveBeenCalledWith(['row2', 'row3', 'row1'], null);
  });

  it('a row on its way can not be changed; buttons wait for the server; a refusal is said', () => {
    useVoiceCallStore.setState({ rows: [{ ...ROWS[0], sending: true }, ROWS[1], ROWS[2]], rowsSending: 'queue', rowsNotice: 'The queue is full.' });
    render(<CallTranscript />);
    expect(screen.queryByRole('button', { name: 'Edit row 1' })).toBeNull();
    expect(screen.getByText('Sending…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Queuing…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send now' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('The queue is full.');
  });

  it('gone once the call is over', () => {
    useVoiceCallStore.setState({ phase: 'ended' });
    render(<CallTranscript />);
    expect(screen.queryByText(/Not sent yet/)).toBeNull();
  });

  it('the carried row’s size in the CSS is the drag’s', () => {
    const css = readFileSync('src/styles/modules/CallRows.module.css', 'utf8');
    expect(css).toContain(`scale: ${LIFT_SCALE};`);
  });
});

describe('a pasted picture while the CALL tab shows', () => {
  const shot = () => new File(['png'], 'image.png', { type: 'image/png' });
  const paste = (el: Element) => fireEvent.paste(el, { clipboardData: { files: [shot()] } });

  it('is taken wherever the focus is, once; not from a terminal, a text box or a dialog; not after the tab went', () => {
    const { unmount } = render(<CallTranscript />);
    paste(document.body);
    expect(spies.addFiles).toHaveBeenCalledTimes(1);
    paste(screen.getByText('Make the button blue'));
    expect(spies.addFiles).toHaveBeenCalledTimes(2);
    const field = document.createElement('textarea'); // xterm's input is one
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(field);
    paste(field);
    document.body.append(dialog);
    paste(document.body);
    expect(spies.addFiles).toHaveBeenCalledTimes(2);
    field.remove();
    dialog.remove();
    unmount();
    paste(document.body);
    expect(spies.addFiles).toHaveBeenCalledTimes(2);
  });
});
