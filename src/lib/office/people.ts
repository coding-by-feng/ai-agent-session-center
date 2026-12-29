/**
 * Who is in the 3D office: the listed sessions as robots, the rooms they sit in, the counts at the top and what each one
 * is saying. Pure and Three-free; the scene reads the stores and passes the result in as props.
 */
import type { Room, Session } from '@/types';
import type { AgentKind } from '@/lib/agentKinds';
import { detectAgentKind } from '@/lib/cliDetect';
import { ROBOT_MODEL_TYPES, type RobotModelType } from '@/lib/robotModelMeta';
import { roomsInListOrder } from '@/lib/roomOrder';
import { childRoomsOf, topLevelRooms } from '@/lib/roomTree';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { isListedSession } from '@/lib/sessionSort';
import { BACKGROUND, COMPACTING, PROCEED, displayStatus } from '@/lib/sessionStatusStyle';
import type { RoomInput } from './layout';

/** What a robot is doing: `allow` waits for a permission, `question` for an answer, `done` has finished its turn. */
export type OfficeKind = 'working' | 'allow' | 'question' | 'done' | 'idle';
export type ToolKind = 'read' | 'write' | 'bash' | 'task' | 'web' | 'other';
export type OfficeAgent = AgentKind | 'unknown';

export interface OfficePerson {
  id: string;
  title: string;
  kind: OfficeKind;
  /** Reading the prompt it was just given, before its first tool. */
  thinking: boolean;
  agent: OfficeAgent;
  model: RobotModelType;
  tool: ToolKind;
  bubble: Bubble | null;
  isCentral: boolean;
  startedAt: number;
  /** The id it had until now: the same session, so it keeps its desk. */
  replaces?: string;
}
/** Either plain text (a command, a prompt) or a translated line with the file it is about. */
export interface Bubble { text?: string; key?: BubbleKey; name?: string }
export type BubbleKey = 'office.bubble.reading' | 'office.bubble.editing' | 'office.bubble.agent' | 'office.bubble.fetching';
export const bubbleWords = (b: Bubble, t: (key: BubbleKey, vars: { name: string }) => string): string => b.text ?? (b.key ? t(b.key, { name: b.name ?? '' }) : '');

/** The area for sessions that are in no room. */
export const NO_ROOM_ID = '__no-room__';
const BUBBLE_MAX = 60;

const WORKING: ReadonlySet<string> = new Set(['working', 'prompting', 'connecting', COMPACTING, BACKGROUND]);
export function officeKind(session: Session): OfficeKind {
  const shown = displayStatus(session);
  if (WORKING.has(shown)) return 'working';
  if (shown === 'approval') return 'allow';
  if (shown === 'input' || shown === PROCEED) return 'question';
  return shown === 'waiting' ? 'done' : 'idle';
}

const TOOL_KINDS: Readonly<Record<string, ToolKind>> = {
  Read: 'read', Grep: 'read', Glob: 'read', Edit: 'write', Write: 'write', MultiEdit: 'write', NotebookEdit: 'write', apply_patch: 'write',
  Bash: 'bash', shell: 'bash', exec_command: 'bash', Task: 'task', Agent: 'task', WebFetch: 'web', WebSearch: 'web',
};
const lastTool = (session: Session) => session.toolLog?.at(-1);
const toolKind = (session: Session): ToolKind => TOOL_KINDS[lastTool(session)?.tool ?? ''] ?? 'other';
const fileName = (input: string): string => input.split(/[\\/]/).at(-1)?.trim() || input;
const short = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > BUBBLE_MAX ? `${line.slice(0, BUBBLE_MAX - 1).trimEnd()}…` : line;
};

