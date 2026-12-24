//! For the recap comparison: each stdin line is `{card, raw}`; prints `[input, promptAt, cleaned]`.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::recap;

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Obj(o)) = parse(&units(&line)) else {
            continue;
        };
        let card = match o.get(&units("card")) {
            Some(Json::Obj(c)) => c.clone(),
            _ => continue,
        };
        let raw = match o.get(&units("raw")) {
            Some(Json::Str(t)) => t.clone(),
            _ => continue,
        };
        let (text, at) = match recap::input(&card) {
            Some((t, at)) => (Json::Str(t), at),
            None => (Json::Null, Json::Null),
        };
        let out = Json::Arr(vec![
            text,
            at,
            Json::Str(recap::clean(&raw)),
            Json::Str(units(recap::INSTRUCTION)),
        ]);
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
