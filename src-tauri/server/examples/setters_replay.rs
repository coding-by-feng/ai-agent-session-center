//! For `parity/setters-compare.mts`: one `[action, body]` per line (a missing body is Express's `undefined`), the
//! refusal `[status, body]` back, or `null` when the body is taken.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::session_edits::body_refusal;

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(c)) = parse(&units(&line)) else {
            println!("null");
            continue;
        };
        let action = match c.first() {
            Some(Json::Str(t)) => String::from_utf16_lossy(t),
            _ => String::new(),
        };
        let out = match body_refusal(&action, c.get(1)) {
            Some((status, body)) => Json::Arr(vec![Json::Num(status as f64), body]),
            None => Json::Null,
        };
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
