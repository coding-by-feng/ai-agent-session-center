// browserTabsModel.ts — one session's own browser, as data (Dec 14 2026, docs/feature/frontend/browser-tab.md).
// Pure (node:crypto only, no electron), so test/electronBrowserTabsModel.test.ts checks it without starting Electron;
// browserInstances.ts holds one record per session and keeps a live page (WebContentsView) beside each open tab.
//
// Every function returns a new record and leaves the one it was given alone. An unknown tab id changes nothing (the
// same record comes back), so a caller can tell a no-op by identity.
import { createHash } from 'node:crypto'

/** How many tabs one session's browser may hold: a page's script or an agent can't open tabs without end. */
export const MAX_TABS = 12

/** How long a tab name may be, after it is folded onto one line. */
export const TAB_NAME_MAX = 24

/** Who named a tab. A person's name sticks; an agent's beats an AI one; an AI name is dropped on a new site. */
export type TabNamer = 'person' | 'agent' | 'ai'

export interface BrowserTabRecord {
  id: string
  url: string
  title: string
  name: string | null
  nameBy: TabNamer | null
  /** May AASC name this tab with a small model (the tab's ✦ toggle)? */
  aiNaming: boolean
}

export interface BrowserInstanceRecord {
  /** The session id it belongs to now (it follows re-keys: rekeyInstances). */
  key: string
  /** Its own cookie jar, fixed when it was made, so a re-key keeps the sign-ins. */
  partition: string
  tabs: BrowserTabRecord[]
  activeId: string | null
  nextSeq: number
}

const PARTITION_PREFIX = 'persist:aasc-browser-'

export function partitionFor(key: string): string {
  return PARTITION_PREFIX + createHash('sha256').update(key).digest('hex').slice(0, 16)
}

const PARTITION_RE = /^persist:aasc-browser-[0-9a-f]{16}$/

export function isWebUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export function createInstance(key: string): BrowserInstanceRecord {
  return { key, partition: partitionFor(key), tabs: [], activeId: null, nextSeq: 1 }
}

export type OpenResult =
  | { ok: true; instance: BrowserInstanceRecord; tab: BrowserTabRecord }
  | { ok: false; reason: 'not-web' | 'limit' }

export function openTab(
  inst: BrowserInstanceRecord,
  url: string,
  opts: { activate: boolean; name?: string | null; nameBy?: TabNamer },
): OpenResult {
  if (!isWebUrl(url)) return { ok: false, reason: 'not-web' }
  if (inst.tabs.length >= MAX_TABS) return { ok: false, reason: 'limit' }
  const name = opts.name ? cleanName(opts.name) : null
  const tab: BrowserTabRecord = {
    id: `t${inst.nextSeq}`,
    url,
    title: '',
    name,
    nameBy: name ? opts.nameBy ?? 'agent' : null,
    aiNaming: true,
  }
  const instance = {
    ...inst,
    tabs: [...inst.tabs, tab],
    activeId: opts.activate || inst.activeId === null ? tab.id : inst.activeId,
    nextSeq: inst.nextSeq + 1,
  }
  return { ok: true, instance, tab }
}

export function closeTab(inst: BrowserInstanceRecord, id: string): BrowserInstanceRecord {
  const index = inst.tabs.findIndex((t) => t.id === id)
  if (index < 0) return inst
  const tabs = inst.tabs.filter((t) => t.id !== id)
  let activeId = inst.activeId
  if (activeId === id) activeId = (tabs[index] ?? tabs[index - 1] ?? null)?.id ?? null
  return { ...inst, tabs, activeId }
}

export function switchTab(inst: BrowserInstanceRecord, id: string): BrowserInstanceRecord {
  if (inst.activeId === id || !inst.tabs.some((t) => t.id === id)) return inst
  return { ...inst, activeId: id }
}

function patchTab(inst: BrowserInstanceRecord, id: string, patch: (t: BrowserTabRecord) => BrowserTabRecord): BrowserInstanceRecord {
  if (!inst.tabs.some((t) => t.id === id)) return inst
  return { ...inst, tabs: inst.tabs.map((t) => (t.id === id ? patch(t) : t)) }
}

/** One line, at most TAB_NAME_MAX characters; null when nothing is left. */
export function cleanName(raw: string): string | null {
  const folded = raw.replace(/\s+/g, ' ').trim()
  if (folded === '') return null
  return folded.slice(0, TAB_NAME_MAX).trim()
}

const RANK: Record<TabNamer, number> = { ai: 0, agent: 1, person: 2 }

