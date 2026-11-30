//! `server/roomsMirror.ts`: the Mac's room list as the workspace writer last pushed it (or the saved
//! workspace snapshot's rooms until then), its revision, and the copy this machine sees. A pushed
//! list is read as zod reads it: keys in schema order, unknown fields dropped, `collapsed` and
//! `createdAt` defaulted, an unknown alert level dropped. String lengths are UTF-16 units.
use std::collections::HashSet;
use std::path::PathBuf;

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};

use crate::session_edits::ALERT_LEVELS;

pub const MAX_ROOMS: usize = 200;
pub const MAX_NAME: usize = 100;
pub const MAX_ID: usize = 128;
pub const MAX_SESSIONS_PER_ROOM: usize = 500;
pub const MAX_SESSION_ID: usize = 200;
pub const MAX_SESSIONS_TOTAL: usize = 5_000;
const MAX_COLOR: usize = 64;
const MAX_ROOM_INDEX: f64 = 1_000_000.0;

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
