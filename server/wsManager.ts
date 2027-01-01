// wsManager.ts — WebSocket broadcast manager with bidirectional terminal support
import {
  getAllSessions,
  getAllTeams,
  getEventSeq,
  updateQueueCount,
  getSessionIdByTerminalId,
  getSession,
  isAwaitingAnswerOnTerminal,
  releaseAnsweredDialog,
} from './sessionStore.js';
import { createSessionWire } from './sessionWire.js';
import {
  writeToTerminal,
  resizeTerminal,
  getTerminalGeometry,
  clearTerminalOutput,
  setWsClient,
  removeWsClient,
  removeClientFromAllTerminals,
  getTerminalSessionId,
  isOpsTerminal,
  getForegroundProcess,
  getTerminalOutputTail,
} from './sshManager.js';
import { createDialogCloseWatch } from './dialogCloseWatch.js';
import { isAgentProcessName } from './mobile/phoneProfile.js';
import { bindRemoteClientId } from './clientBinding.js';
import { stripTerminalReplies } from './terminalReplies.js';
import { noteTypedInput } from './inputBoxCapture.js';
import { isLineageAlive, noteDeviceSeen } from './authManager.js';
import * as presence from './presenceManager.js';
import { isLoopbackAddress } from './presenceManager.js';
import { canSeeSession, remoteSeesSession, countHiddenSessions, filterVisibleSessions, withRemoteFamily } from './sessionVisibility.js';
import { isFullComputer } from './peerControl/fullComputers.js';
import type { Session, SessionOpenedBy } from '../src/types/session.js';
import { WS_TYPES } from './constants.js';
import log from './logger.js';
import { promoteRestoreLaunch } from './launchQueue.js';
import { noteInputProbe } from './typingProbe.js';
import type WebSocket from 'ws';

const dialogCloseWatch = createDialogCloseWatch({
  // Wrapped, not passed bare: a test's vi.mock of either module may lack these exports.
  isAwaitingAnswer: (terminalId) => isAwaitingAnswerOnTerminal(terminalId),
  readTail: (terminalId) => getTerminalOutputTail(terminalId, 8192),
  release: (terminalId) => releaseAnsweredDialog(terminalId),
});

/** A dialog in this terminal was answered from a card, not typed here (requestAnswer.ts, terminalQuestionWiring.ts). */
export function noteDialogAnswered(terminalId: string): void {
  dialogCloseWatch.noteInput(terminalId);
}

interface WsClient extends WebSocket {
  _terminalIds: Set<string>;
  _isAlive: boolean;
  /** Bytes the kernel had taken from this socket at the last heartbeat (see `deliveredBytes`). */
  _beatDelivered: number;
  /** Heartbeats in a row this socket was silent but spared because its queue was still moving. */
  _graceBeats: number;
  /** When it last said anything: a socket cleaned up after this computer slept was not in use until then. */
  _heardAt: number;
  /** This device takes a session update as a patch (`caps=patch`); every other device gets it whole. */
  _patch: boolean;
  /** It saw every session when it connected (seesEverySession), so its cards come whole. A changed level reconnects it. */
  _whole: boolean;
  /** How many sessions this device was last told it can't see (remote devices only). */
  _hiddenCount: number;
  /** This device takes terminal output as a binary frame (`caps=bin`, ptyOutput.ts) rather than base64 JSON. */
  _binaryTerminal: boolean;
  /** When each session was last sent whole on this socket's request (`session_resync`), to limit the rate. */
  _resyncAt: Map<string, number>;
  _msgCount: number;
  _msgWindowStart: number;
  /** Which device this socket belongs to (see presenceManager). '' when unidentified. */
  _clientId: string;
  _label: string;
  /** True when this socket came from the machine running the server. Computed
   *  once at connect from the SAME predicate as the auth gate and the device
   *  list, so all three agree on what "this machine" means. */
  _isLocal: boolean;
  /** The paired phone this socket belongs to (AASC-15), so revoking it can close the socket. */
  _deviceId: string | null;
  /** The paired phone or computer this socket belongs to, so revoking either closes it (Oct 28 2026).
   *  Separate from `_deviceId`: a computer must never fall under the phone rules. */
  _pairedId: string | null;
  /** An encrypted connection: a phone's Full control works over nothing else (Dec 24 2026). */
  _encrypted: boolean;
  /** Declared role=cli (`aasc`): presence must know which kind of connection closes (D10). */
  _cli: boolean;
  /** Last time we told this client it lacks control of a session — throttles the notice. */
  _lastDenyAt: Map<string, number>;
}

/** Identity supplied by the client on the WebSocket URL. */
export interface ClientIdentity {
  clientId: string;
  label: string;
  address: string;
  /**
   * Whether the connection is the Mac itself, decided by `isLocalRequest`
   * (requestLocality.ts) on the upgrade request. The peer address alone is not
   * enough: a tunnel on this machine connects from 127.0.0.1 too.
   */
  isLocal?: boolean;
  /** The sign-in lineage of the token this socket authenticated with (remote devices). */
  lineage?: string | null;
  /** Set when the socket authenticated with a session a paired phone obtained (server/mobile). */
  deviceId?: string | null;
  /** The paired phone's or computer's id, for revoke; defaults to `deviceId`. */
  pairedId?: string | null;
  /** TLS, Tailscale or a hosted HTTPS front (projectTransfer/wiring.ts secureChannel). Absent: no. */
  encrypted?: boolean;
  /** A terminal client (`aasc`, role=cli: clientRole.ts), never the workspace writer (D10). */
  cli?: boolean;
  /**
   * What the client said it understands beyond the original protocol (`?caps=` on the socket URL):
   * `patch` = a session update may be sent as only what changed (sessionWire.ts).
   */
  caps?: readonly string[];
}

/**
 * How often a client may be told it lacks control of a given session.
 * `terminal_input` fires per keystroke, so an un-throttled notice would emit one
 * message per character typed by a spectator.
 */
const CONTROL_DENY_NOTICE_MS = 3000;

