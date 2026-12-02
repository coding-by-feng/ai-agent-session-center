//! `saveSnapshot` / `loadSnapshot`: the cards kept across a restart, in Node's file shape (version 1).
//!
//! Loading keeps Node's order of steps, including where it stops: Node throws (keeping what it had already
//! restored) on a card that is `null`, an `events` or `subagents` it cannot push to or map, and a `null`
//! pendingResume entry.
use std::collections::HashSet;

use liteplus_jsjson::{units, Json, Object, Units};

use crate::session_store::Store;

fn get<'a>(o: &'a Object, k: &str) -> Option<&'a Json> {
    o.get(&units(k))
}

fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) => false,
        Some(Json::Bool(b)) => *b,
        Some(Json::Num(n)) => *n != 0.0 && !n.is_nan(),
        Some(Json::Str(t)) => !t.is_empty(),
        Some(Json::Arr(_)) | Some(Json::Obj(_)) => true,
    }
}

fn is_str(v: Option<&Json>, s: &str) -> bool {
    matches!(v, Some(Json::Str(t)) if *t == units(s))
}

/// Where Node throws.
struct Threw;

/// `session.events = session.events || []; session.events.push(...)`.
fn push_event(o: &mut Object, detail: &str, now: f64) -> Result<(), Threw> {
    let mut events = match o.get(&units("events")) {
        Some(Json::Arr(a)) => a.clone(),
        v if !truthy(v) => Vec::new(),
        _ => return Err(Threw),
    };
    let mut e = Object::default();
    e.set(units("type"), Json::Str(units("ServerRestart")));
    e.set(units("detail"), Json::Str(units(detail)));
    e.set(units("timestamp"), Json::Num(now));
    events.push(Json::Obj(e));
    o.set(units("events"), Json::Arr(events));
    Ok(())
}

fn go_idle(o: &mut Object) {
    o.set(units("status"), Json::Str(units("idle")));
    o.set(units("animationState"), Json::Str(units("Idle")));
}

/// `session.lastTerminalId = session.terminalId`: an absent one is `undefined`, which the file leaves out.
fn keep_last_terminal(o: &mut Object) {
    match o.get(&units("terminalId")).cloned() {
        Some(t) => o.set(units("lastTerminalId"), t),
        None => {
            o.remove(&units("lastTerminalId"));
        }
    }
}

/// What a load leaves beside the cards.
#[derive(Debug, Default, PartialEq)]
pub struct Loaded {
    /// `loadSnapshot`'s `{ mqOffset }`: None where it returns null.
    pub returned: Option<Json>,
    /// `eventSeq` after the load, when the snapshot set it.
    pub event_seq: Option<Json>,
    /// `lastSnapshotMqOffset`, when the snapshot set it (before any card is read).
    pub mq_seed: Option<f64>,
}

/// `Map.set` on the ordered cards: a known key keeps its place.
fn set_card(cards: &mut Vec<(Units, Object)>, id: Units, o: Object) {
    match cards.iter_mut().find(|(k, _)| *k == id) {
        Some(slot) => slot.1 = o,
        None => cards.push((id, o)),
    }
}

/// `loadSnapshot` into an empty store. `alive` is `isPidAlive`. The cards restored before Node would throw stay,
/// as there.
pub fn load(store: &mut Store, text: &str, now: f64, alive: &dyn Fn(&Json) -> bool) -> Loaded {
    let mut cards: Vec<(Units, Object)> = Vec::new();
    let mut out = Loaded::default();
    let _ = load_into(store, &mut cards, &mut out, text, now, alive);
    store.load_ordered(cards);
    out
}

