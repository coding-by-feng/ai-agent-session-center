/**
 * Every desk and robot in the office, drawn together: one instanced mesh per part, whatever the number of sessions.
 * `sync` says who sits where; `update` poses them for this frame. Holds no React and reads no store.
 */
import * as THREE from 'three';
import { MAX_PODIUMS } from '@/lib/office/areas';
import { MAX_DESKS } from '@/lib/office/layout';
import { poseFor, type ArmPose, type Pose, type PoseKind } from '@/lib/office/pose';
import type { OfficeAgent, OfficePerson } from '@/lib/office/people';
import { SHRINK_MS, LEAVE_MS } from '@/lib/office/roster';
import type { RobotSpot } from '@/lib/office/view';
import type { RobotModelType } from '@/lib/robotModelMeta';
import { blobGeometry, deskGeometry, monitorAt, screenGeometry } from './deskParts';
import { moodMaterial, shadeMaterial, solidMaterial, tintMaterial } from './materials';
import { HelperLines } from './helperLines';
import { MODEL_SCALE, robotParts, type RobotParts } from './robotParts';
import type { Palette } from './styles/types';
import { WordTags, type TagWord } from './wordTags';

/** One robot and the spot it belongs to; `podium` says which plinth a central has. */
export interface CrewMember { person: OfficePerson; x: number; z: number; side: 1 | -1; groupId: string; podium: 'main' | 'side' | null; /** When it started to leave (performance clock), or null. */ leftAt: number | null }
export interface CrewFrame { /** Seconds. */ t: number; dt: number; now: number; az: number; zoom: number; width: number; height: number; /** Animation settings; 0 with reduced motion. */ motion: number; speed: number; instant: boolean; selected: string | null; hovered: string | null; /** The robot in the hand and the floor under it. */ carried: { id: string; x: number; z: number } | null }

/** Desks, plinths and those saying goodbye. */
const CAPACITY = MAX_DESKS + MAX_PODIUMS + 27;
export const AGENT_COLORS: Readonly<Record<OfficeAgent, string>> = { claude: '#1fc8ee', codex: '#27cf94', opencode: '#b79bff', antigravity: '#ff8fab', unknown: '#b6c2d4' };
const MOODS: Readonly<Record<PoseKind, string>> = { working: '#ffffff', allow: '#ffd23e', question: '#cdb0ff', done: '#7ff0bd', leaving: '#7ff0bd', idle: '#8fa3c4' };
const SCREENS: Readonly<Record<PoseKind, string>> = { working: '#ff9f43', allow: '#f4c542', question: '#b38cff', done: '#56cfe1', leaving: '#3c4a63', idle: '#3c4a63' };
const DESK_Y = 0.03;
const SEAT = { y: 0.32, z: -0.6, turn: 0.3 };
const STAND = { y: 0.02, z: -0.55 };
/** A central on its plinth: how big it is and how high it stands. */
const PODIUMS = { main: { scale: 1.4 / 1.12, y: 0.2, ring: 0.62 }, side: { scale: 1, y: 0.13, ring: 0.46 } } as const;
const TAG_Y = 1.5;
/** How high a carried robot hangs, and how it holds its arms. */
const LIFT = 0.6;
const HANG: ArmPose = [0.15, 0, 0.75];
/** How fast it follows the hand; everything else glides at 7. */
const HAND_SPEED = 26;

interface Actor { x: number; z: number; grow: number; /** The robot's own size: one carried to another desk arrives whole while that desk grows. */ body: number; /** Where the robot is, from its place at the desk: away while it is carried and on its way back. */ away: { x: number; y: number; z: number }; stand: number; turn: number; groupId: string; pose: Pose; from: Pose; kind: PoseKind; mix: number; phase: number }
type PartName = 'body' | 'head' | 'armL' | 'armR' | 'eyes' | 'shut' | 'mouth';
interface ModelMeshes { parts: RobotParts; meshes: Partial<Record<PartName, THREE.InstancedMesh>>; count: number }

/** Its own spot in the cycle, spread out even for ids that differ in one letter, so nobody blinks in step. */
const phaseOf = (id: string): number => (([...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1_000_003, 7) * 0.61803) % 1) * Math.PI * 2;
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

function floorRing(): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.98, 1.08, 56).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -6 }));
  ring.renderOrder = 4;
  return ring;
}

/** The ground point its robot stands or sits on, once it has slid there. */
export const robotAt = ({ x, z, podium }: CrewMember): { x: number; z: number } => ({ x, z: podium ? z : z + SEAT.z });

