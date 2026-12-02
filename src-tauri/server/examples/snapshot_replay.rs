//! For the snapshot comparison (`parity/snapshot-compare.mts`): one case per line,
//! `{"text": <the file>, "alive": [pids], "now": ms}`. Loads it into an empty store as a fresh server would,
//! saves at once, and prints `{"returned": <mqOffset or null>, "saved": <the new file>}`.
use liteplus_jsjson::{parse, stringify, units, Json, Object};
use liteplus_server::session_snapshot::{load, save};
use liteplus_server::session_store::Store;

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Obj(case)) = parse(&units(&line)) else {
            continue;
        };
        let text = match case.get(&units("text")) {
            Some(Json::Str(t)) => String::from_utf16_lossy(t),
            _ => String::new(),
        };
        let alive: Vec<f64> = match case.get(&units("alive")) {
            Some(Json::Arr(a)) => a
                .iter()
                .filter_map(|p| match p {
                    Json::Num(n) => Some(*n),
                    _ => None,
                })
                .collect(),
            _ => Vec::new(),
        };
        let now = match case.get(&units("now")) {
            Some(Json::Num(n)) => *n,
            _ => 0.0,
        };
        let is_alive = |p: &Json| matches!(p, Json::Num(n) if alive.contains(n));
        let mut store = Store::default();
        let loaded = load(&mut store, &text, now, &is_alive);
        let seq = match loaded.event_seq {
            Some(Json::Num(n)) => n,
            _ => 0.0,
        };
        let saved = save(&store, seq, loaded.mq_seed.unwrap_or(0.0), now);
        let mut out = Object::default();
        out.set(units("returned"), loaded.returned.unwrap_or(Json::Null));
        out.set(units("saved"), Json::Str(units(&saved)));
        println!("{}", String::from_utf16_lossy(&stringify(&Json::Obj(out))));
    }
}
