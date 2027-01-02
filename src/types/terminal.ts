/**
 * Terminal / SSH types for AI Agent Session Center.
 */

import type { SessionCentralMarker } from './central.js';
import type { SessionHookLevel } from './session.js';
import type { AlertLevel } from '../lib/attention.js';

// ---------------------------------------------------------------------------
// Terminal scrollback replay buffer (configurable)
//
// Each terminal pre-allocates a ring buffer that holds the most recent output.
// This is what gets replayed when a terminal reconnects, the app reloads, or a
// session resumes — i.e. how far back you can scroll after a rebuild. It is a
// user setting (Settings ▸ ADVANCED ▸ Terminal); these constants are the
// default and the safety clamp applied by the server.
// ---------------------------------------------------------------------------

/** Default replay buffer size: 1 MB (~8× the old 128 KB). */
export const DEFAULT_TERMINAL_REPLAY_BUFFER_BYTES = 1 * 1024 * 1024;
/** Lower clamp: 0.25 MB — below this, even a couple of screens won't fit. */
export const MIN_TERMINAL_REPLAY_BUFFER_BYTES = 256 * 1024;
/** Upper clamp: 32 MB per terminal — guards against a poisoned/typo setting. */
export const MAX_TERMINAL_REPLAY_BUFFER_BYTES = 32 * 1024 * 1024;

/** Clamp an arbitrary number to the valid replay-buffer range; non-finite → default. */
export function clampReplayBufferBytes(bytes: number): number {
  if (!Number.isFinite(bytes)) return DEFAULT_TERMINAL_REPLAY_BUFFER_BYTES;
  return Math.min(
    MAX_TERMINAL_REPLAY_BUFFER_BYTES,
    Math.max(MIN_TERMINAL_REPLAY_BUFFER_BYTES, Math.round(bytes)),
  );
}

// ---------------------------------------------------------------------------
// xterm scrollback (configurable)
//
// Distinct from the replay buffer above. The replay buffer is server/main-side
// bytes used to *rebuild* a terminal on reconnect; this is how many lines the
// renderer's xterm.js instance keeps in its own buffer while it is live.
//
// xterm allocates scrollback lazily, but each retained line costs roughly
// cols × 12 bytes once written (Uint32Array, 3 uint32 per cell). At the former
// hard-coded 100 000 lines a single busy terminal could hold well over 100 MB
// in the renderer, with no way to reclaim it short of closing the terminal.
// 5 000 lines is still deeper than the replay buffer can restore, and users who
// want more can raise it up to the 200 000 clamp.
// ---------------------------------------------------------------------------

/** Default xterm scrollback: 5 000 lines. */
export const DEFAULT_TERMINAL_SCROLLBACK_LINES = 5_000;
/** Lower clamp: 1 000 lines — below this, scroll-up stops being useful. */
export const MIN_TERMINAL_SCROLLBACK_LINES = 1_000;
/** Upper clamp: 200 000 lines — the previous default was 100 000. */
export const MAX_TERMINAL_SCROLLBACK_LINES = 200_000;

/** Clamp an arbitrary number to the valid scrollback range; non-finite → default. */
export function clampScrollbackLines(lines: number): number {
  if (!Number.isFinite(lines)) return DEFAULT_TERMINAL_SCROLLBACK_LINES;
  return Math.min(
    MAX_TERMINAL_SCROLLBACK_LINES,
    Math.max(MIN_TERMINAL_SCROLLBACK_LINES, Math.round(lines)),
  );
}

// ---------------------------------------------------------------------------
// Internal Terminal (server-side, stored in sshManager terminals Map)
// ---------------------------------------------------------------------------

/**
 * Replay ring buffer state. The operations live in `server/ptyRing.ts`, whose
 * `RingState` this mirrors structurally — `src/types` is compiled by the client
 * build too and cannot import from `server/`.
 */
