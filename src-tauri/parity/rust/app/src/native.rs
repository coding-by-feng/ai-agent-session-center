//! Routes Rust answers itself, ahead of the fallback to the Node original. Hand-written (the
//! routes come from `liteplus-server`, not from rust-anything units), so `app wire` never rewrites
//! this file. Each response gets the headers `server/index.ts` sets on every answer.
use std::sync::{LazyLock, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::extract::{Request, State};
use liteplus_jsjson::{Json, parse, stringify, units};
use liteplus_server::db::Db;
use liteplus_server::hook_queue;
use liteplus_server::session_store::Store;

use axum::Router;
use axum::http::{HeaderName, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;

use crate::original::{self, Original};

static STARTED: LazyLock<Instant> = LazyLock::new(Instant::now);

/// `server/index.ts`'s security headers (not hosted: `frame-ancestors 'none'`).
const SECURITY_HEADERS: [(&str, &str); 6] = [
    ("x-content-type-options", "nosniff"),
    ("x-frame-options", "DENY"),
    ("x-xss-protection", "1; mode=block"),
    ("referrer-policy", "strict-origin-when-cross-origin"),
    (
        "permissions-policy",
        "camera=(), microphone=(), geolocation=()",
    ),
    (
        "content-security-policy",
        "default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://cdn.jsdelivr.net; img-src 'self' data: blob:; font-src 'self' data: https://cdn.jsdelivr.net; worker-src 'self' blob:; frame-src 'self' blob:; frame-ancestors 'none'",
    ),
];

/// `req.fresh` and npm `send`: what the asker holds already is not sent again.
fn not_modified(res: Response, asked: &liteplus_server::send::Asked) -> Response {
    let read = |name| {
        res.headers()
            .get(name)
            .and_then(|v: &HeaderValue| v.to_str().ok())
    };
    let tag = read(header::ETAG);
    let fresh = tag.is_some() && asked.fresh(tag, read(header::LAST_MODIFIED));
    if !fresh || !res.status().is_success() {
        return res;
    }
    let (mut parts, _) = res.into_parts();
    parts.status = axum::http::StatusCode::NOT_MODIFIED;
    let of_the_body = [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
    ];
    for name in of_the_body {
        parts.headers.remove(name);
    }
    Response::from_parts(parts, Body::empty())
}

/// The security headers, on every answer of ours that does not carry them yet. An answer of the
/// original's stays as it is: axum adds an `Allow` to any answer of a method a route lacks.
pub async fn finish(req: Request, next: axum::middleware::Next) -> Response {
    let reads = matches!(req.method().as_str(), "GET" | "HEAD");
    let asked = reads.then(|| crate::uploads::asked(req.headers()));
    let mut res = next.run(req).await;
    if res.status() == axum::http::StatusCode::SWITCHING_PROTOCOLS {
        return res;
    }
    match res.extensions().get::<original::Proxied>() {
        Some(original::Proxied { allows: true }) => {}
        Some(_) => {
            res.headers_mut().remove(header::ALLOW);
        }
        None => {
            let headers = res.headers_mut();
            for (name, value) in SECURITY_HEADERS {
                let name = HeaderName::from_static(name);
                let value = HeaderValue::from_static(value);
                headers.entry(name).or_insert(value);
            }
            if let Some(asked) = asked {
                return not_modified(res, &asked);
            }
        }
    }
    res
}

/// `res.json(...)`: Express's content type and its weak ETag (`W/"<length hex>-<sha1 base64 27>"`).
fn etag(body: &str) -> String {
    let digest = sha1_smol::Sha1::from(body.as_bytes()).digest().bytes();
    format!("W/\"{:x}-{}\"", body.len(), &base64(&digest)[..27])
}

pub fn json(body: String) -> Response {
    let tag = etag(&body);
    let mut res = body.into_response();
    let headers = res.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    if let Ok(tag) = HeaderValue::from_str(&tag) {
        headers.insert(header::ETAG, tag);
    }
    res
}

fn base64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(char::from(A[(n >> (18 - 6 * i) & 63) as usize]));
        }
    }
    out
}