const clients = new Set<WsClient>();

/** Who may use a session's Commands shell from a phone: one with Full control, unlocked now (fullControl.ts). */
export interface PhoneShellRule {
  isOpen(deviceId: string): boolean;
  /** What a phone typed into the shell, for the Mac's list (mobile/shellLines.ts). */
  typed(deviceId: string, terminalId: string, data: string): void;
}
let phoneShell: PhoneShellRule | null = null;
export function setPhoneShellRule(rule: PhoneShellRule | null): void {
  phoneShell = rule;
}
const mayUsePhoneShell = (client: WsClient): boolean =>
  client._deviceId !== null && client._encrypted && phoneShell?.isOpen(client._deviceId) === true;

/** The phone was locked again: its Commands shells stop streaming to it. The shells themselves keep running. */
export function closePhoneShells(deviceId: string): void {
  for (const client of clients) {
    if (client._deviceId !== deviceId) continue;
    for (const terminalId of [...client._terminalIds]) {
      if (!isOpsTerminal(terminalId)) continue;
      removeWsClient(terminalId, client);
      client._terminalIds.delete(terminalId);
      if (client.readyState !== 1) continue;
      try {
        client.send(JSON.stringify({ type: WS_TYPES.TERMINAL_CLOSED, terminalId, reason: 'locked' }));
      } catch { /* client disconnected */ }
    }
  }
}
const MAX_WS_CONNECTIONS = 50;
const MAX_MSG_PER_SECOND = 100;

// Heartbeat: ping every 30 s. A socket that has not ponged since the previous ping is terminated, unless
// its send queue is still being delivered (see `stillDelivering`). What a device SENDS is no sign of life:
// one that never reads could send for ever while the server queued for it.
const HEARTBEAT_INTERVAL_MS = 30000;
/** How many heartbeats in a row a silent socket is spared while its queue keeps moving (2 more minutes). */
export const HEARTBEAT_GRACE_BEATS = 4;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Bytes the kernel has accepted from this socket: `ws` exposes the TCP socket, whose `bytesWritten` also
 * counts what still waits in this process. 0 when the transport hides it.
 */
function deliveredBytes(ws: WebSocket): number {
  const socket = (ws as unknown as { _socket?: { bytesWritten?: unknown; writableLength?: unknown } })._socket;
  if (!socket || typeof socket.bytesWritten !== 'number') return 0;
  return socket.bytesWritten - (typeof socket.writableLength === 'number' ? socket.writableLength : 0);
}

/**
 * Is this silent socket only slow? On a slow or lossy link the ping waits behind queued data, so no pong
 * can come back yet. While data is queued and the kernel keeps taking it, the device is still receiving.
 * Dropping it would cost a reconnect, a fresh snapshot and every open terminal's replay on that same link.
 */
function stillDelivering(ws: WsClient): boolean {
  return ws.bufferedAmount > 0 && deliveredBytes(ws) > ws._beatDelivered;
}

// Backpressure: skip non-critical updates if client buffer exceeds 1MB
const MAX_BUFFERED_AMOUNT = 1 * 1024 * 1024;

// Throttle hook_stats broadcasts to once per second max
let lastHookStatsBroadcastAt = 0;
let pendingHookStats: unknown = null;
let hookStatsTimer: ReturnType<typeof setTimeout> | null = null;
const HOOK_STATS_THROTTLE_MS = 1000;

// Session updates as patches (sessionWire.ts). State is kept only while a connected device takes
// patches: with none, every message is built exactly as it always was.
// Two states, never one: a remote device gets a card without the link to a parent it can't see (withRemoteFamily), so a
// patch or a resync made from this Mac's copy would hand it that link.
const wires = {
  local: { wire: createSessionWire(), patchClients: 0 },
  remote: { wire: createSessionWire(), patchClients: 0 },
};
// A computer with Full control here sees every parent too, so it takes this Mac's copy (`_whole`).
const wireSide = (whole: boolean): (typeof wires)['local'] => (whole ? wires.local : wires.remote);
/** A device gets a session whole on request at most this often. */
const RESYNC_MIN_INTERVAL_MS = 1000;
/** Sessions whose last resync time one socket remembers (the server holds at most 50 sessions). */
const RESYNC_TRACKED_MAX = 256;

function startHeartbeat(): void {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    for (const ws of clients) {
      if (ws._isAlive === false) {
        if (!stillDelivering(ws) || ws._graceBeats >= HEARTBEAT_GRACE_BEATS) {
          // No sign of life since the last ping, and nothing is getting through — terminate
          log.info('ws', 'Terminating unresponsive client');
          ws.terminate();
          // The whole cleanup, not only the client list: removing it from the list alone made the close
          // handler's own detachClient a no-op, so the device stayed in the presence list (and on its
          // terminals' subscriber sets) for good. On a lossy link the heartbeat is how most sockets end.
          detachClient(ws);
          continue;
        }
        ws._graceBeats++;
      } else {
        ws._graceBeats = 0;
      }
      ws._beatDelivered = deliveredBytes(ws);
      ws._isAlive = false;
      ws.ping();
      // The lock's timer pauses while this Mac sleeps; the clock doesn't.
      if (ws._deviceId && phoneShell && !phoneShell.isOpen(ws._deviceId)) closePhoneShells(ws._deviceId);
    }
  }, HEARTBEAT_INTERVAL_MS);
}

export function stopHeartbeat(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (hookStatsTimer) {
    clearTimeout(hookStatsTimer);
    hookStatsTimer = null;
  }
}

/**
 * Handle a new WebSocket connection: send snapshot and wire up message/close handlers.
 */
