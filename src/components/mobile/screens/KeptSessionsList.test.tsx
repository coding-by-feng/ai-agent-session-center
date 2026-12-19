// KeptSessionsList.test.tsx — plan C2 (Dec 19 2026): a cold switch draws the last list at once, marked with its age.
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import KeptSessionsList from './KeptSessionsList';

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ now: 10 * 60_000 });
});
afterEach(() => vi.useRealTimers());

describe('KeptSessionsList', () => {
  it('shows the kept rows, read-only, with how old they are', () => {
    localStorage.setItem('aasc.phoneSessionsCache', JSON.stringify({ at: 7 * 60_000, rows: [{ sessionId: 'a', title: 'Release notes', projectName: 'agent-manager', status: 'working' }] }));
    render(<KeptSessionsList connected={false}><p>connecting</p></KeptSessionsList>);
    expect(screen.getByText('Release notes')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Connecting to your Mac…Updated 3 min ago');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('connecting')).toBeNull();
  });

  it('without a kept list, shows the connecting message as before', () => {
    render(<KeptSessionsList connected><p>connecting</p></KeptSessionsList>);
    expect(screen.getByText('connecting')).toBeTruthy();
  });
});
