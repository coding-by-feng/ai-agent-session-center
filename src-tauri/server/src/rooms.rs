//! `server/roomsMirror.ts`: the Mac's room list as the workspace writer last pushed it (or the saved
//! workspace snapshot's rooms until then), its revision, and the copy this machine sees. A pushed
//! list is read as zod reads it: keys in schema order, unknown fields dropped, `collapsed` and
//! `createdAt` defaulted, an unknown alert level dropped. String lengths are UTF-16 units.
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};

use crate::session_edits::ALERT_LEVELS;
use crate::text16::trim;

pub const MAX_ROOMS: usize = 200;
pub const MAX_NAME: usize = 100;
pub const MAX_ID: usize = 128;
pub const MAX_SESSIONS_PER_ROOM: usize = 500;
pub const MAX_SESSION_ID: usize = 200;
pub const MAX_SESSIONS_TOTAL: usize = 5_000;
const MAX_COLOR: usize = 64;
const MAX_ROOM_INDEX: f64 = 1_000_000.0;
/// `ROOM_OPS_PER_WINDOW`, `ROOM_OPS_WINDOW_MS`.
const OPS_PER_WINDOW: u32 = 20;
const OPS_WINDOW_MS: f64 = 10_000.0;

fn text(v: Option<&Json>, min: usize, max: usize) -> Option<Units> {
    match v {
        Some(Json::Str(s)) if (min..=max).contains(&s.len()) => Some(s.clone()),
        _ => None,
    }
}

/// One room (`roomSchema`), or None when zod would refuse it.
fn room(v: &Json) -> Option<Object> {
    let Json::Obj(r) = v else { return None };
    let get = |k: &str| r.get(&units(k));
    let id = text(get("id"), 1, MAX_ID)?;
    let name = text(get("name"), 0, MAX_NAME)?;
    let Some(Json::Arr(ids)) = get("sessionIds") else {
        return None;
    };
    if ids.len() > MAX_SESSIONS_PER_ROOM {
        return None;
    }
    let ids: Vec<Json> = ids
        .iter()
        .map(|s| text(Some(s), 1, MAX_SESSION_ID).map(Json::Str))
        .collect::<Option<_>>()?;
    let collapsed = match get("collapsed") {
        None => false,
        Some(Json::Bool(b)) => *b,
        Some(_) => return None,
    };
    let created_at = match get("createdAt") {
        None => 0.0,
        Some(Json::Num(n)) if n.is_finite() => *n,
        Some(_) => return None,
    };
    let mut o = Object::default();
    o.set(units("id"), Json::Str(id));
    o.set(units("name"), Json::Str(name));
    o.set(units("sessionIds"), Json::Arr(ids));
    o.set(units("collapsed"), Json::Bool(collapsed));
    o.set(units("createdAt"), Json::Num(created_at));
    match get("roomIndex") {
        None => {}
        Some(Json::Num(n)) if n.fract() == 0.0 && n.abs() <= MAX_ROOM_INDEX => {
            o.set(units("roomIndex"), Json::Num(*n))
        }
        Some(_) => return None,
    }
    match get("listOrder") {
        None => {}
        Some(Json::Num(n)) if n.is_finite() => o.set(units("listOrder"), Json::Num(*n)),
        Some(_) => return None,
    }
    match get("color") {
        None => {}
        Some(c) => o.set(units("color"), Json::Str(text(Some(c), 0, MAX_COLOR)?)),
    }
    // `.optional().catch(undefined)`: anything but a known level is left out.
    if let Some(Json::Str(level)) = get("alertLevel") {
        if ALERT_LEVELS.iter().any(|l| units(l) == *level) {
            o.set(units("alertLevel"), Json::Str(level.clone()));
        }
    }
    Some(o)
}

/// `parseRoomList`: a pushed `{ rooms }`, or None when it is malformed or over a limit.
pub fn parse_room_list(body: &Json) -> Option<Vec<Json>> {
    let Json::Obj(b) = body else { return None };
    let Some(Json::Arr(list)) = b.get(&units("rooms")) else {
        return None;
    };
    if list.len() > MAX_ROOMS {
        return None;
    }
    let rooms: Vec<Object> = list.iter().map(room).collect::<Option<_>>()?;
    let mut seen = HashSet::new();
    let mut total = 0;
    for r in &rooms {
        let Some(Json::Str(id)) = r.get(&units("id")) else {
            return None;
        };
        if !seen.insert(id.clone()) {
            return None;
        }
        if let Some(Json::Arr(ids)) = r.get(&units("sessionIds")) {
            total += ids.len();
        }
    }
    (total <= MAX_SESSIONS_TOTAL).then(|| rooms.into_iter().map(Json::Obj).collect())
}

