//! WebSocket relay to the original: a browser's socket is accepted here and paired with one to
//! Node on the same path and query, with the headers Node's connection gate reads (Host, Origin,
//! Cookie, Authorization, User-Agent, subprotocols). Frames and close codes pass both ways, so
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

use crate::original::Original;

/// Headers Node's `wss.on('connection')` and `isLocalRequest` read.
const FORWARDED: [&str; 6] = [
    "host",
    "origin",
    "cookie",
    "authorization",
    "user-agent",
    "sec-websocket-protocol",
];
/// Above Node's `maxPayload` (512 KB): Node enforces its own limit and closes with 1009.
const MAX_FRAME: usize = 64 * 1024 * 1024;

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
    let local = crate::local::is_plain_local(&req);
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
    for name in FORWARDED {
        if let Some(v) = headers.get(name) {
            request.headers_mut().insert(name, v.clone());
        }
    }
    let config = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME))
        .max_frame_size(Some(MAX_FRAME));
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
    let up = async {
        while let Some(Ok(m)) = b_rx.next().await {
            // Only a plainly local socket reaches a Rust terminal: Node's gate has not answered for any other.
            if local
                && let Browser::Text(t) = &m
                && crate::terminals::browser_frame(t.as_str(), &own_tx)
            {
                continue;
            }
            let closing = matches!(m, Browser::Close(_));
            if u_tx.send(to_upstream(m)).await.is_err() || closing {
                break;
            }
        }
        let _ = u_tx.close().await;
    };
    let down = async {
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
                Some(text) = own_rx.recv() => Browser::Text(text.into()),
            };
            let closing = matches!(m, Browser::Close(_));
            if b_tx.send(m).await.is_err() || closing {
                break;
            }
        }
        let _ = b_tx.close().await;
    };
    tokio::join!(up, down);
}
