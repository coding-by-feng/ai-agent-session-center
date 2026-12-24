//! Switched mode's keep-awake (`keepAwakeService.ts` + `keepAwakeHolder.ts`): the saved mode, one holder process
//! while awake, a re-check whenever a card changes and once a minute, and `GET`/`POST /api/config/keep-awake`.
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Sender, channel};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use axum::extract::{Request, State};
use axum::response::Response;
use liteplus_jsjson::{Json, stringify, units};
use liteplus_server::keep_awake::{self as rules, Mode};

use crate::native::{STORE, json};
use crate::original::{self, Original};

/// The slow re-check: an auto-idle decay sends no update.
const EVERY: Duration = Duration::from_secs(60);

#[derive(Default)]
struct Awake {
    mode: Mode,
    awake: bool,
    /// `serverConfig.keepAwake !== undefined`: chosen and saved on this computer.
    saved: bool,
    child: Option<Child>,
    warned: bool,
}

static STATE: LazyLock<Mutex<Awake>> = LazyLock::new(Default::default);
static POKE: Mutex<Option<Sender<()>>> = Mutex::new(None);

fn config_file() -> Option<std::path::PathBuf> {
    std::env::var_os("LITEPLUS_DATA_DIR")
        .map(|d| std::path::PathBuf::from(d).join("server-config.json"))
}

/// The saved mode, and a thread that re-checks the sessions when poked and every minute. Switched mode only.
pub fn start() {
    if !*crate::terminals::SWITCHED {
        return;
    }
    let saved = config_file()
        .and_then(|f| std::fs::read_to_string(f).ok())
        .and_then(|t| liteplus_jsjson::parse(&units(&t)));
    let saved = match &saved {
        Some(Json::Obj(o)) => o.get(&units("keepAwake")).cloned(),
        _ => None,
    };
    if let Ok(mut s) = STATE.lock() {
        s.saved = saved.is_some();
        s.mode = rules::parse_mode(saved.as_ref()).unwrap_or_default();
    }
    let (tx, rx) = channel();
    if let Ok(mut p) = POKE.lock() {
        *p = Some(tx);
    }
    evaluate();
    std::thread::spawn(move || {
        loop {
            match rx.recv_timeout(EVERY) {
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                _ => evaluate(),
            }
        }
    });
}

/// A card changed: re-check on the keep-awake thread, never under the caller's locks.
pub fn poke() {
    if let Some(tx) = POKE.lock().ok().and_then(|p| p.clone()) {
        let _ = tx.send(());
    }
}

fn any_busy() -> bool {
    STORE
        .lock()
        .map(|s| {
            s.list()
                .any(|(_, o)| rules::is_busy(o.get(&units("status"))))
        })
        .unwrap_or(false)
}

/// `evaluate`: hold or let go when what is wanted changed.
fn evaluate() {
    let busy = STATE.lock().map(|s| s.mode == Mode::Busy).unwrap_or(false) && any_busy();
    let Ok(mut s) = STATE.lock() else { return };
    let want = rules::wants(s.mode, busy);
    if want == s.awake {
        return;
    }
    s.awake = want;
    hold(&mut s, want);
}

/// `createSleepHolder().set`.
fn hold(s: &mut Awake, awake: bool) {
    let running = s
        .child
        .as_mut()
        .is_some_and(|c| matches!(c.try_wait(), Ok(None)));
    if !running {
        s.child = None;
    }
    if awake && s.child.is_none() {
        let Some((command, args)) = rules::holder_command(std::env::consts::OS, std::process::id())
        else {
            warn(
                s,
                &format!(
                    "Keeping this computer awake isn't supported on {}.",
                    std::env::consts::OS
                ),
            );
            return;
        };
        let started = Command::new(&command)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        match started {
            Ok(child) => {
                s.child = Some(child);
                eprintln!("[keep-awake] Keeping this computer awake ({command})");
            }
            Err(e) => warn(
                s,
                &format!("Couldn't start {command} to keep this computer awake: {e}"),
            ),
        }
    } else if !awake && let Some(mut child) = s.child.take() {
        let _ = child.kill();
        let _ = child.wait();
        eprintln!("[keep-awake] This computer may sleep again");
    }
}

