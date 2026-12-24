//! Switched mode's "is the agent CLI signed in" (`cliAuth.ts`, `cliAuthRouter.ts`, `cliLoginTerminal.ts`) for a
//! plainly local request: `GET /api/cli-auth[?refresh=1]` runs `claude auth status` / `codex login status` for the
//! CLIs the settings enable (each reading kept 5 min, a refresh at most every 10 s, one run at a time per CLI),
//! and `POST /api/cli-auth/:cli/login` opens a terminal typing that CLI's fixed login line. A remote caller (a
//! phone, and its once-a-minute limit) stays the original's until the phone moves.
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use axum::extract::{Path, Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, stringify, units};
use liteplus_server::cli_auth::{self as rules, Parsed, Run};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::OnceCell;

use crate::native::{json, now_ms};
use crate::original::{self, Original};

/// `keepTail`: each stream keeps its last 16 K characters.
const TAIL_CHARS: usize = 16 * 1024;
/// After the CLI exits, how long its output may still drain; after a timeout's SIGTERM, how long before SIGKILL.
const EXIT_DRAIN: Duration = Duration::from_secs(2);
const KILL_GRACE: Duration = Duration::from_secs(5);

type Reading = (Parsed, f64);

#[derive(Default)]
struct Cache {
    read: HashMap<&'static str, Reading>,
    running: HashMap<&'static str, Arc<OnceCell<Reading>>>,
}

static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Default::default);

fn mine(req: &Request) -> bool {
    *crate::terminals::SWITCHED && crate::local::is_plain_local(req)
}

/// `server-config.json` in the data folder, read at each check (Node reads it at its start and when its hooks
/// install saves a new list: the same file).
fn enabled() -> Result<Vec<&'static str>, rules::Throws> {
    let dir = std::env::var_os("LITEPLUS_DATA_DIR").map(std::path::PathBuf::from);
    let text = dir.and_then(|d| std::fs::read_to_string(d.join("server-config.json")).ok());
    rules::enabled_clis(text.as_deref())
}

pub(crate) fn host() -> String {
    let name = libc_hostname();
    name.unwrap_or_default()
}

fn libc_hostname() -> Option<String> {
    let mut buf = [0u8; 256];
    // SAFETY: the buffer is valid for its whole length, and gethostname writes at most that many bytes.
    let rc = unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) };
    if rc != 0 {
        return None;
    }
    let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    Some(String::from_utf8_lossy(&buf[..end]).into_owned())
}

/// The last `TAIL_CHARS` UTF-16 units of the text.
fn tail(text: String) -> String {
    let all: Vec<u16> = text.encode_utf16().collect();
    match all.len() > TAIL_CHARS {
        true => String::from_utf16_lossy(&all[all.len() - TAIL_CHARS..]),
        false => text,
    }
}

fn kill_group(pid: Option<u32>, signal: libc::c_int) {
    if let Some(pid) = pid.and_then(|p| i32::try_from(p).ok()) {
        // SAFETY: killpg only sends a signal; the group is the one this child leads (process_group(0)).
        unsafe {
            libc::killpg(pid, signal);
        }
    }
}

/// `runCli(cli, 'authStatus', 15 s)`: a login shell in the home folder, Claude's session markers stripped, its
/// own process group so a timeout ends whatever it started.
async fn run(cli: &str) -> Result<Run, String> {
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/bin/sh".into());
    let mut c = Command::new(shell);
    c.args(["-lc", &format!("exec {}", rules::status_command(cli))])
        .current_dir(crate::terminals::home())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    for key in liteplus_server::pty::STRIPPED_ENV {
        c.env_remove(key);
    }
    let mut child = c.spawn().map_err(|e| e.to_string())?;
    let pid = child.id();
    let (out, err) = (child.stdout.take(), child.stderr.take());
    let streams = tokio::spawn(async move {
        let (mut o, mut e) = (Vec::new(), Vec::new());
        let read_out = async {
            if let Some(mut p) = out {
                let _ = p.read_to_end(&mut o).await;
            }
        };
        let read_err = async {
            if let Some(mut p) = err {
                let _ = p.read_to_end(&mut e).await;
            }
        };
        tokio::join!(read_out, read_err);
        (o, e)
    });
    let limit = Duration::from_millis(rules::TIMEOUT_MS);
    let waited = tokio::time::timeout(limit, child.wait()).await;
    let (code, timed_out) = match waited {
        Ok(status) => (status.ok().and_then(|s| s.code()), false),
        Err(_) => {
            kill_group(pid, libc::SIGTERM);
            if tokio::time::timeout(KILL_GRACE, child.wait())
                .await
                .is_err()
            {
                kill_group(pid, libc::SIGKILL);
                let _ = child.wait().await;
            }
            (None, true)
        }
    };
    // Something the CLI started may keep the pipes open: the output is what came within the drain.
    let (stdout, stderr) = match tokio::time::timeout(EXIT_DRAIN, streams).await {
        Ok(Ok((o, e))) => (o, e),
        _ => (Vec::new(), Vec::new()),
    };
    Ok(Run {
        code,
        stdout: tail(String::from_utf8_lossy(&stdout).into_owned()),
        stderr: tail(String::from_utf8_lossy(&stderr).into_owned()),
        timed_out,
    })
}

