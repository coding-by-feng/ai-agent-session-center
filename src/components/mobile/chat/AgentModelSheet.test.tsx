// AgentModelSheet — OpenCode's and Antigravity's models and efforts (Dec 25 2026).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Session } from '@/types';
import type { AgentModelsResponse } from '@/types/api';
import AgentModelSheet from './AgentModelSheet';

const sender = vi.hoisted(() => ({ sendInOrder: vi.fn(), queue: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('./usePromptSender', () => ({ usePromptSender: () => sender }));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: toast }));

const AGY: AgentModelsResponse = {
  agent: 'antigravity',
  models: [
    { id: 'gemini-helium', label: 'Gemini Helium', efforts: ['low', 'high', 'xhigh'] },
    { id: 'gemini-4-hydrogen', label: 'Gemini Hydrogen', efforts: ['low', 'high'] },
  ],
  current: { model: 'gemini-helium', effort: 'xhigh' },
};
const OPENCODE: AgentModelsResponse = {
  agent: 'opencode',
  models: [
    { id: 'v/opus', label: 'Opus 5.5', provider: 'v', efforts: ['low', 'high'] },
    ...Array.from({ length: 14 }, (_, i) => ({ id: `v/m${i}`, label: `Model ${i}`, provider: 'v', efforts: [] })),
  ],
  current: { model: 'v/m1', effort: null },
};

let data: AgentModelsResponse;
let fetchMock: ReturnType<typeof vi.fn>;
const session = (over: Partial<Session> = {}) => ({ sessionId: 's1', status: 'waiting', cliSource: 'antigravity', ...over }) as unknown as Session;
const sheet = () => screen.getByTestId('model-sheet');
const row = (name: RegExp) => within(sheet()).getByRole('button', { name });
const apply = () => row(/^Apply/);
const open = async (s = session()) => {
  render(<AgentModelSheet open onClose={() => {}} session={s} />);
  await within(sheet()).findByText(/^Now /);
};

beforeEach(() => {
  data = AGY;
  toast.mockReset();
  sender.sendInOrder.mockReset().mockResolvedValue({ ok: true });
  sender.queue.mockReset().mockResolvedValue({ ok: true });
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data }) }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Antigravity', () => {
  it('shows what runs now, and says the pick becomes the default', async () => {
    await open();
    expect(within(sheet()).getByText('Now Gemini Helium · effort xhigh')).toBeInTheDocument();
    expect(within(sheet()).getByText(/default for new sessions/)).toBeInTheDocument();
    expect(apply()).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps to the efforts the picked model takes, and sends one slug', async () => {
    await open();
    fireEvent.click(row(/^Gemini Hydrogen/));
    expect(within(sheet()).queryByRole('button', { name: /^Extra high/ })).toBeNull();
    expect(apply()).toHaveTextContent('Apply · Gemini Hydrogen · High');
    fireEvent.click(row(/^Low/));
    vi.useFakeTimers();
    data = { ...AGY, current: { model: 'gemini-4-hydrogen', effort: 'low' } };
    fireEvent.click(apply());
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(sender.sendInOrder).toHaveBeenCalledWith([{ text: '/model gemini-4-hydrogen-low' }]);
    expect(toast).toHaveBeenCalledWith('Now Gemini Hydrogen · Low', 'success');
  });

  it('does not claim a change its screen doesn’t show', async () => {
    await open();
    fireEvent.click(row(/^Low/));
    vi.useFakeTimers();
    fireEvent.click(apply());
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/doesn’t show the new model/), 'info');
  });

  it('waits in the queue behind a turn', async () => {
    await open(session({ status: 'working' }));
    fireEvent.click(row(/^Low/));
    fireEvent.click(apply());
    await waitFor(() => expect(sender.queue).toHaveBeenCalledWith({ text: '/model gemini-helium-low' }));
    expect(sender.sendInOrder).not.toHaveBeenCalled();
  });
});

describe('OpenCode', () => {
  beforeEach(() => { data = OPENCODE; });

  it('finds a model in a long list and switches it with nothing typed', async () => {
    await open(session({ cliSource: 'opencode' }));
    expect(within(sheet()).queryByText(/^Effort/)).toBeNull();
    fireEvent.change(within(sheet()).getByRole('searchbox'), { target: { value: 'opus' } });
    fireEvent.click(row(/^Opus 5.5/));
    fireEvent.click(row(/^High/));
    fireEvent.click(apply());
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Now Opus 5.5 · High', 'success'));
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect(url).toBe('/api/sessions/s1/agent-model');
    expect(JSON.parse(String(init.body))).toEqual({ model: 'v/opus', effort: 'high' });
    expect(sender.sendInOrder).not.toHaveBeenCalled();
  });

  it('does not close the next sheet when a slow switch ends after this one was dismissed', async () => {
    const onClose = vi.fn();
    const s = session({ cliSource: 'opencode' });
    const { rerender } = render(<AgentModelSheet open onClose={onClose} session={s} />);
    await within(sheet()).findByText(/^Now /);
    fireEvent.click(row(/^Opus 5.5/));
    let finish: (value: unknown) => void = () => {};
    fetchMock.mockReturnValueOnce(new Promise((done) => { finish = done; }));
    fireEvent.click(apply());
    rerender(<AgentModelSheet open={false} onClose={onClose} session={s} />);
    await act(async () => finish({ ok: true, json: async () => ({ data: {} }) }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Now Opus 5.5', 'success'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows why there is no list, and tries again', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'Restart this session once' }) });
    render(<AgentModelSheet open onClose={() => {}} session={session({ cliSource: 'opencode' })} />);
    expect(await within(sheet()).findByText('Restart this session once')).toBeInTheDocument();
    fireEvent.click(row(/Try again/));
    expect(await within(sheet()).findByText(/^Now Model 1/)).toBeInTheDocument();
  });
});
