//! For the idle, memory and history-resume comparison (`parity/sleep-compare.mts`): each stdin line is one call;
//! prints its answer.
use std::collections::HashMap;
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::idle::{self, Surroundings};
use liteplus_server::session_store::Store;
use liteplus_server::{history_resume, memory};

/// What a card's terminal and queue are, by id.
struct Around(Object);

impl Around {
    fn has(&self, list: &str, id: &Units) -> bool {
        matches!(self.0.get(&units(list)), Some(Json::Arr(a)) if a.contains(&Json::Str(id.clone())))
    }
}

impl Surroundings for Around {
    fn sleepable(&self, terminal: &Units) -> bool {
        self.has("sleepable", terminal)
    }
    fn last_output(&self, terminal: &Units) -> Option<f64> {
        match self.0.get(&units("output")) {
            Some(Json::Obj(o)) => match o.get(terminal) {
                Some(Json::Num(n)) => Some(*n),
                _ => None,
            },
            _ => None,
        }
    }
    fn has_armed_queue(&self, id: &Units) -> bool {
        self.has("armed", id)
    }
}

fn said(why: Option<&str>) -> Json {
    why.map_or(Json::Null, |w| Json::Str(units(w)))
}

fn answer(op: &str, a: &[Json]) -> Option<Json> {
    let o = |i: usize| match a.get(i) {
        Some(Json::Obj(o)) => Some(o.clone()),
        _ => None,
    };
    let n = |i: usize| match a.get(i) {
        Some(Json::Num(n)) => Some(*n),
        _ => None,
    };
    let t = |i: usize| match a.get(i) {
        Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    };
    let cards = |i: usize| match a.get(i) {
        Some(Json::Arr(a)) => a.iter().filter_map(|c| match c {
            Json::Obj(c) => Some(c.clone()),
            _ => None,
        }),
        _ => unreachable!("cards"),
    };
    Some(match op {
        "sleep" => {
            let around = Around(o(3)?);
            said(idle::sleep_refusal(&o(0)?, n(1)?, n(2)? as u32, &around))
        }
        "close" => {
            let around = Around(o(3)?);
            let cards: Vec<Object> = cards(0).collect();
            let (now, minutes) = (n(1)?, n(2)? as u32);
            let why = cards
                .iter()
                .map(|c| said(idle::close_refusal(c, now, minutes, &around)));
            let why = Json::Arr(why.collect());
            let found = idle::close_suggestions(cards.iter(), now, minutes, &around);
            Json::Arr(vec![why, Json::Arr(found)])
        }
        "saved" => Json::Num(f64::from(idle::saved_minutes(&t(0)?))),
        "sample" => {
            let shells: HashMap<Units, i64> = match a.get(2) {
                Some(Json::Obj(o)) => o
                    .iter()
                    .filter_map(|(k, v)| match v {
                        Json::Num(n) => Some((k, *n as i64)),
                        _ => None,
                    })
                    .collect(),
                _ => return None,
            };
            let cards: Vec<Object> = cards(3).collect();
            let rows = memory::parse_ps(&t(0)?);
            memory::ok(memory::sample(
                &rows,
                n(1)? as i64,
                &shells,
                cards.iter(),
                n(4)?,
            ))
        }
        // `healSplitCard`, the sweep's `prepare` and `setSessionAsleep` over these cards: the cards then, in order.
        "heal" => {
            let mut store = Store::default();
            let card = match a.get(1) {
                Some(Json::Str(id)) => id.clone(),
                _ => return None,
            };
            store.load(&o(0)?);
            let mut said = Vec::new();
            if n(2)? > 0.0 {
                let (id, was) = store.prepare_for_sleep(&card);
                store.set_asleep(&id, n(2)?);
                said.push(Json::Str(id));
                said.push(was.map_or(Json::Null, Json::Str));
            } else {
                said.push(store.heal_split(&card).map_or(Json::Null, Json::Str));
            }
            for id in store.ids() {
                let kept = store.get(&id).cloned();
                said.push(Json::Arr(vec![
                    Json::Str(id),
                    kept.map_or(Json::Null, Json::Obj),
                ]));
            }
            Json::Arr(said)
        }
        "history" => {
            let home = std::path::PathBuf::from(t(2)?);
            let plan = history_resume::plan(&t(0)?, &t(1)?, &home, || {
                let day = home.join("codex/sessions/2026/10/20");
                let end = format!("-{}.jsonl", t(0)?.to_lowercase());
                let files = std::fs::read_dir(day).ok()?.flatten();
                let mut files: Vec<_> = files.map(|f| f.path()).collect();
                files.sort();
                files.into_iter().find(|f| {
                    f.to_string_lossy().to_lowercase().ends_with(&end)
                        && f.symlink_metadata().is_ok_and(|m| m.is_file())
                })
            });
            let Some(plan) = plan else {
                return Some(Json::Null);
            };
            let mut out = history_resume::card(&plan, t(3).as_deref());
            out.set(units("dir"), said(plan.working_dir.as_deref()));
            Json::Obj(out)
        }
        _ => return None,
    })
}

fn main() {
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Some(Json::Arr(call)) = parse(&units(&line)) else {
            continue;
        };
        let Some((Json::Str(op), args)) = call.split_first() else {
            continue;
        };
        let said = answer(&String::from_utf16_lossy(op), args);
        let said = said.unwrap_or_else(|| Json::Str(units("not answered")));
        let _ = writeln!(out, "{}", String::from_utf16_lossy(&stringify(&said)));
    }
}