export function handleConnection(ws: WebSocket, identity?: ClientIdentity): void {
  // Enforce connection limit
  if (clients.size >= MAX_WS_CONNECTIONS) {
    log.warn('ws', `Connection limit reached (${MAX_WS_CONNECTIONS}), rejecting`);
    ws.close(4003, 'Too many connections');
    return;
  }

  const client = ws as WsClient;
  clients.add(client);
  client._terminalIds = new Set();
  client._isAlive = true;
  client._beatDelivered = 0;
  client._graceBeats = 0;
  client._heardAt = Date.now();
  client._patch = identity?.caps?.includes('patch') === true;
  client._binaryTerminal = identity?.caps?.includes('bin') === true;
  client._resyncAt = new Map();
  client._msgCount = 0;
  client._msgWindowStart = Date.now();
  client._clientId = identity?.clientId ?? '';
  // The upgrade handler decides locality with `isLocalRequest` and passes it
  // in. Callers that only know an address (tests) fall back to the loopback
  // check; an unknown address still fails CLOSED (treated as remote).
  client._isLocal = identity?.isLocal ?? isLoopbackAddress(identity?.address ?? '');
  client._label = presence.sanitizeDeviceLabel(identity?.label ?? '');
  client._deviceId = identity?.deviceId ?? null;
  client._pairedId = identity?.pairedId ?? client._deviceId;
  client._encrypted = identity?.encrypted === true;
  client._whole = seesEverySession(client);
  if (client._patch) wireSide(client._whole).patchClients++; // after _whole: it names the side
  client._cli = identity?.cli === true;
  // A remote device must not borrow the desktop's id: that id passes the
  // control check and would demote the desktop to "remote" in presence
  // (AASC-27). It connects as an anonymous socket instead, which can watch but
  // never type.
  if (!client._isLocal && client._clientId && presence.getDevice(client._clientId)?.isLocal) {
    log.warn('ws', 'Remote socket presented a local device id; connecting it anonymously');
    client._clientId = '';
  }
  // Nor another remote device's id: the id belongs to the sign-in that first used it.
  if (!client._isLocal && client._clientId
      && !bindRemoteClientId(client._clientId, identity?.lineage ?? null, isLineageAlive)) {
    log.warn('ws', 'Remote socket presented a device id owned by another sign-in; connecting it anonymously');
    client._clientId = '';
    // A browser that signed in again (a second tab, a re-login) keeps its stored id, which the earlier sign-in
    // still owns: told so, it picks a fresh id and reconnects, instead of watching a terminal it can't type into
    // (Dec 11 2026). The id stays bound to the sign-in that first used it.
    try { client.send(JSON.stringify({ type: 'client_id_refused' })); } catch { /* closed mid-handshake */ }
  }
  client._lastDenyAt = new Map();
  if (client._clientId) {
    presence.registerClient({
      clientId: client._clientId,
      label: client._label,
      address: identity?.address ?? '',
      isLocal: client._isLocal,
      cli: client._cli,
      paired: client._pairedId != null,
    });
  }
  log.info('ws', `Client connected (total: ${clients.size})`);

  // Start heartbeat on first connection
  startHeartbeat();

  // Handle pong responses
  client.on('pong', () => {
    client._isAlive = true;
    client._heardAt = Date.now();
  });

  // Send full snapshot on connect (includes teams + event sequence for replay)
  const allSessions = getAllSessions();
  // Deny by default for anything that is not this machine. The snapshot is the
  // first and largest leak: it carries every session's full state on connect.
  const visible = filterVisibleSessions(seesEverySession(client), allSessions);
  const sessions = client._whole
    ? visible
    : Object.fromEntries(Object.entries(visible).map(([id, s]) => [id, withRemoteFamily(s, remoteParentVisible)]));
  const hiddenCount = Object.keys(allSessions).length - Object.keys(sessions).length;
  client._hiddenCount = hiddenCount;
  const teams = getAllTeams();
  const seq = getEventSeq();
  log.debug('ws', `Sending snapshot: ${Object.keys(sessions).length} sessions`
    + `${hiddenCount ? ` (${hiddenCount} hidden from remote)` : ''}`
    + `, ${Object.keys(teams).length} teams, seq=${seq}`);
  // A device that takes patches is told each session's revision: what it is sent next builds on these.
  const revs = client._patch ? wireSide(client._whole).wire.refresh(Object.values(sessions)) : undefined;
  // hiddenCount lets the client say "18 hidden" rather than looking broken.
  client.send(JSON.stringify({ type: WS_TYPES.SNAPSHOT, sessions, teams, seq, hiddenCount, ...(revs ? { revs } : {}) }));

  // Tell everyone (including this client) who is now connected and what they
  // control, so the joining device knows immediately that it is a spectator and
  // the existing devices see it arrive.
  broadcastPresence();

  // Handle incoming messages (terminal input, resize, etc.)
  client.on('message', (raw: WebSocket.RawData) => {
    // Rate limit: max MAX_MSG_PER_SECOND messages per second per client
    const now = Date.now();
    client._heardAt = now;
    if (now - client._msgWindowStart > 1000) {
      client._msgWindowStart = now;
      client._msgCount = 0;
    }
    client._msgCount++;
    if (client._msgCount > MAX_MSG_PER_SECOND) {
      log.warn('ws', 'Client message rate limit exceeded, closing');
      client.close(4004, 'Rate limit exceeded');
      return;
    }

    try {
      const rawStr = raw.toString();
      // Reject oversized messages early (512KB)
      if (rawStr.length > 524288) {
        log.warn('ws', 'Oversized WS message rejected');
        return;
      }
      const msg = JSON.parse(rawStr);
      switch (msg.type) {
        case WS_TYPES.TERMINAL_INPUT:
          // Only allow writing to terminals this client is subscribed to
          if (typeof msg.terminalId === 'string' && typeof msg.data === 'string' && msg.data.length <= 262144) {
            if (!client._terminalIds.has(msg.terminalId)) {
              log.warn('ws', `Blocked terminal_input to unsubscribed terminal ${msg.terminalId}`);
              break;
            }
            // Reads are shared across devices; WRITES are not. Two people typing
            // into one PTY interleaves their keystrokes into garbage, so a
            // spectator's input is dropped until it holds the session's baton.
            // Replies the terminal writes on its own (focus, Device Attributes, cursor position, mode, kitty, window
            // and colour reports, XTVERSION) are not a person's: they must not adopt a central's worker. This is
            // for adoption only; the PTY write below is unchanged (Rulings P4-44, P4-49 N2).
            const typed = stripTerminalReplies(msg.data);
            if (!holdsControl(client, msg.terminalId, typed !== '')) break;
            // A paired phone types only into a running agent: every agent
            // terminal is a login shell underneath, so after the agent exits the
            // same keystrokes would be shell commands (AASC-28).
            // Full control lifts that: in Commands, or in a session that runs a command of its own.
            if (client._deviceId && (isOpsTerminal(msg.terminalId) || !isAgentProcessName(getForegroundProcess(msg.terminalId)))) {
              if (!mayUsePhoneShell(client)) {
                noticeAgentNotRunning(client, msg.terminalId);
                break;
              }
              phoneShell?.typed(client._deviceId, msg.terminalId, msg.data);
            }
            if (msg.probe !== undefined) noteInputProbe(msg.terminalId, client, msg.probe);
            writeToTerminal(msg.terminalId, msg.data);
            // A terminal Cmd+V types an image's path here; the queue's take carries it (inputBoxCapture.ts).
            noteTypedInput(msg.terminalId, msg.data);
            // Answering a dialog here ends the "!" and the alarm once the agent is working again.
            if (typed !== '') dialogCloseWatch.noteInput(msg.terminalId);
          }
          break;
        case WS_TYPES.TERMINAL_RESIZE:
          if (typeof msg.terminalId === 'string'
              && Number.isInteger(msg.cols) && msg.cols > 0 && msg.cols <= 500
              && Number.isInteger(msg.rows) && msg.rows > 0 && msg.rows <= 200) {
            if (!client._terminalIds.has(msg.terminalId)) break;
            // A resize mutates the shared PTY — a phone in portrait would
            // reflow the desktop's terminal to ~40 columns. Same gate as input,
            // but not input: it never adopts a central's own worker (P4-23).
            if (!holdsControl(client, msg.terminalId, false)) break;
            // #31: Relay resize errors back to client
            const resizeErr = resizeTerminal(msg.terminalId, msg.cols, msg.rows);
            // Every OTHER subscriber is now rendering at a stale width. Tell
            // them all, so a panning phone re-pins to the new size rather than
            // silently clipping or over-padding until it reconnects.
            if (!resizeErr) broadcastGeometry(msg.terminalId);
            if (resizeErr && client.readyState === 1) {
              try { client.send(JSON.stringify({ type: 'terminal_error', terminalId: msg.terminalId, error: `Resize failed: ${resizeErr}` })); } catch { /* ignore */ }
            }
          }
          break;
        case WS_TYPES.TERMINAL_CLEAR:
          // The toolbar's "Clear output". The output is the session's, not this
          // device's: empty the replay ring, then have every subscriber clear on
          // the same message, so the live view, a later replay and the other
          // devices all agree on where the clear happened. It changes what every
          // device sees, so it takes the input gate.
          if (typeof msg.terminalId === 'string' && client._terminalIds.has(msg.terminalId)) {
            if (!holdsControl(client, msg.terminalId, false)) break;
            if (clearTerminalOutput(msg.terminalId)) broadcastTerminalCleared(msg.terminalId);
          }
          break;
        case WS_TYPES.TERMINAL_DISCONNECT:
          // Unsubscribe this client from terminal output without killing the PTY.
          // The PTY is only destroyed by explicit DELETE /api/terminals/:id or session kill.
          // Remove THIS client only — with multi-device viewing, dropping the
          // whole subscriber set would blank every other device's terminal.
          if (typeof msg.terminalId === 'string' && client._terminalIds.has(msg.terminalId)) {
            removeWsClient(msg.terminalId, client);
            client._terminalIds.delete(msg.terminalId);
          }
          break;
        case WS_TYPES.TERMINAL_SUBSCRIBE:
          // #30/#44: Only subscribe if terminal actually exists
          if (typeof msg.terminalId === 'string') {
            // THE non-obvious leak: terminal subscribe is keyed by
            // terminalId, not session id. Without this check a remote client
            // could hide a session from its own list and still stream the
            // session's live PTY output in full — the card invisible while the
            // content flows. Resolved through the owning session so the rule
            // is the same one the list and REST routes use.
            if (!canSubscribeToTerminal(client, msg.terminalId)) {
              log.warn('ws', `Blocked remote terminal subscribe to ${msg.terminalId} (session hidden)`);
              break;
            }
            // `resume` (optional): where a reconnecting device's copy of this terminal stops, so it is sent
            // only what came after (ptyOutput.ts checks it; anything unusable gets the whole ring).
            const exists = setWsClient(msg.terminalId, client, msg.resume);
            if (exists) {
              client._terminalIds.add(msg.terminalId);
              // A restored card still waiting for its launch slot starts now that someone is looking at it.
              promoteRestoreLaunch(msg.terminalId);
              // Tell the joining client the PTY's real width. A device too
              // narrow to drive the PTY (a phone) renders at this size and
              // pans, instead of soft-wrapping 120 columns into ~49 and
              // breaking every line mid-word. Sent only to the joining
              // socket — the others already have it.
              sendGeometry(client, msg.terminalId);
            } else {
              log.debug('ws', `Terminal subscribe ignored — ${msg.terminalId} not found`);
              if (client.readyState === 1) {
                try {
                  client.send(JSON.stringify({
                    type: WS_TYPES.TERMINAL_CLOSED,
                    terminalId: msg.terminalId,
                    reason: 'unavailable',
                  }));
                } catch { /* client disconnected */ }
              }
            }
          }
          break;
        case WS_TYPES.UPDATE_QUEUE_COUNT:
          if (typeof msg.sessionId === 'string' && typeof msg.count === 'number'
              && Number.isInteger(msg.count) && msg.count >= 0 && msg.count <= 10000) {
            // A remote device may only touch a session it can see (AASC-29).
            if (!client._isLocal && !remoteSeesSession(seesEverySession(client), getSession(msg.sessionId))) break;
            const updated = updateQueueCount(msg.sessionId, msg.count);
            if (updated) {
              broadcast({ type: WS_TYPES.SESSION_UPDATE, session: updated });
            }
          }
          break;
        case WS_TYPES.SESSION_RESYNC:
          resyncSession(client, msg.sessionId);
          break;
        default:
          // Unknown types are ignored. That includes `replay`, which a page older than Nov 2026 still sends on
          // reconnect: the snapshot this socket got on connect is the whole catch-up.
          break;
      }
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : String(e);
      log.debug('ws', `Invalid WS message: ${errMsg}`);
    }
  });

  client.on('close', () => {
    detachClient(client);
    log.info('ws', `Client disconnected (total: ${clients.size})`);
    // Stop heartbeat if no clients remain
    if (clients.size === 0) {
      stopHeartbeat();
    }
    broadcastPresence();
  });
  client.on('error', (err: Error) => {
    detachClient(client);
    log.error('ws', 'Client error:', err.message);
    broadcastPresence();
  });
}

