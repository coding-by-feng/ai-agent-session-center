//! For `parity/answers-compare.mts`: one `[kind, ...args]` per line, the answer back as JSON.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::answer_rules as a;

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(c)) = parse(&units(&line)) else {
            println!("null");
            continue;
        };
        let kind = match c.first() {
            Some(Json::Str(k)) => String::from_utf16_lossy(k),
            _ => String::new(),
        };
        let out = match kind.as_str() {
            "body" => Json::Bool(a::parse_answer(c.get(1)).is_some()),
            "clean" => match c.get(1) {
                Some(Json::Str(t)) => Json::Str(a::clean_typed_answer(t)),
                _ => Json::Null,
            },
            "keys" => {
                let request = match c.get(1) {
                    Some(Json::Obj(o)) => o.clone(),
                    _ => Default::default(),
                };
                let off = matches!(c.get(3), Some(Json::Bool(true)));
                match a::parse_answer(c.get(2)) {
                    Some(answer) => {
                        a::answer_keys(&request, &answer, off).map_or(Json::Null, |k| k.to_json())
                    }
                    None => Json::Str(units("invalid")),
                }
            }
            _ => Json::Null,
        };
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
