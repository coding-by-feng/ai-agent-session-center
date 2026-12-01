//! For the project-files comparison (`parity/files-compare.mts`): each stdin line is one call of a pure
//! part; prints its answer.
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::{file_index, project_files as pf};

fn text(s: &str) -> Json {
    Json::Str(units(s))
}
fn maybe(s: Option<&str>) -> Json {
    s.map_or(Json::Null, text)
}
fn object(pairs: Vec<(&str, Json)>) -> Json {
    let mut o = Object::default();
    for (k, v) in pairs {
        o.set(units(k), v);
    }
    Json::Obj(o)
}

fn answer(op: &str, a: &[Json]) -> Json {
    let raw = |i: usize| match a.get(i) {
        Some(Json::Str(t)) => t.clone(),
        _ => Units::new(),
    };
    let s = |i: usize| String::from_utf16_lossy(&raw(i));
    let n = |i: usize| match a.get(i) {
        Some(Json::Num(n)) => *n as u64,
        _ => 0,
    };
    let opt = |i: usize| matches!(a.get(i), Some(Json::Str(_))).then(|| s(i));
    match op {
        "path" => Json::Arr(vec![
            Json::Bool(pf::allowed_root(&s(0))),
            maybe(pf::project_path(&s(0), &s(1)).as_deref()),
            text(&pf::resolve("/", &s(0))),
            text(pf::dirname(&pf::resolve("/", &s(0)))),
        ]),
        "name" => Json::Arr(vec![
            text(pf::basename(&s(0))),
            text(&pf::extension(&s(0))),
            Json::Bool(pf::is_text(pf::basename(&s(0)))),
            text(&pf::attachment(&s(0))),
            maybe(pf::streamed(&pf::extension(&s(0)))),
            Json::Bool(pf::refuses_size(&pf::extension(&s(0)), n(1))),
            text(&pf::megabytes(n(1))),
        ]),
        "range" => match pf::byte_range(opt(0).as_deref(), n(1)) {
            pf::Range::Whole => Json::Null,
            pf::Range::Unsatisfiable => text("unsatisfiable"),
            pf::Range::Part(start, end) => {
                Json::Arr(vec![Json::Num(start as f64), Json::Num(end as f64)])
            }
        },
        "sort" => {
            let mut names: Vec<String> = (0..a.len()).map(s).collect();
            names.sort_by(|a, b| pf::compare_names(a, b));
            Json::Arr(names.iter().map(|n| text(n)).collect())
        }
        "grep" => {
            let (found, more) = pf::matches(&raw(0));
            let one = |m: pf::Match| {
                object(vec![
                    ("file", Json::Str(m.file)),
                    ("line", Json::Num(m.line)),
                    ("text", Json::Str(m.text)),
                ])
            };
            let found = Json::Arr(found.into_iter().map(one).collect());
            object(vec![("matches", found), ("truncated", Json::Bool(more))])
        }
        "base64" => {
            let bytes = pf::from_base64(&raw(0));
            Json::Arr(bytes.iter().map(|b| Json::Num(f64::from(*b))).collect())
        }
        "trim" => text(pf::trim(&s(0))),
        "search" => {
            let entries: Vec<file_index::Entry> = (1..a.len())
                .map(|i| {
                    let path = s(i);
                    let dir = path.ends_with('/');
                    file_index::Entry::new(path.trim_end_matches('/'), dir)
                })
                .collect();
            let row = |e: &file_index::Entry, score: f64| {
                object(vec![
                    ("path", Json::Str([&units("/")[..], &e.path].concat())),
                    ("name", Json::Str(e.name.clone())),
                    ("type", text(if e.dir { "dir" } else { "file" })),
                    ("score", Json::Num(score)),
                ])
            };
            let found = file_index::search(&entries, &s(0), 50);
            let top = file_index::top(&entries, 20);
            Json::Arr(vec![
                Json::Arr(found.into_iter().map(|(e, n)| row(e, n)).collect()),
                Json::Arr(top.into_iter().map(|e| row(e, 0.0)).collect()),
            ])
        }
        "build" => {
            let all = file_index::build(std::path::Path::new(&s(0)));
            let one = |e: &file_index::Entry| {
                let end = if e.dir { "/" } else { "" };
                Json::Str([&e.path[..], &units(end)].concat())
            };
            Json::Arr(all.iter().map(one).collect())
        }
        _ => Json::Null,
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
    }
}
