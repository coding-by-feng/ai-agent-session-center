//! WebSocket relay to the original: a browser's socket is accepted here and paired with one to
//! Node on the same path and query, with its headers (Node's connection gate reads them). Frames and close codes pass both ways, so
//! Node's own gate (4001 / 4003) and every message are unchanged. In switched mode the frames for
//! Rust-owned terminals are served by `terminals.rs`; session broadcasts are still Node's.
use axum::extract::ws::{CloseFrame, Message as Browser, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequestParts, Request, State};
use axum::http::{HeaderMap, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message as Upstream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::CloseFrame as UpCloseFrame;

use std::time::{Duration, Instant};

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
/// How long an ended socket has to close.
const CLOSING: Duration = Duration::from_secs(5);

fn is_upgrade(headers: &HeaderMap) -> bool {
    headers
        .get(header::UPGRADE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
}

/// A layer before every route: upgrade requests are relayed, the rest go on.
pub async fn relay_layer(State(node): State<Original>, req: Request, next: Next) -> Response {
    if !is_upgrade(req.headers()) {
        return next.run(req).await;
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

/// Switched mode: Node's own scan sees the agents in Rust's terminals as external, and its cards are not ours.
fn nodes_found_card(m: &Browser) -> bool {
    let Browser::Text(t) = m else { return false };
    let key = "\"sessionId\":\"";
    if !*crate::terminals::SWITCHED || !t.starts_with("{\"type\":\"session_") {
        return false;
    }
    let Some(at) = t.find(&format!("{key}external-")) else {
        return false;
    };
    let id = t[at + key.len()..].split('"').next().unwrap_or_default();
    // A card only Node's first snapshot showed still needs its end and its removal.
    let over = t.starts_with("{\"type\":\"session_removed\"") || t.contains("\"status\":\"ended\"");
    !over || crate::closing::card(id).is_some()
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
    if local && *crate::terminals::SWITCHED {
        crate::broadcast::register(own_tx.clone());
    }
    let (let_in, mut is_in) = tokio::sync::watch::channel(!local);
    let up = async {
        // Node's gate answers first: a socket it lets in gets the snapshot, and only then is read.
        if is_in.wait_for(|is_in| *is_in).await.is_err() {
            return None;
        }
        let mut rate = Rate::new();
        while let Some(Ok(m)) = b_rx.next().await {
            // Only a plainly local socket reaches a Rust terminal, while no sign-in is needed.
            let ours = local && crate::local::is_open();
            if ours && rate.is_over() {
                return Some(RATE_LIMIT);
            }
            if ours
                && let Browser::Text(t) = &m
                && t.len() <= MAX_PAYLOAD
                && crate::terminals::browser_frame(t.as_str(), &own_tx)
            {
                continue;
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
        loop {
            let m = tokio::select! {
                m = u_rx.next() => match m {
                    Some(Ok(m)) => match to_browser(m) {
                        Some(m) if local && nodes_found_card(&m) => continue,
                        Some(m) => m,
                        None => continue,
                    },
                    _ => break,
                },
                // What happened since it connected comes after the snapshot.
                Some(text) = own_rx.recv(), if !first || !local => Browser::Text(text.into()),
            };
            let closing = matches!(m, Browser::Close(_));
            if first && matches!(m, Browser::Text(_)) {
                first = false;
                let _ = let_in.send(true);
            }
            if b_tx.send(m).await.is_err() || closing {
                break;
            }
        }
        None
    };
    // Whichever side ends, nothing more is read from the other.
    let why = tokio::select! {
        why = up => why,
        why = down => why,
    };
    drop(own_rx);
    let why = why.map(|(code, reason)| CloseFrame {
        code,
        reason: reason.into(),
    });
    if why.is_some() {
        let _ = b_tx.send(Browser::Close(why)).await;
    }
    let _ = tokio::time::timeout(CLOSING, async {
        let _ = tokio::join!(b_tx.close(), u_tx.close());
        while let Some(Ok(_)) = b_rx.next().await {}
    })
    .await;
}

const RATE_LIMIT: (u16, &str) = (4004, "Rate limit exceeded");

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
