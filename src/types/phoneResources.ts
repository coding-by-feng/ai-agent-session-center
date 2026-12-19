/**
 * phoneResources — what the phone's More → Resources reads (Oct 24 2026, plan 16): the desktop
 * RESOURCES tab's Library and Projects, through the Mac (`server/mobile/phoneResources.ts`). The
 * Cloud sync read (`PhoneSync`) left the phone UI on Nov 13 2026; its server route goes next.
 *
 * Shared by the server and the phone. Every path is a display path (`~/…`); config values arrive
 * masked by the catalog, as on the desktop. A resource filed under a project reaches a phone only
 * when that project has a session shared with it.
 */
import type { ResourceDetail, ResourceFileContent, ResourceProject, ResourceSummary, ResourceUsage, ScanState } from './resources.js';
import type { SyncItem } from './cloudResources.js';
import type { CheckoutState, GithubAccounts } from './cloudProjects.js';

/** Whose sessions a use count covers: every session (the Mac itself) or those shared with the phone. */
export type PhoneUsageScope = 'all' | 'shared';

export interface PhoneLibrary {
  state: ScanState;
  scannedAt: number | null;
  resources: ResourceSummary[];
  /** The projects the listed resources belong to: name and display path. */
  projects: Pick<ResourceProject, 'id' | 'name' | 'path'>[];
  /** Null while unknown (no scan yet, or the history couldn't be read): never "not used". */
  usage: { windowDays: number; scope: PhoneUsageScope; byId: Record<string, ResourceUsage> } | null;
}

export type PhoneResourceDetail = ResourceDetail;
export type PhoneResourceFile = ResourceFileContent;

/** The Mac's cloud connection, as a phone may know it. */
export type PhoneCloudLinkState = 'not-connected' | 'unchecked' | 'connected' | 'offline' | 'revoked';

export interface PhoneCloudLink {
  connected: boolean;
  state: PhoneCloudLinkState;
  /** What went wrong, in AASC's own words; null when nothing did. */
  problem: string | null;
  /** When this answer was read on the Mac (ISO); null when nothing was read. */
  readAt: string | null;
}

export interface PhoneSync extends PhoneCloudLink {
  items: SyncItem[];
  /** The connection this answer was read with, for Sync now (Dec 19 2026, plan D13); absent from an older Mac. */
  binding?: string | null;
}

/**
 * Sync now from a phone (Dec 19 2026, plan D13): what started and what waits for the desktop. A conflict
 * (changed in both places) and memory need a choice or an OK there, so a phone's run skips them.
 */
export interface PhoneSyncNowResult {
  jobs: Array<{ id: string; kind: string; state: string }>;
  skipped: Array<{ resourceId: string; name: string; reason: string }>;
}

export interface PhoneProjectLocal {
  state: CheckoutState;
  branch: string | null;
  /** The checkout's folder as a display path (`~/…`); null when it isn't on the Mac. */
  path: string | null;
  ahead: number | null;
  behind: number | null;
  account: string | null;
  /** An agent works in the folder: the Mac refuses Pull and Push until it stops. */
  agentActive?: boolean;
}

export interface PhoneProject {
  id: string;
  name: string;
  owner: string;
  repo: string;
  branch: string;
  /** Null when the Mac couldn't read the checkout this time. */
  local: PhoneProjectLocal | null;
}

export interface PhoneProjects extends PhoneCloudLink {
  accounts: GithubAccounts;
  projects: PhoneProject[];
  /** More projects than one answer carries. */
  truncated: boolean;
  /**
   * An opaque name for the Mac's cloud connection this answer was read with (plan 16, P2). A
   * project action carries it back, and the Mac refuses (409) when the connection has changed.
   * Absent from an older Mac, which takes no actions.
   */
  binding?: string | null;
}

/** The project actions a phone can take (plan 16, P2, Dec 7 2026). */
export type PhoneProjectAction = 'check' | 'pull' | 'push';

/** A Clone, Pull or Push the phone started, as the desktop's job card shows it. */
export interface PhoneProjectJob {
  id: string;
  kind: 'get-project' | 'pull-project' | 'push-project';
  state: 'queued' | 'running' | 'complete' | 'partial' | 'failed' | 'cancelled' | 'interrupted';
  steps: { label: string; state: 'pending' | 'running' | 'complete' | 'failed' | 'skipped'; error?: string }[];
}

/** What an action or a job read answers: the job (none for Check) and the project as it is now. */
export interface PhoneProjectActionResult {
  job: PhoneProjectJob | null;
  /** Re-read on the Mac once the action finished; null while a job still runs. */
  project: PhoneProject | null;
}
