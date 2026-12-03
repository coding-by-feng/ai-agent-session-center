//! `POST /api/sessions/:id/requests/:requestId/answer` (`server/requestAnswer.ts`): a card answers the request its
//! session waits on. The door types the keys `answer_rules` gives for that request into the session's own terminal,
//! never bytes from the client, a step at a time; clears the request and tells every device. Refused: a bad body,
//! more than thirty answers a minute from one device, a request already answered (or one the agent's spinner shows
//! was answered at the Mac), a remote device that did not say which it is, a request AASC can't answer, and a
//! session with no live terminal.
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use axum::extract::{Request, State};
use axum::response::Response;
use liteplus_jsjson::{Json, Object, units};
use liteplus_server::answer_rules::{self as rules, Keys};

use crate::closing::{error, path_id, resolve};
use crate::native::{STORE, now_ms};
use crate::original::{self, Original};
use crate::terminals;

const WINDOW_MS: f64 = 60_000.0;
/// `BUDGET_SWEEP_SIZE`.
const SWEEP_SIZE: usize = 256;

static BUDGETS: LazyLock<Mutex<HashMap<String, (f64, u32)>>> = LazyLock::new(Default::default);

/// `overBudget`: one more answer in this device's minute; the seconds to wait when it goes over, else 0.
fn over_budget(device: &str) -> u64 {
    let t = now_ms();
    let mut b = BUDGETS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if b.len() > SWEEP_SIZE {
        b.retain(|_, (start, _)| t - *start < WINDOW_MS);
    }
    let Some((start, count)) = b.get(device).copied().filter(|(s, _)| t - s < WINDOW_MS) else {
        b.insert(device.to_string(), (t, 1));
        return 0;
    };
    b.insert(device.to_string(), (start, count + 1));
    if count < rules::ANSWERS_PER_MINUTE {
        return 0;
    }
    (((start + WINDOW_MS - t) / 1000.0).ceil() as u64).max(1)
}

/// `deviceOf`: the paired phone, else the sign-in, else the address; this Mac is one device.
fn device_of(req: &Request, remote: bool) -> String {
    if !remote {
        return "local".into();
    }
    let token = crate::signin::request_token(req.headers(), &req.uri().to_string());
    if let Some(phone) = crate::signin::device_of(token.as_deref()) {
        return format!("phone:{phone}");
    }
    match crate::signin::lineage_of(token.as_deref()) {
        Some(lineage) => format!("signin:{lineage}"),
        None => format!("remote:{}", crate::local::client_ip(req)),
    }
}

fn refuse(status: u16, code: &str, why: &str, extra: Option<(&str, Json)>) -> Response {
    let mut o = Object::default();
    o.set(units("success"), Json::Bool(false));
    o.set(units("error"), Json::Str(units(why)));
    o.set(units("code"), Json::Str(units(code)));
    if let Some((k, v)) = extra {
        o.set(units(k), v);
    }
    error(
        status,
        &String::from_utf16_lossy(&liteplus_jsjson::stringify(&Json::Obj(o))),
    )
}

fn stale() -> Response {
    refuse(409, "stale", "Already answered", None)
}

/// `clearPendingRequest`, then `broadcastSession`.
fn clear(session: &str, request: &str) {
    let id = units(session);
    let cleared = STORE
        .lock()
        .is_ok_and(|mut s| s.clear_pending_request(&id, &units(request)));
    if cleared {
        crate::broadcast::now(&id);
    }
}

/// The card's id, status, terminal and waiting request.
struct Card {
    id: String,
    status: String,
    terminal: Option<String>,
    pending: Option<Object>,
}

fn card_of(asked: &str) -> Option<Card> {
    let id = resolve(asked)?;
    let o = crate::closing::card(&id)?;
    let text = |k: &str| match o.get(&units(k)) {
        Some(Json::Str(t)) if !t.is_empty() => Some(String::from_utf16_lossy(t)),
        _ => None,
    };
    Some(Card {
        status: text("status").unwrap_or_default(),
        terminal: text("terminalId"),
        pending: match o.get(&units("pendingRequest")) {
            Some(Json::Obj(p)) => Some(p.clone()),
            _ => None,
        },
        id,
    })
}

/// `req.params.requestId`.
fn request_id(req: &Request) -> String {
    let path = req.uri().path();
    let part = path.split('/').nth(5).unwrap_or_default();
    liteplus_server::remote_guard::decode(part)
}