export class Crew {
  readonly group = new THREE.Group();
  readonly tags = new WordTags(CAPACITY);
  readonly lines = new HelperLines();
  private members: readonly CrewMember[] = [];
  private readonly actors = new Map<string, Actor>();
  private readonly models = new Map<RobotModelType, ModelMeshes>();
  private readonly desks: Record<1 | -1, THREE.InstancedMesh>;
  private readonly screens = instanced(screenGeometry(), moodMaterial, true, false);
  private readonly blobs = instanced(blobGeometry(), shadeMaterial, false, false);
  /** On the floor round the open session's robot, and round the one under the pointer. */
  private readonly rings = { selected: floorRing(), hovered: floorRing() };
  private readonly colors = new Map<string, THREE.Color>();
  private readonly m = { root: new THREE.Matrix4(), body: new THREE.Matrix4(), local: new THREE.Matrix4(), out: new THREE.Matrix4(), position: new THREE.Vector3(), scale: new THREE.Vector3(), euler: new THREE.Euler(), turn: new THREE.Quaternion() };

  constructor(private readonly spots: Map<string, RobotSpot>) {
    const empty = new THREE.BufferGeometry();
    this.desks = { 1: instanced(empty, solidMaterial, false, true), [-1]: instanced(empty, solidMaterial, false, true) } as Record<1 | -1, THREE.InstancedMesh>;
    this.blobs.renderOrder = 1;
    this.group.add(this.desks[1], this.desks[-1], this.screens, this.blobs, this.rings.selected, this.rings.hovered, this.lines.mesh, this.tags.mesh);
  }

  setPalette(palette: Palette, highlight: string): void {
    for (const side of [1, -1] as const) {
      this.desks[side].geometry.dispose();
      this.desks[side].geometry = deskGeometry(palette, side);
    }
    for (const ring of Object.values(this.rings)) ring.material.color.set(highlight);
  }

  sync(members: readonly CrewMember[]): void {
    this.members = members.slice(0, CAPACITY);
    const here = new Set(this.members.map((m) => m.person.id));
    for (const { person: { id, replaces } } of this.members) if (replaces && !here.has(replaces)) this.rename(replaces, id);
    for (const id of [...this.actors.keys()]) if (!here.has(id)) { this.actors.delete(id); this.spots.delete(id); }
    const used = new Set(this.members.map((m) => m.person.model));
    for (const type of used) if (!this.models.has(type)) this.addModel(type);
  }

  /** The same robot under a new session id: it stays as it is, where it is. */
  private rename(from: string, to: string): void {
    const actor = this.actors.get(from);
    const spot = this.spots.get(from);
    if (!actor || this.actors.has(to)) return;
    this.actors.set(to, actor);
    if (spot) this.spots.set(to, { ...spot, id: to });
    this.actors.delete(from);
    this.spots.delete(from);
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
    const facing = pose.stand > 0.5 || member.podium !== null ? frame.az : SEAT.turn;
    const grow = first || frame.instant ? 1 : 0.02;
    // Put down in another room: from the hand to its new desk.
    const flying = kept !== undefined && kept.away.y > 0.02;
    const actor: Actor = fresh
      ? { x, z, grow, body: flying ? 1 : grow, away: flying ? { x: kept.x + kept.away.x - x, y: kept.away.y, z: kept.z + kept.away.z - z } : { x: 0, y: 0, z: 0 }, stand: pose.stand, turn: facing, groupId, pose, from: pose, kind, mix: 1, phase: phaseOf(person.id) }
      : kept;
    actor.x = approach(actor.x, x, k);
    actor.z = approach(actor.z, z, k);
    actor.grow = approach(actor.grow, shrinking ? 0 : 1, shrinking ? k * 1.6 : k);
    actor.body = approach(actor.body, shrinking ? 0 : 1, shrinking ? k * 1.6 : k);
    this.carry(actor, frame.carried?.id === person.id ? frame.carried : null, k, frame);
    if (actor.kind !== kind) { actor.from = actor.pose; actor.kind = kind; actor.mix = frame.instant ? 1 : 0; }
    actor.mix = Math.min(1, actor.mix + frame.dt * 4);
    actor.pose = blend(actor.from, pose, actor.mix * actor.mix * (3 - 2 * actor.mix));
    actor.turn = approach(actor.turn, facing, k);
    this.actors.set(person.id, actor);
    return actor;
  }