/// `GET /api/health-check` (`server/apiRouter.ts`): `{ status: 'ok', uptime: process.uptime() }`.
async fn health_check(State(node): State<Original>, req: Request) -> Response {
    // Nothing here is a session's: a remote client the gate let through gets the same answer.
    if !crate::local::is_plain_local(&req) && !crate::remote_gate::is_remote_caller(&req) {
        return original::proxy(State(node), req).await;
    }
    let uptime = STARTED.elapsed().as_secs_f64();
    json(format!("{{\"status\":\"ok\",\"uptime\":{uptime}}}"))
}

/// The session store: hooks reach it only after the original accepted them.
pub static STORE: LazyLock<Mutex<Store>> = LazyLock::new(|| {
    let mut store = Store::default();
    if DB.is_some() {
        store.prompt_source = Some(Box::new(saved_prompts));
    }
    Mutex::new(store)
});

/// `getPromptsForSession`: `text ?? ''`, `timestamp ?? 0`, oldest first. Called with the store
/// locked; the database lock is always taken after the store's.
fn saved_prompts(id: &[u16]) -> Vec<(liteplus_jsjson::Units, f64)> {
    let Some(Ok(db)) = DB.as_ref().map(|d| d.lock()) else {
        return Vec::new();
    };
    let sql = "SELECT text, timestamp FROM prompts WHERE session_id = ? ORDER BY timestamp ASC";
    let Ok(rows) = db.all(
        sql,
        &[liteplus_server::db::Val::Text(String::from_utf16_lossy(id))],
    ) else {
        return Vec::new();
    };
    rows.iter()
        .filter_map(|r| if let Json::Obj(r) = r { Some(r) } else { None })
        .map(|r| {
            let text = match r.get(&units("text")) {
                Some(Json::Str(t)) => t.clone(),
                _ => Vec::new(),
            };
            let at = match r.get(&units("timestamp")) {
                Some(Json::Num(n)) => *n,
                _ => 0.0,
            };
            (text, at)
        })
        .collect()
}
/// `startAutoIdle`: one `Store::tick` every 10 s, as Node's interval. Announced here in switched mode;
/// otherwise Node announces its own.
pub fn start_auto_idle() {
    tokio::spawn(async {
        let mut every = tokio::time::interval(std::time::Duration::from_secs(10));
        every.tick().await;
        loop {
            every.tick().await;
            let changed = STORE.lock().map(|mut store| store.tick(now_ms()));
            announce(changed.unwrap_or_default());
        }
    });
}

/// The matcher's parts that live outside the store: which terminal a process runs in, and the 30 s
/// sweep of launches no agent claimed.
/// `{shareNewSessions: <bool>}`.
fn share_flag(j: &Json) -> Option<bool> {
    let Json::Obj(o) = j else { return None };
    match o.get(&units("shareNewSessions")) {
        Some(Json::Bool(on)) => Some(*on),
        _ => None,
    }
}

/// `PUT /api/sharing-default`: the original checks, saves and answers; an accepted change is kept here too.
async fn sharing_default(State(node): State<Original>, req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_HOOK_BYTES).await else {
        return axum::http::StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let sent = Request::from_parts(parts, Body::from(bytes.clone()));
    let res = original::proxy(State(node), sent).await;
    let on = std::str::from_utf8(&bytes).ok();
    let on = on.and_then(|t| parse(&units(t)));
    if let (true, Some(on)) = (res.status().is_success(), on.as_ref().and_then(share_flag))
        && let Ok(mut store) = STORE.lock()
    {
        store.matching.share_new = on;
    }
    res
}

