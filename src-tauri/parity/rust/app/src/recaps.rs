//! Switched mode's `recap` (the peek's Summary) and `summarize` for Rust-owned cards and plainly local
//! requests. Both run `claude -p` with no tools and no MCP servers, off the async threads.
use std::collections::HashSet;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, Units, parse, stringify, units};
use liteplus_server::claude_print::{self, Failed};
use liteplus_server::db::Val;
use liteplus_server::recap;

use crate::closing::{card, error, json_text, path_id, resolve};
use crate::native::{DB, STORE, json, now_ms};
use crate::original::{self, Original};

const MAX_BODY: usize = 51 * 1024 * 1024;
const MAX_RECAPS: usize = 2;
const MAX_SUMMARIES: usize = 2;
const DEFAULT_TEMPLATE: &str = "Summarize this Claude Code session in detail.";

static RECAPS: Mutex<Option<HashSet<String>>> = Mutex::new(None);
static SUMMARIES: AtomicUsize = AtomicUsize::new(0);

fn refuse(status: u16, why: &str) -> Response {
    let mut o = Object::default();
    o.set(units("success"), Json::Bool(false));
    o.set(units("error"), Json::Str(units(why)));
    error(status, &String::from_utf16_lossy(&stringify(&Json::Obj(o))))
}

async fn ask(prompt: Units) -> Result<Units, Failed> {
    let prompt = String::from_utf16_lossy(&prompt);
    match tokio::task::spawn_blocking(move || claude_print::summarize(prompt)).await {
        Ok(answer) => answer.map(|a| units(&a)),
        Err(_) => Err(Failed::Other),
    }
}

/// The recap a card carries while one is made and after.
struct Recap {
    state: &'static str,
    text: Option<Json>,
    error: Option<&'static str>,
    prompt_at: Json,
}

/// `setSessionRecap`: by the id asked for; a card re-keyed or removed meanwhile keeps none.
fn set_recap(id: &str, recap: Recap) {
    let mut o = Object::default();
    o.set(units("state"), Json::Str(units(recap.state)));
    if let Some(text) = recap.text {
        o.set(units("text"), text);
    }
    if let Some(why) = recap.error {
        o.set(units("error"), Json::Str(units(why)));
    }
    o.set(units("at"), Json::Num(now_ms()));
    o.set(units("promptAt"), recap.prompt_at);
    let id = units(id);
    let set = STORE.lock().is_ok_and(|mut s| match s.get_mut(&id) {
        Some(card) => {
            card.set(units("recap"), Json::Obj(o));
            true
        }
        None => false,
    });
    if set {
        crate::broadcast::now(&id);
    }
}

/// `POST /api/sessions/:id/recap`: 202 at once, the answer arrives on the card.
pub async fn recap(State(node): State<Original>, req: Request) -> Response {
    let asked = path_id(&req).filter(|_| crate::closing::served(&req));
    let found = asked.and_then(|a| Some((card(&resolve(&a)?)?, a)));
    let Some((mem, asked)) = found else {
        return original::proxy(State(node), req).await;
    };
    const STARTED: &str = "{\"ok\":true,\"state\":\"running\"}";
    let Ok(mut guard) = RECAPS.lock() else {
        return refuse(500, "Internal server error");
    };
    let running = guard.get_or_insert_default();
    if running.contains(&asked) {
        return error(202, STARTED);
    }
    let Some((text, newest)) = recap::input(&mem) else {
        return refuse(
            400,
            "Nothing to summarize yet: no prompt has been typed in this session.",
        );
    };
    if running.len() >= MAX_RECAPS {
        return refuse(
            429,
            "Two summaries are already being made. Try again in a moment.",
        );
    }
    running.insert(asked.clone());
    drop(guard);
    let previous = match mem.get(&units("recap")) {
        Some(Json::Obj(r)) => match r.get(&units("text")) {
            Some(Json::Str(t)) if !t.is_empty() => Some((
                Json::Str(t.clone()),
                r.get(&units("promptAt")).cloned().unwrap_or(Json::Null),
            )),
            _ => None,
        },
        _ => None,
    };
    let (kept, kept_at) = match previous {
        Some((text, at)) => (Some(text), at),
        None => (None, newest.clone()),
    };
    set_recap(
        &asked,
        Recap {
            state: "running",
            text: kept.clone(),
            error: None,
            prompt_at: kept_at.clone(),
        },
    );
    tokio::spawn(async move {
        let prompt = [
            units(recap::INSTRUCTION),
            units("\n\n--- SESSION ---\n"),
            text,
        ]
        .concat();
        let failed = |why| Recap {
            state: "error",
            text: kept.clone(),
            error: Some(why),
            prompt_at: kept_at.clone(),
        };
        let made = match ask(prompt).await.map(|a| recap::clean(&a)) {
            Ok(text) if text.is_empty() => failed("the summarizer gave no answer"),
            Ok(text) => Recap {
                state: "done",
                text: Some(Json::Str(text)),
                error: None,
                prompt_at: newest.clone(),
            },
            Err(Failed::NotInstalled) => {
                failed("the Claude CLI isn\u{2019}t installed on this Mac")
            }
            Err(Failed::TooLong) => failed("the summarizer took too long"),
            Err(Failed::Other) => failed("the summarizer failed"),
        };
        set_recap(&asked, made);
        if let Ok(mut running) = RECAPS.lock()
            && let Some(running) = running.as_mut()
        {
            running.remove(&asked);
        }
    });
    error(202, STARTED)
}

