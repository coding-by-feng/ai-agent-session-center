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
