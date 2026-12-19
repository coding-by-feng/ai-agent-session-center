// ComputerScopeRow.test.tsx — the strip's computer scope row (plan Part B, Dec 19 2026).
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ComputerScopeRow from './ComputerScopeRow';

const computers = [
  { id: 'mini', name: 'Mac mini', status: 'active' as const },
  { id: 'wait', name: 'Waiting Mac', status: 'pending' as const },
];

describe('ComputerScopeRow', () => {
  it('offers All, This Mac and each allowed computer, with its needs-you count, and marks the one shown', () => {
    render(<ComputerScopeRow computers={computers} checks={{ mini: { needsYou: 2 } }} filter="local" onChange={vi.fn()} />);
    const names = screen.getAllByRole('button').map((b) => b.textContent);
    expect(names).toEqual(['All', 'This Mac', 'Mac mini2']);
    expect(screen.getByRole('button', { name: 'This Mac' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('2 need you')).toBeTruthy();
  });

  it('chooses a computer, and does nothing for the one already shown', () => {
    const onChange = vi.fn();
    render(<ComputerScopeRow computers={computers} checks={{}} filter="all" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.click(screen.getByRole('button', { name: /Mac mini/ }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('computer:mini');
  });

  it('draws nothing with no other allowed computer', () => {
    const { container } = render(<ComputerScopeRow computers={[computers[1]]} checks={{}} filter="all" onChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
