//! For the presence and rooms comparison (`parity/presence-compare.mts`): each stdin line is one case; prints its answer.
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::presence::{self, Presence};
use liteplus_server::rooms::{self, Budget, Refusal};

fn t(a: &[Json], i: usize) -> Units {
    match a.get(i) {
        Some(Json::Str(t)) => t.clone(),
        _ => Units::new(),
    }
}

fn is(a: &[Json], i: usize) -> bool {
    a.get(i) == Some(&Json::Bool(true))
}

fn n(a: &[Json], i: usize) -> f64 {
    match a.get(i) {
        Some(Json::Num(n)) => *n,
        _ => 0.0,
    }
}

fn list(a: &[Json], i: usize) -> &[Json] {
    match a.get(i) {
        Some(Json::Arr(a)) => a,
        _ => &[],
    }
}

fn or_null(u: Option<Units>) -> Json {
    u.map_or(Json::Null, Json::Str)
}

fn step(p: &mut Presence, now: &mut f64, a: &[Json]) -> Json {
    let (one, two) = (t(a, 1), t(a, 2));
    match String::from_utf16_lossy(&t(a, 0)).as_str() {
        "at" => *now = n(a, 1),
        "register" => p.register(&one, &two, &t(a, 3), is(a, 4), is(a, 5), *now),
        "unregister" => p.unregister(&one, is(a, 2), *now),
        "claim" => return Json::Obj(p.claim_restore(&one, &two, n(a, 3) as usize, *now)),
        "release" => return Json::Bool(p.release_restore(&one)),
        "holds" => {
            let label = p.claim().map(|c| c.label.clone());
            return Json::Arr(vec![Json::Bool(p.holds_claim(&one)), or_null(label)]);
        }
        "take" => return Json::Obj(p.claim_control(&one, &two, &t(a, 3), *now)),
        "note" => p.note(&one, &two, is(a, 3), *now),
        "give" => return Json::Bool(p.release_control(&one, &two)),
        "giveAll" => return Json::Arr(p.release_all(&one)),
        "migrate" => p.migrate(&one, &two),
        "drop" => p.drop_control(&one),
        "writer" => return or_null(p.writer().cloned()),
        "mayWrite" => return Json::Bool(p.can_write(&one)),
        "held" => return p.controller(&one).map_or(Json::Null, Json::Obj),
        "label" => return Json::Str(presence::label(&one)),
        "seen" => return Json::Obj(p.snapshot(|s| *s != one)),
        _ => return Json::Obj(p.snapshot(|_| true)),
    }
    Json::Null
}

fn error(words: &str) -> Object {
    let mut o = Object::default();
    o.set(units("ok"), Json::Bool(false));
    o.set(units("error"), Json::Str(units(words)));
    o
}

fn answer(a: &[Json]) -> Json {
    let seen = match a.get(2) {
        Some(Json::Obj(o)) => o.clone(),
        _ => Object::default(),
    };
    let lookup = |id: &Units| match seen.get(id) {
        Some(Json::Arr(s)) => Some((t(s, 0), is(s, 1))),
        _ => None,
    };
    let all = list(a, 1);
    match String::from_utf16_lossy(&t(a, 0)).as_str() {
        "presence" => {
            let (mut p, mut now) = (Presence::default(), 0.0);
            let steps = all.iter().map(|s| match s {
                Json::Arr(s) => step(&mut p, &mut now, s),
                _ => Json::Null,
            });
            Json::Arr(steps.collect())
        }
        "op" => rooms::parse_room_op(&a[1]).map_or(Json::Null, Json::Obj),
        "view" => {
            let hidden = all.iter().map(|r| match r {
                Json::Obj(r) => Json::Num(rooms::hidden_count(r, &lookup) as f64),
                _ => Json::Null,
            });
            let hidden = hidden.collect();
            Json::Arr(vec![
                Json::Arr(rooms::remote_view(all, &lookup)),
                Json::Arr(rooms::local_view(all, &|id| lookup(id).map(|s| s.0))),
                Json::Arr(hidden),
            ])
        }
        _ => {
            let (mut budget, mut now, mut n_ops) = (Budget::default(), 1_900_000_000_000.0, 0);
            let mut one = |s: &[Json]| {
                now += n(s, 0);
                let (is_local, client, owned) = (is(s, 1), t(s, 2), is(s, 3));
                let refuse = |code: f64, words: &str| (code, error(words), vec![]);
                let key = match client.is_empty() {
                    true => "ip:1.2.3.4".to_string(),
                    false => String::from_utf16_lossy(&client),
                };
                let (code, body, sent) = if !is_local && client.is_empty() {
                    refuse(400.0, "missing-client-id")
                } else if budget.is_over(&key, now) {
                    refuse(429.0, "Too many room changes; try again in a moment")
                } else {
                    match rooms::parse_room_op(&s[4]) {
                        None => refuse(400.0, "Invalid room change"),
                        Some(op) => match rooms::check_op(&op, all, is_local, &lookup) {
                            Err(Refusal::Session) => refuse(404.0, "Session not found"),
                            Err(Refusal::Room) => refuse(404.0, "Room not found"),
                            Err(Refusal::Hidden) => refuse(409.0, "room-has-hidden-sessions"),
                            Ok(op) => {
                                let id = Json::Str(units(&format!("op{n_ops}")));
                                n_ops += 1;
                                let mut msg = Object::default();
                                msg.set(units("type"), Json::Str(units("room_op")));
                                msg.set(units("opId"), id.clone());
                                msg.set(units("op"), Json::Obj(op));
                                let mut said = Object::default();
                                said.set(units("ok"), Json::Bool(true));
                                said.set(units("opId"), id);
                                match owned {
                                    true => (202.0, said, vec![Json::Obj(msg)]),
                                    false => refuse(409.0, "no-writer"),
                                }
                            }
                        },
                    }
                };
                Json::Arr(vec![Json::Num(code), Json::Obj(body), Json::Arr(sent)])
            };
            let out = list(a, 3).iter().map(|s| match s {
                Json::Arr(s) => one(s),
                _ => Json::Null,
            });
            Json::Arr(out.collect())
        }
    }
}

fn main() -> std::io::Result<()> {
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for line in std::io::stdin().lock().lines() {
        let said = match parse(&units(&line?)) {
            Some(Json::Arr(a)) => answer(&a),
            _ => Json::Null,
        };
        writeln!(out, "{}", String::from_utf16_lossy(&stringify(&said)))?;
    }
    out.flush()
}
