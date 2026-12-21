import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import Select from './Select';

it('places the list outside a clipped toolbar and keeps focus and ids scoped to its own trigger', () => {
  const change = vi.fn();
  const props = {
    options: [
      { value: 'a', label: 'Alpha' },
      { value: 'b', label: 'Beta' },
    ],
    value: 'a',
    onChange: change,
  };
  const { container } = render(
    <div>
      <Select {...props} />
      <div data-selection-popup>
        <Select {...props} />
      </div>
    </div>,
  );
  const [first, second] = screen.getAllByRole('combobox');
  fireEvent.click(first);
  const popup = screen.getByRole('listbox');
  expect(popup).not.toHaveAttribute('data-over-selection');
  expect(container.contains(popup)).toBe(false);
  expect(first.getAttribute('aria-controls')).toBe(popup.id);
  fireEvent.keyDown(first, { key: 'ArrowDown' });
  expect(first.getAttribute('aria-activedescendant')).toBe(screen.getByText('Beta').id);
  fireEvent.keyDown(first, { key: 'Enter' });
  expect(change).toHaveBeenCalledWith('b');
  expect(document.activeElement).toBe(first);
  fireEvent.click(second);
  expect(screen.getByRole('listbox').id).not.toBe(popup.id);
  expect(screen.getByRole('listbox')).toHaveAttribute('data-over-selection');
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole('listbox')).toBeNull();
});
