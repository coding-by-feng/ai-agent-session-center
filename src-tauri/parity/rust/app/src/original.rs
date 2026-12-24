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
/// A password change is a few hundred bytes; Node takes 10 MB of JSON.
const MAX_SIGN_IN_BODY: usize = 64 * 1024;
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
        let mut command = Command::new(resolve(program, port));
        command
            .args(rest.iter().map(|w| resolve(w, port)))
            .args(std::env::args_os().skip(1))
            .current_dir(ROOT)
            .env("PORT", port.to_string())
            .env_remove(FALLBACK_LOG)
            .stdin(Stdio::null());
        if crate::signin::on() {
            // The remote-only listener is the front door's (remote_gate.rs): "0" is a port Node refuses, and the
            // variable wins over server-config.json's remoteListenerPort.
            command.env("AASC_REMOTE_LISTENER_PORT", "0");
            // Only the door is reachable from other devices (bind.rs); the original answers it on loopback.
            command.env("AASC_BIND_ADDRESS", "127.0.0.1");
            // Bonjour names the door's port (mobile.rs), not this one.
            command.env("AASC_LAN_ADVERTISER", "0");
        }
        let mut child = command.spawn().expect("starting the original");
        let pid = child.id();
        crate::discovery::NODE_PID.store(pid, std::sync::atomic::Ordering::Relaxed);
        let deadline = Instant::now().checked_add(Duration::from_secs(90));
        let client = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(10))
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
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .ok()?;
        res.status().is_success().then_some(())?;
        res.text().await.ok()
    }

    /// A JSON POST answered by the original itself (as this machine): whether it said yes.
    pub async fn post_json(&self, target: &str, body: String) -> bool {
        let sent = self
            .client
            .post(format!("{}{target}", self.base))
            .header("content-type", "application/json")
            .body(body)
            .timeout(Duration::from_secs(10))
            .send()
            .await;
        sent.is_ok_and(|r| r.status().is_success())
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

/// Marks an answer of the original's, whose headers are passed on as they are.
#[derive(Clone)]
pub struct Proxied {
    /// It says which methods the path has.
    pub allows: bool,
}

/// Sends a request that may change the sign-in, and asks about it after, also when its sender has left.
async fn changing(
    original: Original,
    request: reqwest::RequestBuilder,
) -> reqwest::Result<reqwest::Response> {
    crate::local::change_begins();
    let asked = request.send().await;
    crate::local::change_ends();
    crate::local::ask_about_sign_in(&original).await;
    asked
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
        let _ = writeln!(file, "{} {}", parts.method, parts.uri.path());
    }
    // Express matches a path in any case. A page of another site changes nothing.
    let path = parts.uri.path().to_ascii_lowercase();
    let reads = matches!(parts.method.as_str(), "GET" | "HEAD" | "OPTIONS");
    let sign_in = path.starts_with("/api/auth/password")
        && !reads
        && !crate::local::is_cross_site(&parts.headers);
    let mut request = original
        .client
        .request(parts.method.clone(), format!("{}{target}", original.base));
    // A request with no body stays one: Express tells the two apart.
    let sent = |name| parts.headers.contains_key(name);
    if sent(header::CONTENT_LENGTH) || sent(header::TRANSFER_ENCODING) {
        // The gate is closed only for as long as the original takes, not for as long as a sender does.
        request = match sign_in {
            false => request.body(reqwest::Body::wrap_stream(body.into_data_stream())),
            true => match crate::gate::read(body, MAX_SIGN_IN_BODY).await {
                Ok(body) => request.body(body),
                Err(()) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
            },
        };
    }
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
        );
        if !hop {
            request = request.header(name, value);
        }
    }
    let asked = match sign_in {
        false => request.send().await,
        true => match tokio::spawn(changing(original.clone(), request)).await {
            Ok(asked) => asked,
            Err(_) => return StatusCode::BAD_GATEWAY.into_response(),
        },
    };
    match asked {
        Ok(answer) => {
            let allows = answer.headers().contains_key(header::ALLOW);
            let mut response = Response::builder().status(answer.status());
            for (name, value) in answer.headers() {
                if name != header::TRANSFER_ENCODING && name != header::CONNECTION {
                    response = response.header(name, value);
                }
            }
            response
                .extension(Proxied { allows })
                .body(Body::from_stream(answer.bytes_stream()))
                .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
        }
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            format!(
                "front door: the original did not answer: {}",
                e.without_url()
            ),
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
