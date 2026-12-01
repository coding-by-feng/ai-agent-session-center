//! For the `handleEvent` comparison (`parity/event-compare.mts`): each stdin line is a state and a list
//! of hooks; prints, after every hook, what it did and every card.
use std::collections::HashMap;
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::session_runtime;
use liteplus_server::session_store::Store;
use liteplus_server::turns::{Check, Outcome, Said};

fn get<'a>(o: &'a Object, k: &str) -> &'a Json {
    o.get(&units(k)).unwrap_or(&Json::Null)
}
fn list(o: &Object, k: &str) -> Vec<Json> {
    match get(o, k) {
        Json::Arr(a) => a.clone(),
        _ => Vec::new(),
    }
}

/// Every read due by `now`, earliest first; the cards it announces.
fn run_due(
    store: &mut Store,
    files: &HashMap<String, Vec<Units>>,
    due: &mut Vec<(f64, usize, Check)>,
    now: f64,
) -> Vec<Json> {
    let mut told = Vec::new();
    loop {
        let first = due.iter().map(|d| d.0).fold(f64::INFINITY, f64::min);
        if first > now {
            return told;
        }
        let Some(at) = due.iter().position(|d| d.0 == first) else {
            return told;
        };
        let (_, n, check) = due.remove(at);
        let said = files.get(&check.path).map(|lines| check.answer(lines));
        match store.read_for(&check, n, said, first) {
            Outcome::Done(id) => told.extend(id.map(Json::Str)),
            Outcome::Again => {
                let wait = check.delays()[n + 1] - check.delays()[n];
                due.push((first + wait as f64, n + 1, check));
            }
        }
    }
}

fn step(
    store: &mut Store,
    files: &mut HashMap<String, Vec<Units>>,
    due: &mut Vec<(f64, usize, Check)>,
    now: &mut f64,
    op: &Units,
    o: &Object,
) -> Vec<Json> {
    let word = |k: &str| match get(o, k) {
        Json::Str(t) => t.clone(),
        _ => Units::new(),
    };
    let path = String::from_utf16_lossy(&word("path"));
    match String::from_utf16_lossy(op).as_str() {
        "write" => {
            let lines = list(o, "lines").into_iter().filter_map(|l| match l {
                Json::Str(l) => Some(l),
                _ => None,
            });
            files.insert(path, lines.collect());
            Vec::new()
        }
        "advance" => {
            if let Json::Num(ms) = get(o, "ms") {
                *now += ms;
            }
            run_due(store, files, due, *now)
        }
        "read" => {
            let lines = files.get(&path).cloned().unwrap_or_default();
            let rollout = |_: &[u16]| Some("/t/r.jsonl".to_string());
            let told = store.read_transcript(&path, rollout, &Said::read(&lines), *now);
            told.into_iter().map(|(id, _)| Json::Str(id)).collect()
        }
        "snapshot" => {
            let id = word("id");
            let reading = session_runtime::from_status_line(get(o, "snapshot"));
            let told = reading.is_some_and(|r| store.apply_status_line(&id, &r));
            told.then_some(Json::Str(id)).into_iter().collect()
        }
        _ => {
            let held = store.resume_after_cancel(&word("id"));
            vec![Json::Bool(held)]
        }
    }
}

fn main() {
    let stdin = std::io::stdin();
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for line in stdin.lock().lines().map_while(Result::ok) {
        let Some(Json::Obj(input)) = parse(&units(&line)) else {
            continue;
        };
        let mut store = Store::default();
        if let Json::Obj(sessions) = get(&input, "sessions") {
            store.load(sessions);
        }
        let live: Vec<Units> = list(&input, "live")
            .into_iter()
            .filter_map(|t| match t {
                Json::Str(t) => Some(t),
                _ => None,
            })
            .collect();
        store.matching.terminal_live = Some(Box::new(move |t| live.iter().any(|l| l == t)));
        store.matching.share_new = *get(&input, "share") == Json::Bool(true);
        store.teams.config = Some(Box::new(|name| {
            let home = std::env::var("HOME").ok()?;
            std::fs::read_to_string(format!("{home}/.claude/teams/{name}/config.json")).ok()
        }));
        let mut now = match get(&input, "now") {
            Json::Num(n) => *n,
            _ => 0.0,
        };
        let mut steps = Vec::new();
        let mut aliases: Vec<(Json, Json)> = Vec::new();
        let mut files: HashMap<String, Vec<Units>> = HashMap::new();
        // The transcript reads still to come: when, which read, for what.
        let mut due: Vec<(f64, usize, Check)> = Vec::new();
        for hook in list(&input, "hooks") {
            let Json::Obj(hook) = hook else { continue };
            if let Json::Str(op) = get(&hook, "op") {
                let mut hook = hook.clone();
                let id = get(&hook, "id").clone();
                let resolved = aliases.iter().find(|a| a.0 == id);
                hook.set(units("id"), resolved.map_or(id, |a| a.1.clone()));
                let told = step(&mut store, &mut files, &mut due, &mut now, op, &hook);
                steps.extend([Json::Arr(told), store.all()]);
                continue;
            }
            let persist = store.handle(&hook, now);
            let matched = match persist.session_id.is_empty() {
                true => Json::Null,
                false => Json::Str(persist.session_id),
            };
            // Node's alias names the hook's own session id.
            aliases.clear();
            let replaced = persist.replaces.map_or(Json::Null, |old| {
                let alias = (Json::Str(old.clone()), get(&hook, "session_id").clone());
                aliases.push(alias);
                Json::Arr(vec![Json::Str(old), get(&hook, "session_id").clone()])
            });
            let gone = persist.removed.into_iter().map(Json::Str).collect();
            steps.push(Json::Arr(vec![
                matched,
                replaced,
                Json::Arr(gone),
                persist.team.unwrap_or(Json::Null),
                Json::Arr({
                    let later = persist.checks.into_iter();
                    due.extend(later.map(|c| (now + c.delays()[0] as f64, 0, c)));
                    run_due(&mut store, &files, &mut due, now)
                }),
            ]));
            steps.push(store.all());
        }
        let _ = writeln!(
            out,
            "{}",
            String::from_utf16_lossy(&stringify(&Json::Arr(steps)))
        );
    }
}
