//! Switched mode's setters for Rust-owned cards (plainly local requests; `edits.rs` asks here first).
//! A body its route would refuse, or a card Rust does not have, goes to Node, which refuses it.
use axum::http::{HeaderMap, header};
use axum::response::Response;
use liteplus_jsjson::{Json, Object, Units, parse, stringify, units};
use liteplus_server::session_edits::{self, ALERT_LEVELS, Edit};

use crate::closing::resolve;
use crate::native::{STORE, json};
use crate::original::Original;
use crate::terminals::SWITCHED;

/// What `express.json()` leaves in `req.body`; `None` when it refuses the request.
fn is_json(headers: &HeaderMap) -> bool {
    let kind = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    kind.split(';')
        .next()
        .is_some_and(|k| k.trim().eq_ignore_ascii_case("application/json"))
}

fn read_body(headers: &HeaderMap, bytes: &[u8]) -> Option<Object> {
    if !is_json(headers) || bytes.is_empty() {
        return Some(Object::default());
    }
    match parse(&units(std::str::from_utf8(bytes).ok()?))? {
        Json::Obj(o) => Some(o),
        Json::Arr(_) => Some(Object::default()),
        _ => None,
    }
}

fn card(id: &str) -> Option<Object> {
    STORE.lock().ok()?.get(&units(id)).cloned()
}

/// Would the route's schema take this body? (zod counts UTF-16 units.)
fn accepts(action: &str, body: &Object) -> bool {
    let text = |k: &str, min: usize, max: usize| matches!(body.get(&units(k)), Some(Json::Str(s)) if (min..=max).contains(&s.len()));
    let flag = |k: &str| matches!(body.get(&units(k)), Some(Json::Bool(_)));
    match action {
        "title" => text("title", 0, 500),
        "remark" => text("remark", 0, 200),
        "accent-color" => text("color", 1, 50),
        "character-model" => text("model", 1, 50),
        "pinned" | "muted" | "alerted" => flag(action),
        "pinned-order" => {
            matches!(body.get(&units("sessionIds")), Some(Json::Arr(ids)) if (1..=500).contains(&ids.len())
            && ids.iter().all(|i| matches!(i, Json::Str(s) if (1..=200).contains(&s.len()))))
        }
        "hook-level" => match body.get(&units("hookLevel")) {
            Some(Json::Str(s)) => *s == units("lite"),
            v => v == Some(&Json::Null),
        },
        "alert-level" => match body.get(&units("level")) {
            Some(Json::Str(s)) => ALERT_LEVELS.iter().any(|l| units(l) == *s),
            v => v == Some(&Json::Null),
        },
        "ai-popup" | "remote-visible" | "share-all" => true,
        _ => false,
    }
}

/// The level the card follows: its room's, else the table's default (the table is still Node's).
async fn followed(node: &Original, id: &str) -> String {
    let (rooms, _) = crate::rooms::current_local();
    for room in &rooms {
        let Json::Obj(room) = room else { continue };
        let Some(Json::Arr(ids)) = room.get(&units("sessionIds")) else {
            continue;
        };
        let holds = ids.iter().any(|i| {
            matches!(i, Json::Str(s) if resolve(&String::from_utf16_lossy(s)).as_deref() == Some(id))
        });
        if !holds {
            continue;
        }
        match room.get(&units("alertLevel")) {
            Some(Json::Str(l)) if ALERT_LEVELS.iter().any(|a| units(a) == *l) => {
                return String::from_utf16_lossy(l);
            }
            _ => break,
        }
    }
    let table = node.get_text("/api/alert-levels").await;
    if let Some(Json::Obj(o)) = table.and_then(|t| parse(&units(&t)))
        && let Some(Json::Obj(config)) = o.get(&units("config"))
        && let Some(Json::Str(l)) = config.get(&units("defaultLevel"))
    {
        return String::from_utf16_lossy(l);
    }
    "normal".into()
}

static SWITCHING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn set(id: &str, edit: &Edit) {
    let write = match STORE.lock() {
        Ok(mut store) => session_edits::apply(&mut store, &units(id), edit),
        Err(_) => None,
    };
    crate::edits::save(id, write);
}

fn share_all() -> usize {
    let shown: Vec<Units> = match STORE.lock() {
        Ok(mut store) => {
            let open = |o: &Object| {
                o.get(&units("status")) != Some(&Json::Str(units("ended")))
                    && o.get(&units("remoteVisible")) != Some(&Json::Bool(true))
            };
            let ids = store.ids();
            let ids = ids
                .into_iter()
                .filter(|id| store.get(id).is_some_and(open))
                .collect();
            session_edits::apply(&mut store, &[], &Edit::ShareAll);
            ids
        }
        Err(_) => Vec::new(),
    };
    if !shown.is_empty() {
        crate::rooms::republish();
    }
    for id in &shown {
        crate::broadcast::now(id);
    }
    shown.len()
}

