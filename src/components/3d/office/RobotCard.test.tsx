import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import type { Bubble } from '@/lib/office/people';
import RobotCard from './RobotCard';
import { createStage, type OfficeStage } from './stage';

const surface = { current: null as HTMLElement | null };
let stage: OfficeStage;
const onShown = vi.fn();
const show = (hovered: string | null, doing: Bubble | null = null, covered = false) => <RobotCard stage={stage} surface={surface} hovered={hovered} covered={covered} onShown={onShown} doing={doing} />;
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const card = () => screen.queryByTestId('robot-card');

beforeEach(() => {
  vi.useFakeTimers();
  stage = createStage();
  for (const [i, id] of ['s1', 's2'].entries()) stage.spots.set(id, { id, x: i * 3, y: 0, z: 0, grow: 1 });
  surface.current = document.body.appendChild(document.createElement('div'));
  const session = (sessionId: string, title: string) => [sessionId, { sessionId, title, status: 'approval', pendingTool: 'Bash', pendingToolDetail: 'npm test', promptHistory: [], events: [] } as unknown as Session] as const;
  useSessionStore.setState({ sessions: new Map([session('s1', 'Fix the build'), session('s2', 'Write the docs')]) });
});
afterEach(() => { surface.current?.remove(); vi.useRealTimers(); });

describe('RobotCard', () => {
  it('opens when the mouse rests on a robot, not while it passes over', () => {
    const view = render(show('s1'));
    wait(200);
    view.rerender(show(null));
    wait(1000);
    expect(card()).toBeNull();
    view.rerender(show('s1'));
    wait(350);
    expect(card()).toHaveTextContent('Fix the build');
    expect(card()).toHaveTextContent('Bash: npm test');
    expect(card()).toHaveTextContent('Click the robot to open it');
  });

  it('names the terminal when that is where a click goes, but not in a call, where a click may switch the call', () => {
    useSessionStore.setState((s) => ({ sessions: new Map([...s.sessions].map(([id, x]) => [id, { ...x, terminalId: 'term-1' }])) }));
    const view = render(show('s1'));
    wait(350);
    expect(card()).toHaveTextContent('Click the robot to open its terminal');
    view.rerender(<RobotCard stage={stage} surface={surface} hovered="s1" inCall onShown={onShown} doing={null} />);
    expect(card()).toHaveTextContent('Click the robot to open it');
    expect(card()).not.toHaveTextContent('terminal');
  });

  it('stays while the pointer is on the card and closes after it leaves', () => {
    const view = render(show('s1'));
    wait(350);
    view.rerender(show(null));
    wait(100);
    fireEvent.mouseEnter(card()!);
    wait(2000);
    expect(card()).not.toBeNull();
    fireEvent.mouseLeave(card()!);
    wait(250);
    expect(card()).toBeNull();
  });

  it('stays when the pointer goes straight from the robot onto the card, whichever event comes first', () => {
    const view = render(show('s1'));
    wait(350);
    fireEvent.mouseEnter(card()!);
    view.rerender(show(null));
    wait(2000);
    expect(card()).not.toBeNull();
    fireEvent.mouseLeave(card()!);
    wait(250);
    expect(card()).toBeNull();
  });

  it('says what a busy robot is doing, and tells the scene whose card is open', () => {
    useSessionStore.setState((s) => ({ sessions: new Map([...s.sessions].map(([id, x]) => [id, { ...x, status: 'working' as const }])) }));
    const view = render(show('s1', { key: 'office.bubble.editing', name: 'Page.tsx' }));
    wait(350);
    expect(card()).toHaveTextContent('Editing Page.tsx');
    expect(onShown).toHaveBeenLastCalledWith('s1');
    view.rerender(show(null));
    wait(250);
    expect(onShown).toHaveBeenLastCalledWith(null);
  });

  it('moves to another robot the mouse rests on', () => {
    const view = render(show('s1'));
    wait(350);
    view.rerender(show('s2'));
    wait(350);
    expect(card()).toHaveTextContent('Write the docs');
  });

  it.each([
    ['a press', () => fireEvent.pointerDown(surface.current!)],
    ['the wheel', () => fireEvent.wheel(surface.current!)],
    ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
    ['the view moving', () => act(() => { stage.view = { ...stage.view, x: 2 }; stage.listeners.forEach((f) => f()); })],
    ['a robot that is gone', () => act(() => { stage.spots.delete('s1'); stage.listeners.forEach((f) => f()); })],
  ])('closes on %s', (_, happen) => {
    render(show('s1'));
    wait(350);
    expect(card()).not.toBeNull();
    happen();
    expect(card()).toBeNull();
    wait(1000);
    expect(card()).toBeNull();
  });

  it('closes when a session opens over the office, whose frames then stop', () => {
    const view = render(show('s1'));
    wait(350);
    view.rerender(show(null, null, true));
    expect(card()).toBeNull();
  });

  it('goes along with a robot that stands up or slides to its new desk', () => {
    render(show('s1'));
    wait(350);
    act(() => { stage.spots.set('s1', { id: 's1', x: 2, y: 0.3, z: 0, grow: 1 }); stage.listeners.forEach((f) => f()); });
    expect(card()).toHaveTextContent('Fix the build');
  });

  it('keeps Escape to itself, so nothing behind the card closes too', () => {
    const behind = vi.fn();
    window.addEventListener('keydown', behind);
    render(show('s1'));
    wait(350);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(card()).toBeNull();
    expect(behind).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(behind).toHaveBeenCalledOnce();
    window.removeEventListener('keydown', behind);
  });

  it('does not open after a press made before it was due', () => {
    render(show('s1'));
    wait(200);
    fireEvent.pointerDown(surface.current!);
    wait(1000);
    expect(card()).toBeNull();
  });
});
