// DetailTabs.lite.test.tsx — the session tabs in the Lite build (lib/edition.ts): TERMINAL first, then
// PROJECT and AI POPUPS. The queue is the area under the terminal.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@/lib/edition', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/edition')>()),
  IS_LITE: true,
}));

import DetailTabs from './DetailTabs';

const props = {
  sessionId: 's1',
  terminalContent: <div>Terminal Content</div>,
  promptsContent: <div>Prompts Content</div>,
  aiPopupsContent: <div>AI Popups Content</div>,
  projectContent: <div>Project Content</div>,
  notesContent: <div>Notes Content</div>,
  agentsContent: <div>Agents Content</div>,
  commandsContent: <div>Commands Content</div>,
  activityContent: <div>Activity Content</div>,
};

const tabButton = (id: string) => document.querySelector<HTMLElement>(`[data-tab="${id}"]`);
const tabLabels = () => [...document.querySelectorAll('[data-tab]')].map((tab) => tab.textContent?.replace(/\d+$/, ''));

describe('DetailTabs in the Lite build', () => {
  beforeEach(() => {
    localStorage.removeItem('active-tab');
  });

  it('keeps the PROJECT layout toggles without the detach button', () => {
    render(<DetailTabs {...props} />);
    // The layouts sit in the tab's layout menu (Dec 16 2026).
    fireEvent.click(document.querySelector('[data-tab="project"] [aria-haspopup="menu"]') as HTMLElement);
    expect(screen.queryByRole('menuitem', { name: /Detach Project/ })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Side by side with Terminal/ })).toBeInTheDocument();
  });

  it('opens with TERMINAL and COMMANDS, then PROJECT and AI POPUPS, and nothing else', () => {
    render(<DetailTabs {...props} />);
    expect(tabLabels()).toEqual(['TERMINAL', 'COMMANDS', 'PROJECT', 'AI POPUPS']);
  });

  it('adds CONVERSATION for a session with no terminal, such as a claude started in iTerm', () => {
    render(<DetailTabs {...props} hasTerminal={false} />);
    expect(tabLabels()).toEqual(['TERMINAL', 'COMMANDS', 'CONVERSATION', 'PROJECT', 'AI POPUPS']);
  });

  it.each([['aiPopups', 'AI Popups Content']])('reopens on a saved %s tab', (saved, content) => {
    localStorage.setItem('active-tab', saved);
    render(<DetailTabs {...props} />);
    expect(tabButton(saved)?.className).toMatch(/active/);
    expect(screen.getByText(content)).toBeInTheDocument();
  });

  it.each(['queue', 'notes', 'conversation', 'agents', 'activity'])(
    'shows the terminal when the saved tab is %s, one Lite leaves out (Full wrote it)',
    (saved) => {
      localStorage.setItem('active-tab', saved);
      render(<DetailTabs {...props} />);
      expect(tabButton('terminal')?.className).toMatch(/active/);
      expect(screen.queryByText('Notes Content')).not.toBeInTheDocument();
    },
  );

  it('leaves the choice saved for Full, which reads the same key', () => {
    localStorage.setItem('active-tab', 'notes');
    render(<DetailTabs {...props} />);
    expect(localStorage.getItem('active-tab')).toBe('notes');
  });
});
