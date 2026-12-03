//! For the sign-in comparison (`parity/auth-compare.mts`). One case per line:
//! - `["run", ops]`: a fresh token store and limiter, then each op in turn; prints the array of answers. Tokens
//!   are `T<n>` and password lineages `L<n>`, numbered as made (the compare labels Node's random ones the same way).
//! - `["verify", password, stored]`: `verifyPassword`, `"throws"` where Node throws.
//! - `["hash", password]`: a fresh `salt:hash` for Node to verify.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::auth::{
    cookie_token, extract_token, hash_password, locked_message, password_problems, verify_password,
    Limiter, Tokens,
};

fn s(j: Option<&Json>) -> Option<String> {
    match j {
        Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    }
}

fn n(j: Option<&Json>) -> f64 {
    match j {
        Some(Json::Num(x)) => *x,
        _ => 0.0,
    }
}

fn text(t: &str) -> Json {
    Json::Str(units(t))
}

fn opt(t: Option<String>) -> Json {
    t.map_or(Json::Null, |t| text(&t))
}

fn run(ops: &[Json]) -> Json {
    let (mut tokens, mut limiter) = (Tokens::default(), Limiter::default());
    let (mut now, mut made, mut lineages) = (1_700_000_000_000.0_f64, 0, 0);
    let mut out = Vec::new();
    for op in ops {
        let Json::Arr(op) = op else { continue };
        let name = s(op.first()).unwrap_or_default();
        let a = op.get(1);
        let token = s(a);
        let answer = match name.as_str() {
            "tick" => {
                now += n(a);
                Json::Null
            }
            "create" => {
                made += 1;
                let lineage = match s(a) {
                    Some(_) => String::new(),
                    None => {
                        lineages += 1;
                        format!("L{lineages}")
                    }
                };
                text(&tokens.create_with(s(a).as_deref(), format!("T{made}"), lineage, now))
            }
            "validate" => Json::Bool(tokens.validate(token.as_deref(), now)),
            "refresh" => {
                let fresh = tokens.refresh_with(token.as_deref(), format!("T{}", made + 1), now);
                if fresh.is_some() {
                    made += 1;
                }
                opt(fresh)
            }
            "ttl" => Json::Num(tokens.ttl(token.as_deref(), now)),
            "remove" => {
                tokens.remove(token.as_deref().unwrap_or(""));
                Json::Null
            }
            "lineage" => opt(tokens.lineage(token.as_deref(), now)),
            "alive" => Json::Bool(tokens.lineage_alive(&token.unwrap_or_default(), now)),
            "device" => opt(tokens.device_id(token.as_deref(), now)),
            "revokeDevice" => Json::Num(tokens.revoke_device(&token.unwrap_or_default()) as f64),
            "revokePw" => Json::Arr(
                tokens
                    .revoke_password_sessions(token.as_deref())
                    .iter()
                    .map(|l| text(l))
                    .collect(),
            ),
            "sweep" => {
                tokens.sweep(now);
                limiter.sweep(now);
                Json::Null
            }
            "check" => Json::Num(limiter.check(&token.unwrap_or_default(), now)),
            "record" => {
                let r = limiter.record(&token.unwrap_or_default(), now);
                Json::Arr(vec![
                    Json::Num(f64::from(r.attempts_left)),
                    Json::Num(r.locked_for),
                ])
            }
            "clear" => {
                limiter.clear(&token.unwrap_or_default());
                Json::Null
            }
            "flood" => {
                let prefix = s(op.get(2)).unwrap_or_default();
                for i in 0..n(a) as usize {
                    limiter.record(&format!("{prefix}{i}"), now);
                }
                Json::Num(limiter.len() as f64)
            }
            "buckets" => Json::Num(limiter.len() as f64),
            "cookie" => opt(cookie_token(token.as_deref())),
            "extract" => opt(extract_token(
                token.as_deref(),
                s(op.get(2)).as_deref(),
                &s(op.get(3)).unwrap_or_default(),
            )),
            "problems" => Json::Arr(
                password_problems(&token.unwrap_or_default())
                    .iter()
                    .map(|p| text(p))
                    .collect(),
            ),
            "locked" => text(&locked_message(n(a))),
            _ => text("?"),
        };
        out.push(answer);
    }
    Json::Arr(out)
}

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(case)) = parse(&units(&line)) else {
            continue;
        };
        let out = match s(case.first()).as_deref() {
            Some("run") => match case.get(1) {
                Some(Json::Arr(ops)) => run(ops),
                _ => Json::Null,
            },
            Some("verify") => {
                let (pw, stored) = (
                    s(case.get(1)).unwrap_or_default(),
                    s(case.get(2)).unwrap_or_default(),
                );
                match verify_password(&pw, &stored) {
                    Ok(b) => Json::Bool(b),
                    Err(_) => text("throws"),
                }
            }
            Some("hash") => text(&hash_password(&s(case.get(1)).unwrap_or_default())),
            _ => Json::Null,
        };
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