/// A summarize slot, given back when dropped.
struct Slot;
impl Slot {
    fn take() -> Option<Slot> {
        let free = |n| (n < MAX_SUMMARIES).then_some(n + 1);
        SUMMARIES
            .try_update(Ordering::SeqCst, Ordering::SeqCst, free)
            .ok()
            .map(|_| Slot)
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        SUMMARIES.fetch_sub(1, Ordering::SeqCst);
    }
}

/// The prompt, or `None` for a body Node refuses.
fn summary_prompt(body: &Object, central: bool) -> Option<Units> {
    let opt = |key: &str, max: usize| match body.get(&units(key)) {
        None => Some(None),
        Some(Json::Str(t)) if t.len() <= max => Some(Some(t.clone())),
        _ => None,
    };
    let context = opt("context", usize::MAX)??;
    let template = opt("promptTemplate", usize::MAX)?.filter(|t| !t.is_empty());
    let custom = opt("custom_prompt", 10_000)?.filter(|t| !t.is_empty());
    let default = || units(DEFAULT_TEMPLATE);
    let head = match (central, custom) {
        (true, Some(c)) => [default(), units("\n\nThe summary should also cover: "), c].concat(),
        (true, None) => default(),
        (false, custom) => custom.or(template).unwrap_or_else(default),
    };
    let made = [
        head,
        units("\n\n--- SESSION TRANSCRIPT ---\n"),
        context.clone(),
    ]
    .concat();
    (!context.is_empty()).then_some(made)
}

/// `POST /api/sessions/:id/summarize`: keeps the summary on the card and archives it.
pub async fn summarize(State(node): State<Original>, req: Request) -> Response {
    let asked = path_id(&req).filter(|a| crate::closing::served(&req) && resolve(a).is_some());
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return axum::http::StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let proxied = || Request::from_parts(parts.clone(), Body::from(bytes.clone()));
    let Some(asked) = asked else {
        return original::proxy(State(node), proxied()).await;
    };
    let Some(_slot) = Slot::take() else {
        return refuse(429, "Too many concurrent summarize requests (max 2)");
    };
    let client = parts.headers.get("x-aasc-client-id");
    let central = client.is_some_and(|v| v.as_bytes().starts_with(b"mcp:"));
    let prompt = match json_text(&parts.headers, &bytes).and_then(|t| parse(&units(t))) {
        Some(Json::Obj(o)) => summary_prompt(&o, central),
        _ => None,
    };
    let Some(prompt) = prompt else {
        return original::proxy(State(node), proxied()).await;
    };
    let Ok(summary) = ask(prompt).await else {
        return refuse(500, "Summarize failed");
    };
    keep(&asked, &summary);
    let mut o = Object::default();
    o.set(units("ok"), Json::Bool(true));
    o.set(units("summary"), Json::Str(summary));
    json(String::from_utf16_lossy(&stringify(&Json::Obj(o))))
}

/// `setSummary` (by the id asked for) and `archiveSession` (aliases followed). No update is sent.
fn keep(asked: &str, summary: &Units) {
    let resolved = resolve(asked);
    let mut named = false;
    if let Ok(mut s) = STORE.lock() {
        if let Some(card) = s.get_mut(&units(asked)) {
            card.set(units("summary"), Json::Str(summary.clone()));
            named = true;
        }
        if let Some(card) = resolved.as_ref().and_then(|id| s.get_mut(&units(id))) {
            card.set(units("archived"), Json::Num(1.0));
        }
    }
    let Some(Ok(db)) = DB.as_ref().map(|d| d.lock()) else {
        return;
    };
    if named {
        let args = [
            Val::Text(String::from_utf16_lossy(summary)),
            Val::Text(asked.into()),
        ];
        let _ = db.run("UPDATE sessions SET summary = ? WHERE id = ?", &args);
    }
    if let Some(id) = resolved {
        let args = [Val::Num(1.0), Val::Text(id)];
        let _ = db.run("UPDATE sessions SET archived = ? WHERE id = ?", &args);
    }
}
