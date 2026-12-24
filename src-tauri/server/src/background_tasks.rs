//! `server/backgroundTasks.ts` and the Stop counts in `sessionStore.ts`.
use std::collections::HashMap;

use liteplus_jsjson::{number_to_string, units, Json, Object, Units};

pub const BACKGROUND_TASKS_KEEP: usize = 50;
const FINISHED: [&str; 8] = [
    "completed",
    "failed",
    "killed",
    "stopped",
    "cancelled",
    "canceled",
    "done",
    "exited",
];
const NON_SHELL: [&str; 2] = ["subagent", "teammate"];

fn is_space(c: u16) -> bool {
    matches!(c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A)
        || matches!(c, 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

/// `text(v, cap)`: a trimmed, capped non-empty string, else `None`.
fn text(v: Option<&Json>, cap: usize) -> Option<Units> {
    let Some(Json::Str(t)) = v else { return None };
    let start = t.iter().position(|c| !is_space(*c))?;
    let end = t
        .iter()
        .rposition(|c| !is_space(*c))
        .map_or(start, |e| e + 1);
    Some(t[start..end].iter().take(cap).copied().collect())
}

/// `String(v ?? '')` for the values a task field holds.
fn js_string(v: Option<&Json>) -> String {
    match v {
        None | Some(Json::Null) => String::new(),
        Some(Json::Str(t)) => String::from_utf16_lossy(t),
        Some(Json::Num(n)) => number_to_string(*n),
        Some(Json::Bool(b)) => b.to_string(),
        Some(_) => "[object Object]".into(), // arrays join in JS: no recorded case
    }
}

fn get<'a>(o: &'a Object, k: &str) -> Option<&'a Json> {
    o.get(&units(k))
}

/// `(subagentCount, backgroundTaskCount)` from a Stop's `background_tasks` array.
pub fn counts(raw: &[Json]) -> (usize, usize) {
    let tasks = || {
        raw.iter()
            .filter_map(|t| if let Json::Obj(t) = t { Some(t) } else { None })
    };
    let subagents = tasks()
        .filter(|t| get(t, "type") == Some(&Json::Str(units("subagent"))))
        .count();
    let shells = tasks()
        .filter(|t| !NON_SHELL.contains(&js_string(get(t, "type")).as_str()))
        .filter(|t| !FINISHED.contains(&js_string(get(t, "status")).as_str()))
        .count();
    (subagents, shells)
}

/// `toBackgroundTasks(raw, prev, now)`.
pub fn to_background_tasks(raw: &[Json], prev: Option<&Json>, now: f64) -> Json {
    let mut seen: HashMap<Units, Json> = HashMap::new();
    if let Some(Json::Obj(p)) = prev {
        if let Some(Json::Arr(items)) = get(p, "items") {
            for item in items
                .iter()
                .filter_map(|i| if let Json::Obj(i) = i { Some(i) } else { None })
            {
                if let (Some(Json::Str(id)), Some(at)) = (get(item, "id"), get(item, "firstSeenAt"))
                {
                    seen.insert(id.clone(), at.clone());
                }
            }
        }
    }
    let mut all = Vec::new();
    for e in raw
        .iter()
        .filter_map(|t| if let Json::Obj(t) = t { Some(t) } else { None })
    {
        let Some(id) = text(get(e, "id"), 64) else {
            continue;
        };
        let kind = text(get(e, "type"), 32).unwrap_or_else(|| units("unknown"));
        let status = text(get(e, "status"), 32).unwrap_or_default();
        let shell = kind == units("shell");
        let mut item = Object::default();
        item.set(units("id"), Json::Str(id.clone()));
        item.set(units("type"), Json::Str(kind));
        item.set(units("status"), Json::Str(status));
        item.set(
            units("description"),
            text(get(e, "description"), 160).map_or(Json::Null, Json::Str),
        );
        let command = if shell {
            text(get(e, "command"), 500)
        } else {
            None
        };
        item.set(units("command"), command.map_or(Json::Null, Json::Str));
        item.set(
            units("firstSeenAt"),
            seen.get(&id).cloned().unwrap_or(Json::Num(now)),
        );
        all.push((shell, item));
    }
    let finished = |i: &Object| matches!(get(i, "status"), Some(Json::Str(s)) if FINISHED.contains(&String::from_utf16_lossy(s).as_str()));
    let shells: Vec<&Object> = all.iter().filter(|(s, _)| *s).map(|(_, i)| i).collect();
    let others: Vec<&Object> = all.iter().filter(|(s, _)| !*s).map(|(_, i)| i).collect();
    let active = shells.iter().filter(|i| !finished(i)).count();
    let items = shells
        .iter()
        .chain(others.iter())
        .take(BACKGROUND_TASKS_KEEP)
        .map(|i| Json::Obj((*i).clone()))
        .collect();
    let mut out = Object::default();
    out.set(units("items"), Json::Arr(items));
    out.set(units("agents"), Json::Num(others.len() as f64));
    out.set(units("shells"), Json::Num(shells.len() as f64));
    out.set(units("activeShells"), Json::Num(active as f64));
    out.set(units("at"), Json::Num(now));
    Json::Obj(out)
}