pub fn start_matching() {
    if let Ok(mut store) = STORE.lock() {
        store.output_tail = Some(Box::new(crate::terminals::output_tail));
        store.last_output = Some(Box::new(crate::terminals::last_output));
        store.matching.terminal_live = Some(Box::new(crate::terminals::is_live));
        store.teams.config = Some(Box::new(|name| {
            let home = std::env::var("HOME").ok()?;
            std::fs::read_to_string(format!("{home}/.claude/teams/{name}/config.json")).ok()
        }));
        // `isShareNewSessionsOn()`; `$LITEPLUS_DATA_DIR` is Node's data folder.
        store.matching.share_new = std::env::var_os("LITEPLUS_DATA_DIR")
            .map(|d| std::path::PathBuf::from(d).join("share-default.json"))
            .and_then(|f| std::fs::read_to_string(f).ok())
            .and_then(|t| parse(&units(&t)))
            .is_some_and(|j| share_flag(&j) == Some(true));
        store.matching.pty_parent = Some(Box::new(crate::terminals::terminal_of_child));
    }
    tokio::spawn(async {
        let mut every = tokio::time::interval(std::time::Duration::from_secs(30));
        loop {
            every.tick().await;
            if let Ok(mut store) = STORE.lock() {
                store.matching.expire_links(now_ms());
            }
        }
    });
}

/// `startApprovalTimer`'s timeouts: fired within 25 ms of their deadline, announced as the ticks are.
pub fn start_approval_timers() {
    tokio::spawn(async {
        let mut every = tokio::time::interval(std::time::Duration::from_millis(25));
        loop {
            every.tick().await;
            let changed = STORE
                .lock()
                .map(|mut store| store.fire_approval_timers(now_ms()));
            announce(changed.unwrap_or_default());
        }
    });
}

fn announce(changed: Vec<liteplus_jsjson::Units>) {
    if *crate::terminals::SWITCHED {
        changed.iter().for_each(|id| crate::broadcast::now(id));
    }
}

/// `startMonitoring` (switched mode): a card whose agent's process died is ended.
pub fn start_process_monitor() {
    if !*crate::terminals::SWITCHED {
        return;
    }
    tokio::spawn(async {
        let period = liteplus_server::process_monitor::CHECK_EVERY_MS;
        let mut every = tokio::time::interval(std::time::Duration::from_millis(period));
        every.tick().await;
        loop {
            every.tick().await;
            let alive = liteplus_server::pty::process_alive;
            let ended = STORE
                .lock()
                .map(|mut store| store.end_dead(now_ms(), alive));
            for card in ended.unwrap_or_default() {
                crate::broadcast::card(card);
            }
        }
    });
}

/// The SQLite history, when `LITEPLUS_DB` names its file (Node still writes its own).
pub static DB: LazyLock<Option<Mutex<Db>>> = LazyLock::new(|| {
    let path = std::env::var_os("LITEPLUS_DB")?;
    Db::open(std::path::Path::new(&path)).ok().map(Mutex::new)
});

/// The history for long reads, over a connection of its own: a search never holds up a hook's write.
pub static READ: LazyLock<Option<Mutex<Db>>> = LazyLock::new(|| {
    DB.as_ref()?;
    let path = std::env::var_os("LITEPLUS_DB")?;
    Db::open(std::path::Path::new(&path)).ok().map(Mutex::new)
});

/// `resolveSessionId(id) ?? id`, with the store already locked.
fn resolved(store: &Store, id: &[u16]) -> Vec<u16> {
    let aliases = ALIASES.lock().map(|a| a.clone()).unwrap_or_default();
    let asked = String::from_utf16_lossy(id);
    let known = |k: &str| store.get(&units(k)).is_some();
    liteplus_server::session_alias::follow(&asked, known, |k| aliases.get(k).cloned())
        .map_or_else(|| id.to_vec(), |id| units(&id))
}