/// `createRoomsMirror`, seeded from the snapshot file on first use.
#[derive(Default)]
pub struct Mirror {
    rooms: Option<Vec<Json>>,
    json: Units,
    revision: f64,
    /// `workspace-snapshot.json` in the data folder; None is no snapshot.
    pub seed: Option<PathBuf>,
}

impl Mirror {
    fn ensure(&mut self) -> &Vec<Json> {
        if self.rooms.is_none() {
            let seeded = self
                .seed
                .as_ref()
                .and_then(|p| std::fs::read_to_string(p).ok())
                .map_or_else(Vec::new, |text| {
                    let rooms = match parse(&units(&text)) {
                        Some(Json::Obj(s)) => s
                            .get(&units("rooms"))
                            .cloned()
                            .unwrap_or(Json::Arr(Vec::new())),
                        // `snapshot?.rooms ?? []`: a snapshot that is not an object has no rooms.
                        Some(_) => Json::Arr(Vec::new()),
                        None => return Vec::new(), // unreadable: no rooms
                    };
                    let mut body = Object::default();
                    body.set(units("rooms"), rooms);
                    parse_room_list(&Json::Obj(body)).unwrap_or_default()
                });
            self.json = stringify(&Json::Arr(seeded.clone()));
            self.rooms = Some(seeded);
        }
        self.rooms.get_or_insert_with(Vec::new)
    }

    /// `get()`: the list and its revision.
    pub fn get(&mut self) -> (Vec<Json>, f64) {
        (self.ensure().clone(), self.revision)
    }

    /// `set(next)`: the same list again is no change and no new revision.
    pub fn set(&mut self, next: Vec<Json>) -> (bool, f64) {
        let json = stringify(&Json::Arr(next.clone()));
        if self.rooms.is_some() && json == self.json {
            return (false, self.revision);
        }
        self.rooms = Some(next);
        self.json = json;
        self.revision += 1.0;
        (true, self.revision)
    }

    /// `touch()`: a new revision for the same list.
    pub fn touch(&mut self) -> f64 {
        self.ensure();
        self.revision += 1.0;
        self.revision
    }
}

/// `roomsViewFor(rooms, true, getSession)`: this machine sees every room, each id mapped to its
/// session's current id (an id no session answers to stays), duplicates dropped.
pub fn local_view(rooms: &[Json], current_id: &dyn Fn(&Units) -> Option<Units>) -> Vec<Json> {
    rooms
        .iter()
        .map(|r| {
            let Json::Obj(r) = r else { return r.clone() };
            let mut out = r.clone();
            let mut ids: Vec<Units> = Vec::new();
            if let Some(Json::Arr(list)) = r.get(&units("sessionIds")) {
                for id in list {
                    let Json::Str(id) = id else { continue };
                    let id = current_id(id).unwrap_or_else(|| id.clone());
                    if !ids.contains(&id) {
                        ids.push(id);
                    }
                }
            }
            out.set(
                units("sessionIds"),
                Json::Arr(ids.into_iter().map(Json::Str).collect()),
            );
            Json::Obj(out)
        })
        .collect()
}

/// `ROOM_COLOR_PALETTE`.
const PALETTE: [&str; 8] = [
    "var(--accent-orange)",
    "#4a9eff",
    "var(--accent-green)",
    "var(--accent-purple)",
    "var(--accent-yellow)",
    "#ff69b4",
    "var(--accent-cyan)",
    "#ff7043",
];

/// `opNameSchema`: trimmed, one line, not empty.
fn op_name(v: Option<&Json>) -> Option<Units> {
    let Some(Json::Str(name)) = v else {
        return None;
    };
    let name = trim(name);
    let is_control = |u: &u16| *u < 0x20 || (0x7f..=0x9f).contains(u);
    let fits = (1..=MAX_NAME).contains(&name.len()) && !name.iter().any(is_control);
    fits.then(|| name.to_vec())
}

/// The value itself, when it is null or one of these words.
fn one_of(v: Option<&Json>, words: &[&str]) -> Option<Json> {
    match v {
        Some(Json::Null) => Some(Json::Null),
        Some(Json::Str(t)) if words.iter().any(|w| units(w) == *t) => v.cloned(),
        _ => None,
    }
}

