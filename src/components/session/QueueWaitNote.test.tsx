import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const native = vi.hoisted(() => ({ app: false }));
vi.mock('@/lib/platform', async (orig) => ({
  ...(await orig<typeof import('@/lib/platform')>()),
  isNativeMobileApp: () => native.app,
}));
vi.mock('@/lib/deviceIdentity', async (orig) => ({
  ...(await orig<typeof import('@/lib/deviceIdentity')>()),
  getClientId: () => 'phone-1',
}));

import QueueWaitNote from './QueueWaitNote';
import { usePresenceStore } from '@/stores/presenceStore';
import { useQueueBlockStore } from '@/stores/queueBlockStore';

const props = {
  sessionId: 's1',
  items: [{ id: 1, type: 'once' as const, disabled: false }, { id: 2, type: 'once' as const, disabled: true }],
  autoSend: true,
  automationPaused: false,
  held: false,
  sessionStatus: 'working',
  agent: 'Claude',
  phone: true,
};

describe('QueueWaitNote', () => {
  beforeEach(() => {
    native.app = false;
    usePresenceStore.setState({ received: true, workspaceWriter: 'mac-1' } as never);
    useQueueBlockStore.setState({ blocks: new Map() });
  });

  it('says why the Mac wouldn’t send this session’s next prompt', () => {
    useQueueBlockStore.setState({ blocks: new Map([['s1', { itemId: 1, why: 'no-agent' }], ['s2', { itemId: 1, why: 'failed' }]]) });
    render(<QueueWaitNote {...props} sessionStatus="idle" />);
    expect(screen.getByTestId('queue-wait-note')).toHaveAttribute('data-kind', 'refused');
    expect(screen.getByRole('status')).toHaveTextContent('Claude isn’t running in this session’s terminal');
  });

  it('says the next prompt waits for the turn to end', () => {
    render(<QueueWaitNote {...props} />);
    expect(screen.getByRole('status')).toHaveTextContent('Sends the next prompt when Claude finishes this turn.');
  });

  it('is absent when the session is free to send', () => {
    render(<QueueWaitNote {...props} sessionStatus="waiting" />);
    expect(screen.queryByTestId('queue-wait-note')).toBeNull();
  });

  it('in the phone app with no Mac window (the phone is the writer), says nothing sends', () => {
    native.app = true;
    usePresenceStore.setState({ received: true, workspaceWriter: 'phone-1' } as never);
    render(<QueueWaitNote {...props} />);
    expect(screen.getByTestId('queue-wait-note')).toHaveAttribute('data-kind', 'no-sender');
  });

  it('in the phone app with a Mac window as the writer, only the turn is named', () => {
    native.app = true;
    render(<QueueWaitNote {...props} />);
    expect(screen.getByTestId('queue-wait-note')).toHaveAttribute('data-kind', 'busy');
  });

  it('never claims "no sender" before the server’s presence has arrived', () => {
    native.app = true;
    usePresenceStore.setState({ received: false, workspaceWriter: null } as never);
    render(<QueueWaitNote {...props} />);
    expect(screen.getByTestId('queue-wait-note')).toHaveAttribute('data-kind', 'busy');
  });
});
