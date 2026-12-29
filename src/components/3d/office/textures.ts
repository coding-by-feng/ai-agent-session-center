/** The drawn floors and cloths of the office styles. Each call draws a new picture; whoever bakes it disposes it. */
import * as THREE from 'three';

type Draw = (g: CanvasRenderingContext2D, w: number, h: number) => void;
const TAU = Math.PI * 2;

export function paint(w: number, h: number, draw: Draw): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d');
  if (g) draw(g, w, h);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

export const checks = (n: number, a: string, b: string, line: string) => paint(1024, 1024, (g, w) => {
  const s = w / n;
  for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) {
    g.fillStyle = (i + j) % 2 ? a : b;
    g.fillRect(i * s, j * s, s, s);
    g.strokeStyle = line;
    g.lineWidth = 3;
    g.strokeRect(i * s, j * s, s, s);
  }
});

export const planks = (a: string, b: string, line: string) => paint(1024, 1024, (g, w) => {
  for (let i = 0; i < 10; i += 1) {
    const y = (i * w) / 10;
    g.fillStyle = i % 3 === 1 ? b : a;
    g.fillRect(0, y, w, w / 10);
    g.fillStyle = line;
    g.fillRect(0, y, w, 3);
    g.fillRect(((i * 397) % 900) + 40, y, 3, w / 10);
  }
});

/** Straw mats: [x, y, width, height] in quarters, laid so no four corners meet. */
const MATS = [[0, 0, 2, 1], [2, 0, 1, 2], [3, 0, 1, 2], [0, 1, 2, 1], [0, 2, 1, 2], [1, 2, 1, 2], [2, 2, 2, 1], [2, 3, 2, 1]] as const;
export const tatami = (dark: boolean) => paint(1024, 1024, (g, w) => {
  const u = w / 4;
  const [mats, edge] = dark ? [['#6b7050', '#646a4c'], '#2f3b33'] : [['#dcd9ab', '#d3d1a0'], '#4d6350'];
  MATS.forEach(([x, y, a, b], i) => {
    const wide = a > b;
    g.fillStyle = mats[i % 2];
    g.fillRect(x * u, y * u, a * u, b * u);
    g.strokeStyle = 'rgba(0,0,0,.05)';
    g.lineWidth = 2;
    for (let k = 8; k < u; k += 9) {
      g.beginPath();
      g.moveTo(wide ? x * u : x * u + k, wide ? y * u + k : y * u);
      g.lineTo(wide ? (x + a) * u : x * u + k, wide ? y * u + k : (y + b) * u);
      g.stroke();
    }
    g.fillStyle = edge;
    if (wide) for (const at of [y * u, (y + b) * u - 9]) g.fillRect(x * u, at, a * u, 9);
    else for (const at of [x * u, (x + a) * u - 9]) g.fillRect(at, y * u, 9, b * u);
  });
});

/** Star-and-cross tiles. */
export const zellige = (dark: boolean) => paint(1024, 1024, (g, w) => {
  const c = dark ? ['#2c5a63', '#c9b48a', '#a65a3c', '#1f3f57'] : ['#2f8c93', '#f6ecd6', '#d9804f', '#2a5f8f'];
  const n = 6;
  const s = w / n;
  const square = (half: number) => g.fillRect(-half, -half, half * 2, half * 2);
  const dot = (r: number, color: string) => { g.fillStyle = color; g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill(); };
  g.fillStyle = c[1];
  g.fillRect(0, 0, w, w);
  for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) {
    g.save();
    g.translate((i + 0.5) * s, (j + 0.5) * s);
    g.fillStyle = (i + j) % 2 ? c[0] : c[3];
    square(s * 0.31);
    g.rotate(Math.PI / 4);
    square(s * 0.31);
    dot(s * 0.17, c[1]);
    dot(s * 0.1, c[2]);
    g.restore();
    g.save();
    g.translate(i * s, j * s);
    g.rotate(Math.PI / 4);
    g.fillStyle = c[2];
    square(s * 0.1);
    g.restore();
  }
});

