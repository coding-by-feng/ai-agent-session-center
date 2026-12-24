//! Switched mode's AI popups (`spawn-floating`), and a card's ops shell, for
//! plainly local requests. A body or an origin that is not ours is Node's, which refuses it.
use axum::body::Body;
use axum::extract::{Request, State};
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, parse, stringify, units};
use liteplus_server::session_store::TerminalCard;
use liteplus_server::ssh::{self, Login, Quoting};
use liteplus_server::{floating, relaunch};

use crate::closing::{card, error, mine, path_id, resolve, text};
use crate::native::{STORE, json};
use crate::original::{self, Original};
use crate::terminals::Keeps;
use crate::{copies, restart, terminals};

const MAX_BODY: usize = 51 * 1024 * 1024;

fn refuse(status: u16, success: bool, why: &str) -> Response {
    let mut o = Object::default();
    if success {
        o.set(units("success"), Json::Bool(false));
    }
    o.set(units("error"), Json::Str(units(why)));
    error(status, &String::from_utf16_lossy(&stringify(&Json::Obj(o))))
}

fn card_of_terminal(terminal: &[u16]) -> Option<Object> {
    let store = STORE.lock().ok()?;
    let at =
        |o: &Object| matches!(o.get(&units("terminalId")), Some(Json::Str(t)) if t == terminal);
    store.list().find(|(_, o)| at(o)).map(|(_, o)| o.clone())
}

fn kilobytes(bytes: usize) -> f64 {
    (bytes as f64 / 1024.0).round()
}

/// `POST /api/sessions/spawn-floating`.
pub async fn spawn(State(node): State<Original>, req: Request) -> Response {
    let local = mine(&req);
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return axum::http::StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let sent = crate::closing::json_text(&parts.headers, &bytes).filter(|_| local);
    let args = match sent.and_then(|t| parse(&units(t))) {
        Some(Json::Obj(o)) => floating::args(&o),
        _ => None,
    };
    let asked = args.as_ref().map(|a| String::from_utf16_lossy(&a.origin));
    let origin = asked.and_then(|a| card(&resolve(&a)?));
    let (Some(args), Some(origin)) = (args, origin) else {
        return original::proxy(State(node), Request::from_parts(parts, Body::from(bytes))).await;
    };
    // It reads a transcript and opens a terminal: both block.
    let opened = tokio::task::spawn_blocking(move || open_popup(&args, &origin)).await;
    opened.unwrap_or_else(|_| refuse(400, false, "Failed to create terminal"))
}

fn open_popup(args: &floating::Args, origin: &Object) -> Response {
    let _opening = terminals::opening();
    if let Err(why) = terminals::capacity(1, 0) {
        return refuse(429, true, &why);
    }
    match popup(args, origin) {
        Ok((terminal, label)) => {
            let mut o = Object::default();
            o.set(units("ok"), Json::Bool(true));
            o.set(units("terminalId"), Json::Str(units(&terminal)));
            o.set(units("label"), Json::Str(label));
            json(String::from_utf16_lossy(&stringify(&Json::Obj(o))))
        }
        Err(why) => refuse(400, false, &why),
    }
}

