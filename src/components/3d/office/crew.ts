/**
 * Every desk and robot in the office, drawn together: one instanced mesh per part, whatever the number of sessions.
 * `sync` says who sits where; `update` poses them for this frame. Holds no React and reads no store.
 */
import * as THREE from 'three';
import { MAX_DESKS } from '@/lib/office/layout';
import { poseFor, type Pose, type PoseKind } from '@/lib/office/pose';
import type { OfficeAgent, OfficePerson } from '@/lib/office/people';
import { SHRINK_MS, LEAVE_MS } from '@/lib/office/roster';
import type { RobotSpot } from '@/lib/office/view';
import type { RobotModelType } from '@/lib/robotModelMeta';
import { blobGeometry, deskGeometry, monitorAt, screenGeometry } from './deskParts';
import { moodMaterial, shadeMaterial, solidMaterial, tintMaterial } from './materials';
import { MODEL_SCALE, robotParts, type RobotParts } from './robotParts';
import type { Palette } from './styles/types';
import { WordTags, type TagWord } from './wordTags';

/** One robot and the spot it belongs to; `podium` is the central one in the court. */
export interface CrewMember { person: OfficePerson; x: number; z: number; side: 1 | -1; groupId: string; podium: boolean; /** When it started to leave (performance clock), or null. */ leftAt: number | null }
export interface CrewLink { from: string; to: string; color: string }
export interface CrewFrame { /** Seconds. */ t: number; dt: number; now: number; az: number; zoom: number; width: number; height: number; /** Animation settings; 0 with reduced motion. */ motion: number; speed: number; instant: boolean; selected: string | null }

/** Desks, the podium and those saying goodbye. */
const CAPACITY = MAX_DESKS + 28;
export const AGENT_COLORS: Readonly<Record<OfficeAgent, string>> = { claude: '#1fc8ee', codex: '#27cf94', opencode: '#b79bff', antigravity: '#ff8fab', unknown: '#b6c2d4' };
const MOODS: Readonly<Record<PoseKind, string>> = { working: '#ffffff', allow: '#ffd23e', question: '#cdb0ff', done: '#7ff0bd', leaving: '#7ff0bd', idle: '#8fa3c4' };
const SCREENS: Readonly<Record<PoseKind, string>> = { working: '#ff9f43', allow: '#f4c542', question: '#b38cff', done: '#56cfe1', leaving: '#3c4a63', idle: '#3c4a63' };
const DESK_Y = 0.03;
const SEAT = { y: 0.32, z: -0.6, turn: 0.3 };
const STAND = { y: 0.02, z: -0.55 };
const PODIUM_SCALE = 1.4 / 1.12;
const PODIUM_Y = 0.2;
const TAG_Y = 1.5;

interface Actor { x: number; z: number; grow: number; stand: number; turn: number; groupId: string; pose: Pose; from: Pose; kind: PoseKind; mix: number; phase: number }
type PartName = 'body' | 'head' | 'armL' | 'armR' | 'eyes' | 'shut' | 'mouth';
interface ModelMeshes { parts: RobotParts; meshes: Partial<Record<PartName, THREE.InstancedMesh>>; count: number }

const phaseOf = (id: string): number => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 6283, 7) / 1000;
const approach = (from: number, to: number, k: number): number => (Math.abs(to - from) < 0.002 ? to : from + (to - from) * k);
const between = (a: number, b: number, k: number): number => a + (b - a) * k;
const blend3 = (a: Pose['head'], b: Pose['head'], k: number): Pose['head'] => [between(a[0], b[0], k), between(a[1], b[1], k), between(a[2], b[2], k)];
const blend = (a: Pose, b: Pose, k: number): Pose => (k >= 1 ? b : { ...b, stand: between(a.stand, b.stand, k), armL: blend3(a.armL, b.armL, k), armR: blend3(a.armR, b.armR, k), head: blend3(a.head, b.head, k), bob: between(a.bob, b.bob, k) });

function instanced(geometry: THREE.BufferGeometry, material: THREE.Material, colored: boolean, shadow: boolean): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, CAPACITY);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  if (colored) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 3).fill(1), 3).setUsage(THREE.DynamicDrawUsage);
  mesh.castShadow = shadow;
  mesh.receiveShadow = shadow;
  // The bounds of an instanced mesh are not followed as robots move, and the office is nearly always all in view.
  mesh.frustumCulled = false;
  mesh.count = 0;
  return mesh;
}

