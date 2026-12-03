//! WebSocket relay to the original: a browser's socket is accepted here and paired with one to
//! Node on the same path and query, with its headers (Node's connection gate reads them). Frames and close codes pass both ways, so
//! Node's own gate (4001 / 4003) and every message are unchanged. In switched mode a plainly local socket is a
//! client of the hub (`hub.rs`) once Node's gate lets it in: cards, presence and Rust's terminals come from there,
//! and what only Node has (its sign-in terminals, what is not ported) still passes.
use axum::extract::ws::{CloseFrame, Message as Browser, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequestParts, Request, State};
use axum::http::{HeaderMap, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message as Upstream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::CloseFrame as UpCloseFrame;

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use crate::hub;
use crate::original::Original;

/// The handshake's own headers; every other one is passed on, for Node's connection gate reads many.
const HANDSHAKE: [&str; 6] = [
    "connection",
    "upgrade",
    "content-length",
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-extensions",
];
/// Above Node's `maxPayload` (512 KB): Node enforces its own limit and closes with 1009.
const MAX_FRAME: usize = 4 * 1024 * 1024;
/// The most the original sends in one frame.
const MAX_ANSWER: usize = 64 * 1024 * 1024;
/// Node's `maxPayload`: a larger frame is Node's to refuse.
const MAX_PAYLOAD: usize = 512 * 1024;
/// `MAX_MSG_PER_SECOND`.
const MAX_PER_SECOND: u32 = 100;
/// `HEARTBEAT_INTERVAL_MS`.
const HEARTBEAT: Duration = Duration::from_secs(30);
/// How long an ended socket has to close.
const CLOSING: Duration = Duration::from_secs(5);

fn is_upgrade(headers: &HeaderMap) -> bool {
    headers
        .get(header::UPGRADE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
}

/// A layer before every route: upgrade requests are relayed, the rest go on. With LITEPLUS_AUTH=1 a remote device
/// the gate let in is the hub's own member, with no socket to the original (which refuses every remote device).
pub async fn relay_layer(State(node): State<Original>, req: Request, next: Next) -> Response {
    if !is_upgrade(req.headers()) {
        return next.run(req).await;
    }
    let remote = req
        .extensions()
        .get::<crate::remote_gate::Caller>()
        .is_some_and(|c| !c.local);
    if remote
        && *crate::terminals::SWITCHED
        && crate::signin::on()
        && ["/", "/ws"].contains(&req.uri().path())
    {
        return remote_member(node, req).await;
    }
    let target = req
        .uri()
        .path_and_query()
        .map_or("/", |p| p.as_str())
        .to_string();
    let local = ["/", "/ws"].contains(&req.uri().path())
        && crate::local::is_plain_local(&req)
        && crate::local::is_own_origin(req.headers());
    let headers = req.headers().clone();
    let (mut parts, _) = req.into_parts();
    let upgrade = match WebSocketUpgrade::from_request_parts(&mut parts, &node).await {
        Ok(u) => u,
        Err(rejection) => return rejection.into_response(),
    };
    let protocols: Vec<String> = headers
        .get("sec-websocket-protocol")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(',').map(|p| p.trim().to_string()).collect())
        .unwrap_or_default();
    upgrade
        .protocols(protocols)
        .max_message_size(MAX_FRAME)
        .on_upgrade(move |socket| pump(socket, node, target, headers, local))
}

fn to_upstream(m: Browser) -> Upstream {
    match m {
        Browser::Text(t) => Upstream::Text(t.as_str().into()),
        Browser::Binary(b) => Upstream::Binary(b),
        Browser::Ping(p) => Upstream::Ping(p),
        Browser::Pong(p) => Upstream::Pong(p),
        Browser::Close(c) => Upstream::Close(c.map(|c| UpCloseFrame {
            code: c.code.into(),
            reason: c.reason.as_str().into(),
        })),
    }
}

fn to_browser(m: Upstream) -> Option<Browser> {
    Some(match m {
        Upstream::Text(t) => Browser::Text(t.as_str().into()),
        Upstream::Binary(b) => Browser::Binary(b),
        Upstream::Ping(p) => Browser::Ping(p),
        Upstream::Pong(p) => Browser::Pong(p),
        Upstream::Close(c) => Browser::Close(c.map(|c| CloseFrame {
            code: c.code.into(),
            reason: c.reason.as_str().into(),
        })),
        Upstream::Frame(_) => return None,
    })
}

/// What the hub tells its clients itself.
const HUBS: [&str; 10] = [
    "snapshot",
    "session_update",
    "session_removed",
    "team_update",
    "presence_update",
    "rooms_update",
    "control_requested",
    "queue_update",
    "queue_sent",
    "snippets_update",
];

fn is_hubs(t: &str) -> bool {
    let kind = t
        .strip_prefix("{\"type\":\"")
        .and_then(|t| t.split('"').next());
    kind.is_some_and(|k| HUBS.contains(&k))
}

/// A client of the hub: the original's socket answers for the gate, and brings what is still its own.
struct Member {
    who: Mutex<Option<hub::Identity>>,
    seq: AtomicU64,
    /// It answered the last ping.
    alive: AtomicBool,
}

impl Member {
    fn seq(&self) -> Option<u64> {
        Some(self.seq.load(Ordering::SeqCst)).filter(|s| *s > 0)
    }
}

impl Drop for Member {
    fn drop(&mut self) {
        if let Some(seq) = self.seq() {
            hub::leave(seq);
        }
    }
}

async fn pump(browser: WebSocket, node: Original, target: String, headers: HeaderMap, local: bool) {
    let Ok(mut request) = node.ws_url(&target).into_client_request() else {
        return;
    };
    request.headers_mut().remove(header::HOST);
    for (name, value) in &headers {
        if !HANDSHAKE.contains(&name.as_str()) {
            request.headers_mut().append(name, value.clone());
        }
    }
    let config = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(Some(MAX_ANSWER))
        .max_frame_size(Some(MAX_ANSWER));
    let (mut b_tx, mut b_rx) = browser.split();
    let upstream =
        match tokio_tungstenite::connect_async_with_config(request, Some(config), false).await {
            Ok((s, _)) => s,
            Err(_) => {
                let _ = b_tx
                    .send(Browser::Close(Some(CloseFrame {
                        code: 1011,
                        reason: "front door: original unreachable".into(),
                    })))
                    .await;
                return;
            }
        };
    let (mut u_tx, mut u_rx) = upstream.split();
    // Rust-owned terminals (switched mode) write to this socket through their own queue.
    let (own_tx, mut own_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let query = target.split_once('?').map(|(_, q)| q);
    let who = (local && *crate::terminals::SWITCHED).then(|| hub::identity(&headers, query));
    let is_member = who.is_some();
    let member = Member {
        who: Mutex::new(who),
        seq: AtomicU64::new(0),
        alive: AtomicBool::new(true),
    };
    let (let_in, mut is_in) = tokio::sync::watch::channel(!local);
    let up = async {
        // Node's gate answers first: a socket it lets in gets the snapshot, and only then is read.
        if is_in.wait_for(|is_in| *is_in).await.is_err() {
            return None;
        }
        let mut rate = Rate::new();
        while let Some(Ok(m)) = b_rx.next().await {
            if is_member && matches!(m, Browser::Ping(_) | Browser::Pong(_)) {
                member.alive.store(true, Ordering::SeqCst);
                continue;
            }
            // Only a plainly local socket reaches a Rust terminal, while no sign-in is needed.
            let ours = local && crate::local::is_open();
            if ours && rate.is_over() {
                return Some(RATE_LIMIT);
            }
            let text = match &m {
                Browser::Text(t) => Some(String::from(t.as_str())),
                Browser::Binary(b) => Some(String::from_utf8_lossy(b).into_owned()),
                _ => None,
            };
            if let (true, Some(seq), Some(text)) = (ours, member.seq(), text) {
                if text.len() > MAX_PAYLOAD {
                    return Some(TOO_BIG);
                }
                if hub::frame(seq, &text) {
                    continue;
                }
            }
            let closing = matches!(m, Browser::Close(_));
            if u_tx.send(to_upstream(m)).await.is_err() || closing {
                break;
            }
        }
        None
    };
    let down = async {
        let mut first = true;
        let mut beat = tokio::time::interval(HEARTBEAT);
        beat.tick().await;
        loop {
            let m = tokio::select! {
                m = u_rx.next() => match m {
                    Some(Ok(m)) => match to_browser(m) {
                        Some(Browser::Ping(_) | Browser::Pong(_)) | None if is_member => continue,
                        Some(Browser::Text(t)) if is_member && is_hubs(t.as_str()) => {
                            // Node let it in.
                            let who = member.who.lock().ok().and_then(|mut w| w.take());
                            if let Some(who) = who {
                                let Some(seq) = hub::join(who, own_tx.clone()) else {
                                    return Some(TOO_MANY);
                                };
                                member.seq.store(seq, Ordering::SeqCst);
                                first = false;
                                let _ = let_in.send(true);
                            }
                            continue;
                        }
                        Some(m) => m,
                        None => continue,
                    },
                    _ => break,
                },
                // What happened since it connected comes after the snapshot.
                Some(text) = own_rx.recv(), if !first || !local => Browser::Text(text.into()),
                _ = beat.tick(), if is_member => {
                    if !member.alive.swap(false, Ordering::SeqCst) {
                        break;
                    }
                    Browser::Ping(Default::default())
                }
            };
            let closing = matches!(m, Browser::Close(_));
            if first && matches!(m, Browser::Text(_)) {
                first = false;
                let _ = let_in.send(true);
            }
            // A client that stops reading is let go of like one that stops answering.
            let mut missed = 0;
            let sent = {
                let mut sending = std::pin::pin!(b_tx.send(m));
                loop {
                    tokio::select! {
                        sent = &mut sending => break sent.is_ok(),
                        _ = beat.tick(), if is_member => {
                            missed += 1;
                            if missed > 1 {
                                break false;
                            }
                        }
                    }
                }
            };
            if !sent || closing {
                break;
            }
            if missed > 0 {
                beat.reset();
            }
        }
        None
    };
    // Whichever side ends, nothing more is read from the other.
    let why = tokio::select! {
        why = up => why,
        why = down => why,
    };
    drop(member);
    drop(own_rx);
    let why = why.map(|(code, reason)| CloseFrame {
        code,
        reason: reason.into(),
    });
    let _ = tokio::time::timeout(CLOSING, async {
        if why.is_some() {
            let _ = b_tx.send(Browser::Close(why)).await;
        }
        let _ = tokio::join!(b_tx.close(), u_tx.close());
        while let Some(Ok(_)) = b_rx.next().await {}
    })
    .await;
}

const RATE_LIMIT: (u16, &str) = (4004, "Rate limit exceeded");
const TOO_MANY: (u16, &str) = (4003, "Too many connections");
/// `maxPayload`.
const TOO_BIG: (u16, &str) = (1009, "");

/// How many frames came in the second that began then.
struct Rate(Instant, u32);

impl Rate {
    fn new() -> Self {
        Rate(Instant::now(), 0)
    }

    fn is_over(&mut self) -> bool {
        if self.0.elapsed() > Duration::from_secs(1) {
            *self = Rate::new();
        }
        self.1 += 1;
        self.1 > MAX_PER_SECOND
    }
}

/// A remote device's socket, served by the hub alone.
async fn remote_member(node: Original, req: Request) -> Response {
    let query = req.uri().query().map(str::to_string);
    let token = crate::remote_gate::socket_token(&req);
    let address = crate::local::client_ip(&req);
    let who = hub::remote_identity(req.headers(), query.as_deref(), token.as_deref(), &address);
    let headers = req.headers().clone();
    let (mut parts, _) = req.into_parts();
    let upgrade = match WebSocketUpgrade::from_request_parts(&mut parts, &node).await {
        Ok(u) => u,
        Err(rejection) => return rejection.into_response(),
    };
    let protocols: Vec<String> = headers
        .get("sec-websocket-protocol")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(',').map(|p| p.trim().to_string()).collect())
        .unwrap_or_default();
    upgrade
        .protocols(protocols)
        .max_message_size(MAX_FRAME)
        .on_upgrade(move |socket| remote_pump(socket, who))
}

/// What a remote member's socket does: the hub's snapshot and broadcasts out, its frames in, pinged every half minute.
async fn remote_pump(socket: WebSocket, who: hub::Identity) {
    let (mut tx, mut rx) = socket.split();
    let (own_tx, mut own_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let Some(seq) = hub::join(who, own_tx) else {
        let frame = CloseFrame {
            code: TOO_MANY.0,
            reason: TOO_MANY.1.into(),
        };
        let _ = tx.send(Browser::Close(Some(frame))).await;
        return;
    };
    let member = Member {
        who: Mutex::new(None),
        seq: AtomicU64::new(seq),
        alive: AtomicBool::new(true),
    };
    let mut rate = Rate::new();
    let mut beat = tokio::time::interval(HEARTBEAT);
    beat.tick().await;
    // `None`: it went away; `Some(None)`: end it with no close frame (a revoked phone); else this close.
    let why: Option<Option<(u16, String)>> = loop {
        tokio::select! {
            m = rx.next() => {
                let Some(Ok(m)) = m else { break None };
                let text = match &m {
                    Browser::Ping(_) | Browser::Pong(_) => {
                        member.alive.store(true, Ordering::SeqCst);
                        continue;
                    }
                    Browser::Close(_) => break None,
                    Browser::Text(t) => String::from(t.as_str()),
                    Browser::Binary(b) => String::from_utf8_lossy(b).into_owned(),
                };
                if rate.is_over() {
                    break Some(Some((RATE_LIMIT.0, RATE_LIMIT.1.into())));
                }
                if text.len() > MAX_PAYLOAD {
                    break Some(Some((TOO_BIG.0, TOO_BIG.1.into())));
                }
                // What only the original has is nothing to a remote device.
                hub::frame(seq, &text);
            }
            Some(text) = own_rx.recv() => {
                if let Some(close) = text.strip_prefix(hub::CLOSE) {
                    let (code, reason) = close.split_once(' ').unwrap_or((close, ""));
                    let code = code.parse::<u16>().unwrap_or(1000);
                    break Some((code != 1006).then(|| (code, reason.to_string())));
                }
                if tx.send(Browser::Text(text.into())).await.is_err() {
                    break None;
                }
            }
            _ = beat.tick() => {
                if !member.alive.swap(false, Ordering::SeqCst) {
                    break None;
                }
                if tx.send(Browser::Ping(Default::default())).await.is_err() {
                    break None;
                }
            }
        }
    };
    drop(member);
    drop(own_rx);
    let _ = tokio::time::timeout(CLOSING, async {
        match why {
            Some(Some((code, reason))) => {
                let frame = CloseFrame {
                    code,
                    reason: reason.into(),
                };
                let _ = tx.send(Browser::Close(Some(frame))).await;
                let _ = tx.close().await;
            }
            // `terminate()`: no close frame.
            Some(None) => {}
            None => {
                let _ = tx.close().await;
            }
        }
    })
    .await;
}
