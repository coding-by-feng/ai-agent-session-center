//! For the access comparison (`parity/access-compare.mts`): one case per line,
//! `["route", method, path]` → `[rule|null, opensTerminal]`, `["see", local, session]` → bool,
//! `["filter", local, sessions]` → `[visible ids, hidden count]`, `["roomop", kind]` → bool.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::access::{
    can_see_session, count_hidden, filter_visible, is_phone_room_op, opens_terminal, phone_rule_for,
};

fn text(j: Option<&Json>) -> String {
    match j {
        Some(Json::Str(t)) => String::from_utf16_lossy(t),
        _ => String::new(),
    }
}

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(case)) = parse(&units(&line)) else {
            println!("null");
            continue;
        };
        let local = case.get(1) == Some(&Json::Bool(true));
        let out = match text(case.first()).as_str() {
            "route" => {
                let (m, p) = (text(case.get(1)), text(case.get(2)));
                Json::Arr(vec![
                    phone_rule_for(&m, &p).map_or(Json::Null, |r| Json::Str(units(r.name()))),
                    Json::Bool(opens_terminal(&m, &p)),
                ])
            }
            "see" => Json::Bool(can_see_session(
                local,
                case.get(2).filter(|j| **j != Json::Null),
            )),
            "filter" => match case.get(2) {
                Some(Json::Obj(all)) => Json::Arr(vec![
                    Json::Arr(
                        filter_visible(local, all)
                            .iter()
                            .map(|(k, _)| Json::Str(k))
                            .collect(),
                    ),
                    Json::Num(count_hidden(local, all) as f64),
                ]),
                _ => Json::Null,
            },
            "roomop" => Json::Bool(is_phone_room_op(&text(case.get(1)))),
            _ => Json::Null,
        };
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
