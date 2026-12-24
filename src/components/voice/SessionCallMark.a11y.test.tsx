// The 📞 card mark for assistive tech (Dec 24 2026, code review): it was a clickable role="img" inside the card's own
// button, so its long label ("Call paused. Click to resume it.") joined the card's accessible name, with no keyboard
// path of its own. Now the mark is decorative (aria-hidden; the click stays for the pointer, the CALLS frame is the
// keyboard path) and the card says the call's state in its description: rail card, rail chip and LIVE card.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { Session } from '@/types';
import { useVoiceCallStore, resetVoiceCallsForTests, type DesktopCall } from '@/stores/voiceCallStore';
import { useSessionStore } from '@/stores/sessionStore';
import SessionSwitcher from '@/components/session/SessionSwitcher';
import SessionChipRow from '@/components/session/SessionChipRow';
import LiveBoard from '@/components/live/LiveBoard';

const s = (id: string, title: string, over: Partial<Session> = {}): Session =>
  ({ sessionId: id, title, projectName: 'p', status: 'working', lastActivityAt: 1, events: [], promptHistory: [], ...over }) as unknown as Session;
const call = (sessionId: string, over: Partial<DesktopCall> = {}): DesktopCall => ({
  key: `k-${sessionId}`, callId: `c-${sessionId}`, target: { sessionId, title: sessionId }, phase: 'live', message: null, muted: false,
  paused: false, pausedAt: null, startedAt: 1, lines: [], sessionState: null, waiting: null, centralId: null, added: [], endedAt: null,
  panelClosed: false, changedAt: 0, ...over,
});

const cur = s('cur', 'Current one');
const paused = s('p1', 'Build fix', { status: 'idle' });
const live = s('l1', 'API tests');

beforeEach(() => {
  resetVoiceCallsForTests();
  useVoiceCallStore.setState({ calls: { a: call('p1', { paused: true }), b: call('l1') }, currentKey: 'b' });
  useSessionStore.setState({ sessions: new Map([cur, paused, live].map((x) => [x.sessionId, x])), selectedSessionId: null });
});
afterEach(() => resetVoiceCallsForTests());

describe('the 📞 mark is decorative; the card describes the call', () => {
  it('the mark is hidden from assistive tech and is no img', () => {
    render(<SessionChipRow sessions={[paused]} onSwitch={() => {}} actions />);
    const mark = screen.getByTestId('session-call-mark');
    expect(mark.getAttribute('aria-hidden')).toBe('true');
    expect(mark.getAttribute('role')).toBeNull();
    expect(mark.getAttribute('aria-label')).toBeNull();
  });

  it('a rail chip: its name is the session, its description the call', () => {
    render(<SessionChipRow sessions={[paused]} onSwitch={() => {}} actions />);
    const chip = screen.getByRole('button', { name: /Build fix/ });
    expect(chip).toHaveAccessibleName(expect.not.stringMatching(/Click|Call/));
    expect(chip).toHaveAccessibleDescription('call paused');
  });

  it('a rail card', () => {
    render(<MemoryRouter><SessionSwitcher currentSession={cur} sessions={new Map([cur, live].map((x) => [x.sessionId, x]))} onSwitch={() => {}} /></MemoryRouter>);
    const card = screen.getAllByRole('button').find((b) => b.getAttribute('data-status') && b.textContent?.includes('API tests'));
    expect(card).toBeTruthy();
    expect(card).toHaveAccessibleName(expect.not.stringMatching(/On a call|Click/));
    expect(card).toHaveAccessibleDescription('in a call');
  });

  it('a LIVE card keeps its note in the description and adds the call', () => {
    render(<MemoryRouter><LiveBoard sessions={[live]} /></MemoryRouter>);
    const card = screen.getByRole('button', { name: /^Open API tests/ });
    expect(card).toHaveAccessibleName(expect.not.stringMatching(/On a call|Click to/));
    expect(card).toHaveAccessibleDescription(expect.stringContaining('in a call'));
  });

  it('a session waiting on you: "call waiting for you"', () => {
    useVoiceCallStore.setState({ calls: { a: call('p1', { paused: true, waiting: 'input' }) }, currentKey: 'a' });
    render(<SessionChipRow sessions={[paused]} onSwitch={() => {}} actions />);
    expect(screen.getByRole('button', { name: /Build fix/ })).toHaveAccessibleDescription('call waiting for you');
  });
});