/**
 * Tear down every reference to a departing socket.
 *
 * Terminal subscribers are a Set now, so — unlike the old single `wsClient`
 * reference, which the next subscriber simply overwrote — nothing evicts a dead
 * socket on its own. Skipping this leaks one entry per terminal per reconnect,
 * and every PTY chunk then pays a failed send for each corpse.
 */
function detachClient(client: WsClient): void {
  if (!clients.delete(client)) return; // already detached (close after error)
  noteDeviceSeen(client._pairedId, client._heardAt);
  if (client._patch) {
    const side = wireSide(client._whole);
    side.patchClients = Math.max(0, side.patchClients - 1);
    if (side.patchClients === 0) side.wire.clear();
  }
  removeClientFromAllTerminals(client);
  client._terminalIds.clear();
  if (client._clientId) presence.unregisterClient(client._clientId, { cli: client._cli });
}

/**
 * Send one client the PTY's real geometry.
 *
 * Failure is deliberately silent: this is an optimization hint, not state the
 * client needs to function. A client that never receives it falls back to
 * fitting its own container, which is exactly the pre-existing behavior.
 */
function sendGeometry(client: WsClient, terminalId: string): void {
  const geom = getTerminalGeometry(terminalId);
  if (!geom || client.readyState !== 1) return;
  try {
    client.send(JSON.stringify({
      type: WS_TYPES.TERMINAL_GEOMETRY,
      terminalId,
      cols: geom.cols,
      rows: geom.rows,
    }));
  } catch { /* socket closed between the readyState check and the write */ }
}

