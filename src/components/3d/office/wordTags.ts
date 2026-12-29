/**
 * The words over the robots' heads (Allow?, Question, Done, Bye!), all in one draw call: a picture with one row per word
 * and one flat tag per robot, always upright and the same size on screen however far the camera is.
 */
import * as THREE from 'three';
import { paint } from './textures';

export type TagWord = 'allow' | 'question' | 'done' | 'leaving';
export const TAG_WORDS: readonly TagWord[] = ['allow', 'question', 'done', 'leaving'];
const COLORS: Readonly<Record<TagWord, readonly [string, string]>> = {
  allow: ['#ffd23e', '#2b2200'], question: ['#7a4be0', '#ffffff'], done: ['#157a50', '#ffffff'], leaving: ['#334155', '#ffffff'],
};
const CELL_W = 512;
const CELL_H = 160;
const BUBBLE_H = 118;
/** Height of a tag on screen in pixels, by how close the camera is. */
const heightAt = (zoom: number) => Math.min(38, Math.max(23, zoom * 0.36));

function drawWords(words: Readonly<Record<TagWord, string>>): THREE.CanvasTexture {
  const texture = paint(CELL_W, CELL_H * TAG_WORDS.length, (g) => TAG_WORDS.forEach((word, i) => {
    const [fill, ink] = COLORS[word];
    const top = i * CELL_H + 4;
    let size = 78;
    do { size -= 4; g.font = `700 ${size}px system-ui, -apple-system, 'Segoe UI', sans-serif`; } while (size > 30 && g.measureText(words[word]).width > CELL_W - 88);
    const w = g.measureText(words[word]).width + 76;
    g.fillStyle = fill;
    g.beginPath();
    g.roundRect((CELL_W - w) / 2, top, w, BUBBLE_H, BUBBLE_H / 2);
    g.moveTo(CELL_W / 2 - 24, top + BUBBLE_H - 2);
    g.lineTo(CELL_W / 2 + 24, top + BUBBLE_H - 2);
    g.lineTo(CELL_W / 2, top + BUBBLE_H + 30);
    g.fill();
    g.fillStyle = ink;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(words[word], CELL_W / 2, top + BUBBLE_H / 2 + 4);
  }));
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  return texture;
}

const VERTEX = `
attribute vec3 aAt; attribute float aCell; attribute float aSize;
uniform vec2 uUnit; varying vec2 vUv;
void main() {
  vec4 p = projectionMatrix * modelViewMatrix * vec4(aAt, 1.0);
  p.xy += vec2(position.x, position.y + 0.5) * uUnit * aSize * p.w;
  vUv = vec2(uv.x, 1.0 - (aCell + 1.0 - uv.y) / ${TAG_WORDS.length.toFixed(1)});
  gl_Position = p;
}`;
const FRAGMENT = `
uniform sampler2D uMap; varying vec2 vUv;
void main() {
  vec4 c = texture2D(uMap, vUv);
  if (c.a < 0.02) discard;
  gl_FragColor = c;
  #include <colorspace_fragment>
}`;

export class WordTags {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly at: THREE.InstancedBufferAttribute;
  private readonly cell: THREE.InstancedBufferAttribute;
  private readonly size: THREE.InstancedBufferAttribute;
  private count = 0;

  constructor(capacity: number) {
    const plane = new THREE.PlaneGeometry(1, 1);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', plane.attributes.position);
    geometry.setAttribute('uv', plane.attributes.uv);
    geometry.setIndex(plane.index);
    this.at = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.cell = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage);
    this.size = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aAt', this.at);
    geometry.setAttribute('aCell', this.cell);
    geometry.setAttribute('aSize', this.size);
    geometry.instanceCount = 0;
    const material = new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { uMap: { value: null }, uUnit: { value: new THREE.Vector2() } }, transparent: true, depthTest: false, depthWrite: false });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9;
  }

  setWords(words: Readonly<Record<TagWord, string>>): void {
    const { uMap } = this.mesh.material.uniforms;
    (uMap.value as THREE.Texture | null)?.dispose();
    uMap.value = drawWords(words);
  }

  begin(zoom: number, width: number, height: number): void {
    this.count = 0;
    const h = (heightAt(zoom) * CELL_H) / BUBBLE_H;
    (this.mesh.material.uniforms.uUnit.value as THREE.Vector2).set((((h * CELL_W) / CELL_H) * 2) / width, (h * 2) / height);
  }

  put(word: TagWord, x: number, y: number, z: number, size: number): void {
    const i = this.count;
    this.at.setXYZ(i, x, y, z);
    this.cell.setX(i, TAG_WORDS.indexOf(word));
    this.size.setX(i, size);
    this.count += 1;
  }

  end(): void {
    this.mesh.geometry.instanceCount = this.count;
    for (const attribute of [this.at, this.cell, this.size]) attribute.needsUpdate = true;
  }

  dispose(): void {
    (this.mesh.material.uniforms.uMap.value as THREE.Texture | null)?.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
