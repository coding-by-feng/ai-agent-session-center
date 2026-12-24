//! Answers `parity/uploads-compare.mts`: one `[op, ...args]` a line, one answer a line.
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::{send, uploads};

fn text(v: &Json) -> String {
    match v {
        Json::Str(t) => String::from_utf16_lossy(t),
        _ => String::new(),
    }
}
fn num(v: &Json) -> f64 {
    match v {
        Json::Num(n) => *n,
        _ => f64::NAN,
    }
}
fn str(t: &str) -> Json {
    Json::Str(units(t))
}
fn bytes(b: &[u8]) -> Json {
    Json::Arr(b.iter().map(|b| Json::Num(f64::from(*b))).collect())
}

fn answer(op: &str, a: &[Json]) -> Json {
    match op {
        "name" => str(&uploads::safe_file_name(&text(&a[0]))),
        "media" => match uploads::note_media(Some(&a[0])) {
            Ok(m) => Json::Arr(vec![
                str(&m.name),
                str(&m.mime),
                str(m.ext),
                bytes(&m.bytes),
            ]),
            Err((status, body)) => Json::Arr(vec![Json::Num(f64::from(status)), body]),
        },
        "images" => uploads::queue_images(Some(&a[0])).map_or(Json::Null, |all| {
            let one = |(ext, b): &(String, Vec<u8>)| Json::Arr(vec![str(ext), bytes(b)]);
            Json::Arr(all.iter().map(one).collect())
        }),
        "video" => uploads::queue_media(&text(&a[0])).map_or(Json::Null, str),
        "range" => {
            let found = send::ranges(num(&a[0]) as u64, &text(&a[1]));
            let one =
                |(a, b): &(u64, u64)| Json::Arr(vec![Json::Num(*a as f64), Json::Num(*b as f64)]);
            Json::Arr(found.iter().map(one).collect())
        }
        "fresh" => {
            let asked = send::Asked {
                if_none_match: text(&a[0]),
                if_modified_since: text(&a[1]),
                cache_control: text(&a[2]),
                ..Default::default()
            };
            let (tag, modified) = (text(&a[3]), text(&a[4]));
            let given = |t: &String| !t.is_empty();
            let (tag, modified) = (Some(tag).filter(given), Some(modified).filter(given));
            Json::Bool(asked.fresh(tag.as_deref(), modified.as_deref()))
        }
        "utc" => send::utc(num(&a[0])).map_or(Json::Null, |t| str(&t)),
        _ => Json::Null,
    }
}

fn main() {
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Some(Json::Arr(args)) = parse(&units(&line)) else {
            continue;
        };
        let said = answer(&text(&args[0]), &args[1..]);
        let _ = writeln!(out, "{}", String::from_utf16_lossy(&stringify(&said)));
    }
}
