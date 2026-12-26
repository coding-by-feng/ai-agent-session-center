// A tree in the shared Select (Dec 27 2026): rows set in by level, the closed control and each option named by path.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import Select from './Select';

const OPTIONS = [
  { value: '', label: 'No room', depth: 0 },
  { value: 'a', label: 'AASC', depth: 0 },
  { value: 'a1', label: 'Website', depth: 1, parentLabel: 'AASC' },
];
afterEach(cleanup);

describe('Select with a tree', () => {
  it('shows the chosen path closed, and sets sub-rows in when open', () => {
    const onChange = vi.fn();
    render(<Select value="a1" onChange={onChange} options={OPTIONS} ariaLabel="Room" />);
    const trigger = screen.getByRole('combobox', { name: 'Room' });
    expect(trigger.textContent).toContain('AASC/Website');
    fireEvent.click(trigger);
    const row = screen.getByRole('option', { name: 'AASC / Website' });
    expect(row.style.getPropertyValue('--item-depth')).toBe('1');
    expect(row.textContent).toContain('✓');
    fireEvent.mouseDown(screen.getByRole('option', { name: 'AASC' }));
    expect(onChange).toHaveBeenCalledWith('a');
  });
});
