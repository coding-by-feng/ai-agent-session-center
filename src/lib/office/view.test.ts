import { describe, expect, it } from 'vitest';
import { azimuthOf, clampZoom, ease, fitView, groundAt, paddingFor, pickRobot, project, sideIsBack, turnBy, zoomAt, type OfficeViewState } from './view';

const size = { width: 1440, height: 900 };
const view: OfficeViewState = { x: 1, z: -2, zoom: 80, az: azimuthOf(0) };

describe('project and groundAt', () => {
  it('puts the point looked at in the middle', () => {
    expect(project(view, size, [1, 0, -2])).toEqual({ x: 720, y: 450 });
  });
  it('finds the ground point under a pixel again, at every quarter turn', () => {
    for (let k = 0; k < 4; k += 1) {
      const v = { ...view, az: azimuthOf(k) };
      const p = project(v, size, [4, 0, 3]);
      const g = groundAt(v, size, p.x, p.y);
      expect(g.x).toBeCloseTo(4);
      expect(g.z).toBeCloseTo(3);
    }
  });
  it('draws higher things higher up', () => {
    expect(project(view, size, [1, 2, -2]).y).toBeLessThan(450);
  });
});

describe('zoomAt', () => {
  it('keeps the point under the cursor where it is', () => {
    const before = groundAt(view, size, 300, 200);
    const next = zoomAt(view, size, 300, 200, 1.5);
    const after = groundAt(next, size, 300, 200);
    expect(next.zoom).toBeCloseTo(120);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.z).toBeCloseTo(before.z);
  });
  it('stays inside its limits', () => {
    expect(clampZoom(1)).toBeGreaterThan(1);
    expect(clampZoom(1e6)).toBeLessThan(1000);
  });
});

describe('fitView', () => {
  it('shows the whole box inside the padding, wide and narrow', () => {
    for (const s of [size, { width: 390, height: 700 }]) {
      for (let k = 0; k < 4; k += 1) {
        const box = { minX: -5, maxX: 7, minZ: -4, maxZ: 6, height: 2 };
        const pad = { top: 60, right: 20, bottom: 30, left: 20 };
        const v = fitView(box, s, azimuthOf(k), pad);
        for (const x of [box.minX, box.maxX]) for (const z of [box.minZ, box.maxZ]) for (const y of [0, box.height]) {
          const p = project(v, s, [x, y, z]);
          expect(p.x).toBeGreaterThanOrEqual(pad.left - 0.01);
          expect(p.x).toBeLessThanOrEqual(s.width - pad.right + 0.01);
          expect(p.y).toBeGreaterThanOrEqual(pad.top - 0.01);
          expect(p.y).toBeLessThanOrEqual(s.height - pad.bottom + 0.01);
        }
      }
    }
  });
});

describe('turnBy', () => {
  it('turns the short way and keeps counting', () => {
    expect(turnBy(0, 1)).toBe(1);
    expect(turnBy(3, 1)).toBe(4);
    expect(azimuthOf(4) - azimuthOf(0)).toBeCloseTo(Math.PI * 2);
  });
  it('knows which walls stand at the back', () => {
    expect([sideIsBack('n', 0), sideIsBack('w', 0), sideIsBack('s', 0), sideIsBack('e', 0)]).toEqual([true, true, false, false]);
    expect([sideIsBack('n', 2), sideIsBack('w', 2), sideIsBack('s', 2), sideIsBack('e', 2)]).toEqual([false, false, true, true]);
    expect(sideIsBack('n', 4)).toBe(sideIsBack('n', 0));
  });
});

describe('ease', () => {
  it('moves towards the target and lands on it', () => {
    let v = view;
    const to = { ...view, x: 9, zoom: 200, az: azimuthOf(1) };
    for (let i = 0; i < 400; i += 1) v = ease(v, to, 1 / 60);
    expect(v).toEqual(to);
  });
});

describe('pickRobot', () => {
  const at = (id: string, x: number, z: number) => ({ id, x, y: 0.3, z, grow: 1 });
  it('takes the robot under the cursor, the one in front when two overlap', () => {
    const p = project(view, size, [2, 1, 1]);
    expect(pickRobot([at('a', 2, 1), at('far', -6, -6)], view, size, p.x, p.y)).toBe('a');
    expect(pickRobot([at('behind', 1.6, 0.6), at('front', 2, 1)], view, size, p.x, p.y)).toBe('front');
  });
  it('is null over empty floor, and for a desk that has shrunk away', () => {
    expect(pickRobot([at('a', 2, 1)], view, size, 5, 5)).toBeNull();
    const p = project(view, size, [2, 1, 1]);
    expect(pickRobot([{ ...at('a', 2, 1), grow: 0 }], view, size, p.x, p.y)).toBeNull();
  });
});

describe('paddingFor', () => {
  const box = { minX: -6, maxX: 6, minZ: -6, maxZ: 6, height: 1.5 };
  const edges = (size: { width: number; height: number }, menuOpen: boolean): [number, number] => {
    const v = fitView(box, size, azimuthOf(0), paddingFor(size, menuOpen));
    const xs = [-6, 6].flatMap((x) => [-6, 6].map((z) => project(v, size, [x, 0, z]).x));
    return [Math.min(...xs), Math.max(...xs)];
  };

  it('keeps the whole office clear of the open style menu', () => {
    const size = { width: 1440, height: 900 };
    const [left, right] = edges(size, true);
    expect(left).toBeGreaterThanOrEqual(75);
    expect(right).toBeLessThanOrEqual(1440 - 420);
    expect(edges(size, false)[1]).toBeGreaterThan(1440 - 420);
  });

  it('leaves the office where it is when the menu would take most of a narrow view', () => {
    for (const width of [390, 800]) expect(paddingFor({ width, height: 760 }, true)).toEqual(paddingFor({ width, height: 760 }, false));
  });
});