/// `read(cli)`: one run, parsed, kept.
async fn read(cli: &'static str) -> Reading {
    let parsed = match run(cli).await {
        Ok(r) => rules::parse(cli, &r),
        Err(why) => rules::unknown(units(&why)),
    };
    let reading = (parsed, now_ms());
    if let Ok(mut c) = CACHE.lock() {
        c.read.insert(cli, reading.clone());
        c.running.remove(cli);
    }
    reading
}

/// `infoOf(cli, refresh)`.
async fn info_of(cli: &'static str, refresh: bool) -> Reading {
    let cell = {
        let Ok(mut c) = CACHE.lock() else {
            return (rules::unknown(units("cache")), now_ms());
        };
        let fresh = match refresh {
            true => rules::MIN_REFRESH_MS,
            false => rules::TTL_MS,
        };
        if let Some(r) = c.read.get(cli).filter(|(_, at)| now_ms() - at < fresh) {
            return r.clone();
        }
        c.running.entry(cli).or_default().clone()
    };
    cell.get_or_init(|| read(cli)).await.clone()
}

fn no_store(mut res: Response) -> Response {
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

fn answer(status: StatusCode, body: Json) -> Response {
    (status, json(String::from_utf16_lossy(&stringify(&body)))).into_response()
}

fn failure(status: StatusCode, why: &str) -> Response {
    let mut o = Object::default();
    o.set(units("success"), Json::Bool(false));
    o.set(units("error"), Json::Str(units(why)));
    answer(status, Json::Obj(o))
}

fn success(status: StatusCode, data: Json) -> Response {
    let mut o = Object::default();
    o.set(units("success"), Json::Bool(true));
    o.set(units("data"), data);
    answer(status, Json::Obj(o))
}

/// `GET /api/cli-auth[?refresh=1]`.
pub async fn check(State(node): State<Original>, req: Request) -> Response {
    if !mine(&req) {
        return original::proxy(State(node), req).await;
    }
    // `req.query.refresh === '1'`: one value, exactly "1" (a repeated key is a list in Express).
    let query = req.uri().query().unwrap_or("").as_bytes();
    let asked: Vec<String> = form_urlencoded::parse(query)
        .filter(|(k, _)| k == "refresh")
        .map(|(_, v)| v.into_owned())
        .collect();
    let refresh = asked == ["1"];
    let Ok(clis) = enabled() else {
        eprintln!("[cli-auth] check failed: the enabled CLIs can't be read");
        return no_store(failure(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not read the CLI sign-in state",
        ));
    };
    let readings = futures_util::future::join_all(clis.iter().map(|c| info_of(c, refresh))).await;
    let rows = clis
        .iter()
        .zip(readings)
        .map(|(cli, (p, at))| rules::info(cli, &p, at));
    let mut data = Object::default();
    data.set(units("host"), Json::Str(units(&host())));
    data.set(units("clis"), Json::Arr(rows.collect()));
    no_store(success(StatusCode::OK, Json::Obj(data)))
}

/// `POST /api/cli-auth/:cli/login`.
pub async fn login(
    State(node): State<Original>,
    Path(cli): Path<String>,
    req: Request,
) -> Response {
    if !mine(&req) {
        return original::proxy(State(node), req).await;
    }
    let Some(cli) = rules::AGENT_CLIS.into_iter().find(|c| *c == cli) else {
        return failure(StatusCode::BAD_REQUEST, "Unknown CLI");
    };
    match enabled() {
        Ok(on) if on.contains(&cli) => {}
        Ok(_) => {
            let why = format!("{cli} is not enabled on this server");
            return failure(StatusCode::CONFLICT, &why);
        }
        // Node's Express answers its own 500 page here.
        Err(_) => {
            return failure(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not open the login terminal",
            );
        }
    }
    let creator = crate::hub::client_id(req.headers());
    let line = rules::login_line(cli, true, false);
    let opened =
        tokio::task::spawn_blocking(move || crate::launch::open_login(line, &creator)).await;
    match opened {
        Ok(Ok(id)) => {
            eprintln!("[cli-auth] {cli} login terminal {id} opened by this machine");
            let mut data = Object::default();
            data.set(units("cli"), Json::Str(units(cli)));
            data.set(units("terminalId"), Json::Str(units(&id)));
            success(StatusCode::CREATED, Json::Obj(data))
        }
        Ok(Err(Some(full))) => failure(StatusCode::TOO_MANY_REQUESTS, &full),
        _ => failure(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not open the login terminal",
        ),
    }
}