/// One accepted hook: the store, then the SQLite writes it asks for (as `handleEvent` does).
pub fn apply_hook(
    hook: &liteplus_jsjson::Object,
) -> Option<liteplus_server::session_store::Persist> {
    let Ok(mut store) = STORE.lock() else {
        return None;
    };
    // A restart closed this event's terminal: what its dying agent still reports is dropped.
    if let (Some(Json::Str(t)), Some(Json::Str(asked))) = (
        hook.get(&units("agent_terminal_id")),
        hook.get(&units("session_id")),
    ) {
        let id = resolved(&store, asked);
        if store.restarted_away(t, &id, now_ms()) {
            return None;
        }
    }
    let mut persist = store.handle(hook, now_ms());
    let id = String::from_utf16_lossy(&persist.session_id);
    if let Some(old) = &persist.replaces {
        // `sessionAliases.set(replacesId, id)`: the terminal id keeps resolving to the card.
        if let Ok(mut aliases) = ALIASES.lock() {
            aliases.insert(String::from_utf16_lossy(old), id.clone());
        }
        crate::hub::migrate(old, &persist.session_id);
    }
    if let (Some(db), Some(session)) = (DB.as_ref(), store.get(&persist.session_id))
        && let Ok(mut db) = db.lock()
    {
        if let Some((prompt, at)) = &persist.full_prompt {
            db.insert_full_prompt(&id, &String::from_utf16_lossy(prompt), *at);
        }
        if persist.upsert {
            let _ = db.upsert_session(session);
        }
        if let Some(old) = &persist.replaces {
            let _ = db.migrate_session_id(&String::from_utf16_lossy(old), &id);
        }
    }
    let found = store.get(&persist.session_id);
    // A restored launch holds a restore slot until its CLI reports (`releaseRestoreLaunch`).
    let terminal = found.and_then(|s| match s.get(&liteplus_jsjson::units("terminalId")) {
        Some(liteplus_jsjson::Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    });
    let known = found.is_some();
    if known {
        crate::hub::event();
    }
    drop(store);
    crate::plan_files::hooked(persist.plan, &event(hook));
    if let Some(t) = &persist.turn_ended {
        crate::readers::turn_ended(&String::from_utf16_lossy(t));
    }
    if event(hook) == "UserPromptSubmit" {
        crate::runtime_watch::prompted(&persist.session_id);
    }
    for check in std::mem::take(&mut persist.checks) {
        crate::runtime_watch::run_check(check);
    }
    // `hearTerminal` announces the other cards of the terminal whose mark it cleared.
    for gone in &persist.removed {
        crate::broadcast::removed(gone);
    }
    for other in &persist.also_changed {
        crate::broadcast::now(other);
    }
    if let Some(t) = terminal {
        crate::terminals::release_restore_launch(&t);
    }
    known.then_some(persist)
}

fn event(hook: &liteplus_jsjson::Object) -> String {
    crate::closing::text(hook, "hook_event_name").unwrap_or_default()
}

/// `sessionAliases`: an old session id (a re-keyed card's terminal id) → the id it became.
pub static ALIASES: LazyLock<Mutex<std::collections::HashMap<String, String>>> =
    LazyLock::new(Default::default);

/// Caps a hook body read into memory.
const MAX_HOOK_BYTES: usize = 16 * 1024 * 1024;

/// `hookRateLimitMiddleware`.
const HOOKS_A_SECOND: u32 = 100;

pub fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
        + skew()
}

/// A check can move a debug build's clock on (`LITEPLUS_SKEW`: a file that holds the milliseconds).
fn skew() -> f64 {
    use std::sync::LazyLock;
    static FILE: LazyLock<Option<std::ffi::OsString>> =
        LazyLock::new(|| std::env::var_os("LITEPLUS_SKEW").filter(|_| cfg!(debug_assertions)));
    let read = FILE.as_ref().and_then(|f| std::fs::read_to_string(f).ok());
    read.and_then(|t| t.trim().parse().ok()).unwrap_or(0.0)
}