/**
 * Tell every subscriber of this terminal its new geometry.
 *
 * Scoped to sockets that actually subscribed (`_terminalIds`) rather than
 * broadcast to all clients: a device with no terminal open has no use for it,
 * and terminal traffic is the highest-volume thing on this socket already.
 */
function broadcastGeometry(terminalId: string): void {
  for (const client of clients) {
    if (client._terminalIds.has(terminalId)) sendGeometry(client, terminalId);
  }
}

/** Tell every subscriber of this terminal that its output was cleared. */
export function broadcastTerminalCleared(terminalId: string): void {
  const payload = JSON.stringify({ type: WS_TYPES.TERMINAL_CLEARED, terminalId });
  for (const client of clients) {
    if (!client._terminalIds.has(terminalId) || client.readyState !== 1) continue;
    try { client.send(payload); } catch { /* socket closed between the check and the write */ }
  }
}

/**
 * Which session owns this PTY.
 *
 * `sshManager.getTerminalSessionId` is the O(1) answer but is only populated by
 * `linkSession`, which runs on the workDir-matching path — sessions matched by
 * any other priority (and API-created ones) leave `term.sessionId` null. Relying
 * on it alone would silently disable the write gate for most terminals, which is
 * the worst possible failure here: the feature would look implemented and
 * arbitrate nothing. The session-store scan is the authoritative fallback
 * (`session.terminalId` survives CLI re-keying); it walks at most MAX_SESSIONS
 * entries and allocates nothing.
 */
function sessionIdForTerminal(terminalId: string): string | null {
  return getTerminalSessionId(terminalId) ?? getSessionIdByTerminalId(terminalId);
}

/**
 * This Mac, or a paired computer its owner gave Full control (Dec 31 2026), on an encrypted connection: sharing doesn't
 * limit what it sees. Never a phone: it has its own switch and rules.
 */
function seesEverySession(client: WsClient): boolean {
  return client._isLocal || (client._deviceId === null && client._encrypted && isFullComputer(client._pairedId));
}

/**
 * May this client receive output from the PTY behind `terminalId`?
 *
 * Localhost always may. A remote client may only if the owning session is
 * opted into remote visibility. A terminal with NO resolvable session (an ops
 * shell, or a PTY whose first hook has not landed) is denied to remote clients:
 * an unattributable terminal cannot be shown to be safe, and for a visibility
 * gate the unknown case must fail closed. Localhost is unaffected, so the
 * desktop's ops shells keep working exactly as before.
 */
function canSubscribeToTerminal(client: WsClient, terminalId: string): boolean {
  if (client._isLocal) return true;
  // A paired phone never sees or types into an ops shell: it is a plain command
  // prompt, the one thing the phone profile exists to keep out of reach (AASC-28),
  // unless the owner gave it Full control and it is unlocked now (Dec 24 2026).
  // Typing goes through holdsControl, which asks this same question.
  if (client._deviceId && isOpsTerminal(terminalId) && !mayUsePhoneShell(client)) return false;
  const sessionId = sessionIdForTerminal(terminalId);
  if (!sessionId) return false;
  return remoteSeesSession(seesEverySession(client), getSession(sessionId));
}

/**
 * May this client write to the session behind `terminalId`?
 *
 * A terminal with no linked session (an ops shell, or a PTY whose first hook
 * has not landed) has no baton to arbitrate and is always writable — otherwise
 * a brand-new session would be unusable for the seconds before it is matched.
 *
 * Also emits a throttled `control_denied` so the UI can explain the silence
 * rather than looking broken. `drives` is false for a resize or a clear: the
 * same gate, but not input (presence's `lastInputAt`, Ruling P4-23).
 */
