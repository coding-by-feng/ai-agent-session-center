import { plant, times } from '../propsNature';
import { roundTable, sofa } from '../propsBuilt';
import { BACK, paletteOf, type OfficeStyle } from './types';

export const studio: OfficeStyle = {
  sky: ['#e9eef5', '#0f1729'],
  ground: ['#c6d2e2', '#3d4e6e'],
  palette: () => ({}),
  edge: (b, dark) => {
    const c = paletteOf(studio, dark);
    [-4.6, -2.3, 0.1, 2.4, 4.6].forEach((x, i) => plant(b, [x, 0, BACK], i % 2 ? 1.5 : 1.15, c));
    times(4, (i) => plant(b, [BACK, 0, -3.4 + i * 2.4], i % 2 ? 1.15 : 1.5, c));
  },
  yard: (b, dark) => {
    const c = paletteOf(studio, dark);
    sofa(b, [-0.55, 0.02, 1.35], c.accent);
    roundTable(b, [1.3, 0, 1.3], 0.36, 0.36, c.wood, c.metal);
    plant(b, [1.5, 0.02, -0.6], 1.2, c);
  },
};
