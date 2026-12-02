//! For the queue and saved-prompt comparison (`parity/queue-compare.mts`): each stdin line is one run of requests on
//! an empty database; prints each answer and what the windows are told.
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::db::Db;
use liteplus_server::queue_write::{self, Done};
use liteplus_server::snippets::{self, Revision};
use liteplus_server::workspace::{to_save, Refused};

/// Has the card been given another id?
static RENAMED: AtomicBool = AtomicBool::new(false);

fn run(db: &Db, rev: &mut Revision, step: &Object) -> Json {
    let get = |k: &str| step.get(&units(k));
    let text = |k: &str| match get(k) {
        Some(Json::Str(t)) => t.clone(),
        _ => Units::new(),
    };
    let id = text("id");
    let raw = String::from_utf16_lossy(&id);
    // As the original's aliases in the compare: `x1` goes by `x`.
    let resolve = |id: &str| match RENAMED.load(Ordering::Relaxed) {
        true => id.trim_end_matches('1').to_string(),
        false => id.to_string(),
    };
    let body = get("body");
    let now = match get("now") {
        Some(Json::Num(n)) => *n,
        _ => 0.0,
    };
    let done = match String::from_utf16_lossy(&text("op")).as_str() {
        "put" => queue_write::put(db, &id, body, now),
        "append" => queue_write::append(db, &id, body, now),
        "sent" => queue_write::sent(db, &resolve(&raw), &resolve),
        "add_sent" => queue_write::add_sent(db, &resolve(&raw), body, now),
        "list" => snippets::list(db, rev, now),
        "add" => snippets::add(db, rev, body, now),
        "rename" => snippets::rename(db, rev, &raw, body, now),
        "use" => snippets::used(db, rev, &raw, now),
        "remove" => snippets::remove(db, rev, &raw, now),
        "import" => snippets::import(db, rev, body, now),
        "rename_card" => {
            RENAMED.store(true, Ordering::Relaxed);
            Ok((0, Json::Null, None))
        }
        "workspace" => Ok(match to_save(body.unwrap_or(&Json::Null)) {
            Ok(text) => (200, Json::Str(text), None),
            Err(Refused::Invalid) => (400, Json::Null, None),
            Err(Refused::Broken) => (500, Json::Null, None),
        }),
        // A row as something else left it.
        "row" => db
            .run(
                "INSERT OR REPLACE INTO session_queues VALUES (?, ?, NULL, ?)",
                &[
                    liteplus_server::db::Val::Text(raw.clone()),
                    liteplus_server::db::Val::Text(String::from_utf16_lossy(&text("items"))),
                    liteplus_server::db::Val::Num(now),
                ],
            )
            .map(|()| (0, Json::Null, None)),
        other => panic!("no step {other}"),
    };
    let (status, answer, told): Done = done.expect("the database answers");
    Json::Arr(vec![
        Json::Num(f64::from(status)),
        answer,
        told.unwrap_or(Json::Null),
    ])
}

fn main() {
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for line in std::io::stdin().lock().lines() {
        let line = line.expect("a line");
        let Some(Json::Arr(steps)) = parse(&units(&line)) else {
            panic!("not a run: {line}");
        };
        let db = Db::open(std::path::Path::new(":memory:")).expect("a database");
        RENAMED.store(false, Ordering::Relaxed);
        let mut rev = Revision::default();
        let answers = steps.iter().map(|s| match s {
            Json::Obj(o) => run(&db, &mut rev, o),
            _ => Json::Null,
        });
        let answers = Json::Arr(answers.collect());
        let text = String::from_utf16_lossy(&stringify(&answers));
        writeln!(out, "{text}").expect("stdout");
    }
}