function holdsControl(client: WsClient, terminalId: string, drives = true): boolean {
  // Remote devices (AASC-27): an anonymous socket never types, and the session
  // must still be shared NOW. Un-sharing doesn't wait for the device to
  // resubscribe; every write re-checks.
  if (!client._isLocal) {
    if (!client._clientId) {
      if (drives) noticeTerminal(client, `anon:${terminalId}`, terminalId, 'This window can’t type here: its sign-in wasn’t recognised. Reload it to type again.');
      return false;
    }
    if (!canSubscribeToTerminal(client, terminalId)) return false;
  }
  // An unidentified LOCAL socket (an old cached client, or a non-browser
  // consumer on this machine) is not arbitrated: it writes freely, exactly as
  // before this feature. It must NOT reach noteControlActivity, which would
  // otherwise register '' as the holder and put a phantom device in the UI.
  if (!client._clientId) return true;

  const sessionId = sessionIdForTerminal(terminalId);
  if (!sessionId) return true;
  if (presence.noteControlActivity(sessionId, client._clientId, drives)) return true;

  const now = Date.now();
  const lastAt = client._lastDenyAt.get(sessionId) ?? 0;
  if (now - lastAt >= CONTROL_DENY_NOTICE_MS && client.readyState === 1) {
    client._lastDenyAt.set(sessionId, now);
    const holder = presence.getController(sessionId);
    try {
      client.send(JSON.stringify({
        type: WS_TYPES.CONTROL_DENIED,
        sessionId,
        terminalId,
        by: holder?.label ?? null,
        byClientId: holder?.clientId ?? null,
      }));
    } catch { /* client vanished mid-send */ }
  }
  return false;
}

/** Tell a client, at most every few seconds per `key`, why its keystrokes went nowhere. */
function noticeTerminal(client: WsClient, key: string, terminalId: string, error: string): void {
  const now = Date.now();
  if (now - (client._lastDenyAt.get(key) ?? 0) < CONTROL_DENY_NOTICE_MS || client.readyState !== 1) return;
  client._lastDenyAt.set(key, now);
  try {
    client.send(JSON.stringify({ type: 'terminal_error', terminalId, error }));
  } catch { /* client vanished mid-send */ }
}

/** Tell a phone, at most every few seconds, why its keystrokes went nowhere. */
function noticeAgentNotRunning(client: WsClient, terminalId: string): void {
  noticeTerminal(client, `agent:${terminalId}`, terminalId, 'A phone can type only while the agent is running');
}

/**
 * The presence a client may see. Remote devices don't learn which hidden
 * sessions exist through the control-baton list (AASC-27).
 */
export function presenceFor(isLocal: boolean, seesAll = isLocal): ReturnType<typeof presence.presenceSnapshot> {
  const snapshot = presence.presenceSnapshot();
  if (isLocal) return snapshot;
  return {
    ...snapshot,
    // How another device signed in is this computer's to know (its User Center's list).
    devices: snapshot.devices.map(({ paired: _paired, ...device }) => device),
    controllers: snapshot.controllers.filter((c) => canSeeSession(seesAll, getSession(c.sessionId))),
  };
}

/**
 * Close every live socket of a paired phone or computer (AASC-15: revoke must end its
 * access within seconds, not when its session token next expires).
 */
export function disconnectDevice(deviceId: string): number {
  let closed = 0;
  for (const client of clients) {
    if (client._pairedId === deviceId) {
      // terminate(), not close(): ws keeps delivering incoming messages while a
      // close handshake is pending (up to its 30 s timeout), so a client that
      // ignores the close frame could keep typing after revocation.
      client.terminate();
      closed++;
    }
  }
  return closed;
}

/**
 * Send one device a message on every socket it has open (a desktop window and
 * its pop-outs share one device id). Returns how many sockets got it; 0 means
 * the device is not connected right now.
 */
export function sendToClientId<T extends { type: string }>(clientId: string, data: T): number {
  if (!clientId) return 0;
  const msg = JSON.stringify(data);
  let sent = 0;
  for (const client of clients) {
    if (client._clientId !== clientId || client.readyState !== 1) continue;
    try {
      client.send(msg);
      sent++;
    } catch { /* socket closed between the check and the write */ }
  }
  return sent;
}

/** Does this paired phone have an open socket right now? (The header chip's 📱 count, Oct 22 2026.) */
/**
 * A paired computer (another AASC desktop, or `aasc`) with an open socket: matched by `_pairedId`
 * on a socket that is no phone's. Kept apart from isPhoneDeviceOnline, which feeds phone rules.
 */
export function isPairedComputerOnline(computerId: string): boolean {
  if (!computerId) return false;
  for (const client of clients) {
    if (client._deviceId === null && client._pairedId === computerId && client.readyState === 1) return true;
  }
  return false;
}

export function isPhoneDeviceOnline(deviceId: string): boolean {
  if (!deviceId) return false;
  for (const client of clients) {
    if (client._deviceId === deviceId && client.readyState === 1) return true;
  }
  return false;
}

/** Is this device a paired phone (its socket signed in with a phone's session, AASC-15)? */
export function isPairedPhoneClient(clientId: string): boolean {
  if (!clientId) return false;
  for (const client of clients) {
    if (client._clientId === clientId && client._deviceId) return true;
  }
  return false;
}

/**
 * Send this machine's sockets one payload and remote devices another, for a
 * message whose content depends on what a remote device may see (the room list,
 * AASC-20). A side given null gets nothing. `full` is for a computer with Full control here, where it differs from what
 * the other devices get. Each payload is serialized once.
 */
