// NativeSelect option groups (Dec 8 2026): consecutive options with the same `group` share one <optgroup>; options
// without one stay at the top level, so every existing caller renders as before.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import NativeSelect from './NativeSelect';

describe('NativeSelect groups', () => {
  it('draws no optgroup when no option has a group', () => {
    const { container } = render(<NativeSelect value="a" onChange={() => {}} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />);
    expect(container.querySelectorAll('optgroup')).toHaveLength(0);
    expect([...container.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['A', 'B']);
  });

  it('puts consecutive options of one group under one heading, keeping order and top-level options', () => {
    const onChange = vi.fn();
    const { container } = render(
      <NativeSelect
        aria-label="Session"
        value=""
        onChange={onChange}
        options={[
          { value: '', label: 'Choose', disabled: true },
          { value: 'l1', label: 'Here 1', group: 'This computer' },
          { value: 'l2', label: 'Here 2', group: 'This computer' },
          { value: 'r1', label: 'There', group: 'MacBook-Air' },
        ]}
      />,
    );
    const groups = [...container.querySelectorAll('optgroup')];
    expect(groups.map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent)])).toEqual([
      ['This computer', ['Here 1', 'Here 2']],
      ['MacBook-Air', ['There']],
    ]);
    expect(container.querySelector('select > option')?.textContent).toBe('Choose');
    fireEvent.change(container.querySelector('select')!, { target: { value: 'r1' } });
    expect(onChange).toHaveBeenCalledWith('r1');
  });
});
