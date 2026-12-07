// @vitest-environment jsdom
// ShortcutsPanel.guide.test.tsx — the `?` panel brings the Getting started
// guide back: it starts the steps over and goes to the LIVE board, where the
// guide lives.
import { describe, it, expect, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import ShortcutsPanel from './ShortcutsPanel';
import { useFirstRunGuideStore } from '@/stores/firstRunGuideStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useUiStore } from '@/stores/uiStore';

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<p>LIVE page</p>} />
        <Route path="/history" element={<p>History page</p>} />
      </Routes>
      <ShortcutsPanel />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useFirstRunGuideStore.setState({ closed: true, done: new Set(['start', 'open']) });
  useSessionStore.setState({ selectedSessionId: 's1' });
  useSettingsStore.setState({ scene3dEnabled: false });
  useUiStore.setState({ activeModal: 'shortcuts' });
});

describe('ShortcutsPanel — Getting started', () => {
  it('reopens the guide from the start, closes the panel and goes to the LIVE board', () => {
    renderAt('/history');
    fireEvent.click(screen.getByRole('button', { name: 'Getting started guide' }));
    expect(useFirstRunGuideStore.getState().closed).toBe(false);
    expect(useFirstRunGuideStore.getState().done.size).toBe(0);
    expect(useSessionStore.getState().selectedSessionId).toBeNull();
    expect(useUiStore.getState().activeModal).toBeNull();
    expect(screen.getByText('LIVE page')).toBeInTheDocument();
  });

  it('says why it cannot while the 3D scene is on (the guide sits on the flat board)', () => {
    useSettingsStore.setState({ scene3dEnabled: true });
    renderAt('/');
    const button = screen.getByRole('button', { name: 'Getting started guide' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/3D scene off/i);
  });

  it('is absent outside a router (the panel still renders)', () => {
    render(<ShortcutsPanel />);
    expect(screen.queryByRole('button', { name: 'Getting started guide' })).toBeNull();
  });
});
