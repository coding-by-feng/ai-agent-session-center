//! For `parity/phonefilters-compare.mts`: one `[which, body, home]` per line, the filtered body back.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::phone_filters as f;

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(c)) = parse(&units(&line)) else {
            println!("null");
            continue;
        };
        let text = |i: usize| match c.get(i) {
            Some(Json::Str(t)) => String::from_utf16_lossy(t),
            _ => String::new(),
        };
        let body = c.get(1).cloned().unwrap_or(Json::Null);
        let out = match text(0).as_str() {
            "chat" => f::chat(&body),
            "transcript" => f::transcript(&body),
            "subagent" => f::subagent_transcript(&body),
            "changes" => f::changes(&body),
            _ => f::known_projects(&body, &text(2)),
        };
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
