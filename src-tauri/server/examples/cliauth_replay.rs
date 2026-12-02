//! For the CLI sign-in comparison (`parity/cliauth-compare.mts`): one case per line, `["claude"|"codex", run]` with
//! `run = {code, stdout, stderr, timedOut}`, or `["enabled", text|null]`; prints `{state, method, detail}`, or the
//! enabled list (`"throws"` where Node throws).
use liteplus_jsjson::{parse, stringify, units, Json, Object};
use liteplus_server::cli_auth::{enabled_clis, parse as read, Run};

fn text(o: &Object, k: &str) -> String {
    match o.get(&units(k)) {
        Some(Json::Str(t)) => String::from_utf16_lossy(t),
        _ => String::new(),
    }
}

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(case)) = parse(&units(&line)) else {
            continue;
        };
        let kind = match case.first() {
            Some(Json::Str(k)) => String::from_utf16_lossy(k),
            _ => continue,
        };
        let arg = case.get(1).cloned().unwrap_or(Json::Null);
        let out = if kind == "enabled" {
            let config = match &arg {
                Json::Str(t) => Some(String::from_utf16_lossy(t)),
                _ => None,
            };
            match enabled_clis(config.as_deref()) {
                Ok(l) => Json::Arr(l.iter().map(|c| Json::Str(units(c))).collect()),
                Err(_) => Json::Str(units("throws")),
            }
        } else {
            let Json::Obj(o) = &arg else { continue };
            let run = Run {
                code: match o.get(&units("code")) {
                    Some(Json::Num(n)) => Some(*n as i32),
                    _ => None,
                },
                stdout: text(o, "stdout"),
                stderr: text(o, "stderr"),
                timed_out: o.get(&units("timedOut")) == Some(&Json::Bool(true)),
            };
            let p = read(&kind, &run);
            let mut r = Object::default();
            r.set(units("state"), Json::Str(units(p.state)));
            r.set(
                units("method"),
                p.method.map_or(Json::Null, |m| Json::Str(units(&m))),
            );
            r.set(units("detail"), p.detail.map_or(Json::Null, Json::Str));
            Json::Obj(r)
        };
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
