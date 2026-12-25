// VoiceCentralSheet.test.tsx — plan D15 (Dec 19 2026): Sessions ⋯ → Who answers calls.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
import VoiceCentralSheet from './VoiceCentralSheet';

afterEach(() => vi.unstubAllGlobals());

describe('VoiceCentralSheet', () => {
  it('marks the chosen central and picks another with PUT /api/voice/brain', async () => {
    const sent: Array<{ url: string; method?: string; body?: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method, body: init?.body as string | undefined });
      if (url.endsWith('/voice/brain')) return new Response(JSON.stringify({ success: true, data: { chosen: 'b' } }));
      return new Response(JSON.stringify({ success: true, data: {
        centrals: [{ centralId: 'a', title: 'Global A', running: true }, { centralId: 'b', title: 'Global B', running: false }], chosen: 'a',
      } }));
    }));
    const onClose = vi.fn();
    render(<VoiceCentralSheet open onClose={onClose} />);
    expect(await screen.findByText('✓ Answers calls')).toBeInTheDocument();
    expect(screen.getByText('Not running: start it on your Mac')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByText('Global B'));
    const put = sent.find((s) => s.url.endsWith('/voice/brain'));
    expect(put).toMatchObject({ method: 'PUT', body: JSON.stringify({ centralId: 'b' }) });
    expect(onClose).toHaveBeenCalled();
  });

  // Dec 26 2026: Call AASC with several running.
  const several = { centrals: [
    { centralId: 'a', title: 'AASC Global', running: true }, { centralId: 'b', title: 'Research', running: true }, { centralId: 'c', title: 'Old one', running: false },
  ], chosen: 'a' };

  it('in call mode lists only the running ones; a pick is saved first, then the call starts', async () => {
    const order: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { order.push(`${init?.method} ${url} ${String(init?.body)}`); return new Response('{"success":true}'); }));
    render(<VoiceCentralSheet open onClose={() => {}} call={{ choices: several, start: () => order.push('call') }} />);
    expect(screen.getByText('Call which Global?')).toBeInTheDocument();
    expect(screen.queryByText('Old one')).toBeNull();
    await userEvent.setup().click(screen.getByText('Research'));
    await vi.waitFor(() => expect(order).toEqual([expect.stringMatching(/^PUT .*\/voice\/brain \{"centralId":"b"\}$/), 'call']));
  });

  it('in call mode the one called last is tapped again without a save', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const start = vi.fn();
    render(<VoiceCentralSheet open onClose={() => {}} call={{ choices: several, start }} />);
    await userEvent.setup().click(screen.getByText('AASC Global'));
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('starts no call when the pick can’t be saved', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"no"}', { status: 500 })));
    const start = vi.fn();
    const onClose = vi.fn();
    render(<VoiceCentralSheet open onClose={onClose} call={{ choices: several, start }} />);
    await userEvent.setup().click(screen.getByText('Research'));
    await new Promise((r) => setTimeout(r, 20));
    expect(start).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says how to get one when there is none to choose', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: { centrals: [], chosen: null } }))));
    render(<VoiceCentralSheet open onClose={() => {}} />);
    expect(await screen.findByText('No Global session to choose')).toBeInTheDocument();
  });

  it('says so when the Mac can’t answer, and reads again on Try again', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? new Response('{}', { status: 404 })
        : new Response(JSON.stringify({ success: true, data: { centrals: [{ centralId: 'a', title: 'Global A', running: true }], chosen: null } }));
    }));
    render(<VoiceCentralSheet open onClose={() => {}} />);
    expect(screen.getByText('Reading your Mac…')).toBeInTheDocument();
    expect(await screen.findByText('Couldn’t read this from your Mac')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByText('Try again'));
    expect(await screen.findByText('Global A')).toBeInTheDocument();
  });
});