fn load_into(
    store: &mut Store,
    cards: &mut Vec<(Units, Object)>,
    out: &mut Loaded,
    text: &str,
    now: f64,
    alive: &dyn Fn(&Json) -> bool,
) -> Result<(), Threw> {
    let snap = match liteplus_jsjson::parse(&units(text)) {
        Some(Json::Obj(o)) => o,
        _ => return Err(Threw),
    };
    let version_one = matches!(get(&snap, "version"), Some(Json::Num(n)) if *n == 1.0);
    if !version_one || !truthy(get(&snap, "sessions")) {
        return Err(Threw);
    }
    if let Some(Json::Num(n)) = get(&snap, "mqOffset") {
        out.mq_seed = Some(*n);
    }
    let entries: Vec<(Units, Json)> = match get(&snap, "sessions") {
        Some(Json::Obj(o)) => o.iter().map(|(k, v)| (k, v.clone())).collect(),
        Some(Json::Arr(a)) => a
            .iter()
            .enumerate()
            .map(|(i, v)| (units(&i.to_string()), v.clone()))
            .collect(),
        _ => Vec::new(),
    };
    for (id, v) in entries {
        restore_card(store, cards, id, v, now, alive)?;
    }
    after_restart(cards, now)?;
    if let Some(Json::Obj(counters)) = get(&snap, "projectSessionCounters") {
        for (name, count) in counters.iter() {
            if let Json::Num(n) = count {
                store.counters.insert(name, *n);
            }
        }
    }
    let known: HashSet<Units> = cards.iter().map(|(k, _)| k.clone()).collect();
    if let Some(Json::Obj(map)) = get(&snap, "pidToSession") {
        for (pid, sid) in map.iter() {
            let n = crate::notes::js_number(&String::from_utf16_lossy(&pid));
            let Json::Str(sid) = sid else { continue };
            if known.contains(sid) && alive(&Json::Num(n)) {
                store.matching.pid_to_session.insert(n as i64, sid.clone());
            }
        }
    }
    if let Some(Json::Obj(map)) = get(&snap, "pendingResume") {
        for (term, info) in map.iter() {
            let old = match info {
                Json::Null => return Err(Threw),
                Json::Obj(info) => match get(info, "oldSessionId") {
                    Some(Json::Str(old)) if !old.is_empty() && known.contains(old) => old.clone(),
                    _ => continue,
                },
                _ => continue,
            };
            let resume = &mut store.matching.pending_resume;
            match resume.iter_mut().find(|(t, _, _)| *t == term) {
                Some(slot) => *slot = (term, old, now),
                None => resume.push((term, old, now)),
            }
        }
    }
    if truthy(get(&snap, "eventSeq")) {
        out.event_seq = get(&snap, "eventSeq").cloned();
    }
    repair_keys(cards);
    drop_duplicate_ended(cards);
    let offset = get(&snap, "mqOffset").filter(|v| truthy(Some(v))).cloned();
    out.returned = Some(offset.unwrap_or(Json::Num(0.0)));
    Ok(())
}

/// One card of the file: kept, idle, or left out.
fn restore_card(
    store: &mut Store,
    cards: &mut Vec<(Units, Object)>,
    id: Units,
    v: Json,
    now: f64,
    alive: &dyn Fn(&Json) -> bool,
) -> Result<(), Threw> {
    let mut o = match v {
        Json::Null => return Err(Threw),
        Json::Obj(o) => o,
        _ => return Ok(()),
    };
    if !is_str(get(&o, "source"), "ssh") {
        return Ok(());
    }
    let fork = truthy(get(&o, "isFork")) && truthy(get(&o, "originSessionId"));
    if truthy(get(&o, "isFloating")) || fork {
        return Ok(());
    }
    match o.get(&units("subagents")).cloned() {
        Some(Json::Arr(runs)) if !runs.is_empty() => {
            if runs.iter().any(|r| matches!(r, Json::Null)) {
                return Err(Threw);
            }
            let ended = crate::subagent_tracker::end_all(runs, now);
            o.set(units("subagents"), Json::Arr(ended));
        }
        Some(Json::Str(t)) if !t.is_empty() => return Err(Threw),
        Some(Json::Obj(s)) if truthy(get(&s, "length")) => return Err(Threw),
        _ => {}
    }
    if is_str(get(&o, "status"), "ended") {
        if truthy(get(&o, "isHistorical")) {
            set_card(cards, id, o);
        }
        return Ok(());
    }
    let pid = o.get(&units("cachedPid")).cloned().unwrap_or(Json::Null);
    if !truthy(Some(&pid)) {
        set_card(cards, id, o);
        return Ok(());
    }
    let living = alive(&pid);
    go_idle(&mut o);
    let detail = if living {
        "Server restarted — session preserved (terminal lost, process still alive)"
    } else {
        o.set(units("cachedPid"), Json::Null);
        "Server restarted — session preserved (process ended while server was down)"
    };
    push_event(&mut o, detail, now)?;
    keep_last_terminal(&mut o);
    o.set(units("terminalId"), Json::Null);
    set_card(cards, id.clone(), o);
    if let (true, Json::Num(n)) = (living, &pid) {
        store.matching.pid_to_session.insert(*n as i64, id);
    }
    Ok(())
}

