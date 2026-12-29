// The 3D office's style menu: the same component in the 3D view and in Settings.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useSettingsStore } from '@/stores/settingsStore';
import OfficeStylePicker from './OfficeStylePicker';
import OfficeStylePanel from './OfficeStylePanel';

describe('OfficeStylePicker', () => {
  const persist = vi.fn<(key: string, value: unknown) => Promise<void>>().mockResolvedValue(undefined);
  beforeEach(() => {
    persist.mockClear();
    useSettingsStore.setState({ officeStyle: 'studio', officeTime: 'auto', officeFestivals: false, persistSetting: persist });
  });

  it('shows 13 styles, marks the chosen one and saves another', () => {
    render(<OfficeStylePicker />);
    const styles = within(screen.getByRole('group', { name: 'Office style' })).getAllByRole('button');
    expect(styles).toHaveLength(13);
    expect(screen.getByRole('button', { name: 'Studio' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Kyoto' }));
    expect(screen.getByRole('button', { name: 'Kyoto' })).toHaveAttribute('aria-pressed', 'true');
    expect(persist).toHaveBeenCalledWith('officeStyle', 'japan');
  });

  it('day and evening can be fixed or follow the theme', () => {
    render(<OfficeStylePicker />);
    expect(screen.getByRole('button', { name: 'Follow theme' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Evening' }));
    expect(useSettingsStore.getState().officeTime).toBe('evening');
    expect(persist).toHaveBeenCalledWith('officeTime', 'evening');
  });

  it('festivals are off until switched on, and then it says which one is showing', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 20, 12) });
    try {
      render(<OfficeStylePicker />);
      const festivals = screen.getByRole('switch', { name: 'Change for festivals by itself' });
      expect(festivals).not.toBeChecked();
      expect(screen.queryByText(/Showing/)).toBeNull();
      fireEvent.click(festivals);
      expect(persist).toHaveBeenCalledWith('officeFestivals', true);
      expect(screen.getByText('Showing Christmas for the festival')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('in the 3D view, Escape and the close button close it', () => {
    const onClose = vi.fn();
    render(<OfficeStylePanel onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('region', { name: 'Office style' }), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
