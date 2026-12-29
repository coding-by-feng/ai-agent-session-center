// CardEffects.test.tsx — a session that needs you or finishes shakes its card and sends its robot out (Dec 29 2026).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import { useAlertConfigStore } from '@/stores/alertConfigStore';
import { ALERT_NOTIFY_SETTLE_MS } from '@/lib/alertNotify';
import { DEFAULT_ALERT_CONFIG } from '@/lib/attention';
import { ROBOT_SHOW_MS, SHAKE_MS } from '@/lib/cardEffect';
import type { Session } from '@/types';
import CardEffects from './CardEffects';

const mk = (sessionId: string, over: Partial<Session> = {}): Session =>
  ({ sessionId, status: 'working', title: `Title ${sessionId}`, projectName: 'proj', lastActivityAt: 1, ...over }) as Session;
const show = (...list: Session[]) => act(() => useSessionStore.setState({ sessions: new Map(list.map((s) => [s.sessionId, s])) }));
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const mount = () => render(<MemoryRouter><CardEffects /></MemoryRouter>);
const shaking = () => [...useCardEffectStore.getState().shaking];
let reduced = false;

beforeEach(() => {
  vi.useFakeTimers();
  reduced = false;
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query.includes('reduced-motion'), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
  useUiStore.setState({ detailPanelMinimized: false });
  useAlertConfigStore.setState({ config: DEFAULT_ALERT_CONFIG });
  useCardEffectStore.setState({ on: true, shaking: new Set(), robot: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('CardEffects', () => {
  it('Normal shakes and sends no robot; a first look moves nothing', () => {
    show(mk('old', { status: 'approval' }), mk('a'));
    mount();
    pass(ALERT_NOTIFY_SETTLE_MS);
    expect(shaking()).toEqual([]);
    show(mk('old', { status: 'approval' }), mk('a', { status: 'approval' }));
    pass(ALERT_NOTIFY_SETTLE_MS);
    expect(shaking()).toEqual(['a']);
    expect(screen.queryByTestId('card-robot')).toBeNull();
    pass(SHAKE_MS);
    expect(shaking()).toEqual([]);
  });

  it('Loud sends the robot, which opens the session and goes', () => {
    show(mk('a', { alertLevel: 'loud' }));
    mount();
    show(mk('a', { alertLevel: 'loud', status: 'approval' }));
    pass(ALERT_NOTIFY_SETTLE_MS);
    // By test id: with no layout here, no list is on screen and the robot keeps out of sight.
    const robot = screen.getByTestId('card-robot');
    expect(robot).toHaveAttribute('aria-label', 'Title a needs you. Open it');
    fireEvent.click(robot);
    expect(useSessionStore.getState().selectedSessionId).toBe('a');
    expect(screen.queryByTestId('card-robot')).toBeNull();
  });

  it('the session under the calls panel isn’t looked at, so its card shakes', () => {
    show(mk('a', { status: 'working' }));
    useSessionStore.setState({ selectedSessionId: 'a' });
    useUiStore.setState({ callFocusOpen: true });
    mount();
    show(mk('a', { status: 'waiting' }));
    pass(ALERT_NOTIFY_SETTLE_MS);
    expect(shaking()).toEqual(['a']);
    useUiStore.setState({ callFocusOpen: false });
  });

  it('a finish’s robot stays when the session has gone idle, and goes when it works again', () => {
    show(mk('a', { alertLevel: 'loud', status: 'idle' }));
    mount();
    act(() => useCardEffectStore.setState({ robot: { sessionId: 'a', tone: 'finished', more: 0, shownAt: 1 } }));
    expect(screen.getByTestId('card-robot')).toBeInTheDocument();
    show(mk('a', { alertLevel: 'loud', status: 'working' }));
    expect(screen.queryByTestId('card-robot')).toBeNull();
  });

  it('the robot leaves by itself, waits while pointed at, and goes once answered', () => {
    const loud = (status: Session['status']) => mk('a', { alertLevel: 'loud', status });
    show(loud('working'));
    mount();
    show(loud('approval'));
    pass(ALERT_NOTIFY_SETTLE_MS);
    fireEvent.mouseEnter(screen.getByTestId('card-robot'));
    pass(ROBOT_SHOW_MS * 2);
    fireEvent.mouseLeave(screen.getByTestId('card-robot'));
    pass(ROBOT_SHOW_MS);
    expect(screen.queryByTestId('card-robot')).toBeNull();
    show(loud('working'));
    show(loud('approval'));
    pass(ALERT_NOTIFY_SETTLE_MS);
    expect(screen.getByTestId('card-robot')).toBeInTheDocument();
    show(loud('working'));
    expect(screen.queryByTestId('card-robot')).toBeNull();
  });

  it('stays still for the open session, a Quiet one, one switched off, and under reduced motion', () => {
    const list = (status: Session['status']) => [
      mk('open', { status }), mk('quiet', { status, alertLevel: 'quiet' }), mk('off', { status, cardEffectOff: true }),
    ];
    show(...list('working'));
    useSessionStore.setState({ selectedSessionId: 'open' });
    mount();
    show(...list('approval'));
    pass(ALERT_NOTIFY_SETTLE_MS);
    expect(shaking()).toEqual([]);
    reduced = true;
    show(...list('approval'), mk('b'));
    show(...list('approval'), mk('b', { status: 'approval' }));
    pass(ALERT_NOTIFY_SETTLE_MS);
    expect(shaking()).toEqual([]);
  });
});
