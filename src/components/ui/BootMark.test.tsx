// BootMark.test.tsx — the start-up mark (Dec 3 2026).
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import BootMark from './BootMark';

describe('BootMark', () => {
  it('is a status with the bot and its one line', () => {
    render(<BootMark label="Connecting…" />);
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('Connecting…');
    expect(status.querySelector('svg')).toBeTruthy();
  });
});
