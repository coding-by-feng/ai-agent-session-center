import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ViewModeSwitch from './ViewModeSwitch';

describe('ViewModeSwitch', () => {
  it('is one labelled group of two pressed-state buttons, List view then Card view', () => {
    render(<ViewModeSwitch value="card" onChange={vi.fn()} />);
    const group = screen.getByRole('group', { name: 'View' });
    const [list, card] = Array.from(group.querySelectorAll('button'));
    expect(list).toHaveAccessibleName('List view');
    expect(card).toHaveAccessibleName('Card view');
    expect(list).toHaveAttribute('aria-pressed', 'false');
    expect(card).toHaveAttribute('aria-pressed', 'true');
  });

  it('reports the picked mode, and nothing for the one already on', () => {
    const onChange = vi.fn();
    render(<ViewModeSwitch value="card" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Card view' }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(onChange).toHaveBeenCalledWith('list');
  });
});