/** Raked gravel with rings round the stones. */
export const raked = (dark: boolean) => paint(1024, 1024, (g, w) => {
  const base = dark ? '#59606a' : '#ece7da';
  const arc = (r: number) => { g.beginPath(); g.arc(300, 740, r, 0, TAU); };
  g.fillStyle = base;
  g.fillRect(0, 0, w, w);
  g.strokeStyle = dark ? 'rgba(20,26,36,.45)' : 'rgba(120,108,84,.32)';
  g.lineWidth = 5;
  for (let y = 12; y < w; y += 24) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
  arc(190);
  g.fill();
  for (let r = 70; r < 190; r += 24) { arc(r); g.stroke(); }
});

export const rangoli = () => paint(1024, 1024, (g) => {
  const c = ['#ff3f7f', '#ffb000', '#12a594', '#7a3fd0', '#ff6a2b', '#fff3d0'];
  const disc = (r: number, color: string) => { g.fillStyle = color; g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill(); };
  const petals = (n: number, r: number, a: number, b: number, color: string, off = 0) => {
    for (let i = 0; i < n; i += 1) {
      g.save();
      g.rotate(((i + off) / n) * TAU);
      g.fillStyle = color;
      g.beginPath();
      g.ellipse(0, -r, a, b, 0, 0, TAU);
      g.fill();
      g.restore();
    }
  };
  g.translate(512, 512);
  disc(400, c[3]);
  petals(24, 420, 44, 60, c[4]);
  petals(24, 420, 22, 34, c[5]);
  petals(16, 310, 52, 92, c[1]);
  petals(16, 310, 24, 52, c[0]);
  petals(16, 250, 26, 40, c[2], 0.5);
  disc(205, c[0]);
  petals(8, 130, 46, 82, c[5]);
  petals(8, 130, 26, 56, c[4]);
  petals(8, 78, 20, 40, c[2], 0.5);
  disc(44, c[1]);
});

export const rug = (a: string, b: string, c: string) => paint(768, 512, (g, w, h) => {
  g.fillStyle = a;
  g.fillRect(0, 0, w, h);
  g.strokeStyle = b;
  g.lineWidth = 16;
  g.strokeRect(28, 28, w - 56, h - 56);
  g.lineWidth = 5;
  g.strokeRect(56, 56, w - 112, h - 112);
  for (let i = 0; i < 4; i += 1) {
    const x = 144 + i * 160;
    for (const [q, color] of [[78, b], [54, c], [28, a]] as const) {
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(x, h / 2 - q * 1.5);
      g.lineTo(x + q, h / 2);
      g.lineTo(x, h / 2 + q * 1.5);
      g.lineTo(x - q, h / 2);
      g.fill();
    }
  }
});

const FLAG_COLORS = ['#ff4f8b', '#ffb52e', '#25b7a6', '#7b5be0', '#ff7a3d', '#3aa0e8'];
export const FLAG_COUNT = FLAG_COLORS.length;
/** A cut-paper flag in one of six colours. */
export const paperFlag = (i: number) => paint(128, 128, (g) => {
  const dot = (x: number, y: number, r: number) => { g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); };
  g.fillStyle = FLAG_COLORS[i % FLAG_COUNT];
  g.fillRect(0, 0, 128, 104);
  for (let x = 0; x < 8; x += 1) dot(8 + x * 16, 104, 8);
  g.globalCompositeOperation = 'destination-out';
  for (let a = 0; a < 8; a += 1) dot(64 + Math.cos((a * Math.PI) / 4) * 24, 52 + Math.sin((a * Math.PI) / 4) * 24, 8);
  dot(64, 52, 9);
  for (const x of [16, 112]) for (const y of [16, 52, 88]) dot(x, y, 6);
});
