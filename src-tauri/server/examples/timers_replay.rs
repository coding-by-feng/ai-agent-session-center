//! For the timers comparison (`parity/timers-compare.mts`): each stdin line is one card set and what
//! runs on it (`screen`, `tick`, `fire` or `dead`); prints the cards after it and what was announced.
use std::collections::HashMap;
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::dialog_close::strip_replies;
use liteplus_server::discovery;
use liteplus_server::screen;
use liteplus_server::session_store::Store;

fn get<'a>(o: &'a Object, k: &str) -> &'a Json {
    o.get(&units(k)).unwrap_or(&Json::Null)
}
fn strings(o: &Object, k: &str) -> Vec<Units> {
    match get(o, k) {
        Json::Arr(a) => a
            .iter()
            .filter_map(|j| match j {
                Json::Str(t) => Some(t.clone()),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}
fn number(o: &Object, k: &str) -> f64 {
    match get(o, k) {
        Json::Num(n) => *n,
        _ => 0.0,
    }
}

fn run(input: &Object) -> Json {
    let kind = match get(input, "kind") {
        Json::Str(t) => String::from_utf16_lossy(t),
        _ => String::new(),
    };
    if kind == "screen" {
        let Json::Str(t) = get(input, "text") else {
            return Json::Null;
        };
        let t = String::from_utf16_lossy(t);
        let closed = screen::dialog_closed_and_busy(&t);
        return Json::Arr(vec![
            Json::Bool(screen::agent_busy(&t)),
            Json::Bool(closed),
            Json::Str(units(&screen::strip_ansi(&t))),
            Json::Str(units(&strip_replies(&t))),
        ]);
    }
    if kind == "args" {
        let Json::Str(t) = get(input, "text") else {
            return Json::Null;
        };
        let t = String::from_utf16_lossy(t);
        let flag = |v: Option<String>| v.map_or(Json::Null, |v| Json::Str(units(&v)));
        return Json::Arr(vec![
            Json::Bool(discovery::is_interactive_claude(&t)),
            flag(discovery::name_flag(&t)),
            flag(discovery::model_flag(&t)),
        ]);
    }
    let mut store = Store::default();
    if let Json::Obj(sessions) = get(input, "sessions") {
        store.load(sessions);
    }
    let mut tails: HashMap<Units, String> = HashMap::new();
    let mut printed: HashMap<Units, f64> = HashMap::new();
    if let Json::Obj(all) = get(input, "terminals") {
        for k in ["term-1", "term-2", "term-3"] {
            let Json::Obj(t) = get(all, k) else { continue };
            if let Json::Str(text) = get(t, "tail") {
                tails.insert(units(k), String::from_utf16_lossy(text));
            }
            if let Json::Num(at) = get(t, "printed") {
                printed.insert(units(k), *at);
            }
        }
    }
    store.output_tail = Some(Box::new(move |t| tails.get(t).cloned()));
    store.last_output = Some(Box::new(move |t| printed.get(t).copied()));
    let now = number(input, "now");
    let told = match kind.as_str() {
        "tick" => store.tick(now).into_iter().map(Json::Str).collect(),
        "fire" => {
            let id = strings(input, "armed").remove(0);
            store.arm_approval(id, now);
            store
                .fire_approval_timers(now)
                .into_iter()
                .map(Json::Str)
                .collect()
        }
        "found" => {
            if let Json::Obj(pids) = get(input, "pids") {
                for (k, v) in pids.iter() {
                    if let (Ok(pid), Json::Str(id)) = (String::from_utf16_lossy(&k).parse(), v) {
                        store.matching.pid_to_session.insert(pid, id.clone());
                    }
                }
            }
            store.matching.share_new = get(input, "share") == &Json::Bool(true);
            let word = |k: &str| match get(input, k) {
                Json::Str(t) => Some(String::from_utf16_lossy(t)),
                _ => None,
            };
            let mut tracked: Vec<i64> = store.tracked_pids().into_iter().collect();
            tracked.sort();
            let proc = discovery::Found {
                pid: number(input, "pid") as i64,
                tty: word("tty").unwrap_or_default(),
                cwd: word("cwd").unwrap_or_default(),
                name: word("name"),
                model: word("model"),
            };
            let owner = word("owner").map(|t| units(&t));
            let mut told = store.register_found(&proc, owner.as_ref(), now);
            told.extend(store.reconcile_found());
            let mut out: Vec<Json> = told
                .into_iter()
                .map(|t| match t {
                    discovery::Told::Updated(id) => Json::Arr(vec![Json::Str(id)]),
                    discovery::Told::Removed(id) => Json::Str(id),
                })
                .collect();
            let nums =
                |v: Vec<i64>| Json::Arr(v.into_iter().map(|p| Json::Num(p as f64)).collect());
            out.push(nums(tracked));
            let mut pids: Vec<_> = store.matching.pid_to_session.iter().collect();
            pids.sort();
            for (pid, id) in pids {
                out.push(Json::Arr(vec![
                    Json::Num(*pid as f64),
                    Json::Str(id.clone()),
                ]));
            }
            out
        }
        "answer" => {
            for id in strings(input, "held") {
                store.under_dialog.insert(id, Json::Null);
            }
            let terminal = strings(input, "armed").remove(0);
            let awaited = Json::Bool(store.awaiting_answer(&terminal));
            let mut told = vec![awaited];
            told.extend(store.release_answered(&terminal).map(Json::Str));
            for id in strings(input, "held") {
                told.push(Json::Bool(store.under_dialog.contains_key(&id)));
            }
            told
        }
        _ => {
            for id in strings(input, "linked") {
                store.matching.linked.insert(id.clone(), id);
            }
            let alive = number(input, "alive") as i64;
            let ended = store.end_dead(now, |p| p == alive);
            ended.into_iter().map(Json::Obj).collect()
        }
    };
    Json::Arr(vec![store.all(), Json::Arr(told)])
}

fn main() {
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Some(Json::Obj(input)) = parse(&units(&line)) else {
            continue;
        };
        let text = String::from_utf16_lossy(&stringify(&run(&input)));
        let _ = writeln!(out, "{text}");
    }
}
