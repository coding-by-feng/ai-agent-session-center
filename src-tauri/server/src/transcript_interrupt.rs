//! `server/transcriptInterrupt.ts` (without the file read): did the user cancel the last turn?
//! Esc fires no hook, so the transcript's interrupt marker ends the turn.
use crate::iso_date;
use liteplus_jsjson::{parse, units, Json, Units};

pub const TYPED_PROMPT_MARKER_MS: f64 = 300.0;
const DECLINED_TOOL_MARKER: &str = "[Request interrupted by user for tool use]";
const MARKERS: [&str; 2] = ["[Request interrupted by user]", DECLINED_TOOL_MARKER];

#[derive(Debug, PartialEq)]
pub struct StoppedTurn {
    pub turn_id: Option<Units>,
    pub at: Option<f64>,
    pub rejected_tool_use_ids: Vec<Units>,
}

/// One transcript line: an object (or array: no fields) per `JSON.parse`, else `None`.
fn entry(raw: &[u16]) -> Option<Json> {
    parse(trim(raw)).filter(|e| matches!(e, Json::Obj(_) | Json::Arr(_)))
}

fn trim(u: &[u16]) -> &[u16] {
    let space = |c: &u16| {
        matches!(*c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A)
            || matches!(*c, 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
    };
    let start = u.iter().position(|c| !space(c)).unwrap_or(u.len());
    let end = u.iter().rposition(|c| !space(c)).map_or(start, |e| e + 1);
    &u[start..end]
}

fn get<'a>(e: &'a Json, key: &str) -> Option<&'a Json> {
    if let Json::Obj(o) = e {
        o.get(&units(key))
    } else {
        None
    }
}
fn is(e: &Json, key: &str, value: &Json) -> bool {
    get(e, key) == Some(value)
}
fn is_str(e: &Json, key: &str, value: &str) -> bool {
    is(e, key, &Json::Str(units(value)))
}
fn id_of(v: Option<&Json>) -> Option<Units> {
    match v {
        Some(Json::Str(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}
fn content(e: &Json) -> Option<&Json> {
    get(e, "message").and_then(|m| get(m, "content"))
}
fn time_of(e: &Json) -> Option<f64> {
    match get(e, "timestamp") {
        Some(Json::Str(s)) => iso_date::parse(&String::from_utf16(s).ok()?),
        _ => None,
    }
}

fn only_text(content: Option<&Json>) -> Option<&Units> {
    match content? {
        Json::Str(s) => Some(s),
        Json::Arr(a) if a.len() == 1 && is_str(&a[0], "type", "text") => match get(&a[0], "text") {
            Some(Json::Str(s)) => Some(s),
            _ => None,
        },
        _ => None,
    }
}

fn text_is(e: &Json, texts: &[&str]) -> bool {
    only_text(content(e)).is_some_and(|t| texts.iter().any(|m| trim(t) == units(m)))
}

fn is_interrupt(e: &Json) -> bool {
    !is(e, "interruptedByShutdown", &Json::Bool(true))
        && (id_of(get(e, "interruptedMessageId")).is_some() || text_is(e, &MARKERS))
}

fn is_main_user(e: &Json) -> bool {
    let flag = |k| is(e, k, &Json::Bool(true));
    is_str(e, "type", "user") && !flag("isMeta") && !flag("isSidechain")
}

fn is_typed(e: &Json) -> bool {
    match content(e) {
        Some(Json::Str(_)) => true,
        Some(Json::Arr(a)) => !a.iter().any(|b| is_str(b, "type", "tool_result")),
        _ => false,
    }
}

/// Was the turn `prompt_id` (or, with none, the latest turn) cancelled by the user?
pub fn turn_was_interrupted(lines: &[Units], prompt_id: Option<&[u16]>) -> bool {
    let prompt_id = prompt_id.filter(|p| !p.is_empty());
    for e in lines.iter().rev().filter_map(|l| entry(l)) {
        if !is_main_user(&e) {
            continue;
        }
        let Some(p) = prompt_id else {
            return is_interrupt(&e);
        };
        match get(&e, "promptId") {
            Some(Json::Str(id)) if id.as_slice() != p => return false,
            Some(Json::Str(_)) if is_interrupt(&e) => return true,
            _ => {}
        }
    }
    false
}

/// The turn the latest stop marker ended, if the transcript ends on one.
pub fn stopped_turn(lines: &[Units]) -> Option<StoppedTurn> {
    let entries: Vec<Option<Json>> = lines.iter().map(|l| entry(l)).collect();
    for (i, e) in entries.iter().enumerate().rev() {
        let Some(e) = e else { continue };
        if is_str(e, "type", "event_msg") {
            let payload = get(e, "payload");
            let kind = |k: &str| payload.is_some_and(|p| is_str(p, "type", k));
            if kind("turn_aborted") {
                let interrupted = payload.is_some_and(|p| is_str(p, "reason", "interrupted"));
                let turn_id = id_of(payload.and_then(|p| get(p, "turn_id")));
                return interrupted.then_some(StoppedTurn {
                    turn_id,
                    at: None,
                    rejected_tool_use_ids: Vec::new(),
                });
            }
            if kind("task_started") || kind("task_complete") {
                return None;
            }
            continue;
        }
        if !is_main_user(e) {
            continue;
        }
        if !is_interrupt(e) {
            return None;
        }
        let turn_id = id_of(get(e, "promptId"));
        if turn_id
            .as_ref()
            .is_some_and(|t| typed_prompt_marker(&entries, i, t, e))
        {
            return None;
        }
        let rejected_tool_use_ids = rejected_calls_before(&entries, i, e, turn_id.as_ref());
        return Some(StoppedTurn {
            turn_id,
            at: time_of(e),
            rejected_tool_use_ids,
        });
    }
    None
}

fn before(entries: &[Option<Json>], index: usize) -> impl Iterator<Item = (usize, &Json)> {
    entries[..index]
        .iter()
        .enumerate()
        .rev()
        .filter_map(|(i, e)| e.as_ref().map(|e| (i, e)))
}

fn rejected_calls_before(
    entries: &[Option<Json>],
    index: usize,
    marker: &Json,
    turn: Option<&Units>,
) -> Vec<Units> {
    let mut ids = Vec::new();
    if !text_is(marker, &[DECLINED_TOOL_MARKER]) {
        return ids;
    }
    for (_, e) in before(entries, index) {
        if is(e, "isSidechain", &Json::Bool(true)) {
            continue;
        }
        if is_str(e, "type", "assistant") {
            break;
        }
        if !is_main_user(e) {
            continue;
        }
        let Some(Json::Arr(blocks)) = content(e) else {
            break;
        };
        if is_typed(e) || id_of(get(e, "promptId")).as_ref() != turn {
            break;
        }
        let rejected =
            |b: &&Json| is_str(b, "type", "tool_result") && is(b, "is_error", &Json::Bool(true));
        ids.extend(
            blocks
                .iter()
                .filter(rejected)
                .filter_map(|b| id_of(get(b, "tool_use_id"))),
        );
    }
    ids
}

fn typed_prompt_marker(
    entries: &[Option<Json>],
    index: usize,
    turn: &Units,
    marker: &Json,
) -> bool {
    turn_before(entries, index).is_some_and(|t| t != *turn)
        || follows_own_prompt(entries, index, turn, time_of(marker))
        || interrupts_another_turn(
            entries,
            index,
            turn,
            id_of(get(marker, "interruptedMessageId")),
        )
}

fn turn_before(entries: &[Option<Json>], index: usize) -> Option<Units> {
    let (_, e) = before(entries, index).find(|(_, e)| is_main_user(e) && !is_interrupt(e))?;
    id_of(get(e, "promptId"))
}

fn follows_own_prompt(
    entries: &[Option<Json>],
    index: usize,
    turn: &Units,
    marker_at: Option<f64>,
) -> bool {
    let Some(marker_at) = marker_at else {
        return false;
    };
    for (_, e) in before(entries, index).filter(|(_, e)| is_main_user(e) && !is_interrupt(e)) {
        if get(e, "promptId") != Some(&Json::Str(turn.clone())) {
            return false;
        }
        if is_typed(e) {
            return time_of(e).is_some_and(|at| marker_at - at <= TYPED_PROMPT_MARKER_MS);
        }
    }
    false
}

fn interrupts_another_turn(
    entries: &[Option<Json>],
    index: usize,
    turn: &Units,
    message: Option<Units>,
) -> bool {
    let Some(message) = message else { return false };
    let mine = |e: &&Json| {
        let id = get(e, "message").and_then(|m| get(m, "id"));
        is_str(e, "type", "assistant")
            && !is(e, "isSidechain", &Json::Bool(true))
            && id == Some(&Json::Str(message.clone()))
    };
    let Some((i, _)) = before(entries, index).find(|(_, e)| mine(e)) else {
        return false;
    };
    turn_before(entries, i).is_some_and(|t| t != *turn)
}