  /** Into the hand, or home from it. */
  private carry(actor: Actor, to: { x: number; z: number } | null, k: number, frame: CrewFrame): void {
    const { away } = actor;
    const hand = frame.instant ? 1 : 1 - Math.exp(-frame.dt * HAND_SPEED);
    actor.away = {
      x: approach(away.x, to ? to.x - actor.x : 0, to ? hand : k),
      y: approach(away.y, to ? LIFT : 0, to ? hand : k),
      z: approach(away.z, to ? to.z - actor.z - SEAT.z : 0, to ? hand : k),
    };
  }

  update(frame: CrewFrame): void {
    const first = this.actors.size === 0;
    const deskCount = { 1: 0, [-1]: 0 } as Record<1 | -1, number>;
    let screens = 0;
    for (const model of this.models.values()) model.count = 0;
    for (const ring of Object.values(this.rings)) ring.visible = false;
    this.tags.begin(frame.zoom, frame.width, frame.height);
    for (const member of this.members) {
      const { person, podium, side } = member;
      const kind: PoseKind = member.leftAt !== null ? 'leaving' : person.kind;
      const known = this.actors.get(person.id);
      const pose = poseFor({ kind, tool: person.tool, thinking: person.thinking, t: frame.t * frame.speed, phase: known?.phase ?? phaseOf(person.id), motion: frame.motion });
      const up = Math.min(1, (known?.away.y ?? 0) / LIFT);
      const hung: Pose = up > 0 ? { ...pose, stand: Math.max(pose.stand, up), armL: blend3(pose.armL, HANG, up), armR: blend3(pose.armR, HANG, up), asleep: pose.asleep && up < 0.5 } : pose;
      const actor = this.actorOf(member, podium ? { ...pose, stand: 1 } : hung, kind, frame, first);
      const { away } = actor;
      const { root, body } = this.m;
      body.makeScale(actor.body, actor.body, actor.body).setPosition(actor.x + away.x, DESK_Y + away.y, actor.z + away.z);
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
      const y = this.robot(body, actor, person, podium, kind, frame);
      const spot: RobotSpot = { id: person.id, x: actor.x + away.x, y: DESK_Y + away.y + y * actor.body, z: actor.z + away.z + (podium ? 0 : SEAT.z), grow: actor.body };
      this.spots.set(person.id, spot);
      if (kind !== 'working' && kind !== 'idle') this.tag(kind, spot, podium);
      const ring = person.id === frame.selected ? this.rings.selected : person.id === frame.hovered ? this.rings.hovered : null;
      if (ring) {
        ring.visible = true;
        ring.position.set(actor.x, podium ? PODIUMS[podium].y + 0.02 : 0.055, podium ? actor.z : actor.z - 0.22);
        ring.scale.setScalar(actor.grow * (podium ? PODIUMS[podium].ring : 0.95));
      }
    }
    this.tags.end();
    this.finish(deskCount, screens);
    this.lines.update(this.spots, frame.t, frame.motion);
  }

  private tag(word: TagWord, { x, y, z, grow }: RobotSpot, podium: CrewMember['podium']): void {
    this.tags.put(word, x, y + TAG_Y * grow * (podium === 'main' ? 1.2 : 1), z, Math.min(1, grow * 1.1));
  }

  /** Writes one robot's parts and returns the height of its feet over the desk's floor. */
  private robot(root: THREE.Matrix4, actor: Actor, person: OfficePerson, podium: CrewMember['podium'], kind: PoseKind, frame: CrewFrame): number {
    const model = this.models.get(person.model)!;
    const { parts, meshes } = model;
    const { pose } = actor;
    const i = model.count;
    model.count += 1;
    const size = MODEL_SCALE[person.model] * (podium ? PODIUMS[podium].scale : 1);
    const y = podium ? PODIUMS[podium].y - DESK_Y : between(SEAT.y, STAND.y, pose.stand);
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

  dispose(): void {
    // The robots' shapes are kept for the next time (robotParts); everything else here belongs to this office.
    for (const mesh of [this.desks[1], this.desks[-1], this.screens, this.blobs]) { mesh.geometry.dispose(); mesh.dispose(); }
    for (const { meshes } of this.models.values()) for (const mesh of Object.values(meshes)) mesh?.dispose();
    for (const ring of Object.values(this.rings)) { ring.geometry.dispose(); ring.material.dispose(); }
    this.lines.dispose();
    this.tags.dispose();
  }
}
