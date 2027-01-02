// A key binding takes the keyboard focus, so Enter and Space must start the change, not only a click (Jan 2 2027).
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ShortcutRow from './ShortcutRow';
import type { ShortcutBinding } from '@/types/shortcut';

const combo = { key: 'k', code: 'KeyK', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
const binding = { actionId: 'search', label: 'Search sessions', section: 'Sessions', combo, defaultCombo: combo } as unknown as ShortcutBinding;

it.each(['Enter', ' '])('starts a change with the key %j, and not while one is under way', (key) => {
  const start = vi.fn();
  const row = (isRecording: boolean) => <ShortcutRow binding={binding} isRecording={isRecording} conflict={null} onStartRecording={start} onReset={vi.fn()} />;
  const page = render(row(false));
  fireEvent.keyDown(screen.getByRole('button', { name: /^Change Search sessions/ }), { key });
  expect(start).toHaveBeenCalledTimes(1);
  page.rerender(row(true));
  fireEvent.keyDown(screen.getByRole('button', { name: /Search sessions/ }), { key });
  expect(start).toHaveBeenCalledTimes(1);
});
