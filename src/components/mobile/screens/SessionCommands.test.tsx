// The Commands tab on the phone (Dec 24 2026): the card until Full control is open, then the session's shell.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Session } from '@/types';

const view = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('./SessionTerminal', () => ({ PhoneTerminalView: (props: Record<string, unknown>) => { view.props = props; return <div data-testid="shell" />; } }));

import SessionCommands from './SessionCommands';
import CommandsInput from '../terminal/CommandsInput';
import { useFullControlStore } from '@/stores/fullControlStore';

let state: string;
let shellReply: { status: number; body: unknown };
const calls: string[] = [];
const session = (opsTerminalId: string | null) => ({ sessionId: 's1', projectPath: '/Users/me/billing-api', opsTerminalId }) as unknown as Session;

beforeEach(() => {
  state = 'off';
  shellReply = { status: 200, body: { ok: true } };
  calls.length = 0;
  view.props = null;
  useFullControlStore.setState({ view: 'unknown', busy: false, error: null, question: null });
  Object.assign(window, { webkit: { messageHandlers: { aascFullControl: { postMessage: () => {} } } } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const [status, body] = url === '/api/phone-control' ? [200, { data: { state, openForMs: 60_000, encrypted: true } }]
      : url.endsWith('/challenge') ? [200, { data: { nonce: 'n'.repeat(32), device: 'dev-1234' } }] : [shellReply.status, shellReply.body];
    return { ok: status < 400, status, json: async () => body } as Response;
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { webkit?: unknown }).webkit;
});

describe('SessionCommands', () => {
  it('says how to turn Full control on, and starts nothing before that', async () => {
    render(<SessionCommands session={session(null)} />);
    expect(await screen.findByText('Needs Full control')).toBeInTheDocument();
    state = 'locked';
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('button', { name: 'Unlock' })).toBeInTheDocument();
    expect(calls.some((c) => c.includes('reconnect-ops-terminal'))).toBe(false);
  });

  it('starts one shell when there is none, and shows it', async () => {
    state = 'open';
    const { rerender } = render(<SessionCommands session={session(null)} />);
    await waitFor(() => expect(calls).toContain('POST /api/sessions/s1/reconnect-ops-terminal'));
    rerender(<SessionCommands session={session('ops-1')} />);
    expect(screen.getByTestId('shell')).toBeInTheDocument();
    expect(view.props).toMatchObject({ terminalId: 'ops-1', shell: true, controlSessionId: null });
    // Ended with `exit`: it waits for the person, and never starts another by itself.
    rerender(<SessionCommands session={session(null)} />);
    expect(await screen.findByText('The shell ended')).toBeInTheDocument();
    expect(calls.filter((c) => c.includes('reconnect-ops-terminal'))).toHaveLength(1);
  });

  it('says why a shell could not start', async () => {
    state = 'open';
    shellReply = { status: 429, body: { error: 'Too many terminals' } };
    render(<SessionCommands session={session(null)} />);
    expect(await screen.findByText('Too many terminals')).toBeInTheDocument();
  });

  it('gives way to Unlock the moment Full control locks', async () => {
    state = 'open';
    render(<SessionCommands session={session('ops-1')} />);
    await screen.findByTestId('shell');
    act(() => useFullControlStore.setState({ view: 'locked' }));
    expect(screen.queryByTestId('shell')).toBeNull();
    expect(screen.getByRole('button', { name: 'Unlock' })).toBeInTheDocument();
  });
});

it('the keys send their bytes, and Run runs the line, an empty one too', () => {
  const onKey = vi.fn();
  const onRun = vi.fn();
  const props = { folder: 'billing-api', onChange: () => {}, onKey, onRun, disabled: false, sending: false };
  const { rerender } = render(<CommandsInput {...props} value="" />);
  expect(screen.getByPlaceholderText('Run in billing-api…')).toBeInTheDocument();
  for (const name of ['Escape', 'Tab', 'Up arrow', 'Down arrow', 'Control C, stop it']) fireEvent.click(screen.getByRole('button', { name }));
  expect(onKey.mock.calls.flat()).toEqual(['\x1b', '\t', '\x1b[A', '\x1b[B', '\x03']);
  expect(screen.getByRole('button', { name: 'Run' })).toBeEnabled();
  rerender(<CommandsInput {...props} value="npm test" />);
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  expect(onRun).toHaveBeenCalledTimes(1);
});