/// `POST /api/hooks`: the original still validates and answers (and owns hook stats, terminals and
/// broadcasts); an event it accepted is applied to the Rust store too.
async fn hooks(State(node): State<Original>, req: Request) -> Response {
    // `processHookEvent`'s `receivedAt`.
    let received = now_ms();
    // A web page must not reach the store: in switched mode Node's own gates are not in the way.
    let mine = crate::local::is_from_here(&req);
    if mine && *crate::terminals::SWITCHED && crate::lists::HOOKS.too_many(HOOKS_A_SECOND) {
        let why = "{\"success\":false,\"error\":\"Hook rate limit exceeded (100/sec)\"}";
        return crate::closing::error(429, why);
    }
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_HOOK_BYTES).await else {
        return (
            axum::http::StatusCode::PAYLOAD_TOO_LARGE,
            "payload too large",
        )
            .into_response();
    };
    if *crate::terminals::SWITCHED {
        // Switched: the Rust store is the only one; Node never sees the hook.
        let hook = crate::closing::json_text(&parts.headers, &bytes);
        let hook = hook.filter(|_| mine).and_then(|t| parse(&units(t)));
        let Some(hook) = hook else {
            let req = Request::from_parts(parts, Body::from(bytes));
            return original::proxy(State(node), req).await;
        };
        // `hookData.hook_event_name || 'unknown'`.
        let event = match &hook {
            Json::Obj(o) => match o.get(&units("hook_event_name")) {
                Some(Json::Str(t)) if !t.is_empty() => String::from_utf16_lossy(t),
                _ => "unknown".to_string(),
            },
            _ => "unknown".to_string(),
        };
        let applied = match hook_queue::validate(&hook) {
            Ok(hook) if crate::queue::is_codex_internal(hook) => None,
            Ok(hook) => crate::hook_counts::apply(hook, received),
            Err(why) => {
                let why = stringify(&Json::Str(units(&why)));
                let why = String::from_utf16_lossy(&why);
                let body = format!("{{\"success\":false,\"error\":{why}}}");
                return crate::closing::error(400, &body);
            }
        };
        if let Some(persist) = applied {
            let id = persist.session_id.clone();
            crate::broadcast::schedule(persist.session_id, persist.replaces, persist.team);
            // Unthrottled: a prompt typed into this terminal waits on it (`emitTerminalHook`).
            crate::prompt_send::emit(&event, &id);
        }
        return json("{\"ok\":true}".into());
    }
    let res = original::proxy(
        State(node),
        Request::from_parts(parts, Body::from(bytes.clone())),
    )
    .await;
    let hook = std::str::from_utf8(&bytes)
        .ok()
        .and_then(|t| parse(&units(t)));
    if res.status().is_success()
        && let Some(Json::Obj(hook)) = hook
    {
        apply_hook(&hook);
    }
    res
}

/// `GET /api/sessions`: `getAllSessions()` for a plainly local request, and with `LITEPLUS_AUTH=1` only the shared
/// ones (`filterVisibleSessions`) for a remote client the gate let through. Otherwise the original answers.
async fn sessions(State(node): State<Original>, req: Request) -> Response {
    let remote = crate::remote_gate::is_remote_caller(&req);
    if !remote && !crate::local::is_plain_local(&req) {
        return original::proxy(State(node), req).await;
    }
    let all = STORE
        .lock()
        .map(|s| s.all())
        .unwrap_or(Json::Obj(Default::default()));
    let all = match all {
        Json::Obj(o) if remote => Json::Obj(liteplus_server::access::filter_visible(false, &o)),
        other => other,
    };
    json(String::from_utf16_lossy(&stringify(&all)))
}

/// `GET /api/mq-stats`: the Rust reader's counters when it runs, else the original's.
async fn mq_stats(State(node): State<Original>, req: Request) -> Response {
    let mine = crate::local::is_plain_local(&req);
    match crate::queue::stats().filter(|_| mine) {
        Some(stats) => json(String::from_utf16_lossy(&stringify(&stats))),
        None => original::proxy(State(node), req).await,
    }
}

