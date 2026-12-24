// The calls focus panel's 3D view draws only the sessions in its entries (`onlySessionIds`, Dec 24 2026). Code review:
// the room labels still counted every session, so a room read "4 agents" over one robot. The scene is mounted with
// the WebGL parts stubbed and the props reaching RoomLabels and SessionRobot captured.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Session } from '@/types';

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children }: { children: ReactNode }) => <div data-testid="canvas">{children}</div>,
  useThree: (sel?: (s: unknown) => unknown) => {
    const state = { scene: { background: null, fog: null }, gl: { toneMappingExposure: 1, setClearColor: () => {} }, invalidate: () => {} };
    return sel ? sel(state) : state;
  },
  useFrame: () => {},
}));
vi.mock('@react-three/drei', () => ({ OrbitControls: () => null }));
const seen = vi.hoisted(() => ({ labels: [] as Map<string, Session>[], robots: [] as string[] }));
vi.mock('./RoomLabels', () => ({ default: (p: { sessions: Map<string, Session> }) => { seen.labels.push(p.sessions); return null; } }));
vi.mock('./SessionRobot', () => ({ default: (p: { session: Session }) => { seen.robots.push(p.session.sessionId); return null; } }));
vi.mock('./CyberdromeEnvironment', () => ({ default: () => null }));
vi.mock('./SubagentConnections', () => ({ default: () => null }));
vi.mock('./CameraController', () => ({ default: () => null }));
vi.mock('./SceneOverlay', () => ({ default: () => null }));

import CyberdromeScene from './CyberdromeScene';
import { useSessionStore } from '@/stores/sessionStore';

const s = (id: string): Session =>
  ({ sessionId: id, title: id, projectName: 'p', status: 'working', source: 'ssh', lastActivityAt: 1, events: [], promptHistory: [] }) as unknown as Session;

beforeEach(() => {
  seen.labels = [];
  seen.robots = [];
  useSessionStore.setState({ sessions: new Map(['a', 'b', 'c', 'd'].map((id) => [id, s(id)])) });
});

describe('CyberdromeScene with onlySessionIds', () => {
  it('robots and room labels both see only the listed sessions', () => {
    const { container } = render(<CyberdromeScene onlySessionIds={new Set(['a', 'c'])} />);
    expect(container.querySelector('[data-testid="canvas"]')).toBeTruthy();
    expect(new Set(seen.robots)).toEqual(new Set(['a', 'c']));
    expect([...(seen.labels.at(-1)?.keys() ?? [])].sort()).toEqual(['a', 'c']);
  });

  it('without it, every session (the LIVE scene is unchanged)', () => {
    render(<CyberdromeScene />);
    expect([...(seen.labels.at(-1)?.keys() ?? [])].sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});
