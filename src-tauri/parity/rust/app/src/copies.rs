//! A new terminal's card (`createTerminalSession`), and switched mode's fork and clone of a card (here or over SSH)
//! for plainly local requests.
use axum::extract::{Request, State};
use axum::response::Response;
use liteplus_jsjson::{Json, Object, Units, units};
use liteplus_server::relaunch;
use liteplus_server::session_matcher::PendingLink;
use liteplus_server::session_store::{
    Restore, TerminalCard, is_agent_cli_command, is_codex_command,
};
use liteplus_server::ssh::Quoting;

use crate::closing::{card, error, path_id, resolve, text};
use crate::native::{DB, STORE, json, now_ms};
use crate::original::{self, Original};
use crate::restart;
use crate::terminals::Keeps;

/// Adds the card, saves and sends it, and starts its connecting timeout. `link` is the pending link's
/// agent, when the launch registers one.
pub fn register(card: &TerminalCard, link: Option<Option<Units>>) {
    if let Ok(mut store) = STORE.lock() {
        if let Some(cli) = link {
            let link = PendingLink {
                terminal_id: units(&card.terminal_id),
                cli,
                created_at: now_ms(),
            };
            store.matching.add_link(units(&card.work_dir), link);
        }
        let session = store.create_terminal_session(card, now_ms());
        // `dbUpsertSession(session)` at creation, as Node does.
        if let Some(Ok(mut db)) = DB.as_ref().map(|d| d.lock()) {
            let _ = db.upsert_session(session);
        }
    }
    crate::terminals::told_if_ended(&card.terminal_id);
    if let Some(ops) = &card.restore.ops_terminal {
        crate::terminals::told_if_ended(ops);
    }
    crate::broadcast::now(&units(&card.terminal_id));
    // `leaveConnecting`: 30 s for a claude/codex launch, 3 s for anything else; a Codex on this computer sooner,
    // once its input has settled.
    let (id, command) = (card.terminal_id.clone(), card.command.clone());
    let here = matches!(card.host.as_str(), "" | "localhost" | "127.0.0.1" | "::1");
    let folder = here.then(|| card.work_dir.clone());
    let watched = folder.is_some() && is_codex_command(&command);
    let output = watched.then(|| crate::terminals::tap(&id)).flatten();
    let seconds = if is_agent_cli_command(&command) {
        30
    } else {
        3
    };
    crate::terminals::run(async move {
        let settled = async {
            match (output, &folder) {
                (Some(output), Some(folder)) => {
                    crate::codex::until_ready(output, &id, &command, folder).await;
                }
                _ => std::future::pending().await,
            }
        };
        let wait = std::time::Duration::from_secs(seconds);
        let _ = tokio::time::timeout(wait, settled).await;
        let at_input = crate::codex::at_input(&id, &command, folder.as_deref()).await;
        let changed = STORE
            .lock()
            .is_ok_and(|mut store| store.leave_connecting(&id, &command, at_input));
        if changed {
            crate::broadcast::now(&units(&id));
        }
    });
}

/// The card of a new terminal that copies `mem`: with a stored login it takes that connection, else a
/// plain local one.
pub fn card_like(
    mem: &Object,
    terminal: &str,
    dir: String,
    line: String,
    title: Units,
    origin: String,
) -> TerminalCard {
    let config = match mem.get(&units("sshConfig")) {
        Some(Json::Obj(c)) if text(c, "username").is_some() => Some(c),
        _ => None,
    };
    let of = |key| config.and_then(|c| text(c, key));
    let login = relaunch::login(mem).unwrap_or_default();
    let home = restart::home().to_string_lossy().into_owned();
    TerminalCard {
        terminal_id: terminal.into(),
        host: of("host").unwrap_or_else(|| "localhost".into()),
        username: of("username").unwrap_or_default(),
        port: login.port,
        auth_method: login.auth_method,
        key_path: login.key_path,
        work_dir: match dir.strip_prefix('~') {
            Some(rest) => format!("{home}{rest}"),
            None => dir.clone(),
        },
        working_dir: dir,
        home,
        title: Some(title),
        command: line,
        permission_mode: None,
        model: None,
        effort_level: None,
        startup_command: None,
        fork_of: Some(origin),
        floating: false,
        character_model: None,
        restore: Restore {
            ask_trust: restart::asks_trust(mem),
            ..Restore::default()
        },
    }
}

async fn copy(node: Original, req: Request, kind: &str, failed: &str) -> Response {
    let asked = path_id(&req).filter(|_| crate::closing::served(&req));
    // A fork or clone a remote client asks for is shared with it (AASC-28).
    let shared = crate::local::is_gated_remote(&req);
    let found = asked.and_then(|a| Some((card(&resolve(&a)?)?, a)));
    let copied = found.map(|(mem, asked)| {
        let title = relaunch::copy_title(kind, &mem);
        let line = match kind {
            "Fork" => relaunch::fork_line(&mem, &relaunch::resumable_id(&mem), &title),
            _ => relaunch::clone_line(&mem, &title),
        };
        (line, mem, asked, title)
    });
    let Some((line, mem, asked, title)) = copied else {
        return original::proxy(State(node), req).await;
    };
    if kind == "Fork" && !relaunch::forkable(&mem) {
        return error(
            400,
            "{\"error\":\"Fork works for Claude and Codex sessions only\"}",
        );
    }
    if liteplus_server::launch_line::js_trim(&line).is_empty() {
        return error(409, restart::NO_LINE);
    }
    // Opening a terminal blocks.
    let failed = failed.to_string();
    let done = move || open_copy(mem, line, title, asked, &failed, shared);
    match tokio::task::spawn_blocking(done).await {
        Ok(answer) => answer,
        Err(_) => error(500, "{\"error\":\"Failed to create new terminal\"}"),
    }
}

fn open_copy(
    mem: Object,
    line: String,
    title: String,
    asked: String,
    failed: &str,
    shared: bool,
) -> Response {
    let dir = restart::relaunch_dir(&mem);
    let Some(opened) = restart::open_in(&dir, &mem, &line, Keeps::default(), Quoting::Raw) else {
        return error(500, &format!("{{\"error\":\"{failed}\"}}"));
    };
    restart::consume_link(&dir);
    let mut new = card_like(&mem, &opened.id, dir, line, units(&title), asked);
    if shared {
        new.restore.remote_visible = Some(true);
    }
    register(&new, None);
    let terminal = opened.type_it();
    json(format!("{{\"ok\":true,\"terminalId\":\"{terminal}\"}}"))
}

/// `POST /api/sessions/:id/fork`.
pub async fn fork(State(node): State<Original>, req: Request) -> Response {
    copy(node, req, "Fork", "Failed to fork session").await
}

/// `POST /api/sessions/:id/clone`.
pub async fn clone(State(node): State<Original>, req: Request) -> Response {
    copy(node, req, "Clone", "Failed to clone session").await
}