fn warn(s: &mut Awake, message: &str) {
    if !s.warned {
        s.warned = true;
        eprintln!("[keep-awake] {message}");
    }
}

fn answer(s: &mut Awake) -> Response {
    let holding = s
        .child
        .as_mut()
        .is_some_and(|c| matches!(c.try_wait(), Ok(None)));
    let state = rules::state(s.mode, s.awake, holding, s.saved);
    let state = String::from_utf16_lossy(&stringify(&state));
    json(format!("{{\"success\":true,\"data\":{state}}}"))
}

fn mine(req: &Request) -> bool {
    *crate::terminals::SWITCHED && crate::local::is_plain_local(req)
}

/// `GET /api/config/keep-awake`.
pub async fn get_state(State(node): State<Original>, req: Request) -> Response {
    let answered = STATE
        .lock()
        .ok()
        .filter(|_| mine(&req))
        .map(|mut s| answer(&mut s));
    match answered {
        Some(res) => res,
        None => original::proxy(State(node), req).await,
    }
}

/// `POST /api/config/keep-awake`: saved first; a body Rust cannot read is the original's to refuse.
pub async fn set(State(node): State<Original>, req: Request) -> Response {
    if !mine(&req) {
        return original::proxy(State(node), req).await;
    }
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, 64 * 1024).await else {
        return crate::closing::error(413, "{\"success\":false,\"error\":\"payload too large\"}");
    };
    let body = crate::closing::json_text(&parts.headers, &bytes)
        .and_then(|t| liteplus_jsjson::parse(&units(t)))
        .filter(|b| matches!(b, Json::Obj(_) | Json::Arr(_)));
    let Some(body) = body else {
        let req = Request::from_parts(parts, axum::body::Body::from(bytes));
        return original::proxy(State(node), req).await;
    };
    let current = STATE.lock().map(|s| s.mode).unwrap_or_default();
    let mode = match rules::asked(&body, current) {
        Ok(m) => m,
        Err(why) => {
            let why = String::from_utf16_lossy(&stringify(&Json::Str(units(&why))));
            return crate::closing::error(400, &format!("{{\"success\":false,\"error\":{why}}}"));
        }
    };
    if let Err(e) = save(mode) {
        eprintln!("[keep-awake] Could not save the keep-awake setting: {e}");
        return crate::closing::error(
            500,
            "{\"success\":false,\"error\":\"Couldn’t save the setting. Check that AASC can write its settings folder.\"}",
        );
    }
    if let Ok(mut s) = STATE.lock() {
        s.saved = true;
        s.mode = mode;
    }
    evaluate();
    // The original still runs beside Rust, read the same saved mode at its start and holds by it: told the new one,
    // it lets go when Rust does. Its sessions are none of the busy ones, so it never holds longer than Rust.
    let told = format!("{{\"mode\":\"{}\"}}", mode.name());
    if !node.post_json("/api/config/keep-awake", told).await {
        eprintln!(
            "[keep-awake] The original did not take the new mode; it may hold this computer awake"
        );
    }
    match STATE.lock() {
        Ok(mut s) => answer(&mut s),
        Err(_) => crate::closing::error(500, "{\"success\":false,\"error\":\"keep-awake\"}"),
    }
}

/// `saveServerConfigKeys(SERVER_CONFIG_PATH, { keepAwake })`.
fn save(mode: Mode) -> Result<(), String> {
    let file = config_file().ok_or("no data folder")?;
    let existing = match std::fs::read_to_string(&file) {
        Ok(t) => Some(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
    };
    let text = rules::with_key(
        existing.as_deref(),
        "keepAwake",
        Json::Str(units(mode.name())),
    )?;
    crate::settings::write_private(&file, &text).map_err(|e| e.to_string())
}