/** The speech bubble of a busy robot. One that waits for you has its word over its head instead. */
export function bubbleFor(session: Session): Bubble | null {
  if (session.status === 'prompting') return session.currentPrompt ? { text: short(session.currentPrompt) } : null;
  const entry = lastTool(session);
  if (session.status !== 'working' || !entry) return null;
  switch (toolKind(session)) {
    case 'read': return { key: 'office.bubble.reading', name: short(fileName(entry.input)) };
    case 'write': return { key: 'office.bubble.editing', name: short(fileName(entry.input)) };
    case 'bash': return { text: `$ ${short(entry.input)}` };
    case 'task': return { key: 'office.bubble.agent' };
    case 'web': return { key: 'office.bubble.fetching' };
    default: return null;
  }
}

const isModel = (value: unknown): value is RobotModelType => (ROBOT_MODEL_TYPES as readonly unknown[]).includes(value);

/** A robot for every session on the Sessions list, wherever it was started. */
export function officePeople(sessions: ReadonlyMap<string, Session>, sharedModel: string, only?: ReadonlySet<string>): OfficePerson[] {
  return [...sessions.values()].filter((s) => isListedSession(s) && (!only || only.has(s.sessionId))).map((s) => ({
    id: s.sessionId,
    title: sessionDisplayTitle(s),
    kind: officeKind(s),
    thinking: s.status === 'prompting',
    agent: detectAgentKind(s) ?? 'unknown',
    model: [s.characterModel, sharedModel].find(isModel) ?? 'robot',
    tool: toolKind(s),
    bubble: bubbleFor(s),
    isCentral: s.central?.kind === 'global',
    startedAt: s.startedAt,
    ...(s.replacesId ? { replaces: s.replacesId } : {}),
  }));
}

/** The central on the podium: the one that has run longest. Any other sits at a desk like everyone else. */
export function centralOf(people: readonly OfficePerson[]): OfficePerson | undefined {
  return people.filter((p) => p.isCentral).sort((a, b) => a.startedAt - b.startedAt)[0];
}

/**
 * The rooms in the order the Sessions list shows them, a sub-room as a group inside its top-level room, and "No room" last
 * when someone is in none. `keepEmpty` false (a call, which shows a few sessions) leaves out rooms nobody shown is in.
 */
export function officeRooms(rooms: readonly Room[], people: readonly OfficePerson[], noRoomName: string, keepEmpty = true): RoomInput[] {
  const podium = centralOf(people)?.id;
  const waiting = new Set(people.filter((p) => p.id !== podium).map((p) => p.id));
  const take = (room: Room) => ({
    id: room.id,
    name: room.name,
    ids: room.sessionIds.filter((id) => waiting.delete(id)),
  });
  const ordered = roomsInListOrder(rooms);
  const below = (id: string): Room[] => childRoomsOf(ordered, id).flatMap((r) => [r, ...below(r.id)]);
  const list = topLevelRooms(ordered).map((room) => ({ id: room.id, name: room.name, groups: [take(room), ...below(room.id).map(take)] }));
  const shown = keepEmpty ? list : list.map((r) => ({ ...r, groups: r.groups.filter((g, i) => i === 0 || g.ids.length > 0) })).filter((r) => r.groups.some((g) => g.ids.length > 0));
  const loose = people.filter((p) => waiting.has(p.id)).map((p) => p.id);
  return loose.length === 0 ? shown : [...shown, { id: NO_ROOM_ID, name: noRoomName, groups: [{ id: NO_ROOM_ID, name: noRoomName, ids: loose }] }];
}

export function countKinds(people: readonly OfficePerson[]): Record<OfficeKind, number> {
  const count = (kind: OfficeKind) => people.filter((p) => p.kind === kind).length;
  return { working: count('working'), allow: count('allow'), question: count('question'), done: count('done'), idle: count('idle') };
}

/** The next session of a kind after `last`, round and round; null when there is none. */
export function nextOfKind(people: readonly OfficePerson[], kind: OfficeKind, last: string | null): string | null {
  const ids = people.filter((p) => p.kind === kind).map((p) => p.id);
  return ids.length === 0 ? null : ids[(last === null ? 0 : ids.indexOf(last) + 1) % ids.length];
}