export interface TerminalOutputRing {
  /** Current allocation — grows toward `cap`. This is NOT the capacity. */
  buf: Buffer;
  /** Next write offset within `buf`. */
  offset: number;
  /** True once `buf` has wrapped at least once — only reachable at `cap`. */
  wrapped: boolean;
  /** Maximum size `buf` may grow to, fixed when the terminal was created. */
  cap: number;
}

/** Internal terminal object held by sshManager */
export interface Terminal {
  pty: import('node-pty').IPty;
  sessionId: string | null;
  config: TerminalConfig;
  /** The tmux session AASC made for it (`useTmux`). */
  tmuxName?: string;
  /**
   * Every WebSocket currently watching this terminal.
   *
   * This was a single `wsClient` reference, which made terminals last-subscriber-
   * wins: opening the dashboard on a phone silently stole the output stream from
   * the desktop app, whose terminal then sat frozen with no error anywhere. A Set
   * is what lets two devices watch one PTY at the same time — reads are shared;
   * only WRITES are arbitrated, by `presenceManager`'s per-session baton.
   *
   * Mutate only through sshManager's `setWsClient` / `removeWsClient` /
   * `removeClientFromAllTerminals`, which also prune closed sockets.
   */
  wsClients: Set<import('ws').WebSocket>;
  createdAt: number;
  /**
   * Output ring buffer state. Owned by `server/ptyRing.ts` — use its ring*
   * helpers, never mutate the fields directly.
   *
   * `outputRing.buf` starts small and doubles toward `outputRing.cap` as output
   * arrives, so `buf.length` is the *current allocation*, not the capacity.
   * Read `outputRing.cap` whenever you need this terminal's replay capacity.
   *
   * Structurally identical to ptyRing's `RingState`; declared inline because
   * `src/types` cannot import from `server/`.
   */
  outputRing: TerminalOutputRing;
  shellReady?: Promise<boolean>;
  // #19: Store disposables for proper cleanup
  disposables?: import('node-pty').IDisposable[];
}

/** The variables a session's own API key can go in. */
export type ApiKeyEnv = 'OPENAI_API_KEY' | 'ANTHROPIC_API_KEY';

