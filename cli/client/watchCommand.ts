/**
 * `aasc watch [<server>] [--notify]`: live status changes from every server, until Ctrl-C (plan §9.9).
 *
 * A dropped network can leave a socket that looks open and never speaks again, so each socket
 * is pinged every PING_MS; one that misses a pong is ended, and watch reconnects with backoff.
 * A paired sign-in is reused while it lasts (connect.ts); a socket the server closes for it, or
 * one that never opens on a saved sign-in, gets one fresh sign-in and one more try at once.
 *
 * Session updates arrive as patches (WATCH_CAPS): a working session sends its whole self, tens
 * of kilobytes, on every tool call, and a watcher on a slow link reads one word of it. The mirror
 * (src/lib/sessionMirror.ts, the page's own) turns each patch back into the whole update the
 * rest of watch reads, and asks for a session whole when a patch does not fit what it holds.
 * A server that knows no patches sends whole updates, as it always did.
 */
import WebSocket from 'ws';
import { buildWsUrl, openWebSocket } from './attach.js';
import { connect, connectDeps, viaLabel, withSignInRetry, type Connection } from './connect.js';
import { SessionMirror } from '../../src/lib/sessionMirror.js';
import { identityHeaders } from './http.js';
import { serversFor } from './sessionCommands.js';
import { applyWatchMessage, createWatchState, formatWatchLine, notifySequence, type WatchState } from './watch.js';
import { clock, plural } from './render.js';
import { flagBool, type ParsedArgs } from './args.js';
import { CliError, EXIT } from './exitCodes.js';
import type { ServerRecord } from './store.js';
import type { Ctx } from './context.js';

const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 60_000;
const BELL = '\x07';
const PING_MS = 30_000;

/**
 * What watch's socket understands beyond the original protocol, sent as `caps=` on its URL (the
 * names are server/wsCaps.ts's): `patch`, a session update as only what changed. Watch reads no
 * terminal output, so it never names `bin`.
 */
export const WATCH_CAPS: readonly string[] = ['patch'];

/** How one socket ended, as far as the sign-in goes. */
export interface WatchEnd {
  /** The handshake completed. */
  opened: boolean;
  /** The server did not take the session token: HTTP 401 at the upgrade, or close 4001. */
  signInRefused: boolean;
}

/** One socket's life: resolves when it closes. */
export function watchSocket(
  ctx: Pick<Ctx, 'out' | 'err' | 'now' | 'env'>, conn: Connection, state: WatchState, notify: boolean,
  opts: { pingMs?: number } = {},
): Promise<WatchEnd> {
  return new Promise((resolve) => {
    // Read once: the address and the token of one sign-in.
    const auth = conn.auth;
    const ws = openWebSocket(
      buildWsUrl(auth.origin, { clientId: auth.clientId, label: auth.label }, conn.socketPath, WATCH_CAPS),
      identityHeaders(auth),
      conn.pin,
    );
    // One per socket: what it holds is only good for the snapshot this socket was sent.
    const mirror = new SessionMirror(ctx.now);
    let opened = false;
    let signInRefused = false;
    ws.on('open', () => { opened = true; });
    // Heartbeat: no pong since the last ping means the connection is gone, whatever it looks like.
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) { ws.terminate(); return; }
      alive = false;
      try { ws.ping(); } catch { /* not open yet, or already closing */ }
    }, opts.pingMs ?? PING_MS);
    ws.on('pong', () => { alive = true; });
    const name = conn.server.name;
    ws.on('message', (raw: WebSocket.RawData, isBinary: boolean) => {
      if (isBinary) return; // terminal output travels that way, and watch asked for none
      let parsed: unknown;
      try { parsed = JSON.parse(raw.toString()); } catch { return; }
      // A patch comes back as the whole update it stands for; one that does not fit is asked for whole.
      const { message: msg, resync } = mirror.take(parsed);
      if (resync !== undefined) {
        try {
          ws.send(JSON.stringify({ type: 'session_resync', sessionId: resync }));
        } catch { /* closing: the next socket starts from a snapshot */ }
      }
      if (msg === null) return;
      if ((msg as { type?: unknown })?.type === 'snapshot') {
        applyWatchMessage(state, name, msg, ctx.now());
        ctx.out(`${clock(ctx.now())}  ${name} · connected · ${viaLabel(conn.via)} · ${plural(state.get(name)?.size ?? 0, 'session')}`);
        return;
      }
      for (const ev of applyWatchMessage(state, name, msg, ctx.now())) {
        let line = formatWatchLine(ev);
        if (ev.attention) {
          line += BELL;
          if (notify) line += notifySequence(`${name}: ${ev.title} needs you (${ev.to})`, ctx.env);
        }
        ctx.out(line);
      }
    });
    ws.on('unexpected-response', (_req, res) => {
      res.resume();
      ctx.err(`${clock(ctx.now())}  ${name} · refused (${res.statusCode ?? '?'})`);
      if (res.statusCode === 401) {
        // The token was not taken. ws leaves a refused upgrade open until something ends it:
        // end it now, so 'close' follows and a saved sign-in can be replaced at once.
        signInRefused = true;
        ws.terminate();
      }
    });
    ws.on('error', () => { /* 'close' follows */ });
    ws.on('close', (code: number) => {
      clearInterval(heartbeat);
      resolve({ opened, signInRefused: signInRefused || code === 4001 });
    });
  });
}

async function watchServer(ctx: Ctx, server: ServerRecord, state: WatchState, notify: boolean): Promise<never> {
  let delay = RETRY_MIN_MS;
  for (;;) {
    let conn: Connection | null = null;
    try {
      const live = await connect(server, connectDeps(ctx));
      conn = live;
      const started = ctx.now();
      await withSignInRetry(
        live,
        () => {
          const ended = watchSocket(ctx, live, state, notify);
          live.checkAddress(); // beside the socket, never ahead of it
          return ended;
        },
        (end) => (end.signInRefused ? 'refused' : end.opened ? null : 'no-answer'),
      );
      // A socket that stayed up a while earns a quick retry.
      if (ctx.now() - started > RETRY_MAX_MS) delay = RETRY_MIN_MS;
      ctx.err(`${clock(ctx.now())}  ${server.name} · disconnected; retrying in ${Math.round(delay / 1000)} s`);
    } catch (err) {
      ctx.err(`${clock(ctx.now())}  ${server.name} · ${err instanceof Error ? err.message : String(err)} Retrying in ${Math.round(delay / 1000)} s.`);
    } finally {
      conn?.close();
    }
    await ctx.sleep(delay);
    delay = Math.min(RETRY_MAX_MS, delay * 2);
  }
}

export async function cmdWatch(ctx: Ctx, args: ParsedArgs): Promise<number> {
  const servers = serversFor(ctx, args.positionals[0]);
  const notify = flagBool(args, 'notify');
  ctx.err(`Watching ${servers.map((s) => s.name).join(', ')}. Ctrl-C stops.`);
  const state = createWatchState();
  await Promise.all(servers.map((s) => watchServer(ctx, s, state, notify)));
  throw new CliError(EXIT.UNREACHABLE, 'watch ended');
}