/** Names a tab, unless a higher namer already did. `name` null (or blank) clears it, for the same rule. */
export function renameTab(inst: BrowserInstanceRecord, id: string, name: string | null, by: TabNamer): BrowserInstanceRecord {
  return patchTab(inst, id, (t) => {
    if (t.nameBy && RANK[t.nameBy] > RANK[by]) return t
    if (by === 'ai' && !t.aiNaming) return t
    const clean = name === null ? null : cleanName(name)
    return { ...t, name: clean, nameBy: clean ? by : null }
  })
}

export function setAiNaming(inst: BrowserInstanceRecord, id: string, on: boolean): BrowserInstanceRecord {
  return patchTab(inst, id, (t) => ({
    ...t,
    aiNaming: on,
    ...(on || t.nameBy !== 'ai' ? {} : { name: null, nameBy: null }),
  }))
}

const hostOf = (raw: string): string => {
  try {
    return new URL(raw).host
  } catch {
    return ''
  }
}

/** The tab loaded a new page: a new site drops an AI name (it named the old one). */
export function pageChanged(inst: BrowserInstanceRecord, id: string, page: { url?: string; title?: string }): BrowserInstanceRecord {
  return patchTab(inst, id, (t) => {
    const url = page.url !== undefined && isWebUrl(page.url) ? page.url : t.url
    const title = page.title !== undefined ? page.title.slice(0, 300) : t.title
    const newSite = hostOf(url) !== hostOf(t.url)
    return {
      ...t,
      url,
      title,
      ...(newSite && t.nameBy === 'ai' ? { name: null, nameBy: null } : {}),
    }
  })
}

export function tabLabel(tab: Pick<BrowserTabRecord, 'name' | 'title' | 'url'>): string {
  return tab.name || tab.title.trim() || hostOf(tab.url) || tab.url
}

/** A session was re-keyed (term-* → the CLI's id): its browser moves with it. */
export function rekeyInstances(
  map: ReadonlyMap<string, BrowserInstanceRecord>,
  oldKey: string,
  newKey: string,
): Map<string, BrowserInstanceRecord> {
  const inst = map.get(oldKey)
  if (!inst || oldKey === newKey) return map as Map<string, BrowserInstanceRecord>
  const next = new Map(map)
  next.delete(oldKey)
  if (!next.has(newKey)) next.set(newKey, { ...inst, key: newKey })
  return next
}

// ---------------------------------------------------------------------------
// The store file (<userData>/browser-tabs.json)
// ---------------------------------------------------------------------------

const STORE_VERSION = 1

export function serializeStore(map: ReadonlyMap<string, BrowserInstanceRecord>): string {
  return JSON.stringify({ version: STORE_VERSION, instances: [...map.values()] })
}

const isStr = (v: unknown): v is string => typeof v === 'string'
const NAMERS: ReadonlySet<string> = new Set(['person', 'agent', 'ai'])

function parseTab(raw: unknown): BrowserTabRecord | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (!isStr(r.id) || !/^t\d{1,9}$/.test(r.id) || !isStr(r.url) || !isWebUrl(r.url)) return null
  const name = isStr(r.name) ? cleanName(r.name) : null
  const nameBy = name && isStr(r.nameBy) && NAMERS.has(r.nameBy) ? (r.nameBy as TabNamer) : null
  return {
    id: r.id,
    url: r.url,
    title: isStr(r.title) ? r.title.slice(0, 300) : '',
    name: nameBy ? name : null,
    nameBy,
    aiNaming: r.aiNaming !== false,
  }
}

function parseInstance(raw: unknown): BrowserInstanceRecord | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (!isStr(r.key) || r.key === '' || r.key.length > 200) return null
  if (!isStr(r.partition) || !PARTITION_RE.test(r.partition)) return null
  const tabs = (Array.isArray(r.tabs) ? r.tabs : []).map(parseTab).filter((t): t is BrowserTabRecord => t !== null).slice(0, MAX_TABS)
  const activeId = isStr(r.activeId) && tabs.some((t) => t.id === r.activeId) ? r.activeId : tabs[0]?.id ?? null
  const highest = tabs.reduce((n, t) => Math.max(n, Number(t.id.slice(1))), 0)
  const nextSeq = typeof r.nextSeq === 'number' && Number.isInteger(r.nextSeq) && r.nextSeq > highest ? r.nextSeq : highest + 1
  return { key: r.key, partition: r.partition, tabs, activeId, nextSeq }
}

export function parseStore(text: string): Map<string, BrowserInstanceRecord> {
  const out = new Map<string, BrowserInstanceRecord>()
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return out
  }
  if (typeof raw !== 'object' || raw === null) return out
  const r = raw as Record<string, unknown>
  if (r.version !== STORE_VERSION || !Array.isArray(r.instances)) return out
  for (const item of r.instances) {
    const inst = parseInstance(item)
    if (inst) out.set(inst.key, inst)
  }
  return out
}
