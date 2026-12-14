// A /btw answer in the phone Chat (Dec 14 2026): readable, reflowed text with Copy, not a 4-line monospace box.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { CommandItem } from '@/lib/chat/buildChatItems';
import { copyText } from '@/lib/chat/clipboard';
import { CommandRow } from './EventRows';

vi.mock('@/lib/chat/clipboard', () => ({ copyText: vi.fn(async () => true) }));

const LONG = `Research products similar to mine, using current web sources, and give each one a table row with ${'x'.repeat(8)}`;
const btw = (output: string): CommandItem =>
  ({ kind: 'command', key: 'btw:1', name: 'btw', args: 'generate a prompt to search similar games', output } as CommandItem);

describe('CommandRow for /btw', () => {
  it('shows the answer as text with the terminal wraps undone, and Copy copies that text', async () => {
    const answer = `${LONG}\nname and link.\n\nMY PRODUCT\n- A virtual pet app.`;
    render(<CommandRow item={btw(answer)} />);
    expect(screen.getByText('/btw generate a prompt to search similar games')).toBeInTheDocument();
    const text = screen.getByTestId('btw-answer');
    expect(text.textContent).toBe(`${LONG} name and link.\n\nMY PRODUCT\n- A virtual pet app.`);
    // Not the monospace output box.
    expect(text.closest('pre')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Copy this answer' }));
    await vi.waitFor(() => expect(copyText).toHaveBeenCalledWith(`${LONG} name and link.\n\nMY PRODUCT\n- A virtual pet app.`));
  });

  it('keeps other commands as before', () => {
    render(<CommandRow item={{ kind: 'command', key: 'c', name: 'model', args: 'opus', output: 'Set model to `Opus`' } as CommandItem} />);
    expect(screen.queryByTestId('btw-answer')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy this answer' })).toBeNull();
  });
});
