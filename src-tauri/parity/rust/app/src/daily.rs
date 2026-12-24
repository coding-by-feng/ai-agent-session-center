//! The daily review (`GET /api/daily-review?day=`, `POST /api/daily-review/:day/summary`), host only
//! (`requireLocalForHistory`). Rust answers the read for a plainly local request from its history
//! and room mirror. The summary is still written by the original (`claude -p`); while it runs, Rust
//! marks the day as being summarized, and an accepted summary is saved to the Rust history too.
use std::sync::Mutex;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, Units, parse, stringify, units};
use liteplus_server::daily_review::{self as d, Stored};

use crate::native::{DB, json};
use crate::original::{self, Original};

const BAD_DAY: &str = "Pick a day as YYYY-MM-DD.";

/// The day a summary is being written for (`running`), as far as this front door has seen.
static RUNNING: Mutex<Option<String>> = Mutex::new(None);

/// `typeof req.query.day === 'string' ? req.query.day : ''` with Express 5's simple query parser:
/// a repeated `day` is an array, so ''.
fn day_param(query: Option<&str>) -> String {
    let values: Vec<String> = query
        .unwrap_or("")
        .split('&')
        .filter_map(|pair| {
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            let decode = |s: &str| {
                percent_encoding::percent_decode_str(&s.replace('+', " "))
                    .decode_utf8_lossy()
                    .into_owned()
            };
            (decode(k) == "day").then(|| decode(v))
        })
        .collect();
    if values.len() == 1 {
        values[0].clone()
    } else {
        String::new()
    }
}

/// `roomOf`: the mirror's raw ids, then the same rooms mapped to current ids; the first name wins.
fn room_of() -> impl Fn(&Units) -> Option<Units> {
    let raw = crate::rooms::MIRROR
        .lock()
        .map(|mut m| m.get().0)
        .unwrap_or_default();
    let (current, _) = crate::rooms::current_local();
    let mut by_id: Vec<(Units, Units)> = Vec::new();
    for rooms in [&raw, &current] {
        for room in rooms.iter() {
            let Json::Obj(room) = room else { continue };
            let name = match room.get(&units("name")) {
                Some(Json::Str(n)) => n.clone(),
                _ => continue,
            };
            if let Some(Json::Arr(ids)) = room.get(&units("sessionIds")) {
                for id in ids {
                    if let Json::Str(id) = id
                        && !by_id.iter().any(|(k, _)| k == id)
                    {
                        by_id.push((id.clone(), name.clone()));
                    }
                }
            }
        }
    }
    move |id: &Units| by_id.iter().find(|(k, _)| k == id).map(|(_, n)| n.clone())
}

/// The grouped day (`grouped`), or None for a day that is not YYYY-MM-DD.
fn grouped(day: &str) -> Option<Object> {
    let (from, to) = d::day_bounds(day)?;
    let rows = DB
        .as_ref()
        .and_then(|db| db.lock().ok())
        .map(|db| d::typed_prompts(&db, from, to))
        .unwrap_or_default();
    Some(d::build(day, &rows, &room_of()))
}

fn error(status: StatusCode, msg: &str) -> Response {
    let mut o = Object::default();
    o.set(units("success"), Json::Bool(false));
    o.set(units("error"), Json::Str(units(msg)));
    let mut res = json(String::from_utf16_lossy(&stringify(&Json::Obj(o))));
    *res.status_mut() = status;
    res
}

pub async fn read(State(node): State<Original>, req: Request) -> Response {
    if !crate::local::is_plain_local(&req) || DB.is_none() {
        return original::proxy(State(node), req).await;
    }
    let day = day_param(req.uri().query());
    let Some(review) = grouped(&day) else {
        return error(StatusCode::BAD_REQUEST, BAD_DAY);
    };
    let kept = DB
        .as_ref()
        .and_then(|db| db.lock().ok())
        .and_then(|db| d::get_summary(&db, &day));
    let summarizing = RUNNING
        .lock()
        .is_ok_and(|r| r.as_deref() == Some(day.as_str()));
    json(String::from_utf16_lossy(&stringify(&Json::Obj(d::answer(
        &review,
        kept.as_ref(),
        summarizing,
    )))))
}

/// A day's summary is being written, until this goes (also when its asker left).
struct Running;
impl Drop for Running {
    fn drop(&mut self) {
        if let Ok(mut r) = RUNNING.lock() {
            *r = None;
        }
    }
}

pub async fn summarize(State(node): State<Original>, req: Request) -> Response {
    let day = req
        .uri()
        .path()
        .split('/')
        .nth(3)
        .and_then(|s| percent_encoding::percent_decode_str(s).decode_utf8().ok())
        .map(|s| s.into_owned())
        .unwrap_or_default();
    let local = crate::local::is_plain_local(&req);
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, 51 * 1024 * 1024).await else {
        return (StatusCode::PAYLOAD_TOO_LARGE, "payload too large").into_response();
    };
    // `summarize` starts writing only for a real day with prompts, when none is being written.
    let review = if DB.is_some() { grouped(&day) } else { None };
    let typed = review
        .as_ref()
        .is_some_and(|r| matches!(r.get(&units("promptCount")), Some(Json::Num(n)) if *n > 0.0));
    // Plainly local: Node would answer any other sender whether it may first.
    let mine = typed
        && local
        && RUNNING.lock().is_ok_and(|mut r| {
            let free = r.is_none();
            if free {
                *r = Some(day.clone());
            }
            free
        });
    let running = mine.then_some(Running);
    let res = original::proxy(State(node), Request::from_parts(parts, Body::from(bytes))).await;
    drop(running);
    if !res.status().is_success() {
        return res;
    }
    let Some(review) = review else { return res };
    let (head, body) = res.into_parts();
    let Ok(bytes) = crate::gate::read(body, 64 * 1024 * 1024).await else {
        return (StatusCode::BAD_GATEWAY, "unreadable answer").into_response();
    };
    let answer = std::str::from_utf8(&bytes)
        .ok()
        .and_then(|t| parse(&units(t)));
    if let Some(Json::Obj(a)) = answer
        && let Some(Json::Obj(s)) = a.get(&units("summary"))
        && let (Some(Json::Str(text)), Some(Json::Str(model)), Some(Json::Num(at))) = (
            s.get(&units("text")),
            s.get(&units("model")),
            s.get(&units("generatedAt")),
        )
        && let Some(Ok(db)) = DB.as_ref().map(|db| db.lock())
    {
        let num = |k: &str| match review.get(&units(k)) {
            Some(Json::Num(n)) => *n,
            _ => 0.0,
        };
        let _ = d::save_summary(
            &db,
            &Stored {
                day: day.clone(),
                summary: text.clone(),
                model: model.clone(),
                prompt_count: num("promptCount"),
                session_count: num("sessionCount"),
                fingerprint: d::fingerprint(&review),
                generated_at: *at,
            },
        );
    }
    Response::from_parts(head, Body::from(bytes))
}
