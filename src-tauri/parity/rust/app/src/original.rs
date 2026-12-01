use std::ffi::OsString;
use std::io::Write;
use std::net::TcpListener;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};

const ROOT: &str = match option_env!("RUST_ANYTHING_REPO") {
    Some(root) => root,
    None => concat!(env!("CARGO_MANIFEST_DIR"), "/../.."),
};
const RUN: &[&str] = &[
    "node",
    "--import",
    "/Users/kasonzhan/Documents/claude/agent-manager/.claude/worktrees/lite-plus/node_modules/tsx/dist/loader.mjs",
    "/Users/kasonzhan/Documents/claude/agent-manager/.claude/worktrees/lite-plus/src-tauri/parity/server-scratch.mjs",
];
const FALLBACK_LOG: &str = "RUST_ANYTHING_FALLBACK_LOG";
const READY: Option<&str> = Some("GET /api/auth/status");

fn resolve(word: &str, port: u16) -> OsString {
    let word = word.replace("{port}", &port.to_string());
    if word.starts_with('-') {
        return word.into();
    }
    let path = Path::new(ROOT).join(&word);
    let looks_like_path = word.contains('/') || word.contains('\\') || path.is_file();
    if looks_like_path && path.exists() {
        return std::path::absolute(&path).unwrap_or(path).into_os_string();
    }
    word.into()
}

fn log() -> Option<std::fs::File> {
    let path = std::env::var_os(FALLBACK_LOG)?;
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .ok()
}

/// Tells `rust-anything app replay` this build counts its fallbacks, even when it makes none.
pub fn report_fallbacks() {
    let _ = log();
}

/// The original server, started on a free port of its own.
#[derive(Clone)]
pub struct Original {
    base: String,
    client: reqwest::Client,
    child: Arc<Mutex<Option<Child>>>,
}

impl Original {
    pub async fn start() -> Self {
        let port = TcpListener::bind("127.0.0.1:0")
            .and_then(|l| l.local_addr())
            .map(|a| a.port())
            .expect("a free port");
        let (program, rest) = RUN.split_first().expect("the original's command");
        let mut child = Command::new(resolve(program, port))
            .args(rest.iter().map(|w| resolve(w, port)))
            .args(std::env::args_os().skip(1))
            .current_dir(ROOT)
            .env("PORT", port.to_string())
            .env_remove(FALLBACK_LOG)
            .stdin(Stdio::null())
            .spawn()
            .expect("starting the original");
        let pid = child.id();
        crate::discovery::NODE_PID.store(pid, std::sync::atomic::Ordering::Relaxed);
        let deadline = Instant::now().checked_add(Duration::from_secs(90));
        let client = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("an HTTP client");
        loop {
            // Each attempt gets only the budget that is left, so a connect that never answers
            // still honours `--ready-timeout`.
            let left = deadline.map_or(Duration::from_secs(5), |d| {
                d.saturating_duration_since(Instant::now())
                    .min(Duration::from_secs(5))
            });
            let up = if let Some(request) = READY {
                // A framework opens the port before its routes answer, so the configured request
                // has to succeed: an open port alone is not ready.
                let (method, path) = request.split_once(' ').unwrap_or(("GET", request));
                let method =
                    reqwest::Method::from_bytes(method.as_bytes()).unwrap_or(reqwest::Method::GET);
                let url = format!("http://127.0.0.1:{port}{path}");
                left > Duration::ZERO
                    && tokio::time::timeout(left, client.request(method, url).send())
                        .await
                        .is_ok_and(|r| r.is_ok_and(|resp| resp.status().is_success()))
            } else {
                left > Duration::ZERO
                    && tokio::time::timeout(
                        left,
                        tokio::net::TcpStream::connect(("127.0.0.1", port)),
                    )
                    .await
                    .is_ok_and(|r| r.is_ok())
            };
            if up {
                break;
            }
            if let Ok(Some(status)) = child.try_wait() {
                panic!("the original exited ({status}) before listening on port {port}");
            }
            if !deadline.is_none_or(|d| Instant::now() < d) {
                // Dropping a `Child` neither kills nor reaps it, and `Original` is not built yet,
                // so the server has to be stopped here.
                let _ = child.kill();
                let _ = child.wait();
                panic!("the original did not listen on port {port}");
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        Original {
            base: format!("http://127.0.0.1:{port}"),
            client,
            child: Arc::new(Mutex::new(Some(child))),
        }
    }

    /// The original's WebSocket address for a path and query.
    pub fn ws_url(&self, target: &str) -> String {
        format!("{}{target}", self.base.replacen("http://", "ws://", 1))
    }

    /// A GET answered by the original itself (as this machine), or None.
    pub async fn get_text(&self, target: &str) -> Option<String> {
        let res = self
            .client
            .get(format!("{}{target}", self.base))
            .send()
            .await
            .ok()?;
        res.status().is_success().then_some(())?;
        res.text().await.ok()
    }

    pub fn stop(&self) {
        if let Ok(mut slot) = self.child.lock()
            && let Some(mut child) = slot.take()
        {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// Sends the request to the original and passes its answer through. Each call is one fallback.
pub async fn proxy(State(original): State<Original>, req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let target = parts
        .uri
        .path_and_query()
        .map_or("/", |p| p.as_str())
        .to_string();
    if let Some(mut file) = log() {
        let _ = writeln!(file, "{} {target}", parts.method);
    }
    let Ok(body) = axum::body::to_bytes(body, 64 * 1024 * 1024).await else {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            "front door: request body too large or unreadable",
        )
            .into_response();
    };
    let mut request = original
        .client
        .request(parts.method, format!("{}{target}", original.base))
        .body(body);
    let conn_headers: Vec<String> = parts
        .headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|s| s.split(','))
        .map(|h| h.trim().to_ascii_lowercase())
        .collect();
    for (name, value) in &parts.headers {
        let lower = name.as_str().to_ascii_lowercase();
        // `host` is passed through: Node's isLocalRequest reads it (a rewritten Host made every
        // proxied request look local to Node, so its remote gates never fired).
        let hop = matches!(
            lower.as_str(),
            "connection"
                | "keep-alive"
                | "proxy-connection"
                | "proxy-authenticate"
                | "proxy-authorization"
                | "te"
                | "trailer"
                | "transfer-encoding"
                | "upgrade"
                | "content-length"
        ) || conn_headers.iter().any(|h| h == &lower);
        if !hop {
            request = request.header(name, value);
        }
    }
    match request.send().await {
        Ok(answer) => {
            let mut response = Response::builder().status(answer.status());
            for (name, value) in answer.headers() {
                if name != header::TRANSFER_ENCODING && name != header::CONNECTION {
                    response = response.header(name, value);
                }
            }
            let Ok(body) = answer.bytes().await else {
                return (
                    StatusCode::BAD_GATEWAY,
                    "front door: failed reading response from original",
                )
                    .into_response();
            };
            response
                .body(Body::from(body))
                .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
        }
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            format!("front door: the original did not answer: {e}"),
        )
            .into_response(),
    }
}

/// Ctrl-C or SIGTERM: stop taking requests and finish the open ones.
pub async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("a SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}
