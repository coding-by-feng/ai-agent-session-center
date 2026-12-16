// Dec 17 2026: the menu is portaled to <body>, but React still bubbles its events through the component tree to the
// tab's own <button>. Picking "Side by side" also clicked the PROJECT tab, which undid the choice ("the icon doesn't
// work"). Neither a click nor a key in the menu may reach the tab.
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import TabLayoutMenu from './TabLayoutMenu';

function renderInTab() {
  const tab = vi.fn();
  const keys = vi.fn();
  const side = vi.fn();
  render(
    <button type="button" onClick={tab} onKeyDown={keys}>
      PROJECT
      <TabLayoutMenu
        label="Project layout"
        items={[
          { key: 'side', label: 'Side by side with Terminal', icon: null, onSelect: side },
          { key: 'stack', label: 'Stacked with Terminal', icon: null, onSelect: vi.fn() },
        ]}
      />
    </button>,
  );
  return { tab, keys, side };
}

describe('TabLayoutMenu inside a tab', () => {
  it('opens without clicking the tab', () => {
    const { tab } = renderInTab();
    fireEvent.click(screen.getByRole('button', { name: 'Project layout' }));
    expect(screen.getByRole('menu', { name: 'Project layout' })).toBeInTheDocument();
    expect(tab).not.toHaveBeenCalled();
  });

  it('runs the picked layout and never clicks the tab too', () => {
    const { tab, side } = renderInTab();
    fireEvent.click(screen.getByRole('button', { name: 'Project layout' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Side by side with Terminal' }));
    expect(side).toHaveBeenCalledTimes(1);
    expect(tab).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keeps the menu’s keys from the tab', () => {
    const { keys } = renderInTab();
    fireEvent.click(screen.getByRole('button', { name: 'Project layout' }));
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Enter' });
    expect(keys).not.toHaveBeenCalled();
  });
});
