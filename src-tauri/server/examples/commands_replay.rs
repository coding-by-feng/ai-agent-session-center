//! For the commands and known-projects comparison (`parity/commands-compare.mts`): each stdin line is one
//! call; prints its answer.
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::{command_index as ci, command_usage as usage, known_projects as known};

fn text(s: &str) -> Json {
    Json::Str(units(s))
}

fn answer(op: &str, a: &[Json]) -> Json {
    let raw = |i: usize| match a.get(i) {
        Some(Json::Str(t)) => t.clone(),
        _ => Units::new(),
    };
    let s = |i: usize| String::from_utf16_lossy(&raw(i));
    let opt = |i: usize| matches!(a.get(i), Some(Json::Str(_))).then(|| s(i));
    let list = |cli: &str, project: Option<String>, home: String, codex| {
        let homes = ci::Homes { home, codex };
        ci::list(
            ci::Cli::named(cli).expect("cli"),
            project.as_deref(),
            &homes,
        )
    };
    match op {
        "tokens" => {
            let said = raw(0);
            let found = usage::tokens(&said);
            Json::Arr(found.into_iter().map(|t| Json::Str(t.to_vec())).collect())
        }
        "list" => {
            let all = list(&s(0), opt(1), s(2), opt(3));
            Json::Arr(all.into_iter().map(|e| e.json).collect())
        }
        "usage" => {
            let texts: Vec<Units> = (3..a.len()).map(raw).collect();
            let all = list("claude", opt(0), s(1), None);
            usage::for_entries(&usage::count(&texts), &all)
        }
        "known" => Json::Arr(known::list(&s(0)).iter().map(|p| text(p)).collect()),
        "decode" => known::decode(&s(0)).map_or(Json::Null, |p| text(&p)),
        "rank" => {
            let (Some(Json::Arr(paths)), Some(Json::Arr(rows))) = (a.first(), a.get(1)) else {
                return Json::Null;
            };
            let paths = paths.iter().filter_map(|p| match p {
                Json::Str(t) => Some(String::from_utf16_lossy(t)),
                _ => None,
            });
            let rows: Vec<known::Activity> = rows
                .iter()
                .filter_map(|row| match row {
                    Json::Arr(row) => match &row[..] {
                        [Json::Str(p), Json::Num(recent), last] => Some(known::Activity {
                            path: String::from_utf16_lossy(p),
                            recent: *recent,
                            last: match last {
                                Json::Num(n) => Some(*n),
                                _ => None,
                            },
                        }),
                        _ => None,
                    },
                    _ => None,
                })
                .collect();
            let ranked = known::rank(paths.collect(), &rows);
            Json::Arr(ranked.iter().map(|p| text(p)).collect())
        }
        _ => {
            let mut o = Object::default();
            o.set(units("unknown"), text(op));
            Json::Obj(o)
        }
    }
}

fn main() {
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Some(Json::Arr(call)) = parse(&units(&line)) else {
            continue;
        };
        let Some((Json::Str(op), args)) = call.split_first() else {
            continue;
        };
        let said = answer(&String::from_utf16_lossy(op), args);
        let _ = writeln!(out, "{}", String::from_utf16_lossy(&stringify(&said)));
        let _ = out.flush();
    }
}
