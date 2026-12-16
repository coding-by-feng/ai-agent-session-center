// A reply the page cut (16K characters) is read whole on request (Dec 16 2026): no more "the rest is in the Terminal".
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/lib/chat/clipboard', () => ({ copyText: vi.fn(async () => true) }));
import AssistantText from './AssistantText';
import type { AssistantItem } from '@/lib/chat/buildChatItems';

const cut = { kind: 'assistant', key: '120:1', timestamp: 1, text: '服务端统一管理', truncated: true, isAnswer: true, latestAnswer: true, sig: '', searchText: '' } as AssistantItem;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('AssistantText: a cut reply', () => {
  it('reads the whole reply by its key and shows it in place', async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ success: true, data: { key: '120:1', text: '服务端统一管理发言顺序。13. 实施文件范围' } })));
    vi.stubGlobal('fetch', fetchMock);
    render(<AssistantText item={cut} sessionId="s 1" />);
    expect(screen.queryByText(/The rest is in the Terminal/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show the whole reply' }));
    expect(await screen.findByText(/13\. 实施文件范围/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/sessions/s%201/chat/entry?key=120%3A1');
    expect(screen.queryByRole('button', { name: 'Show the whole reply' })).toBeNull();
  });

  it('says why when it could not, and can try again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'No reply with that key' }), { status: 404 })));
    render(<AssistantText item={cut} sessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Show the whole reply' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show the whole reply' })).not.toBeDisabled());
  });

  it('a whole reply shows no button', () => {
    render(<AssistantText item={{ ...cut, truncated: false }} sessionId="s1" />);
    expect(screen.queryByRole('button', { name: 'Show the whole reply' })).toBeNull();
  });
});