/** Resolved terminal config (after validation & defaults) */
export interface TerminalConfig {
  host: string;
  port?: number;
  username?: string;
  authMethod?: 'key' | 'password';
  privateKeyPath?: string;
  workingDir: string;
  command: string;
  password?: string;
  apiKey?: string;
  /** Where `apiKey` goes when `command` doesn't say: a restart opens the shell with no command (server/apiKeyEnv.ts). */
  apiKeyEnv?: ApiKeyEnv;
  tmuxSession?: string;
  useTmux?: boolean;
  sessionTitle?: string;
  label?: string;
  /** Original startup command captured from hooks (preserves full CLI + params) */
  startupCommand?: string;
  /** Permission mode from snapshot — used to reconstruct CLI flags on resume */
  permissionMode?: string;
  /** Effort level to auto-apply after Claude Code starts (low/medium/high/xhigh/max/ultracode) */
  effortLevel?: string;
  /** Model to auto-apply after Claude Code starts (opus/sonnet/haiku) */
  model?: string;
  /** Run `/remote-control <name>` automatically after Claude Code starts. */
  remoteControlName?: string;
  /** Session metadata — set during workspace import so the first WS broadcast includes them */
  pinned?: boolean;
  /** The card's place in PINNED (Session.pinOrder), carried through a restore or respawn with `pinned`. */
  pinOrder?: number;
  muted?: boolean;
  /** Private from every team (Session.groupPrivate), carried through a restore and a respawn. Only ever `true`. */
  groupPrivate?: boolean;
  /**
   * The person's hands-off switch (server/mcp): no central may type into, task or queue for the session.
   * Carried through a workspace restore like `muted`; only ever `true`, since absent already means steerable.
   */
  handsOff?: boolean;
  /**
   * The Automation mark (server/sessionHookLevel.ts): the PTY starts with `AASC_HOOK_LEVEL=lite`, so its agent
   * sends only lifecycle hooks. Set on the card at creation, carried through restore and every relaunch.
   */
  hookLevel?: SessionHookLevel;
  alerted?: boolean;
  /** The session's own alert level (src/lib/attention.ts), carried through a restore; wins over `muted` / `alerted`. */
  alertLevel?: AlertLevel;
  /** The card stays still at any alert level (Session.cardEffectOff), carried through a restore. */
  cardEffectOff?: boolean;
  accentColor?: string;
  characterModel?: string;
  /** User's progress remark, carried through a workspace restore. */
  remark?: string;
  /**
   * When true, `command` is intentionally empty because the caller will write the
   * real launch command (e.g. `claude --resume 'X' || claude --continue`) later
   * via `writeWhenReady`.  Distinguishes workspace-resume terminals from ops
   * terminals (also command='' but truly never run Claude).  Resume terminals
   * still need a pendingLink registered so session matching can bind the Claude
   * SessionStart hook to the correct terminal card.
   */
  deferredLaunch?: boolean;
  /**
   * Marks the optional "Commands Terminal" — a blank shell tab attached to a
   * session for manual commands. Ops shells are an implementation detail of a
   * session, so they are excluded from the session budget in
   * `terminalCapacity.ts` (they still count against the absolute PTY ceiling).
   * Also command='' like resume terminals, hence the explicit flag.
   */
  isOps?: boolean;
  /**
   * Answer Claude Code's "Yes, I trust this folder" prompt by itself (default).
   * False for a paired phone's launch in a folder no agent has used (AASC-54):
   * a folder's own `.claude/settings.json` hooks or MCP servers run once it is
   * trusted, so a person decides, on the phone's terminal.
   */
  autoConfirmTrust?: boolean;
  /**
   * Process-isolation marker for any session spawned from another session
   * (clone/fork actions and floating popups). Forks share the origin's
   * projectPath, which would otherwise cause the kill-by-PID lookup to match
   * the origin's claude process and accidentally SIGTERM it. When true, the
   * kill flow skips the PID lookup entirely and relies on the per-PTY kill
   * (which only affects this fork's process group).
   */
  isFork?: boolean;
  /**
   * Marks a floating Explain/Translate PiP popup (set by floatingSessionSpawner
   * and workspace restore). Controls visibility only: floating sessions are
   * hidden from the session lists and rendered as PiP panels.
   */
  isFloating?: boolean;
  /** Origin session id this fork was spawned from (for traceability). */
  originSessionId?: string;
  /**
   * Set when this terminal runs a central session (server/mcp): the agent is launched with the
   * `aasc` MCP server added (`createTerminal`'s command, `writeWhenReady`'s typed line) and the
   * central's bearer token in the PTY environment, never on a command line. The marker is the one
   * the session card carries. Local terminals only: a remote host gets neither flags nor token.
   */
  central?: SessionCentralMarker;
  /**
   * Share the new session with remote devices from its first broadcast. Set by
   * the server only, when a remote device starts the session (AASC-28); never
   * read from a request body.
   */
  remoteVisible?: boolean;
}

// ---------------------------------------------------------------------------
// API-facing Terminal Info
// ---------------------------------------------------------------------------

/** Terminal info returned from GET /api/terminals */
export interface TerminalInfo {
  terminalId: string;
  sessionId: string | null;
  host: string;
  workingDir: string;
  command: string;
  createdAt: number;
  /** True for a session's blank "Commands Terminal" shell — see TerminalConfig.isOps. */
  isOps?: boolean;
}

// ---------------------------------------------------------------------------
// Tmux
// ---------------------------------------------------------------------------

/** Tmux session info returned from listTmuxSessions() */
export interface TmuxSessionInfo {
  name: string;
  attached: boolean;
  created: number;
  windows: number;
}

// ---------------------------------------------------------------------------
// SSH Key
// ---------------------------------------------------------------------------

/** SSH key info returned from listSshKeys() */
export interface SshKeyInfo {
  name: string;
  path: string;
}