/// Every restored card is an ssh one, and its terminal died with the old server.
fn after_restart(cards: &mut [(Units, Object)], now: f64) -> Result<(), Threw> {
    for (_, o) in cards.iter_mut() {
        if !is_str(get(o, "source"), "ssh") {
            continue;
        }
        if truthy(get(o, "terminalId")) {
            if !truthy(get(o, "lastTerminalId")) {
                let t = o.get(&units("terminalId")).cloned().unwrap_or(Json::Null);
                o.set(units("lastTerminalId"), t);
            }
            o.set(units("terminalId"), Json::Null);
        }
        let settled = is_str(get(o, "status"), "ended") || is_str(get(o, "status"), "idle");
        if !truthy(get(o, "cachedPid")) && !settled {
            go_idle(o);
            push_event(
                o,
                "Server restarted — SSH session preserved (no PID, terminal lost)",
                now,
            )?;
        }
    }
    Ok(())
}

fn last_activity(o: &Object) -> f64 {
    match get(o, "lastActivityAt") {
        Some(Json::Num(n)) if *n != 0.0 && !n.is_nan() => *n,
        _ => 0.0,
    }
}

/// A card kept under a key other than its own `sessionId` moves to it; the newer one wins a clash.
fn repair_keys(cards: &mut Vec<(Units, Object)>) {
    let moves: Vec<(Units, Units, Object)> = cards
        .iter()
        .filter_map(|(k, o)| match get(o, "sessionId") {
            Some(Json::Str(s)) if !s.is_empty() && s != k => {
                Some((k.clone(), s.clone(), o.clone()))
            }
            _ => None,
        })
        .collect();
    for (old, new, card) in moves {
        cards.retain(|(k, _)| *k != old);
        match cards.iter().position(|(k, _)| *k == new) {
            Some(i) if last_activity(&card) > last_activity(&cards[i].1) => cards[i].1 = card,
            Some(_) => {}
            None => cards.push((new, card)),
        }
    }
}

/// Of the ended cards that share a folder and source, only the most recently active stays.
fn drop_duplicate_ended(cards: &mut Vec<(Units, Object)>) {
    let mut groups: Vec<(String, Vec<(Units, f64)>)> = Vec::new();
    for (id, o) in cards.iter() {
        let path = match get(o, "projectPath") {
            Some(Json::Str(p)) if !p.is_empty() => String::from_utf16_lossy(p),
            _ => continue,
        };
        if !is_str(get(o, "status"), "ended") {
            continue;
        }
        let source = match get(o, "source") {
            Some(Json::Str(s)) => String::from_utf16_lossy(s),
            Some(v) => String::from_utf16_lossy(&liteplus_jsjson::stringify(v)),
            None => "undefined".into(),
        };
        let k = format!("{path}|{source}");
        let entry = (id.clone(), last_activity(o));
        match groups.iter_mut().find(|(g, _)| *g == k) {
            Some((_, ids)) => ids.push(entry),
            None => groups.push((k, vec![entry])),
        }
    }
    let mut gone: HashSet<Units> = HashSet::new();
    for (_, mut ranked) in groups.into_iter().filter(|(_, ids)| ids.len() > 1) {
        // Stable, newest first: of equals the first stays.
        ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        gone.extend(ranked.into_iter().skip(1).map(|(id, _)| id));
    }
    cards.retain(|(k, _)| !gone.contains(k));
}