pub async fn apply(
    node: &Original,
    headers: &HeaderMap,
    id: &str,
    action: &str,
    bytes: &[u8],
    remote: bool,
) -> Option<Response> {
    if !*SWITCHED {
        return None;
    }
    // Only the Mac changes what is shared; Node says so before it looks at the card or the body.
    if remote && action == "remote-visible" {
        return Some(crate::closing::error(
            403,
            "{\"error\":\"Only the host machine can change remote visibility\"}",
        ));
    }
    if remote {
        // Express's body as Node's schemas see it: none without a JSON body, its 400 page for one that isn't JSON.
        let express = match crate::local::express_body(headers, bytes) {
            Ok(body) => body,
            Err(page) => return Some(*page),
        };
        if let Some((status, refusal)) = session_edits::body_refusal(action, express.as_ref()) {
            let text = String::from_utf16_lossy(&stringify(&refusal));
            return Some(crate::closing::error(status, &text));
        }
    }
    let body = read_body(headers, bytes)?;
    if !accepts(action, &body) {
        // Node looks for the card before this body, and has none: the refusal is given here.
        resolve(id).filter(|_| action == "hook-level")?;
        return Some(crate::closing::error(
            400,
            "{\"success\":false,\"error\":\"hookLevel must be 'lite' or null\"}",
        ));
    }
    if action == "share-all" {
        return Some(json(format!("{{\"ok\":true,\"shared\":{}}}", share_all())));
    }
    if action == "pinned-order" {
        let Some(Edit::PinnedOrder(ids, _)) = session_edits::from_route(action, &body, remote)
        else {
            return None;
        };
        // A remote client names only sessions it can see, and its order places only those (Nov 18 2026).
        let named = |i: &Units| crate::visibility::can_see(&String::from_utf16_lossy(i));
        if remote && !ids.iter().all(named) {
            return Some(crate::closing::error(
                404,
                "{\"ok\":false,\"error\":\"Session not found\"}",
            ));
        }
        let changed = match STORE.lock() {
            Ok(mut s) => session_edits::set_pinned_order(&mut s, &ids, remote),
            Err(_) => Vec::new(),
        };
        for id in &changed {
            crate::broadcast::now(id);
        }
        return Some(json(format!(
            "{{\"ok\":true,\"changed\":{}}}",
            changed.len()
        )));
    }
    let found = resolve(id)?;
    let answer = match action {
        // `sessions.get(id)`: an old id sets nothing, and the route still says ok.
        "title" | "remark" | "pinned" | "accent-color" | "character-model" => {
            set(id, &session_edits::from_route(action, &body, false)?);
            "{\"ok\":true}".to_string()
        }
        "ai-popup" | "remote-visible" => {
            let edit = session_edits::from_route(action, &body, false)?;
            set(id, &edit);
            match edit {
                Edit::AiPopup(on) => {
                    crate::broadcast::now(&units(&found));
                    format!("{{\"ok\":true,\"aiPopupEnabled\":{on}}}")
                }
                Edit::RemoteVisible(on) => {
                    crate::rooms::republish();
                    // Un-sharing cuts remote devices off at once (`revokeRemoteSessionAccess`, then the presence).
                    if !on {
                        crate::hub::revoke_session(&units(&found));
                    }
                    format!("{{\"success\":true,\"remoteVisible\":{on}}}")
                }
                _ => return None,
            }
        }
        "hook-level" => {
            let edit = session_edits::from_route(action, &body, false)?;
            let lite = matches!(edit, Edit::HookLevel(true));
            let mem = card(&found)?;
            // A card on another machine is refused: Node's answer, checked here since it has no such card.
            if let Some(Json::Obj(ssh)) = mem.get(&units("sshConfig"))
                && let Some(Json::Str(host)) = ssh.get(&units("host"))
                && lite
                && !liteplus_server::ssh::is_this_computer(&String::from_utf16_lossy(host))
            {
                return Some(crate::closing::error(
                    409,
                    "{\"success\":false,\"error\":\"Automation (lite hooks) works for sessions on this computer only\"}",
                ));
            }
            set(&found, &edit);
            crate::broadcast::now(&units(&found));
            let live = mem.get(&units("status")) != Some(&Json::Str(units("ended")));
            let level = if lite { "\"lite\"" } else { "null" };
            format!("{{\"success\":true,\"hookLevel\":{level},\"appliesOnRestart\":{live}}}")
        }
        "alert-level" => {
            let edit = session_edits::from_route(action, &body, false)?;
            set(&found, &edit);
            crate::broadcast::now(&units(&found));
            let level = card(&found).and_then(|c| c.get(&units("alertLevel")).cloned());
            let level = String::from_utf16_lossy(&stringify(&level.unwrap_or(Json::Null)));
            format!("{{\"ok\":true,\"alertLevel\":{level}}}")
        }
        "muted" | "alerted" => {
            let on = body.get(&units(action)) == Some(&Json::Bool(true));
            // One switch at a time, in the order they came, while the level is asked for.
            let _switching = SWITCHING.lock().await;
            let follows = followed(node, &found).await;
            let mem = card(&found).unwrap_or_default();
            let own = session_edits::own_level(&mem);
            if let Some(level) = session_edits::level_after(action == "alerted", own, &follows, on)
            {
                set(&found, &Edit::AlertLevel(level.map(units)));
                crate::broadcast::now(&units(&found));
            }
            "{\"ok\":true}".to_string()
        }
        _ => return None,
    };
    Some(json(answer))
}
