import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import CentralGrantsList from './CentralGrantsList';

const grant = { centralId: 'c1-abcdef-1234', tool: 'session_close', centralName: 'Global Content', grantedAt: 1 };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CentralGrantsList', () => {
  it('lists the grants and removes one', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'DELETE'
        ? new Response(JSON.stringify({ ok: true, removed: true }))
        : new Response(JSON.stringify({ ok: true, grants: [grant] })),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<CentralGrantsList />);
    expect(await screen.findByText('Always allowed')).toBeInTheDocument();
    expect(screen.getByText('session_close')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Remove: Global Content may use session_close/ }));
    await waitFor(() => expect(screen.queryByText('Always allowed')).toBeNull());
    const del = fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE');
    expect(JSON.parse(String(del?.[1]?.body))).toEqual({ centralId: 'c1-abcdef-1234', tool: 'session_close' });
  });

  it('shows nothing with no grants, or when the route is not here', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    const { container } = render(<CentralGrantsList />);
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
  });
});