/// `saveSnapshot`'s file text. The title counters are written in name order (Node: first-use order).
pub fn save(store: &Store, event_seq: f64, mq_offset: f64, now: f64) -> String {
    let mut sessions = Object::default();
    for id in store.ids() {
        let Some(o) = store.get(&id) else { continue };
        let k = match get(o, "sessionId") {
            Some(Json::Str(s)) if !s.is_empty() => s.clone(),
            _ => id.clone(),
        };
        if k.starts_with(&units("external-")) {
            continue;
        }
        let mut kept = o.clone();
        kept.remove(&units("pendingRequest"));
        kept.remove(&units("promptSuggestion"));
        sessions.set(k, Json::Obj(kept));
    }
    let mut names: Vec<(&Units, &f64)> = store.counters.iter().collect();
    names.sort_by(|a, b| a.0.cmp(b.0));
    let mut counters = Object::default();
    for (name, n) in names {
        counters.set(name.clone(), Json::Num(*n));
    }
    let mut pids = Object::default();
    for (pid, sid) in &store.matching.pid_to_session {
        if !sid.starts_with(&units("external-")) {
            pids.set(units(&pid.to_string()), Json::Str(sid.clone()));
        }
    }
    let mut resume = Object::default();
    for (term, old, when) in &store.matching.pending_resume {
        let mut info = Object::default();
        info.set(units("oldSessionId"), Json::Str(old.clone()));
        info.set(units("timestamp"), Json::Num(*when));
        resume.set(term.clone(), Json::Obj(info));
    }
    let mut snap = Object::default();
    for (k, v) in [
        ("version", Json::Num(1.0)),
        ("savedAt", Json::Num(now)),
        ("eventSeq", Json::Num(event_seq)),
        ("mqOffset", Json::Num(mq_offset)),
        ("sessions", Json::Obj(sessions)),
        ("projectSessionCounters", Json::Obj(counters)),
        ("pidToSession", Json::Obj(pids)),
        ("pendingResume", Json::Obj(resume)),
    ] {
        snap.set(units(k), v);
    }
    String::from_utf16_lossy(&liteplus_jsjson::stringify(&Json::Obj(snap)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(j: &Json) -> String {
        String::from_utf16_lossy(&liteplus_jsjson::stringify(j))
    }

    #[test]
    fn only_dashboard_terminals_come_back_with_their_terminal_gone() {
        let file = r#"{"version":1,"mqOffset":42,"eventSeq":9,"sessions":{
            "a":{"sessionId":"a","source":"ssh","status":"working","cachedPid":7,"terminalId":"term-1"},
            "b":{"sessionId":"b","source":"hook","status":"working"},
            "c":{"sessionId":"c","source":"ssh","status":"ended"},
            "d":{"sessionId":"d","source":"ssh","status":"working","cachedPid":8}}}"#;
        let mut store = Store::default();
        let loaded = load(
            &mut store,
            file,
            5.0,
            &|p| matches!(p, Json::Num(n) if *n == 7.0),
        );
        assert_eq!(loaded.returned, Some(Json::Num(42.0)));
        assert_eq!(loaded.event_seq, Some(Json::Num(9.0)));
        assert_eq!(store.ids(), vec![units("a"), units("d")]);
        let a = text(&Json::Obj(
            store.get(&units("a")).cloned().unwrap_or_default(),
        ));
        assert!(
            a.contains("\"status\":\"idle\"")
                && a.contains("\"lastTerminalId\":\"term-1\"")
                && a.contains("process still alive")
        );
        // A card with no terminal gets no lastTerminalId (Node's `undefined`).
        let d = text(&Json::Obj(
            store.get(&units("d")).cloned().unwrap_or_default(),
        ));
        assert!(!d.contains("lastTerminalId") && d.contains("\"cachedPid\":null"));
        assert_eq!(store.matching.pid_to_session.get(&7), Some(&units("a")));
    }

    #[test]
    fn a_broken_file_starts_fresh_and_a_save_leaves_live_only_fields_out() {
        let mut store = Store::default();
        for bad in ["", "{", "[]", "{\"version\":2,\"sessions\":{}}"] {
            assert_eq!(
                load(&mut store, bad, 1.0, &|_| false).returned,
                None,
                "{bad}"
            );
        }
        let file = r#"{"version":1,"sessions":{"x":{"sessionId":"x","source":"ssh","pendingRequest":{"a":1},"promptSuggestion":"p"}}}"#;
        assert_eq!(
            load(&mut store, file, 1.0, &|_| false).returned,
            Some(Json::Num(0.0))
        );
        let saved = save(&store, 3.0, 4.0, 5.0);
        assert!(
            saved.starts_with("{\"version\":1,\"savedAt\":5,\"eventSeq\":3,\"mqOffset\":4,")
                && !saved.contains("pendingRequest")
                && !saved.contains("promptSuggestion")
                && saved.contains("SSH session preserved (no PID, terminal lost)"),
            "{saved}"
        );
    }
}