/// `parseRoomOp`: one room change from another device; no field but its own.
pub fn parse_room_op(body: &Json) -> Option<Object> {
    let Json::Obj(b) = body else { return None };
    let get = |k: &str| b.get(&units(k));
    let Some(Json::Str(kind)) = get("type") else {
        return None;
    };
    let kind = String::from_utf16(kind).ok()?;
    let room = || text(get("roomId"), 1, MAX_ID).map(Json::Str);
    let session = || text(get("sessionId"), 1, MAX_SESSION_ID).map(Json::Str);
    let fields: Vec<(&str, Json)> = match kind.as_str() {
        "create" => {
            let mut fields = vec![("name", Json::Str(op_name(get("name"))?))];
            if get("sessionId").is_some() {
                fields.push(("sessionId", session()?));
            }
            fields
        }
        "rename" => vec![
            ("roomId", room()?),
            ("name", Json::Str(op_name(get("name"))?)),
        ],
        "color" => vec![
            ("roomId", room()?),
            ("color", one_of(get("color"), &PALETTE)?),
        ],
        "alert-level" => vec![
            ("roomId", room()?),
            ("level", one_of(get("level"), &ALERT_LEVELS)?),
        ],
        "delete" => vec![("roomId", room()?)],
        "move" => {
            let to = match get("roomId") {
                Some(Json::Null) => Json::Null,
                _ => room()?,
            };
            vec![("sessionId", session()?), ("roomId", to)]
        }
        "reorder" => {
            let Some(Json::Arr(list)) = get("roomIds") else {
                return None;
            };
            let ids: Option<Vec<Units>> = list.iter().map(|v| text(Some(v), 1, MAX_ID)).collect();
            let ids = ids.filter(|ids| (1..=MAX_ROOMS).contains(&ids.len()))?;
            let mut seen = HashSet::new();
            if !ids.iter().all(|id| seen.insert(id)) {
                return None;
            }
            let ids = ids.into_iter().map(Json::Str).collect();
            vec![("roomIds", Json::Arr(ids))]
        }
        _ => return None,
    };
    if b.iter().count() != fields.len() + 1 {
        return None;
    }
    let mut op = Object::default();
    op.set(units("type"), Json::Str(units(&kind)));
    for (key, value) in fields {
        op.set(units(key), value);
    }
    Some(op)
}

/// A session by any id it has gone by: its current id, and whether it is shared.
pub type Lookup<'a> = &'a dyn Fn(&Units) -> Option<(Units, bool)>;

/// `cutRoom`, for a remote device: the sessions shared with it, and how many are not.
fn cut(room: &Object, lookup: Lookup) -> (Vec<Units>, usize) {
    let (mut ids, mut hidden) = (Vec::<Units>::new(), 0);
    let Some(Json::Arr(list)) = room.get(&units("sessionIds")) else {
        return (ids, hidden);
    };
    for id in list {
        let Json::Str(id) = id else { continue };
        match lookup(id) {
            Some((id, true)) if ids.contains(&id) => {}
            Some((id, true)) => ids.push(id),
            _ => hidden += 1,
        }
    }
    (ids, hidden)
}

/// `roomsViewFor(rooms, false, getSession)`: no room whose sessions are all hidden from the device.
pub fn remote_view(rooms: &[Json], lookup: Lookup) -> Vec<Json> {
    let one = |r: &Json| {
        let Json::Obj(r) = r else { return None };
        let (ids, hidden) = cut(r, lookup);
        if hidden > 0 && ids.is_empty() {
            return None;
        }
        let mut out = r.clone();
        let ids = ids.into_iter().map(Json::Str).collect();
        out.set(units("sessionIds"), Json::Arr(ids));
        Some(Json::Obj(out))
    };
    rooms.iter().filter_map(one).collect()
}

/// `hiddenSessionCount`, for a remote device.
pub fn hidden_count(room: &Object, lookup: Lookup) -> usize {
    cut(room, lookup).1
}

/// `overOpBudget`: how many changes a device asked for in its window of 10 seconds.
#[derive(Default)]
pub struct Budget(HashMap<String, (f64, u32)>);

impl Budget {
    pub fn is_over(&mut self, key: &str, now: f64) -> bool {
        self.0.retain(|_, (began, _)| now - *began < OPS_WINDOW_MS);
        let window = self.0.entry(key.into()).or_insert((now, 0));
        window.1 += 1;
        window.1 > OPS_PER_WINDOW
    }
}

/// Where a change names what the caller may not see, or reaches what is hidden from it.
pub enum Refusal {
    Session,
    Room,
    Hidden,
}

