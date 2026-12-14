// @vitest-environment jsdom
// FixWords.test.tsx — fixing a misheard word on your own call line (Dec 8 2026).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import FixWords from './FixWords';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubFetch(status = 200) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(status === 200 ? { success: true, data: { item: { id: 'm1' } } } : { error: 'Change the words first' }), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('FixWords', () => {
  it('keeps the correction and says what calls will expect', async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch();
    render(<FixWords line="open agent manger" />);
    await user.click(screen.getByRole('button', { name: 'Fix misheard words' }));
    await user.type(screen.getByLabelText('Written'), 'agent manger');
    await user.type(screen.getByLabelText('You said'), 'agent-manager');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/voice/memory/correction', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ heard: 'agent manger', meant: 'agent-manager' }),
    }));
    expect((await screen.findByRole('status')).textContent).toBe('Saved. Calls will expect “agent-manager”.');
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('Save waits for both sides, and a refusal shows the Mac\'s words', async () => {
    const user = userEvent.setup();
    stubFetch(400);
    render(<FixWords line="open it" />);
    await user.click(screen.getByRole('button', { name: 'Fix misheard words' }));
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.type(screen.getByLabelText('Written'), 'it');
    await user.type(screen.getByLabelText('You said'), 'IT');
    await user.click(save);
    expect((await screen.findByRole('alert')).textContent).toBe('Change the words first');
  });
});
