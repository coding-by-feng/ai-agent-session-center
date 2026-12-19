// PhoneAgendaSyncLine.test.tsx — plan D11 (Dec 19 2026): the phone Agenda says the Mac's Agenda Cloud Sync state.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import PhoneAgendaSyncLine from './PhoneAgendaSyncLine';

afterEach(() => vi.unstubAllGlobals());

const answer = (data: unknown, ok = true) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: ok, data }), { status: ok ? 200 : 404 })));

describe('PhoneAgendaSyncLine', () => {
  it('says how many changes wait', async () => {
    answer({ state: 'pending', lastSyncAt: null, pending: 2, unsendable: 0, message: null });
    render(<PhoneAgendaSyncLine />);
    expect(await screen.findByRole('status')).toHaveTextContent('Agenda cloud: 2 changes waiting');
  });

  it('says nothing when the Mac keeps the agenda to itself, or is too old to say', async () => {
    answer({ state: 'off', lastSyncAt: null, pending: 0, unsendable: 0, message: null });
    const { unmount } = render(<PhoneAgendaSyncLine />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('status')).toBeNull();
    unmount();
    answer(null, false);
    render(<PhoneAgendaSyncLine />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