export class Crew {
  readonly group = new THREE.Group();
  readonly tags = new WordTags(CAPACITY);
  private members: readonly CrewMember[] = [];
  private links: readonly CrewLink[] = [];
  private readonly actors = new Map<string, Actor>();
  private readonly models = new Map<RobotModelType, ModelMeshes>();
  private readonly desks: Record<1 | -1, THREE.InstancedMesh>;
  private readonly screens = instanced(screenGeometry(), moodMaterial, true, false);
  private readonly blobs = instanced(blobGeometry(), shadeMaterial, false, false);
  private readonly ring: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly wires: THREE.LineSegments<THREE.BufferGeometry, THREE.LineDashedMaterial>;
  private readonly colors = new Map<string, THREE.Color>();
  private readonly m = { root: new THREE.Matrix4(), local: new THREE.Matrix4(), out: new THREE.Matrix4(), position: new THREE.Vector3(), scale: new THREE.Vector3(), euler: new THREE.Euler(), turn: new THREE.Quaternion() };

  constructor(private readonly spots: Map<string, RobotSpot>) {
    const empty = new THREE.BufferGeometry();
    this.desks = { 1: instanced(empty, solidMaterial, false, true), [-1]: instanced(empty, solidMaterial, false, true) } as Record<1 | -1, THREE.InstancedMesh>;
    this.blobs.renderOrder = 1;
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.98, 1.08, 56).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -6 }));
    this.ring.renderOrder = 4;
    this.wires = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ vertexColors: true, dashSize: 0.16, gapSize: 0.1, transparent: true, opacity: 0.9, toneMapped: false }));
    this.wires.frustumCulled = false;
    this.wires.visible = false;
    this.group.add(this.desks[1], this.desks[-1], this.screens, this.blobs, this.ring, this.wires, this.tags.mesh);
  }

  setPalette(palette: Palette, highlight: string): void {
    for (const side of [1, -1] as const) {
      this.desks[side].geometry.dispose();
      this.desks[side].geometry = deskGeometry(palette, side);
    }
    this.ring.material.color.set(highlight);
  }

  sync(members: readonly CrewMember[]): void {
    this.members = members.slice(0, CAPACITY);
    const here = new Set(this.members.map((m) => m.person.id));
    for (const id of [...this.actors.keys()]) if (!here.has(id)) { this.actors.delete(id); this.spots.delete(id); }
    const used = new Set(this.members.map((m) => m.person.model));
    for (const type of used) if (!this.models.has(type)) this.addModel(type);
  }

  setLinks(links: readonly CrewLink[]): void {
    if (links === this.links) return;
    this.links = links;
    this.wires.geometry.dispose();
    this.wires.geometry = new THREE.BufferGeometry();
    this.wires.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(links.length * 6), 3));
    this.wires.geometry.setAttribute('lineDistance', new THREE.BufferAttribute(new Float32Array(links.length * 2), 1));
    this.wires.geometry.setAttribute('color', new THREE.Float32BufferAttribute(links.flatMap((l) => { const c = this.color(l.color).toArray(); return [...c, ...c]; }), 3));
    this.wires.visible = links.length > 0;
  }

  private addModel(type: RobotModelType): void {
    const parts = robotParts(type);
    const make = (geometry: THREE.BufferGeometry | null, lit = false) => (geometry ? instanced(geometry, lit ? moodMaterial : tintMaterial, true, !lit) : undefined);
    const meshes: ModelMeshes['meshes'] = { body: make(parts.body), head: make(parts.head), armL: make(parts.armL), armR: make(parts.armR), eyes: make(parts.eyes, true), shut: make(parts.shut, true), mouth: make(parts.mouth, true) };
    for (const mesh of Object.values(meshes)) if (mesh) this.group.add(mesh);
    this.models.set(type, { parts, meshes, count: 0 });
  }

  private color(hex: string): THREE.Color {
    const kept = this.colors.get(hex);
    if (kept) return kept;
    const color = new THREE.Color(hex);
    this.colors.set(hex, color);
    return color;
  }

  /** root × (position, rotation, scale), into `out`. */
  private place(root: THREE.Matrix4, x: number, y: number, z: number, rx: number, ry: number, rz: number, sx: number, sy = sx): THREE.Matrix4 {
    const { m } = this;
    m.local.compose(m.position.set(x, y, z), m.turn.setFromEuler(m.euler.set(rx, ry, rz)), m.scale.set(sx, sy, sx));
    return m.out.multiplyMatrices(root, m.local);
  }

  private actorOf(member: CrewMember, pose: Pose, kind: PoseKind, frame: CrewFrame, first: boolean): Actor {
    const { person, x, z, groupId } = member;
    const kept = this.actors.get(person.id);
    // A session that moved to another room starts again at its new desk; one whose room was rearranged slides there.
    const fresh = !kept || kept.groupId !== groupId;
    const k = frame.instant ? 1 : 1 - Math.exp(-frame.dt * 7);
    const shrinking = member.leftAt !== null && frame.now - member.leftAt > LEAVE_MS - SHRINK_MS;
    const facing = pose.stand > 0.5 || member.podium ? frame.az : SEAT.turn;
    const actor: Actor = fresh
      ? { x, z, grow: first || frame.instant ? 1 : 0.02, stand: pose.stand, turn: facing, groupId, pose, from: pose, kind, mix: 1, phase: phaseOf(person.id) }
      : kept;
    actor.x = approach(actor.x, x, k);
    actor.z = approach(actor.z, z, k);
    actor.grow = approach(actor.grow, shrinking ? 0 : 1, shrinking ? k * 1.6 : k);
    if (actor.kind !== kind) { actor.from = actor.pose; actor.kind = kind; actor.mix = frame.instant ? 1 : 0; }
    actor.mix = Math.min(1, actor.mix + frame.dt * 4);
    actor.pose = blend(actor.from, pose, actor.mix * actor.mix * (3 - 2 * actor.mix));
    actor.turn = approach(actor.turn, facing, k);
    this.actors.set(person.id, actor);
    return actor;
  }

  update(frame: CrewFrame): void {
    const first = this.actors.size === 0;
    const deskCount = { 1: 0, [-1]: 0 } as Record<1 | -1, number>;
    let screens = 0;
    for (const model of this.models.values()) model.count = 0;
    this.ring.visible = false;
    this.tags.begin(frame.zoom, frame.width, frame.height);
    for (const member of this.members) {
      const { person, podium, side } = member;
      const kind: PoseKind = member.leftAt !== null ? 'leaving' : person.kind;
      const known = this.actors.get(person.id);
      const pose = poseFor({ kind, tool: person.tool, thinking: person.thinking, t: frame.t * frame.speed, phase: known?.phase ?? phaseOf(person.id), motion: frame.motion });
      const actor = this.actorOf(member, podium ? { ...pose, stand: 1 } : pose, kind, frame, first);
      const { root } = this.m;
      root.makeScale(actor.grow, actor.grow, actor.grow).setPosition(actor.x, DESK_Y, actor.z);
      if (!podium) {
        this.desks[side].setMatrixAt(deskCount[side], root);
        deskCount[side] += 1;
        const m = monitorAt(side);
        this.screens.setMatrixAt(screens, this.place(root, m.x, m.y, m.z, 0, m.turn, 0, 1));
        this.screens.setColorAt(screens, this.color(SCREENS[kind]));
        this.m.local.makeScale(0.95 * actor.grow, 1, 0.92 * actor.grow).setPosition(actor.x, 0.05, actor.z - 0.22);
        this.blobs.setMatrixAt(screens, this.m.local);
        screens += 1;
      }
      const y = this.robot(root, actor, person, podium, kind, frame);
      const feet = DESK_Y + y * actor.grow;
      this.spots.set(person.id, { id: person.id, x: actor.x, y: feet, z: actor.z + (podium ? 0 : SEAT.z), grow: actor.grow });
      if (kind !== 'working' && kind !== 'idle') this.tag(kind, actor, feet, podium);
      if (person.id === frame.selected) {
        this.ring.visible = true;
        this.ring.position.set(actor.x, podium ? PODIUM_Y + 0.02 : 0.055, podium ? actor.z : actor.z - 0.22);
        this.ring.scale.setScalar(actor.grow * (podium ? 0.62 : 0.95));
      }
    }
    this.tags.end();
    this.finish(deskCount, screens);
    this.updateWires(frame);
  }

  private tag(word: TagWord, actor: Actor, feet: number, podium: boolean): void {
    this.tags.put(word, actor.x, feet + TAG_Y * actor.grow * (podium ? 1.2 : 1), actor.z + (podium ? 0 : SEAT.z), Math.min(1, actor.grow * 1.1));
  }

  /** Writes one robot's parts and returns the height of its feet over the desk's floor. */
  private robot(root: THREE.Matrix4, actor: Actor, person: OfficePerson, podium: boolean, kind: PoseKind, frame: CrewFrame): number {
    const model = this.models.get(person.model)!;
    const { parts, meshes } = model;
    const { pose } = actor;
    const i = model.count;
    model.count += 1;
    const size = MODEL_SCALE[person.model] * (podium ? PODIUM_SCALE : 1);
    const y = podium ? PODIUM_Y - DESK_Y : between(SEAT.y, STAND.y, pose.stand);
    const z = podium ? 0 : between(SEAT.z, STAND.z, pose.stand);
    const base = this.place(root, 0, y + pose.bob, z, 0, actor.turn, 0, size).clone();
    const paint = this.color(AGENT_COLORS[person.agent]);
    const mood = this.color(MOODS[kind]);
    const put = (name: PartName, matrix: THREE.Matrix4, color: THREE.Color) => {
      meshes[name]?.setMatrixAt(i, matrix);
      meshes[name]?.setColorAt(i, color);
    };
    put('body', base, paint);
    const { shoulderL: l, shoulderR: r, neck } = parts;
    put('armL', this.place(base, ...l, -pose.armL[0], pose.armL[1], -pose.armL[2], 1), paint);
    put('armR', this.place(base, ...r, -pose.armR[0], pose.armR[1], pose.armR[2], 1), paint);
    const head = this.place(base, ...neck, ...pose.head, 1).clone();
    put('head', head, paint);
    put('mouth', pose.asleep ? this.place(head, 0, 0, 0, 0, 0, 0, 0) : head, mood);
    put('shut', pose.asleep ? head : this.place(head, 0, 0, 0, 0, 0, 0, 0), mood);
    // A blink now and then: the eyes close down to a line around their own middle.
    const blink = frame.motion > 0 && (frame.t * 0.23 + actor.phase) % 1 < 0.028 ? 0.12 : 1;
    const middle = person.model === 'robot' ? 0.285 : 0;
    put('eyes', this.place(head, 0, middle * (1 - blink), 0, 0, 0, 0, pose.asleep ? 0 : 1, pose.asleep ? 0 : blink), mood);
    return y;
  }

  private finish(deskCount: Record<1 | -1, number>, screens: number): void {
    const done = (mesh: THREE.InstancedMesh, count: number) => {
      mesh.count = count;
      mesh.visible = count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    };
    done(this.desks[1], deskCount[1]);
    done(this.desks[-1], deskCount[-1]);
    done(this.screens, screens);
    done(this.blobs, screens);
    for (const { meshes, count } of this.models.values()) for (const mesh of Object.values(meshes)) if (mesh) done(mesh, count);
  }

  /** The lines from a session to the helpers it started, with dashes running towards the helper. */
  private updateWires(frame: CrewFrame): void {
    if (this.links.length === 0) return;
    const { position, lineDistance } = this.wires.geometry.attributes;
    this.links.forEach(({ from, to }, i) => {
      const a = this.spots.get(from);
      const b = this.spots.get(to);
      const shown = a && b;
      position.setXYZ(i * 2, shown ? a.x : 0, shown ? a.y + 0.75 : -9, shown ? a.z : 0);
      position.setXYZ(i * 2 + 1, shown ? b.x : 0, shown ? b.y + 0.75 : -9, shown ? b.z : 0);
      const run = -((frame.t * frame.motion * 0.5) % 0.26);
      lineDistance.setX(i * 2, run + 26);
      lineDistance.setX(i * 2 + 1, run + 26 + (shown ? Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) : 0));
    });
    position.needsUpdate = true;
    lineDistance.needsUpdate = true;
  }

  dispose(): void {
    // The robots' shapes are kept for the next time (robotParts); everything else here belongs to this office.
    for (const mesh of [this.desks[1], this.desks[-1], this.screens, this.blobs]) { mesh.geometry.dispose(); mesh.dispose(); }
    for (const { meshes } of this.models.values()) for (const mesh of Object.values(meshes)) mesh?.dispose();
    this.ring.geometry.dispose();
    this.ring.material.dispose();
    this.wires.geometry.dispose();
    this.wires.material.dispose();
    this.tags.dispose();
  }
}
