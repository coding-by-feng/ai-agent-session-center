import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMcpStore } from '@/stores/mcpStore';
import VoiceCallSetting from './VoiceCallSetting';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

const SETTINGS = { success: true, data: { configured: false, keyHint: null, voice: 'marin', brainCentralId: null } };
const STATUS_NO_CENTRAL = {
  success: true,
  data: { configured: false, voice: 'marin', brain: { state: 'no_central', centralId: null, title: null, shared: false }, call: null },
};

function mockFetch(routes: Record<string, Array<{ ok: boolean; body?: unknown }>>) {
  const queues = Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, [...v]]));
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const next = queues[key]?.shift() ?? { ok: false };
    return { ok: next.ok, status: next.ok ? 200 : 404, json: async () => next.body };
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  useMcpStore.setState({ centrals: new Map() });
});

describe('VoiceCallSetting', () => {
  it('shows that no key is set and what the Voice central needs', async () => {
    mockFetch({ 'GET /api/voice/settings': [{ ok: true, body: SETTINGS }], 'GET /api/voice/status': [{ ok: true, body: STATUS_NO_CENTRAL }] });
    render(<VoiceCallSetting />);
    expect(await screen.findByText(/no key set/i)).toBeInTheDocument();
    expect(await screen.findByText(/start a global central session/i)).toBeInTheDocument();
  });

  it('saves a key to this Mac and shows only its last four characters', async () => {
    const fetchFn = mockFetch({
      'GET /api/voice/settings': [{ ok: true, body: SETTINGS }],
      'GET /api/voice/status': [{ ok: true, body: STATUS_NO_CENTRAL }, { ok: true, body: STATUS_NO_CENTRAL }],
      'PUT /api/voice/settings': [{ ok: true, body: { success: true, data: { ...SETTINGS.data, configured: true, keyHint: '…9xyz' } } }],
    });
    render(<VoiceCallSetting />);
    const input = await screen.findByLabelText(/openai api key/i);
    fireEvent.change(input, { target: { value: 'sk-proj-aaaaaaaaaaaaaaaaaaaa9xyz' } });
    fireEvent.click(screen.getByRole('button', { name: /save key/i }));
    await waitFor(() => expect(screen.getByText(/…9xyz/)).toBeInTheDocument());
    expect(fetchFn).toHaveBeenCalledWith('/api/voice/settings', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ apiKey: 'sk-proj-aaaaaaaaaaaaaaaaaaaa9xyz' }),
    }));
    expect((input as HTMLInputElement).value).toBe('');
  });

  it('asks which of several global centrals answers calls, and saves it', async () => {
    useMcpStore.setState({ centrals: new Map(['Main', 'Research'].map((name, i) => [name, { centralId: name, kind: 'global' as const, scopeRef: null, name, cli: 'claude' as const, sessionId: null, toolsets: [], createdAt: i, workerCount: 0 }])) });
    const fetchFn = mockFetch({
      'GET /api/voice/settings': [{ ok: true, body: SETTINGS }],
      'GET /api/voice/status': [{ ok: true, body: { success: true, data: { ...STATUS_NO_CENTRAL.data, brain: { ...STATUS_NO_CENTRAL.data.brain, state: 'no_choice' } } } }],
      'PUT /api/voice/settings': [{ ok: true, body: { success: true, data: { ...SETTINGS.data, brainCentralId: 'Research' } } }],
    });
    render(<VoiceCallSetting />);
    expect(await screen.findByText(/choose a voice central above/i)).toBeInTheDocument();
    const select = await screen.findByLabelText('Voice central');
    expect(Array.from((select as HTMLSelectElement).options).map((o) => o.text)).toEqual(['None chosen', '★ Main', '★ Research']);
    fireEvent.change(select, { target: { value: 'Research' } });
    await waitFor(() => expect(fetchFn).toHaveBeenCalledWith('/api/voice/settings', expect.objectContaining({ body: '{"brainCentralId":"Research"}' })));
    act(() => useMcpStore.setState({ centrals: new Map() }));
    expect(screen.getByText('The chosen one (not running)')).toBeInTheDocument();
  });

  it('changes the voice', async () => {
    const fetchFn = mockFetch({
      'GET /api/voice/settings': [{ ok: true, body: SETTINGS }],
      'GET /api/voice/status': [{ ok: true, body: STATUS_NO_CENTRAL }],
      'PUT /api/voice/settings': [{ ok: true, body: { success: true, data: { ...SETTINGS.data, voice: 'cinder' } } }],
    });
    render(<VoiceCallSetting />);
    const select = await screen.findByLabelText('Voice', { selector: 'select' });
    fireEvent.change(select, { target: { value: 'cinder' } });
    await waitFor(() => expect(fetchFn).toHaveBeenCalledWith('/api/voice/settings', expect.objectContaining({ body: '{"voice":"cinder"}' })));
  });

  it('renders nothing on a device the Mac answers 404', async () => {
    mockFetch({ 'GET /api/voice/settings': [{ ok: false }] });
    const { container } = render(<VoiceCallSetting />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