pub fn router() -> Router<Original> {
    LazyLock::force(&STARTED);
    Router::new()
        .route("/api/health-check", get(health_check))
        .route("/api/sessions", get(sessions))
        .route("/api/mq-stats", get(mq_stats))
        .route(
            "/api/config/keep-awake",
            get(crate::keep_awake::get_state)
                .post(crate::keep_awake::set)
                .fallback(original::proxy),
        )
        .route("/api/hook-stats", get(crate::hook_counts::get_stats))
        .route(
            "/api/hook-stats/reset",
            axum::routing::post(crate::hook_counts::reset),
        )
        .route(
            "/api/sessions/history",
            get(crate::history::sessions_history),
        )
        .route("/api/db/sessions", get(crate::history::db_sessions))
        .route("/api/db/projects", get(crate::history::db_projects))
        .route("/api/db/prompts", get(crate::lists::prompts))
        .route("/api/db/search", get(crate::lists::everywhere))
        .route(
            "/api/db/sessions/{id}",
            get(crate::lists::session)
                .delete(crate::uploads::forget)
                .fallback(original::proxy),
        )
        .route(
            "/api/db/sessions/{id}/note-media",
            axum::routing::post(crate::uploads::add_media),
        )
        .route("/api/note-media/{id}", get(crate::uploads::media))
        .route("/api/note-media/{id}/meta", get(crate::uploads::media_meta))
        .route(
            "/api/queue-images",
            axum::routing::post(crate::uploads::queue_images),
        )
        .route(
            "/api/queue-media",
            axum::routing::post(crate::uploads::queue_media),
        )
        .route(
            "/api/terminal-files",
            axum::routing::post(crate::uploads::terminal_files),
        )
        .route("/api/ssh-keys", get(crate::uploads::ssh_keys))
        .route(
            "/api/sessions/resume-command",
            get(crate::uploads::resume_command),
        )
        .route(
            "/api/sessions/{id}/source",
            get(crate::conversation::source).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/transcript",
            get(crate::conversation::transcript).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/chat",
            get(crate::conversation::chat).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/changes",
            get(crate::conversation::changes).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/changes/{index}",
            get(crate::conversation::changed_file).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/context-breakdown",
            get(crate::conversation::context).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/context-usage",
            get(crate::conversation::usage).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/subagents/{agent}/transcript",
            get(crate::conversation::subagent).fallback(original::proxy),
        )
        .route(
            "/api/config/terminal-buffer",
            axum::routing::post(crate::terminals::set_buffer),
        )
        .route("/api/session-memory", get(crate::idle::session_memory))
        .route(
            "/api/session-close-suggestions",
            get(crate::idle::close_suggestions),
        )
        .route(
            "/api/session-sleep-setting",
            get(crate::idle::sleep_setting).put(crate::idle::set_sleep),
        )
        .route(
            "/api/sessions/{id}/disk",
            get(crate::idle::disk).fallback(original::proxy),
        )
        .route("/api/commands", get(crate::lists::command_list))
        .route(
            "/api/auth/status",
            get(crate::signin::status).fallback(original::proxy),
        )
        .route(
            "/api/auth/login",
            axum::routing::post(crate::signin::login).fallback(original::proxy),
        )
        .route(
            "/api/auth/refresh",
            axum::routing::post(crate::signin::refresh).fallback(original::proxy),
        )
        .route(
            "/api/auth/logout",
            axum::routing::post(crate::signin::logout).fallback(original::proxy),
        )
        .route(
            "/api/auth/password",
            axum::routing::post(crate::signin::set_password).fallback(original::proxy),
        )
        .route(
            "/api/folders",
            get(crate::mobile::folders).fallback(original::proxy),
        )
        .route("/api/mobile", axum::routing::any(crate::mobile::route))
        .route(
            "/api/mobile/{*rest}",
            axum::routing::any(crate::mobile::route),
        )
        .route(
            "/api/cli-auth",
            get(crate::cli_auth::check).fallback(original::proxy),
        )
        .route(
            "/api/cli-auth/{cli}/login",
            axum::routing::post(crate::cli_auth::login).fallback(original::proxy),
        )
        .route(
            "/api/claude/models",
            get(crate::models::claude).fallback(original::proxy),
        )
        .route(
            "/api/codex/models",
            get(crate::models::codex).fallback(original::proxy),
        )
        .route("/api/known-projects", get(crate::lists::known_projects))
        .route(
            "/api/agenda",
            get(crate::agenda::list)
                .post(crate::agenda::create)
                .fallback(original::proxy),
        )
        .route(
            "/api/agenda/{id}",
            axum::routing::put(crate::agenda::update)
                .delete(crate::agenda::delete)
                .fallback(original::proxy),
        )
        .route(
            "/api/db/sessions/{id}/notes",
            get(crate::notes::list)
                .post(crate::notes::add)
                .fallback(original::proxy),
        )
        .route(
            "/api/db/notes/{id}",
            axum::routing::put(crate::notes::update)
                .delete(crate::notes::delete)
                .fallback(original::proxy),
        )
        .route(
            "/api/agenda/{id}/toggle",
            axum::routing::patch(crate::agenda::toggle).fallback(original::proxy),
        )
        .route("/api/hooks", axum::routing::post(hooks))
        .route(
            "/api/sessions/spawn-floating",
            axum::routing::post(crate::popups::spawn).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/reconnect-ops-terminal",
            axum::routing::post(crate::popups::ops).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/queue/resume",
            axum::routing::post(crate::runtime_watch::resume_queue).fallback(original::proxy),
        )
        .route(
            "/api/plan-usage/sync",
            axum::routing::post(crate::plan_files::sync).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/recap",
            axum::routing::post(crate::recaps::recap).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/summarize",
            axum::routing::post(crate::recaps::summarize).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/interrupt",
            axum::routing::post(crate::answers::mac_only).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/keys",
            axum::routing::post(crate::answers::mac_only).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/requests/{request}/answer",
            axum::routing::post(crate::answers::answer).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/prompt",
            axum::routing::post(crate::prompts::prompt).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/prompt/{key}",
            get(crate::prompts::state).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/fork",
            axum::routing::post(crate::copies::fork).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/clone",
            axum::routing::post(crate::copies::clone).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/resume",
            axum::routing::post(crate::restart::resume).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/reconnect-terminal",
            axum::routing::post(crate::restart::reconnect).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/restart-terminal",
            axum::routing::post(crate::restart::restart).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/kill",
            axum::routing::post(crate::closing::kill).fallback(original::proxy),
        )
        .route(
            "/api/terminals/{id}",
            axum::routing::delete(crate::closing::close_terminal).fallback(original::proxy),
        )
        .route(
            "/api/terminals/{id}/output",
            get(crate::closing::output).fallback(original::proxy),
        )
        .route(
            "/api/terminals/{id}/write",
            axum::routing::post(crate::closing::input).fallback(original::proxy),
        )
        .route(
            "/api/terminals/{id}/take-input",
            axum::routing::post(crate::readers::take_input).fallback(original::proxy),
        )
        .route(
            "/api/terminals/{id}/prefill-output",
            axum::routing::post(crate::closing::input).fallback(original::proxy),
        )
        .route(
            "/api/sharing-default",
            axum::routing::put(sharing_default).fallback(original::proxy),
        )
        .route(
            "/api/terminals",
            get(crate::terminals::list)
                .post(crate::launch::create)
                .fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/{action}",
            axum::routing::put(crate::edits::session_edit).fallback(original::proxy),
        )
        .route(
            "/api/daily-review",
            get(crate::daily::read).fallback(original::proxy),
        )
        .route(
            "/api/daily-review/{day}/summary",
            axum::routing::post(crate::daily::summarize).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/queue/items",
            axum::routing::post(crate::queues::write).fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/queue/sent",
            get(crate::queue_routes::sent)
                .post(crate::queue_routes::sent)
                .fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}/queue",
            get(crate::queues::one)
                .put(crate::queues::write)
                .fallback(original::proxy),
        )
        .route(
            "/api/queues",
            get(crate::queues::list).fallback(original::proxy),
        )
        .route(
            "/api/snippets",
            get(crate::snippets::read)
                .post(crate::snippets::write)
                .fallback(original::proxy),
        )
        .route(
            "/api/snippets/{id}",
            axum::routing::patch(crate::snippets::write)
                .delete(crate::snippets::write)
                .fallback(original::proxy),
        )
        .route(
            "/api/snippets/{id}/use",
            axum::routing::post(crate::snippets::write).fallback(original::proxy),
        )
        .route(
            "/api/snippets/import",
            axum::routing::post(crate::snippets::write).fallback(original::proxy),
        )
        .route(
            "/api/rooms",
            get(crate::rooms::get_rooms)
                .put(crate::rooms::put_rooms)
                .fallback(original::proxy),
        )
        .route(
            "/api/sessions/{id}",
            axum::routing::delete(crate::closing::delete).fallback(original::proxy),
        )
        .route(
            "/api/sessions/clear-all",
            axum::routing::post(crate::edits::clear_all).fallback(original::proxy),
        )
        .route(
            "/api/workspace/restore-claim",
            axum::routing::post(crate::desk::restore_claim).fallback(original::proxy),
        )
        .route(
            "/api/workspace/restore-claim/release",
            axum::routing::post(crate::desk::restore_release).fallback(original::proxy),
        )
        .route(
            "/api/workspace/save",
            axum::routing::post(crate::desk::save).fallback(original::proxy),
        )
        .route(
            "/api/workspace/load",
            get(crate::desk::load).fallback(original::proxy),
        )
        .route(
            "/api/presence",
            get(crate::desk::devices).fallback(original::proxy),
        )
        .route(
            "/api/presence/control/{action}",
            axum::routing::post(crate::desk::control).fallback(original::proxy),
        )
        .route(
            "/api/rooms/ops",
            axum::routing::post(crate::rooms::ops).fallback(original::proxy),
        )
        .route(
            "/api/sessions/share-all",
            axum::routing::post(crate::edits::session_edit).fallback(original::proxy),
        )
        .route(
            "/api/pinned-order",
            axum::routing::put(crate::edits::session_edit).fallback(original::proxy),
        )
        .route(
            "/api/files/list",
            get(crate::files::list).fallback(original::proxy),
        )
        .route(
            "/api/files/read",
            get(crate::files::read).fallback(original::proxy),
        )
        .route(
            "/api/files/stream",
            get(crate::files::stream).fallback(original::proxy),
        )
        .route(
            "/api/files/resolve",
            get(crate::files::resolve).fallback(original::proxy),
        )
        .route(
            "/api/files/search",
            get(crate::files::search).fallback(original::proxy),
        )
        .route(
            "/api/files/grep",
            get(crate::files::grep).fallback(original::proxy),
        )
        .route(
            "/api/files/write",
            axum::routing::post(crate::files::write).fallback(original::proxy),
        )
        .route(
            "/api/files/mkdir",
            axum::routing::post(crate::files::mkdir).fallback(original::proxy),
        )
        .route(
            "/api/files/search/invalidate",
            axum::routing::post(crate::files::invalidate).fallback(original::proxy),
        )
        .route(
            "/api/files/reveal",
            axum::routing::post(crate::files::reveal).fallback(original::proxy),
        )
        .route(
            "/api/files/open-external",
            axum::routing::post(crate::files::open_external).fallback(original::proxy),
        )
        .route(
            "/api/files/delete",
            axum::routing::post(crate::files::delete).fallback(original::proxy),
        )
        .method_not_allowed_fallback(original::proxy)
}

#[cfg(test)]
mod tests {
    #[test]
    fn etag_matches_express() {
        // Express (etag 1.8): JSON.stringify({ status: 'ok' }) → W/"f-…"; base64 checked against Node.
        assert_eq!(super::base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(super::base64(b"fo"), "Zm8");
        assert_eq!(
            super::etag(r#"{"status":"ok"}"#),
            r#"W/"f-VaSQ4oDUiZblZNAEkkN+sX+q3Sg""#
        );
    }
}
