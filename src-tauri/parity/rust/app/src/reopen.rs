//! Switched mode's resume of a session that is only in the history (`resumeFromHistory`), for plainly
//! local requests.
use std::collections::BTreeSet;
use std::sync::Mutex;

use axum::response::Response;
use liteplus_jsjson::{Json, Units, parse, units};
use liteplus_server::db::Val;
use liteplus_server::history_resume::{self as history, Plan};
use liteplus_server::relaunch;
use liteplus_server::session_store::{Restore, TerminalCard};
use liteplus_server::ssh::Quoting;

use crate::closing::{error, text};
use crate::native::{DB, json};
use crate::original::Original;
use crate::terminals::Keeps;
use crate::{copies, restart, terminals};

fn refuse(status: u16, why: &str) -> Response {
    let why = liteplus_jsjson::stringify(&Json::Str(units(why)));
    let why = String::from_utf16_lossy(&why);
    error(status, &format!("{{\"error\":{why}}}"))
}

/// The row's project folder and title; `None` when there is no such row.
fn row(id: &str) -> Option<(String, Option<String>)> {
    let sql = "SELECT project_path, title FROM sessions WHERE id = ?";
    let db = DB.as_ref()?.lock().ok()?;
    let rows = db.all(sql, &[Val::Text(id.into())]).ok()?;
    match rows.first() {
        Some(Json::Obj(r)) => Some((
            text(r, "project_path").unwrap_or_default(),
            text(r, "title"),
        )),
        _ => None,
    }
}

/// `None` when it is Node's to answer: it holds the card.
pub async fn from_history(node: &Original, id: String, creator: Units) -> Option<Response> {
    // A card Node holds is Node's, as a list that cannot be had must be taken to be.
    let cards = node.get_text("/api/sessions").await;
    match cards.and_then(|t| parse(&units(&t))) {
        Some(Json::Obj(cards)) if cards.get(&units(&id)).is_none() && DB.is_some() => {}
        _ => return None,
    }
    let Some((project, title)) = row(&id) else {
        return Some(refuse(404, "Session not found"));
    };
    let (asked, folder) = (id.clone(), project.clone());
    let Some(_reading) = Reading::begin(&id) else {
        return Some(refuse(409, "This session is being resumed"));
    };
    let read = move || {
        let rollout = || crate::runtime_watch::find_rollout(&asked).map(Into::into);
        history::plan(&asked, &folder, &restart::home(), rollout)
    };
    let found = tokio::task::spawn_blocking(read).await.ok();
    match found.flatten() {
        // The reading took its time: a hook may have given the session a card meanwhile.
        Some(_) if crate::closing::resolve(&id).is_some() => {
            Some(refuse(409, "This session is already open"))
        }
        Some(plan) => {
            let opened =
                tokio::task::spawn_blocking(move || open(&id, plan, project, title, &creator))
                    .await;
            Some(opened.unwrap_or_else(|_| refuse(500, "Failed to create new terminal")))
        }
        None => Some(refuse(
            409,
            "No saved Claude or Codex conversation for this session, so there is nothing to resume.",
        )),
    }
}

/// One reading per session at a time, so two requests never start two agents on one conversation.
struct Reading(String);

static READING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

impl Reading {
    fn begin(id: &str) -> Option<Reading> {
        let mut reading = READING.lock().ok()?;
        reading.insert(id.into()).then(|| Reading(id.into()))
    }
}

impl Drop for Reading {
    fn drop(&mut self) {
        if let Ok(mut reading) = READING.lock() {
            reading.remove(&self.0);
        }
    }
}

fn open(id: &str, plan: Plan, project: String, title: Option<String>, creator: &Units) -> Response {
    let home = restart::home();
    let dir = plan.working_dir.clone().filter(|d| !d.is_empty());
    let project = Some(project).filter(|p| !p.is_empty());
    let dir = dir.or(project);
    let dir = dir.unwrap_or_else(|| home.to_string_lossy().into_owned());
    if !std::path::Path::new(&dir).exists() {
        return refuse(409, &format!("Its project folder no longer exists: {dir}"));
    }
    let _opening = terminals::opening();
    if let Err(why) = terminals::capacity(1, 0) {
        return refuse(429, &why);
    }
    let card = history::card(&plan, title.as_deref());
    let line = relaunch::resume_line(&card, id, &home);
    let opened = restart::open_in(&dir, &card, &line, Keeps::default(), Quoting::Raw);
    let Some(opened) = opened else {
        return refuse(500, "Failed to create new terminal");
    };
    let new = TerminalCard {
        terminal_id: opened.id.clone(),
        host: "localhost".into(),
        username: String::new(),
        port: 22.0,
        auth_method: "key".into(),
        key_path: None,
        work_dir: dir.clone(),
        working_dir: dir,
        home: home.to_string_lossy().into_owned(),
        title: title.as_deref().map(units),
        command: plan.command.clone(),
        startup_command: None,
        fork_of: None,
        floating: false,
        character_model: None,
        permission_mode: None,
        model: plan.model,
        effort_level: plan.effort,
        restore: Restore::default(),
    };
    copies::register(&new, Some(None));
    // Until the CLI's SessionStart re-keys the card to this id, the id names the new card.
    if let Ok(mut aliases) = crate::native::ALIASES.lock() {
        aliases.insert(id.into(), opened.id.clone());
    }
    crate::hub::note(&units(&opened.id), creator, true);
    let cli = match plan.command.starts_with("codex") {
        true => "codex",
        false => "claude",
    };
    let terminal = opened.type_it();
    json(format!(
        "{{\"ok\":true,\"terminalId\":\"{terminal}\",\"cli\":\"{cli}\",\"newTerminal\":true}}"
    ))
}
