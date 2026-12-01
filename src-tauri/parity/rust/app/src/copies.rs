//! A new terminal's card (`createTerminalSession`), and switched mode's fork and clone of a
//! `claude` card (here or over SSH) for plainly local requests; any other card is Node's, which has none and answers 404.
use axum::extract::{Request, State};
use axum::response::Response;
use liteplus_jsjson::{Json, Object, Units, units};
use liteplus_server::relaunch;
use liteplus_server::session_matcher::PendingLink;
use liteplus_server::session_store::{TerminalCard, is_agent_cli_command};
use liteplus_server::ssh::Quoting;

use crate::closing::{card, error, mine, path_id, resolve, text};
use crate::native::{DB, STORE, json, now_ms};
use crate::original::{self, Original};
use crate::restart;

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
    crate::broadcast::now(&units(&card.terminal_id));
    // `leaveConnecting`: 30 s for a claude/codex launch, 3 s for anything else.
    let (id, command) = (card.terminal_id.clone(), card.command.clone());
    tokio::spawn(async move {
        let wait = if is_agent_cli_command(&command) {
            30
        } else {
            3
        };
        tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
        let changed = STORE
            .lock()
            .is_ok_and(|mut store| store.leave_connecting(&id, &command));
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
    }
}

async fn copy(node: Original, req: Request, kind: &str, failed: &str) -> Response {
    let asked = path_id(&req).filter(|_| mine(&req));
    let found = asked.and_then(|a| Some((card(&resolve(&a)?)?, a)));
    let copied = found.and_then(|(mem, asked)| {
        let title = relaunch::copy_title(kind, &mem);
        let line = match kind {
            "Fork" => relaunch::fork_line(&mem, &relaunch::resumable_id(&mem), &title),
            _ => relaunch::clone_line(&mem, &title),
        };
        Some((line?, mem, asked, title))
    });
    let Some((line, mem, asked, title)) = copied else {
        return original::proxy(State(node), req).await;
    };
    let dir = restart::relaunch_dir(&mem);
    let Some(opened) = restart::open_in(&dir, &mem, None, &line, false, Quoting::Raw) else {
        return error(500, &format!("{{\"error\":\"{failed}\"}}"));
    };
    restart::consume_link(&dir);
    let new = card_like(&mem, &opened.id, dir, line, units(&title), asked);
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
