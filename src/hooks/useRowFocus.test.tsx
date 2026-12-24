/** The keyboard keeps its place in the queue when the focused prompt leaves it (Dec 24 2026). */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useRowFocus } from './useRowFocus';

function List({ ids, dialog = false }: { ids: number[]; dialog?: boolean }) {
  return (
    <div {...useRowFocus()}>
      <ul>
        {ids.map((id) => <li key={id} data-queue-item={id}><button>Send {id}</button></li>)}
      </ul>
      {dialog && <input aria-label="Dialog" autoFocus />}
    </div>
  );
}
const send = (id: number) => screen.getByRole('button', { name: `Send ${id}` });
const row = (id: number) => send(id).closest('li');

describe('useRowFocus', () => {
  it('hands the focus to the row that took the place, not to its Send', () => {
    const { rerender } = render(<List ids={[1, 2, 3]} />);
    send(2).focus();
    rerender(<List ids={[1, 3]} />);
    expect(row(3)).toHaveFocus();
    // The last one leaves: the one before it.
    rerender(<List ids={[1]} />);
    expect(row(1)).toHaveFocus();
    rerender(<List ids={[]} />);
    expect(document.body).toHaveFocus();
  });

  it('moves nothing while the row stays, or when the focus was elsewhere', () => {
    const { rerender } = render(<List ids={[1, 2, 3]} />);
    send(3).focus();
    rerender(<List ids={[2, 3]} />);
    expect(send(3)).toHaveFocus();
    send(3).blur();
    rerender(<List ids={[2]} />);
    expect(document.body).toHaveFocus();
  });

  it('leaves the focus to whatever took it as the row went', () => {
    const { rerender } = render(<List ids={[1, 2]} />);
    send(1).focus();
    rerender(<List ids={[2]} dialog />);
    expect(screen.getByLabelText('Dialog')).toHaveFocus();
  });
});