/// The change as it is handed to the writer (its session under its current id), or why it is not.
pub fn check_op(
    op: &Object,
    rooms: &[Json],
    is_local: bool,
    lookup: Lookup,
) -> Result<Object, Refusal> {
    let get = |k: &str| op.get(&units(k));
    let is = |k: &str| get("type") == Some(&Json::Str(units(k)));
    let mut forwarded = op.clone();
    if let (true, Some(Json::Str(id))) = (is("move") || is("create"), get("sessionId")) {
        let seen = lookup(id).filter(|(_, shared)| is_local || *shared);
        let (id, _) = seen.ok_or(Refusal::Session)?;
        forwarded.set(units("sessionId"), Json::Str(id));
    }
    let view = match is_local {
        true => rooms.to_vec(),
        false => remote_view(rooms, lookup),
    };
    let named = |rooms: &[Json], id: &Json| {
        let of = |r: &Json| match r {
            Json::Obj(r) if r.get(&units("id")) == Some(id) => Some(r.clone()),
            _ => None,
        };
        rooms.iter().find_map(of)
    };
    if let (true, Some(Json::Arr(ids))) = (is("reorder"), get("roomIds")) {
        if !ids.iter().all(|id| named(&view, id).is_some()) {
            return Err(Refusal::Room);
        }
    }
    let room = get("roomId").filter(|id| **id != Json::Null);
    if let Some(id) = room.filter(|_| !is("create") && !is("reorder")) {
        if named(&view, id).is_none() {
            return Err(Refusal::Room);
        }
        let whole = || named(rooms, id).is_none_or(|r| hidden_count(&r, lookup) == 0);
        if (is("delete") || is("alert-level")) && !is_local && !whole() {
            return Err(Refusal::Hidden);
        }
    }
    Ok(forwarded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_rooms_as_zod_does() {
        let body = liteplus_jsjson::parse(&units(
            r##"{"rooms":[{"extra":1,"alertLevel":"nope","color":"#x","sessionIds":["a"],"name":"N","id":"r1","listOrder":2,"roomIndex":3},{"alertLevel":"loud","id":"r2","name":"","sessionIds":[],"collapsed":true,"createdAt":5}]}"##,
        ))
        .unwrap();
        let rooms = parse_room_list(&body).unwrap();
        assert_eq!(
            String::from_utf16_lossy(&stringify(&Json::Arr(rooms))),
            r##"[{"id":"r1","name":"N","sessionIds":["a"],"collapsed":false,"createdAt":0,"roomIndex":3,"listOrder":2,"color":"#x"},{"id":"r2","name":"","sessionIds":[],"collapsed":true,"createdAt":5,"alertLevel":"loud"}]"##
        );
        let dup = liteplus_jsjson::parse(&units(r#"{"rooms":[{"id":"a","name":"","sessionIds":[]},{"id":"a","name":"","sessionIds":[]}]}"#)).unwrap();
        assert!(parse_room_list(&dup).is_none());
    }

    #[test]
    fn seeds_from_the_snapshot_once() {
        let dir = std::env::temp_dir().join(format!("liteplus-rooms-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("workspace-snapshot.json");
        let seeded = |text: &str| {
            std::fs::write(&file, text).unwrap();
            let mut m = Mirror {
                seed: Some(file.clone()),
                ..Mirror::default()
            };
            let (rooms, revision) = m.get();
            (
                String::from_utf16_lossy(&stringify(&Json::Arr(rooms))),
                revision,
            )
        };
        let room = r#"{"rooms":[{"id":"a","name":"A","sessionIds":["s"],"alertLevel":"x"}],"sessions":[]}"#;
        assert_eq!(
            seeded(room).0,
            r#"[{"id":"a","name":"A","sessionIds":["s"],"collapsed":false,"createdAt":0}]"#
        );
        // `snapshot?.rooms ?? []`, an unreadable file and an invalid list are all no rooms.
        for text in [
            "null",
            "[1]",
            "{",
            r#"{"rooms":null}"#,
            r#"{"rooms":[{"id":""}]}"#,
        ] {
            assert_eq!(seeded(text), ("[]".to_string(), 0.0), "{text}");
        }
        // Read on first use only; a pushed list replaces it under revision 1.
        let mut m = Mirror {
            seed: Some(file.clone()),
            ..Mirror::default()
        };
        std::fs::write(&file, room).unwrap();
        assert_eq!(m.get().0.len(), 1);
        std::fs::write(&file, "{}").unwrap();
        assert_eq!(m.get().0.len(), 1);
        assert_eq!(m.set(Vec::new()), (true, 1.0));
        assert_eq!(m.set(Vec::new()), (false, 1.0));
        assert_eq!(m.touch(), 2.0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
