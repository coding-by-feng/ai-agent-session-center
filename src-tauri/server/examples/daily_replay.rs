//! For daily-compare.mts: each stdin line is `{"fn": name, "args": [...]}`; prints the answer.
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::daily_review::{self as d, Row};

fn s(v: Option<&Json>) -> Option<Units> {
    match v {
        Some(Json::Str(s)) => Some(s.clone()),
        _ => None,
    }
}
fn n(v: Option<&Json>) -> f64 {
    match v {
        Some(Json::Num(n)) => *n,
        _ => f64::NAN,
    }
}
fn text(v: Option<&Json>) -> String {
    s(v).map(|u| String::from_utf16_lossy(&u))
        .unwrap_or_default()
}
fn row(v: &Json) -> Option<Row> {
    let Json::Obj(o) = v else { return None };
    let g = |k: &str| o.get(&units(k));
    Some(Row {
        id: n(g("id")),
        session_id: s(g("session_id")).unwrap_or_default(),
        text: s(g("text")),
        timestamp: n(g("timestamp")),
        project_name: s(g("project_name")),
        project_path: s(g("project_path")),
        session_title: s(g("session_title")),
    })
}
fn str_json(t: String) -> Json {
    Json::Str(units(&t))
}

fn main() {
    let stdin = std::io::stdin();
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for line in stdin.lock().lines().map_while(Result::ok) {
        let Some(Json::Obj(call)) = parse(&units(&line)) else {
            continue;
        };
        let f = text(call.get(&units("fn")));
        let args = match call.get(&units("args")) {
            Some(Json::Arr(a)) => a.clone(),
            _ => Vec::new(),
        };
        let a = |i: usize| args.get(i);
        let answer = match f.as_str() {
            "build" => {
                let rows: Vec<Row> = match a(1) {
                    Some(Json::Arr(r)) => r.iter().filter_map(row).collect(),
                    _ => Vec::new(),
                };
                let rooms = match a(2) {
                    Some(Json::Obj(o)) => o.clone(),
                    _ => Object::default(),
                };
                let room_of = |id: &Units| s(rooms.get(id));
                let review = d::build(&text(a(0)), &rows, &room_of);
                let mut o = Object::default();
                o.set(units("review"), Json::Obj(d::clip(&review)));
                o.set(units("input"), Json::Str(d::summary_input(&review)));
                Json::Obj(o)
            }
            "bounds" => d::day_bounds(&text(a(0))).map_or(Json::Null, |(x, y)| {
                Json::Arr(vec![Json::Num(x), Json::Num(y)])
            }),
            "isDay" => Json::Bool(d::is_day_key(&text(a(0)))),
            "localDayKey" => str_json(d::local_day_key(n(a(0)))),
            "shiftDay" => str_json(d::shift_day(&text(a(0)), n(a(1)) as i64)),
            "label" => str_json(d::format_day_label(&text(a(0)))),
            "clean" => Json::Str(d::clean_summary(&s(a(0)).unwrap_or_default())),
            "bare" => Json::Bool(d::is_bare_command(&s(a(0)).unwrap_or_default())),
            _ => Json::Null,
        };
        let _ = writeln!(out, "{}", String::from_utf16_lossy(&stringify(&answer)));
    }
}