export function broadcastByLocality<L extends { type: string }, R extends { type: string }>(
  local: L | null,
  remote: R | null,
  full: L | R | null = remote,
): void {
  const localMsg = local ? JSON.stringify(local) : null;
  const remoteMsg = remote ? JSON.stringify(remote) : null;
  const fullMsg = full === remote ? remoteMsg : full ? JSON.stringify(full) : null;
  for (const client of clients) {
    if (client.readyState !== 1) continue;
    const msg = client._isLocal ? localMsg : seesEverySession(client) ? fullMsg : remoteMsg;
    if (!msg) continue;
    try { client.send(msg); } catch { /* client disconnected */ }
  }
}

type BroadcastListener = (data: { type: string; [key: string]: unknown }) => void;
const broadcastListeners = new Set<BroadcastListener>();

/**
 * Observe every outgoing broadcast (AASC-16: the push notifier watches
 * session_update). A listener that throws is logged and never breaks the
 * broadcast itself. Returns an unsubscribe function.
 */
export function onBroadcast(listener: BroadcastListener): () => void {
  broadcastListeners.add(listener);
  return () => { broadcastListeners.delete(listener); };
}

/** Push presence state to every client (device list, batons, writer). */
export function broadcastPresence(): void {
  for (const client of clients) {
    if (client.readyState !== 1) continue;
    try {
      client.send(JSON.stringify({ type: WS_TYPES.PRESENCE_UPDATE, ...presenceFor(client._isLocal, seesEverySession(client)) }));
    } catch { /* client disconnected */ }
  }
}

/**
 * A session stopped being shared: cut every remote device off it at once
 * (AASC-27). Their terminal subscriptions end, and the session card goes away.
 * Returns how many subscriptions were dropped.
 */
export function revokeRemoteSessionAccess(sessionId: string): number {
  let dropped = 0;
  for (const client of clients) {
    if (seesEverySession(client)) continue;
    for (const terminalId of [...client._terminalIds]) {
      if (sessionIdForTerminal(terminalId) !== sessionId) continue;
      removeWsClient(terminalId, client);
      client._terminalIds.delete(terminalId);
      dropped++;
      if (client.readyState === 1) {
        try {
          client.send(JSON.stringify({ type: WS_TYPES.TERMINAL_CLOSED, terminalId, reason: 'hidden' }));
        } catch { /* client disconnected */ }
      }
    }
    if (client.readyState === 1) {
      try {
        client.send(JSON.stringify({ type: WS_TYPES.SESSION_REMOVED, sessionId }));
      } catch { /* client disconnected */ }
    }
  }
  noteHiddenCount();
  return dropped;
}

/**
 * Keep every remote device's "N not shared with you" true after its snapshot (Dec 29 2026): the phone numbers its cards
 * only while that is 0, so a stale 0 would number them wrong. Only the number is sent, never which session.
 * Coalesced: a busy Mac updates its sessions many times a second.
 */
const HIDDEN_COUNT_DELAY_MS = 250;
let hiddenCountTimer: ReturnType<typeof setTimeout> | null = null;
function noteHiddenCount(): void {
  if (hiddenCountTimer || ![...clients].some((c) => !c._isLocal)) return;
  hiddenCountTimer = setTimeout(() => {
    hiddenCountTimer = null;
    const hiddenCount = countHiddenSessions(false, getAllSessions());
    for (const client of clients) {
      if (seesEverySession(client) || client.readyState !== 1 || client._hiddenCount === hiddenCount) continue;
      client._hiddenCount = hiddenCount;
      try {
        client.send(JSON.stringify({ type: WS_TYPES.HIDDEN_COUNT, hiddenCount }));
      } catch { /* client disconnected */ }
    }
  }, HIDDEN_COUNT_DELAY_MS);
  hiddenCountTimer.unref?.();
}

/**
 * Check if a broadcast type is critical (must not be skipped under backpressure).
 * Session updates and snapshots are critical; hook_stats are not.
 */
function isCriticalBroadcast(data: { type: string }): boolean {
  return data.type !== WS_TYPES.HOOK_STATS;
}

/**
 * Broadcast a message to all connected WebSocket clients.
 * Throttles hook_stats to once per second; applies backpressure for non-critical messages.
 */
