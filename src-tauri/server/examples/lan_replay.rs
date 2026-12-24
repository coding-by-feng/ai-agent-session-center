//! For the home-network certificate comparison (`parity/lan-compare.mts`): one case per line,
//! `["fp", certPem]` → pin or null, `["usable", keyPem, certPem, nowMs]` → bool,
//! `["create", commonName, [ip…], nowMs, days]` → `[keyPem, certPem]` or null.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::lan_tls::{create_self_signed, fingerprint_of, usable};

fn text(j: Option<&Json>) -> String {
    match j {
        Some(Json::Str(t)) => String::from_utf16_lossy(t),
        _ => String::new(),
    }
}

fn num(j: Option<&Json>) -> f64 {
    match j {
        Some(Json::Num(n)) => *n,
        _ => f64::NAN,
    }
}

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(case)) = parse(&units(&line)) else {
            println!("null");
            continue;
        };
        let out = match text(case.first()).as_str() {
            "fp" => fingerprint_of(&text(case.get(1))).map_or(Json::Null, |f| Json::Str(units(&f))),
            "usable" => Json::Bool(usable(
                &text(case.get(1)),
                &text(case.get(2)),
                num(case.get(3)),
            )),
            "create" => {
                let ips: Vec<String> = match case.get(2) {
                    Some(Json::Arr(l)) => l.iter().map(|j| text(Some(j))).collect(),
                    _ => vec![],
                };
                match create_self_signed(
                    &text(case.get(1)),
                    &ips,
                    num(case.get(3)),
                    num(case.get(4)) as i64,
                ) {
                    Some((k, c)) => Json::Arr(vec![Json::Str(units(&k)), Json::Str(units(&c))]),
                    None => Json::Null,
                }
            }
            _ => Json::Null,
        };
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
