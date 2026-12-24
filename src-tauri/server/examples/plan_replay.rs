//! For the plan-usage comparison (`parity/plan-compare.mts`): each stdin line is a list of cards and of
//! steps (a read of a CLI's files, a hook's attach, a sync); prints every card and answer after each.
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::plan_usage::Cli;
use liteplus_server::session_store::Store;

fn get<'a>(o: &'a Object, k: &str) -> &'a Json {
    o.get(&units(k)).unwrap_or(&Json::Null)
}
fn word(o: &Object, k: &str) -> Units {
    match get(o, k) {
        Json::Str(t) => t.clone(),
        _ => Units::new(),
    }
}
fn num(o: &Object, k: &str) -> f64 {
    match get(o, k) {
        Json::Num(n) => *n,
        _ => f64::NAN,
    }
}

fn main() {
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Some(Json::Obj(input)) = parse(&units(&line)) else {
            continue;
        };
        let mut store = Store::default();
        if let Json::Obj(sessions) = get(&input, "sessions") {
            store.load(sessions);
        }
        let Json::Arr(steps) = get(&input, "steps") else {
            continue;
        };
        let mut answers = Vec::new();
        for step in steps {
            let Json::Obj(step) = step else { continue };
            let now = num(step, "now");
            let cli = Cli::named(&String::from_utf16_lossy(&word(step, "cli")));
            let op = String::from_utf16_lossy(&word(step, "op"));
            let answer = match (op.as_str(), cli) {
                ("read" | "sync", Some(cli)) => {
                    let before = store.plans.latest(cli).cloned();
                    let said = String::from_utf16_lossy(&stringify(get(step, "said")));
                    let said = serde_json::from_str(&said).unwrap_or_default();
                    let failed = *get(step, "failed") == Json::Bool(true);
                    let changed = store.read_plan(cli, said, failed, now);
                    let mut answer = vec![Json::Arr(changed.into_iter().map(Json::Str).collect())];
                    if op == "sync" {
                        let moved = store.plan_moved(cli, before.as_ref());
                        answer.push(moved.as_of.map_or(Json::Null, Json::Num));
                        answer.push(Json::Bool(moved.changed));
                    }
                    Json::Arr(answer)
                }
                ("live", _) => {
                    let mut live: Vec<&str> =
                        store.live_clis().into_iter().map(Cli::name).collect();
                    live.sort_unstable();
                    Json::Str(units(&live.join(",")))
                }
                ("end", _) => {
                    if let Some(card) = store.get_mut(&word(step, "id")) {
                        card.set(units("status"), Json::Str(word(step, "status")));
                    }
                    Json::Null
                }
                _ => {
                    store.attach_plan(&word(step, "id"), now);
                    Json::Null
                }
            };
            answers.extend([answer, store.all()]);
        }
        let text = stringify(&Json::Arr(answers));
        let _ = writeln!(out, "{}", String::from_utf16_lossy(&text));
    }
}