export function broadcast(data: { type: string; [key: string]: unknown }): void {
  // Throttle hook_stats broadcasts to once per second max
  if (data.type === WS_TYPES.HOOK_STATS) {
    const now = Date.now();
    if (now - lastHookStatsBroadcastAt < HOOK_STATS_THROTTLE_MS) {
      // Store for deferred send
      pendingHookStats = data;
      if (!hookStatsTimer) {
        hookStatsTimer = setTimeout(() => {
          hookStatsTimer = null;
          if (pendingHookStats) {
            const deferred = pendingHookStats as { type: string; [key: string]: unknown };
            pendingHookStats = null;
            lastHookStatsBroadcastAt = Date.now();
            broadcastToClients(deferred, false);
          }
        }, HOOK_STATS_THROTTLE_MS - (now - lastHookStatsBroadcastAt));
      }
      return;
    }
    lastHookStatsBroadcastAt = now;
  }

  const critical = isCriticalBroadcast(data);
  broadcastToClients(data, critical);
  if (data.type === WS_TYPES.SESSION_UPDATE || data.type === WS_TYPES.SESSION_REMOVED) noteHiddenCount();
  for (const listener of broadcastListeners) {
    try {
      listener(data);
    } catch (err) {
      log.warn('ws', `Broadcast listener failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/**
 * What a broadcast is ABOUT, so remote clients can be skipped when that session is
 * hidden from them. Returns null for broadcasts that are not about one session
 * (presence, hook stats, teams), which are sent to everyone as before.
 *
 *  - `session_update` carries the session itself — read the flag off it.
 *  - `queue_update` carries only a `sessionId`, and what it carries is PROMPT TEXT.
 *    It is resolved through `getSession`, the lookup `requireVisibleSession` uses for
 *    the REST routes, so a re-keyed id resolves the same way on both paths. Without
 *    this the message had no `session` to inspect and went to every client: editing a
 *    hidden session's queue on the desktop pushed its prompts to every remote device.
 */
function broadcastSubject(data: { type: string; [key: string]: unknown }):
  { remoteVisible?: boolean | null } | null {
  // queue_sent carries the head of a sent prompt (AASC-20), queue_item and chat_grew that a session is busy: the same rule.
  if (SESSION_ID_MESSAGES.has(data.type)) {
    const sessionId = typeof data.sessionId === 'string' ? data.sessionId : '';
    // A session that cannot be resolved (removed, archived, an id nobody has heard of, a
    // malformed message) is not visible to a remote client: for a visibility gate the
    // unknown case fails closed. The local desktop is unaffected — it sees everything.
    return getSession(sessionId) ?? UNRESOLVED_SUBJECT;
  }
  const session = data.session as { remoteVisible?: boolean | null } | undefined;
  return session && typeof session === 'object' ? session : null;
}

/** Messages that name their session only by its id. */
const SESSION_ID_MESSAGES: ReadonlySet<string> = new Set([
  WS_TYPES.QUEUE_UPDATE, WS_TYPES.QUEUE_ITEM, WS_TYPES.QUEUE_SENT, WS_TYPES.CHAT_GREW,
]);

/** Stands in for a session that cannot be found: no `remoteVisible`, so hidden from remote clients. */
const UNRESOLVED_SUBJECT: { remoteVisible?: boolean | null } = Object.freeze({});

function broadcastToClients(data: { type: string; [key: string]: unknown }, critical: boolean): void {
  // Serialized at most once per side: this Mac gets the message as it is, a remote device a session card without the
  // link to a parent (openedBy) it may not see. A hidden-from-remote session simply isn't sent to it.
  // `patch` is the same update as only what changed, for the devices that take patches (null = it must go whole).
  const payloadsFor = (isLocal: boolean): { full: string; patch: string | null } => {
    const { wire, patchClients } = wireSide(isLocal);
    const own = isLocal ? data : withRemoteFamilyMsg(data);
    return data.type === WS_TYPES.SESSION_UPDATE && patchClients > 0
      ? wire.encode(own)
      : { full: JSON.stringify(own), patch: null };
  };
  // A side with patch devices moves its revision on every update, even one no device was sent.
  const isUpdate = data.type === WS_TYPES.SESSION_UPDATE;
  let localOut = isUpdate && wires.local.patchClients > 0 ? payloadsFor(true) : null;
  let remoteOut = isUpdate && wires.remote.patchClients > 0 ? payloadsFor(false) : null;
  if (data.type === WS_TYPES.SESSION_REMOVED && typeof data.sessionId === 'string') {
    wires.local.wire.forget(data.sessionId);
    wires.remote.wire.forget(data.sessionId);
  }
  const subject = broadcastSubject(data);
  log.debug('ws', `Broadcasting ${data.type} to ${clients.size} clients`);
  for (const client of clients) {
    if (client.readyState !== 1) continue;
    // A session update must not reach a device the session is hidden from —
    // otherwise the snapshot filter is pointless, since the very next status
    // change would re-introduce the card.
    if (subject && !canSeeSession(seesEverySession(client), subject)) continue;
    // Backpressure: skip non-critical updates if buffer is too large
    if (!critical && client.bufferedAmount > MAX_BUFFERED_AMOUNT) {
      log.debug('ws', `Skipping ${data.type} for client (buffered=${client.bufferedAmount})`);
      continue;
    }
    const out = client._whole ? (localOut ??= payloadsFor(true)) : (remoteOut ??= payloadsFor(false));
    client.send(out.patch !== null && client._patch ? out.patch : out.full);
  }
}

/** A message as a remote device may get it: a session update whose parent it can't see loses the family link. */
function withRemoteFamilyMsg<T extends { type: string; [key: string]: unknown }>(data: T): T {
  if (data.type !== WS_TYPES.SESSION_UPDATE) return data;
  const card = data.session as Session | undefined;
  if (!card?.openedBy && !card?.originSessionId) return data;
  return { ...data, session: withRemoteFamily(card, remoteParentVisible) };
}

/** Can a remote device see the session that created this one? Unknown parent: no. */
function remoteParentVisible(session: { openedBy?: SessionOpenedBy; originSessionId?: string }): boolean {
  const by = session.openedBy ?? (session.originSessionId ? { sessionId: session.originSessionId, centralId: null } : null);
  if (!by) return true;
  const parent = (by.sessionId ? getSession(by.sessionId) : null)
    ?? (by.centralId ? Object.values(getAllSessions()).find((s) => s.central?.centralId === by.centralId) ?? null : null);
  return canSeeSession(false, parent ?? UNRESOLVED_SUBJECT);
}

/**
 * A device holds another revision of a session than the patch it was sent applies to (it missed an
 * update, or never had the session): send it the session whole, as last sent to anyone, so the patches
 * that follow apply. Same visibility rule as every other send; anything else is ignored.
 */
function resyncSession(client: WsClient, sessionId: unknown): void {
  if (!client._patch || typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 200) return;
  // A whole session per request must not become a way to make the server queue without end: nothing
  // while megabytes already wait for this device, and one a second per session. The page asks again
  // after a few seconds if no whole copy came (sessionMirror.ts).
  if (client.bufferedAmount > MAX_BUFFERED_AMOUNT) return;
  const now = Date.now();
  if (now - (client._resyncAt.get(sessionId) ?? 0) < RESYNC_MIN_INTERVAL_MS) return;
  const session = getSession(sessionId);
  if (!session || !canSeeSession(seesEverySession(client), session)) return;
  if (client._resyncAt.size >= RESYNC_TRACKED_MAX) client._resyncAt.clear();
  client._resyncAt.set(sessionId, now);
  const { wire } = wireSide(client._whole);
  // A remote copy is always stated afresh: the parent may have been hidden since it was last sent.
  if (!client._whole) wire.refresh([withRemoteFamily(session, remoteParentVisible)]);
  else if (wire.current(session.sessionId) === null) wire.refresh([session]);
  const whole = wire.current(session.sessionId);
  if (whole !== null && client.readyState === 1) client.send(whole);
}
