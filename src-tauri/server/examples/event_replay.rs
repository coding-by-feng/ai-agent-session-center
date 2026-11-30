//! For the `handleEvent` comparison (`parity/event-compare.mts`): each stdin line is a state and a list
//! of hooks; prints, after every hook, what it did and every card.
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::session_store::Store;

fn get<'a>(o: &'a Object, k: &str) -> &'a Json {
    o.get(&units(k)).unwrap_or(&Json::Null)
}
fn list(o: &Object, k: &str) -> Vec<Json> {
    match get(o, k) {
        Json::Arr(a) => a.clone(),
        _ => Vec::new(),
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
        let now = match get(&input, "now") {
            Json::Num(n) => *n,
            _ => 0.0,
        };
        let mut steps = Vec::new();
        for hook in list(&input, "hooks") {
            let Json::Obj(hook) = hook else { continue };
            let persist = store.handle(&hook, now);
            let matched = match persist.session_id.is_empty() {
                true => Json::Null,
                false => Json::Str(persist.session_id),
            };
            // Node's alias names the hook's own session id.
            let replaced = persist.replaces.map_or(Json::Null, |old| {
                Json::Arr(vec![Json::Str(old), get(&hook, "session_id").clone()])
            });
            let gone = persist.removed.into_iter().map(Json::Str).collect();
            steps.push(Json::Arr(vec![
                matched,
                replaced,
                Json::Arr(gone),
                persist.team.unwrap_or(Json::Null),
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
