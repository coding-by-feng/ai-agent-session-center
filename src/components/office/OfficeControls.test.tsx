import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { OfficeKind, OfficePerson } from '@/lib/office/people';
import { useOfficeViewStore } from '@/stores/officeViewStore';
import { OfficeCounts, OfficeMapButtons, useStyleMenu } from './OfficeControls';
import OfficeStylePanel from './OfficeStylePanel';

const person = (id: string, kind: OfficeKind) => ({ id, kind, title: id }) as OfficePerson;
const send = vi.fn();
beforeEach(() => { send.mockClear(); useOfficeViewStore.setState({ send }); });

describe('OfficeCounts', () => {
  const people = [person('a', 'working'), person('b', 'allow'), person('c', 'working'), person('d', 'idle')];
  it('counts each state someone is in, and nothing for the rest', () => {
    render(<OfficeCounts people={people} hidden={0} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['2Working', '1Allow?']);
    expect(screen.queryByText(/not shown/)).toBeNull();
  });
  it('goes to the next session of that state, round and round', () => {
    render(<OfficeCounts people={people} hidden={0} />);
    const working = screen.getByRole('button', { name: '2 Working. Go to the next one' });
    [1, 2, 3].forEach(() => fireEvent.click(working));
    expect(send.mock.calls.map(([c]) => c.sessionId)).toEqual(['a', 'c', 'a']);
  });
  it('says how many sessions have no desk past the limit', () => {
    render(<OfficeCounts people={people} hidden={7} />);
    expect(screen.getByText('7 more not shown')).toBeInTheDocument();
  });
});

describe('OfficeMapButtons', () => {
  it('zooms, turns by quarters, goes home and opens the style menu', () => {
    const onStyle = vi.fn();
    render(<OfficeMapButtons styleOpen={false} onStyle={onStyle} />);
    for (const name of ['Zoom in', 'Turn left', 'Turn right', 'Whole office', 'Office style']) fireEvent.click(screen.getByRole('button', { name }));
    expect(send.mock.calls.map(([c]) => c)).toEqual([{ type: 'zoom', factor: 1.35 }, { type: 'turn', by: 1 }, { type: 'turn', by: -1 }, { type: 'home' }]);
    expect(onStyle).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Office style' })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('the style menu', () => {
  function Menu({ covered = false }: { covered?: boolean }) {
    const [open, toggle, close] = useStyleMenu(covered);
    return <><OfficeMapButtons styleOpen={open} onStyle={toggle} />{open && <OfficeStylePanel onClose={close} />}</>;
  }
  it.each([
    ['Escape', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
    ['its close button', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
  ])('closes with %s, alone, and gives focus back to its button', (_, close) => {
    const behind = vi.fn();
    window.addEventListener('keydown', behind);
    render(<Menu />);
    const button = screen.getByRole('button', { name: 'Office style' });
    fireEvent.click(button);
    expect(screen.getByRole('region', { name: 'Office style' })).toHaveFocus();
    close();
    expect(screen.queryByRole('region', { name: 'Office style' })).toBeNull();
    expect(button).toHaveFocus();
    expect(behind).not.toHaveBeenCalled();
    window.removeEventListener('keydown', behind);
  });

  it('goes when a session opens over it, and leaves focus and Escape to that session', () => {
    const behind = vi.fn();
    window.addEventListener('keydown', behind);
    const view = render(<Menu />);
    fireEvent.click(screen.getByRole('button', { name: 'Office style' }));
    view.rerender(<Menu covered />);
    expect(screen.queryByRole('region', { name: 'Office style' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Office style' })).not.toHaveFocus();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(behind).toHaveBeenCalledOnce();
    window.removeEventListener('keydown', behind);
  });
});
