/** Christmas: snowy pines, a cabin, a snowman, and a tree with presents under it. */
import { pine, times } from '../propsNature';
import { bulbs, edgeLines, gift, glow, star } from '../propsFestive';
import * as THREE from 'three';
import { planks } from '../textures';
import { BACK, QUARTER, type OfficeStyle } from './types';

const LIGHTS = ['#ff5a4d', '#ffd24a', '#5ad0ff'];
const green = (dark: boolean) => (dark ? '#2f6b52' : '#3f7f62');

export const christmas: OfficeStyle = {
  sky: ['#e3edf6', '#16213a'],
  ground: ['#eef4fa', '#7f93b5'],
  cap: ['#ffffff', '#c3d0e4'],
  floor: (dark) => (dark ? planks('#75503d', '#6d4a38', '#553829') : planks('#d9a878', '#cf9c6b', '#b78354')),
  palette: (dark) => (dark
    ? { wall: '#2f6b52', wood: '#8f5a3c', desk: '#e0d6c6', chair: '#b03a37', accent: '#c23b38', soft: '#e9c46a', leaf: '#3f7a56', leaf2: '#346a4a', slab: '#a9b9d3', court: '#93a5c4' }
    : { wall: '#3c8262', wood: '#b0703f', desk: '#fbf4e8', chair: '#cc4440', accent: '#c93b37', soft: '#f1cd74', ink: '#4a2415', leaf: '#4a8f66', leaf2: '#3a7c56', slab: '#ffffff', court: '#f6fafd' }),
  edge: (b, dark) => {
    const snow = dark ? '#c9d6ea' : '#ffffff';
    const c = green(dark);
    for (const [x, s] of [[-4.7, 1.6], [-3.3, 1.2], [1.4, 1.25], [2.7, 1.6], [4.2, 1.3]]) pine(b, [x, 0, BACK - 0.05], { s, c, snow });
    for (const [z, s] of [[0.4, 1.2], [1.6, 1.55], [3, 1.2], [4.5, 1.5]]) pine(b, [BACK - 0.05, 0, z], { s, c, snow });
    b.at([-1.1, 0, BACK - 0.2], {}, () => {
      b.box([1.9, 1.05, 1.1], [0, 0.52, 0], dark ? '#7a4a35' : '#a5633f');
      b.add('cabin roof', () => {
        const roof = new THREE.CylinderGeometry(0.02, 1.25, 0.8, 4, 1).toNonIndexed();
        roof.computeVertexNormals();
        return roof;
      }, [0, 1.4, 0], snow, { r: [0, Math.PI / 4, 0], s: [1.15, 1, 0.9] });
      b.box([0.36, 0.62, 0.04], [0, 0.31, 0.56], '#c23b38');
      for (const x of [-0.6, 0.6]) b.box([0.34, 0.34, 0.04], [x, 0.6, 0.56], '#ffd27a', { e: dark ? 1.3 : 0.4 });
      b.box([0.24, 0.6, 0.24], [0.55, 1.6, -0.1], '#8a5a4a');
    });
    b.at([BACK - 0.05, 0, -1.6], {}, () => {
      for (const [r, y] of [[0.42, 0.36], [0.3, 0.92], [0.22, 1.33]]) b.ball(r, [0, y, 0], snow);
      b.cone(0.05, 0.24, [0.26, 1.33, 0.06], '#f0812f', { r: [0, 0, -QUARTER] });
      b.cyl(0.2, 0.22, 0.09, [0, 1.14, 0], '#c93b37');
      b.cyl(0.15, 0.15, 0.24, [0, 1.62, 0], '#2c2a35');
      b.cyl(0.25, 0.25, 0.03, [0, 1.51, 0], '#2c2a35');
    });
    edgeLines(b, '#7a4a35', 21, bulbs(b, [...LIGHTS, '#7fe08a'], dark));
    if (!dark) return;
    b.pool([-1.1, 0.03, BACK + 0.6], 1.2, 0.4);
    b.pool([0, 0.05, 0], 2.2, 0.26);
  },
  yard: (b, dark) => {
    b.at([1.42, 0.03, 0.05], { s: 0.86 }, () => {
      pine(b, [0, 0, 0], { s: 1.45, c: green(dark) });
      times(26, (i) => {
        const t = i / 26;
        const r = 0.74 * (1 - t) + 0.08;
        glow(b, 0.05, [Math.cos(i * 2.4) * r, 0.62 + t * 1.35, Math.sin(i * 2.4) * r], [...LIGHTS, '#ff9ad0'][i % 4], dark ? 2 : 0.6);
      });
      star(b, [0, 2.62, 0], 0.2, dark ? 1.5 : 0.5);
    });
    gift(b, [0.2, 0.03, 1.35], 0.42, '#c93b37');
    gift(b, [0.7, 0.03, 1.75], 0.32, '#2f7f9a');
    gift(b, [1.7, 0.03, 1.5], 0.36, '#e9b949', '#c93b37');
    gift(b, [-0.95, 0.03, 1.35], 0.38, '#3f8f66', '#ffe9b8');
    if (dark) b.pool([1.42, 0.06, 0.2], 1.7, 0.5);
  },
};
