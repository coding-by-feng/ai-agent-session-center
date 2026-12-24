//! For the matcher comparison: each stdin line is a starting state and a list of hooks; prints what
//! every hook matched and the state it left (see `parity/match-compare.mts`).
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::session_matcher::PendingLink;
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
fn string(j: &Json) -> Units {
    match j {
        Json::Str(s) => s.clone(),
        _ => Units::new(),
    }
}
fn number(j: &Json) -> f64 {
    match j {
        Json::Num(n) => *n,
        _ => 0.0,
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
        for p in list(&input, "pids") {
            if let Json::Arr(p) = p {
                let pid = number(&p[0]) as i64;
                store.matching.pid_to_session.insert(pid, string(&p[1]));
            }
        }
        for r in list(&input, "resume") {
            if let Json::Arr(r) = r {
                let entry = (string(&r[0]), string(&r[1]), 0.0);
                store.matching.pending_resume.push(entry);
            }
        }
        for l in list(&input, "links") {
            if let Json::Arr(l) = l {
                let cli = Some(string(&l[2])).filter(|c| !c.is_empty());
                let link = PendingLink {
                    terminal_id: string(&l[1]),
                    cli,
                    created_at: 0.0,
                };
                store.matching.add_link(string(&l[0]), link);
            }
        }
        let parents: Vec<(i64, Units)> = list(&input, "parents")
            .iter()
            .filter_map(|p| match p {
                Json::Arr(p) => Some((number(&p[0]) as i64, string(&p[1]))),
                _ => None,
            })
            .collect();
        store.matching.pty_parent = Some(Box::new(move |pid| {
            parents
                .iter()
                .find(|(p, _)| *p == pid)
                .map(|(_, t)| t.clone())
        }));
        let now = number(get(&input, "now"));
        let mut steps = Vec::new();
        for hook in list(&input, "hooks") {
            let Json::Obj(hook) = hook else { continue };
            let matched = store.match_only(&hook, now);
            steps.push(match matched {
                None => Json::Null,
                Some((id, old)) => {
                    Json::Arr(vec![Json::Str(id), old.map_or(Json::Null, Json::Str)])
                }
            });
            steps.push(store.all());
        }
        let mut pids: Vec<_> = store.matching.pid_to_session.iter().collect();
        pids.sort();
        let pair = |a: Json, b: &Units| Json::Arr(vec![a, Json::Str(b.clone())]);
        let mut o = Object::default();
        o.set(units("steps"), Json::Arr(steps));
        o.set(
            units("pids"),
            Json::Arr(
                pids.into_iter()
                    .map(|(p, s)| pair(Json::Num(*p as f64), s))
                    .collect(),
            ),
        );
        let resume = &store.matching.pending_resume;
        o.set(
            units("resume"),
            Json::Arr(
                resume
                    .iter()
                    .map(|(t, s, _)| pair(Json::Str(t.clone()), s))
                    .collect(),
            ),
        );
        let links = store.matching.pending_links.iter();
        let links = links.flat_map(|(d, l)| {
            l.iter()
                .map(move |l| pair(Json::Str(d.clone()), &l.terminal_id))
        });
        o.set(units("links"), Json::Arr(links.collect()));
        let mut counters: Vec<_> = store.counters().into_iter().collect();
        counters.sort_by(|a, b| a.0.cmp(&b.0));
        let counters = counters
            .into_iter()
            .map(|(k, n)| Json::Arr(vec![Json::Str(k), Json::Num(n)]));
        o.set(units("counters"), Json::Arr(counters.collect()));
        let _ = writeln!(
            out,
            "{}",
            String::from_utf16_lossy(&stringify(&Json::Obj(o)))
        );
    }
}