/// `spawnFloatingSession`.
fn popup(
    args: &floating::Args,
    origin: &Object,
) -> Result<(String, liteplus_jsjson::Units), String> {
    let home = restart::home();
    let project = text(origin, "projectPath");
    let mut answer = None;
    if args.mode == "translate-answer" {
        let id = text(origin, "sessionId").unwrap_or_default();
        let transcript = text(origin, "transcriptPath");
        answer = match floating::is_claude_origin(origin) {
            true => project
                .as_deref()
                .and_then(|p| floating::last_assistant(&id, p, transcript.as_deref(), &home)),
            false => transcript
                .filter(|t| !t.is_empty())
                .or_else(|| crate::runtime_watch::find_rollout(&relaunch::resumable_id(origin)))
                .and_then(|file| floating::last_codex_answer(std::path::Path::new(&file))),
        };
        if answer.is_none() {
            return Err("Could not read the previous assistant answer for this session. Translation requires a Claude Code or Codex transcript.".into());
        }
    }
    let prompt = floating::prompt(args, answer).ok_or_else(|| {
        format!(
            "Cannot build prompt for mode \"{}\" \u{2014} required input is missing.",
            args.mode
        )
    })?;
    let bytes = String::from_utf16_lossy(&prompt).len();
    if bytes > floating::MAX_PROMPT_BYTES {
        return Err(format!(
            "Prompt is too large ({}KB > 256KB cap). Try selecting a smaller portion.",
            kilobytes(bytes)
        ));
    }
    let parent = args.spawn_terminal.as_deref().and_then(card_of_terminal);
    let launch = floating::launch(args, origin, parent.as_ref(), &prompt, &home);
    let ultra = floating::is_claude_origin(origin) && launch.effort.as_deref() == Some("ultracode");
    let commands = match ultra {
        true => vec!["/effort ultracode".to_string()],
        false => Vec::new(),
    };
    let dir = restart::relaunch_dir(origin);
    let opened = restart::open_line(
        &dir,
        origin,
        &launch.line,
        commands,
        Keeps::default(),
        Quoting::Popup,
    )
    .ok_or("Failed to create terminal")?;
    restart::consume_link(&dir);
    let label = floating::label(args);
    let name = text(origin, "title")
        .or_else(|| text(origin, "projectName"))
        .unwrap_or_else(|| "session".into());
    let mut title = [&label[..], &units(" \u{b7} "), &units(&name)].concat();
    title.truncate(200);
    let asked = String::from_utf16_lossy(&args.origin);
    let card = TerminalCard {
        permission_mode: None,
        model: launch.model,
        effort_level: launch.effort,
        floating: true,
        character_model: text(origin, "characterModel"),
        ..copies::card_like(origin, &opened.id, dir, launch.line, title, asked)
    };
    copies::register(&card, None);
    Ok((opened.type_it(), label))
}

/// `POST /api/sessions/:id/reconnect-ops-terminal`: a blank shell in the card's folder.
pub async fn ops(State(node): State<Original>, req: Request) -> Response {
    let asked = path_id(&req).filter(|_| mine(&req));
    let found = asked.and_then(|a| Some((card(&resolve(&a)?)?, a)));
    let Some((mem, asked)) = found else {
        return original::proxy(State(node), req).await;
    };
    let opened = tokio::task::spawn_blocking(move || open_ops(mem, asked)).await;
    opened.unwrap_or_else(|_| refuse(500, false, "Failed to reconnect ops terminal"))
}

fn open_ops(mem: Object, asked: String) -> Response {
    let _opening = terminals::opening();
    if let Err(why) = terminals::capacity(0, 1) {
        return refuse(429, false, &why);
    }
    let dir = match mem.get(&units("sshConfig")) {
        Some(Json::Obj(c)) => text(c, "workingDir"),
        _ => None,
    };
    let dir = dir.or_else(|| text(&mem, "projectPath"));
    // Node's ops shell takes the stored login without its key file.
    let login = match mem.get(&units("sshConfig")) {
        Some(Json::Obj(c)) => text(c, "host")
            .filter(|h| !ssh::is_this_computer(h))
            .map(|host| Login {
                host,
                username: text(c, "username").unwrap_or_else(|| "undefined".into()),
                ..relaunch::login(&mem).unwrap_or_default()
            }),
        _ => None,
    };
    let login = login.map(|l| Login {
        key_path: None,
        ..l
    });
    let opened = restart::safe_dir(dir.as_deref().unwrap_or("~"))
        .and_then(|dir| terminals::open_ops(dir, login, restart::asks_trust(&mem)));
    let Some(terminal) = opened else {
        return refuse(500, false, "Failed to reconnect ops terminal");
    };
    // Node looks the card up by the id asked for, aliases not followed.
    let id = units(&asked);
    let known = STORE.lock().is_ok_and(|mut s| match s.get_mut(&id) {
        Some(o) => {
            o.set(units("opsTerminalId"), Json::Str(units(&terminal)));
            o.set(units("hadOpsTerminal"), Json::Bool(true));
            true
        }
        None => false,
    });
    if !known {
        terminals::close(&terminal);
        return refuse(500, false, "Session not found");
    }
    terminals::told_if_ended(&terminal);
    crate::broadcast::now(&id);
    json(format!("{{\"ok\":true,\"opsTerminalId\":\"{terminal}\"}}"))
}