fn typed(terminal: String, keys: Keys) {
    match keys {
        Keys::One(k) => terminals::write_input(&terminal, &String::from_utf16_lossy(&k)),
        Keys::Steps(steps) => {
            let steps: Vec<String> = steps.iter().map(|k| String::from_utf16_lossy(k)).collect();
            if let Some(first) = steps.first() {
                terminals::write_input(&terminal, first);
            }
            for (i, step) in steps.into_iter().enumerate().skip(1) {
                let terminal = terminal.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(i as u64 * rules::ANSWER_KEY_GAP_MS))
                        .await;
                    if terminals::exists(&terminal) {
                        terminals::write_input(&terminal, &step);
                    }
                });
            }
        }
    }
}

/// `POST /api/sessions/:id/requests/:requestId/answer`.
pub async fn answer(State(node): State<Original>, req: Request) -> Response {
    if !*terminals::SWITCHED || !crate::local::is_served(&req) {
        return original::proxy(State(node), req).await;
    }
    let Some(asked) = path_id(&req) else {
        return original::proxy(State(node), req).await;
    };
    let remote = crate::local::is_gated_remote(&req);
    let request = request_id(&req);
    let device = device_of(&req, remote);
    let url = req.uri().to_string();
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, 50 * 1024 * 1024).await else {
        return axum::response::IntoResponse::into_response(
            axum::http::StatusCode::PAYLOAD_TOO_LARGE,
        );
    };
    let express = match crate::local::express_body(&parts.headers, &bytes) {
        Ok(b) => b,
        Err(page) => return *page,
    };
    let Some(given) = rules::parse_answer(express.as_ref()) else {
        return error(400, "{\"success\":false,\"error\":\"Invalid answer\"}");
    };
    let Some(card) = card_of(&asked) else {
        return error(404, "{\"success\":false,\"error\":\"Session not found\"}");
    };
    let wait = over_budget(&device);
    if wait > 0 {
        let why = "Too many answers from this device; wait a moment";
        return refuse(
            429,
            "rate_limited",
            why,
            Some(("retryAfter", Json::Num(wait as f64))),
        );
    }
    let gone = matches!(card.status.as_str(), "ended" | "connecting");
    let pending = card
        .pending
        .filter(|p| matches!(p.get(&units("id")), Some(Json::Str(r)) if *r == units(&request)));
    let Some(pending) = pending.filter(|_| !gone) else {
        return stale();
    };
    let live = card.terminal.clone().filter(|t| terminals::exists(t));
    // The spinner says the dialog was answered at the Mac: drop the request for every device.
    let tail = live
        .as_deref()
        .and_then(|t| terminals::output_tail(&units(t)));
    if tail.is_some_and(|t| liteplus_server::screen::agent_busy(&t)) {
        clear(&card.id, &request);
        return stale();
    }
    let client = match remote {
        true => crate::hub::remote_client_id(&parts.headers, &url),
        false => crate::hub::client_id(&parts.headers),
    };
    if remote && client.is_empty() {
        return crate::prompts::not_recognised(&card.id);
    }
    let codex_off = std::env::var("AASC_CODEX_ANSWER_KEYS").is_ok_and(|v| v == "0");
    let Some(keys) = rules::answer_keys(&pending, &given, codex_off) else {
        let why = "AASC can\u{2019}t answer this prompt from here; open the terminal";
        return refuse(422, "unknown_prompt", why, None);
    };
    let truncated = match pending.get(&units("inputTruncated")) {
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(Json::Num(n)) => *n != 0.0,
        Some(Json::Str(s)) => !s.is_empty(),
        Some(_) => true,
    };
    if truncated && matches!(given.choice.as_str(), "allow_once" | "allow_always") {
        let why = "This request is too long to show in full; open the terminal to allow it";
        return refuse(422, "input_truncated", why, None);
    }
    let Some(terminal) = live else {
        return refuse(409, "no_terminal", "The session has no live terminal", None);
    };
    crate::hub::note(&units(&card.id), &client, true);
    typed(terminal, keys);
    clear(&card.id, &request);
    error(202, "{\"success\":true,\"data\":{\"accepted\":true}}")
}

/// `POST /api/sessions/:id/interrupt` and `/keys` (`sessionInterruptRouter.ts`, `sessionKeysRouter.ts`): a central's,
/// on this Mac only. A remote caller the gate let through gets their 403 after Express's JSON parse; this Mac's call
/// is still the original's.
pub async fn mac_only(State(node): State<Original>, req: Request) -> Response {
    if !crate::local::is_gated_remote(&req) {
        return original::proxy(State(node), req).await;
    }
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, 50 * 1024 * 1024).await else {
        return axum::response::IntoResponse::into_response(
            axum::http::StatusCode::PAYLOAD_TOO_LARGE,
        );
    };
    if let Err(page) = crate::local::express_body(&parts.headers, &bytes) {
        return *page;
    }
    error(403, "{\"ok\":false,\"error\":\"This Mac only\"}")
}
