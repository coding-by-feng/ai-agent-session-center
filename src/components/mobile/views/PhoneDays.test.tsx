// PhoneDays.test.tsx — plan D14 (Dec 19 2026): Days on a phone reads the shared route off the Mac, the whole
// day on the Mac itself, and steps days with ‹ ›.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const host = vi.hoisted(() => ({ value: false }));
vi.mock('./hostAccess', () => ({ useIsHostDevice: () => host.value }));
import PhoneDays from './PhoneDays';
import { localDay, shiftDay } from '@/lib/localDay';

const empty = (day: string) => ({ day, promptCount: 0, sessionCount: 0, projectCount: 0, projects: [], summary: null, summarizing: false });
afterEach(() => vi.unstubAllGlobals());

function renderIt() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<MemoryRouter><QueryClientProvider client={client}><PhoneDays /></QueryClientProvider></MemoryRouter>);
}

describe('PhoneDays', () => {
  it('on a phone asks for the shared day, and steps back a day', async () => {
    host.value = false;
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify(empty(new URL(url, 'http://x').searchParams.get('day') ?? '')));
    }));
    renderIt();
    const today = localDay(new Date());
    expect(await screen.findByText('Nothing typed this day')).toBeInTheDocument();
    expect(urls[0]).toBe(`/api/shared-daily-review?day=${today}`);
    expect(screen.getByRole('button', { name: 'Next day' })).toBeDisabled();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Previous day' }));
    await vi.waitFor(() => expect(urls.at(-1)).toBe(`/api/shared-daily-review?day=${shiftDay(today, -1)}`));
  });

  it('on the Mac reads the whole day', async () => {
    host.value = true;
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { urls.push(url); return new Response(JSON.stringify(empty('d'))); }));
    renderIt();
    await screen.findByText('Nothing typed this day');
    expect(urls[0]).toMatch(/^\/api\/daily-review\?day=/);
  });

  it('shows an error, not a crash, when the Mac answers in another shape', async () => {
    host.value = false;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, data: [] }))));
    renderIt();
    expect(await screen.findByText('Could not load this day')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});

describe('shiftDay', () => {
  it('crosses month and year ends', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
  });
});

// Dec 24 2026
it('a phone writes the summary of its shared day', async () => {
  host.value = false;
  const today = localDay(new Date());
  const posts: string[] = [];
  const summary = { text: '- did it', model: 'haiku', promptCount: 1, generatedAt: Date.now(), stale: false };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { posts.push(url); return new Response(JSON.stringify({ ok: true, summary })); }
    return new Response(JSON.stringify({ ...empty(today), promptCount: 1, sessionCount: 1, summary: posts.length ? summary : null }));
  }));
  renderIt();
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Summarize' }));
  expect(await screen.findByText(/did it/)).toBeInTheDocument();
  expect(posts).toEqual([`/api/shared-daily-review/${today}/summary`]);
});
