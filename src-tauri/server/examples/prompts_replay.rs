//! For `parity/prompts-compare.mts`: one `[kind, ...args]` per line, the answer back as JSON.
use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::prompt_rules as p;

fn s(t: &str) -> Json {
    Json::Str(units(t))
}

fn obj(pairs: Vec<(&str, Json)>) -> Json {
    let mut o = Object::default();
    for (k, v) in pairs {
        o.set(units(k), v);
    }
    Json::Obj(o)
}

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(c)) = parse(&units(&line)) else {
            println!("null");
            continue;
        };
        let text = |i: usize| match c.get(i) {
            Some(Json::Str(t)) => t.clone(),
            _ => Units::new(),
        };
        let num = |i: usize| match c.get(i) {
            Some(Json::Num(n)) => *n,
            _ => 0.0,
        };
        let flag = |i: usize| matches!(c.get(i), Some(Json::Bool(true)));
        let kind = String::from_utf16_lossy(&text(0));
        let lossy = |i: usize| String::from_utf16_lossy(&text(i));
        let out = match kind.as_str() {
            "body" => match p::parse_body(c.get(1)) {
                Ok(b) => obj(vec![
                    ("text", Json::Str(b.text)),
                    (
                        "images",
                        Json::Arr(b.images.into_iter().map(Json::Str).collect()),
                    ),
                    ("mode", s(b.mode.name())),
                    ("key", Json::Str(b.key)),
                ]),
                Err(e) => obj(vec![("error", s(&e))]),
            },
            "clean" => Json::Str(p::clean_text(&text(1))),
            "picker" => Json::Bool(p::is_bare_picker(&text(1))),
            "retry" => s(
                match p::submit_retry_decision(
                    num(1),
                    num(2) as usize,
                    num(3),
                    &lossy(4),
                    flag(5),
                    flag(6),
                ) {
                    p::Retry::Retry => "retry",
                    p::Retry::Wait => "wait",
                    p::Retry::Done => "done",
                    p::Retry::GiveUp => "give-up",
                },
            ),
            "elapsed" => Json::Num(p::retries_elapsed(num(1)) as f64),
            "confirm" => Json::Bool(p::may_confirm_submit(&text(1))),
            "delay" => Json::Num(p::submit_delay_for(num(1) as usize) as f64),
            "needle" => p::unknown_command_needle(&lossy(1)).map_or(Json::Null, |n| s(&n)),
            "says" => Json::Bool(p::output_says(&lossy(1), &lossy(2))),
            "digest" => {
                let images = match c.get(3) {
                    Some(Json::Arr(a)) => a
                        .iter()
                        .filter_map(|v| match v {
                            Json::Str(t) => Some(t.clone()),
                            _ => None,
                        })
                        .collect(),
                    _ => Vec::new(),
                };
                let mode = if lossy(4) == "interrupt" {
                    p::Mode::Interrupt
                } else {
                    p::Mode::Now
                };
                let b = p::PromptBody {
                    text: text(2),
                    images,
                    mode,
                    key: Units::new(),
                };
                Json::Arr(vec![
                    s(&p::request_digest(&text(1), &b)),
                    s(&p::content_digest(&b)),
                ])
            }
            "cache" => {
                let mut cache = p::KeyCache::<f64>::with_limits(num(1), num(2) as usize);
                let ops = match c.get(3) {
                    Some(Json::Arr(a)) => a.clone(),
                    _ => Vec::new(),
                };
                let mut seen = Vec::new();
                for op in ops {
                    let Json::Arr(op) = op else { continue };
                    let key = match op.get(1) {
                        Some(Json::Str(t)) => t.clone(),
                        _ => Units::new(),
                    };
                    let at = match op.get(2) {
                        Some(Json::Num(n)) => *n,
                        _ => 0.0,
                    };
                    match op.first() {
                        Some(Json::Str(k)) if *k == units("set") => cache.set(&key, at, at),
                        _ => seen.push(cache.get(&key, at).map_or(Json::Null, |v| Json::Num(*v))),
                    }
                }
                Json::Arr(seen)
            }
            _ => Json::Null,
        };
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
