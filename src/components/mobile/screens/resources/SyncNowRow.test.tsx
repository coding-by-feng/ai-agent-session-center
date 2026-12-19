// SyncNowRow.test.tsx — plan D13 (Dec 19 2026): the phone Library's Cloud sync line and Sync now.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
import SyncNowRow from './SyncNowRow';
import { summarizePhoneSync } from '@/lib/chat/phoneSyncNow';

const B = 'b'.repeat(32);
afterEach(() => vi.unstubAllGlobals());

describe('summarizePhoneSync', () => {
  it('counts what moves now apart from what needs the Mac (conflicts, memory)', () => {
    expect(summarizePhoneSync({
      connected: true, problem: null, binding: B,
      items: [{ state: 'local-changed', memory: false }, { state: 'cloud-newer', memory: false }, { state: 'conflict', memory: false }, { state: 'cloud-only', memory: true }, { state: 'synced', memory: false }],
    })).toEqual({ connected: true, problem: null, binding: B, waiting: 2, needsDesktop: 2 });
  });
});

describe('SyncNowRow', () => {
  it('says what waits and sends Sync now with the connection it read', async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as string | undefined });
      if (url.endsWith('/sync-now')) return new Response(JSON.stringify({ jobs: [{ id: 'j', kind: 'sync', state: 'queued' }], skipped: [] }));
      return new Response(JSON.stringify({ connected: true, problem: null, binding: B, items: [{ state: 'local-changed', memory: false }, { state: 'conflict', memory: false }] }));
    }));
    render(<SyncNowRow />);
    expect(await screen.findByRole('status')).toHaveTextContent('1 to sync · 1 needs your Mac');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Sync now' }));
    expect(calls.find((c) => c.url.endsWith('/sync-now'))?.body).toBe(JSON.stringify({ binding: B }));
  });

  it('agrees in number: two need your Mac', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ connected: true, problem: null, binding: B, items: [
      { state: 'cloud-newer', memory: false }, { state: 'conflict', memory: false }, { state: 'local-changed', memory: true },
    ] }))));
    render(<SyncNowRow />);
    expect(await screen.findByRole('status')).toHaveTextContent('1 to sync · 2 need your Mac');
  });

  it('hides on a Mac that is not connected, or too old to give a connection name', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ connected: true, problem: null, items: [] }))));
    const { container } = render(<SyncNowRow />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
  });
});
