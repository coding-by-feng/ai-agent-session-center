//! The shared prompt queue (`session_queues`) as the original keeps it. While Node still writes the
//! queues (the PUT and append routes, MCP centrals), Rust copies each stored record exactly, the
//! version (`updatedAt`) included: windows send it back as `baseUpdatedAt`, so a version of Rust's
//! own would fail Node's stale check. A record replaces the copy only when its version is newer.
use liteplus_jsjson::{stringify, units, Json, Object, Units};

use crate::db::{Db, Error, Val};
use crate::queue_codec::{decode, encode, QueueRow};

/// One record (`{ sessionId, items, automation, updatedAt }`), read the way Node broadcasts it.
struct Record<'a> {
    session_id: &'a Units,
    items: &'a [Json],
    automation: &'a Json,
    updated_at: f64,
}

fn told(o: &Object) -> Option<Record<'_>> {
    let (Some(Json::Str(session_id)), Some(Json::Arr(items)), Some(Json::Num(updated_at))) = (
        o.get(&units("sessionId")),
        o.get(&units("items")),
        o.get(&units("updatedAt")),
    ) else {
        return None;
    };
    Some(Record {
        session_id,
        items,
        automation: o.get(&units("automation")).unwrap_or(&Json::Null),
        updated_at: *updated_at,
    })
}

fn write(db: &Db, r: &Record) -> Result<(), Error> {
    let (items, automation) = encode(r.items, r.automation);
    let text = |u: &Units| Val::Text(String::from_utf16_lossy(u));
    db.run(
        "INSERT INTO session_queues (session_id, items, automation, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET items = excluded.items, automation = excluded.automation,
           updated_at = excluded.updated_at",
        &[text(r.session_id), text(&items), automation.as_ref().map_or(Val::Null, text), Val::Num(r.updated_at)],
    )
}

pub fn stored_version(db: &Db, id: &Units) -> Option<f64> {
    let rows = db
        .all(
            "SELECT updated_at FROM session_queues WHERE session_id = ?",
            &[Val::Text(String::from_utf16_lossy(id))],
        )
        .ok()?;
    match rows.first() {
        Some(Json::Obj(o)) => match o.get(&units("updated_at")) {
            Some(Json::Num(n)) => Some(*n),
            _ => None,
        },
        _ => None,
    }
}

/// A `QUEUE_UPDATE` message (or one record of `GET /api/queues`): stored when it is newer than the
/// copy. Returns whether it was stored.
pub fn apply(db: &Db, message: &Object) -> Result<bool, Error> {
    let Some(r) = told(message) else {
        return Ok(false);
    };
    if stored_version(db, r.session_id).is_some_and(|v| v >= r.updated_at) {
        return Ok(false);
    }
    write(db, &r).map(|()| true)
}

/// `GET /api/queues`' list replaces every copy, in its order (Node's insert order).
pub fn replace_all(db: &Db, queues: &[Json]) -> Result<(), Error> {
    db.exec("DELETE FROM session_queues")?;
    let objects = queues.iter().filter_map(|q| match q {
        Json::Obj(o) => Some(o),
        _ => None,
    });
    for r in objects.filter_map(told) {
        write(db, &r)?;
    }
    Ok(())
}

fn to_json(r: crate::queue_codec::QueueRecord) -> Json {
    let mut o = Object::default();
    o.set(units("sessionId"), Json::Str(r.session_id));
    o.set(units("items"), Json::Arr(r.items));
    o.set(units("automation"), r.automation);
    o.set(units("updatedAt"), Json::Num(r.updated_at));
    Json::Obj(o)
}

fn records(
    db: &Db,
    sql: &str,
    args: &[Val],
) -> Result<Vec<crate::queue_codec::QueueRecord>, Error> {
    let text = |o: &Object, k: &str| match o.get(&units(k)) {
        Some(Json::Str(s)) => Some(s.clone()),
        _ => None,
    };
    Ok(db
        .all(sql, args)?
        .iter()
        .filter_map(|r| match r {
            Json::Obj(o) => decode(QueueRow {
                session_id: text(o, "session_id").unwrap_or_default(),
                items: text(o, "items").unwrap_or_default(),
                automation: text(o, "automation"),
                updated_at: match o.get(&units("updated_at")) {
                    Some(Json::Num(n)) => *n,
                    _ => 0.0,
                },
            }),
            _ => None,
        })
        .collect())
}

fn rows(db: &Db, sql: &str, args: &[Val]) -> Result<Vec<Json>, Error> {
    Ok(records(db, sql, args)?.into_iter().map(to_json).collect())
}

const ONE: &str = "SELECT * FROM session_queues WHERE session_id = ?";

/// `getSessionQueue`.
pub fn record(db: &Db, id: &Units) -> Result<Option<crate::queue_codec::QueueRecord>, Error> {
    let id = Val::Text(String::from_utf16_lossy(id));
    Ok(records(db, ONE, &[id])?.into_iter().next())
}

/// `GET /sessions/:id/queue`: the record, or `{ sessionId, items: null, automation: null,
/// updatedAt: 0 }` when there is none (or its items are unreadable).
pub fn get(db: &Db, id: &str) -> Result<Units, Error> {
    let found = rows(db, ONE, &[Val::Text(id.into())])?;
    Ok(stringify(&found.into_iter().next().unwrap_or_else(|| {
        let mut o = Object::default();
        o.set(units("sessionId"), Json::Str(units(id)));
        o.set(units("items"), Json::Null);
        o.set(units("automation"), Json::Null);
        o.set(units("updatedAt"), Json::Num(0.0));
        Json::Obj(o)
    })))
}

/// `GET /queues` for this Mac: every record, `{ queues: [...] }`.
pub fn all(db: &Db) -> Result<Units, Error> {
    let mut o = Object::default();
    o.set(
        units("queues"),
        Json::Arr(rows(db, "SELECT * FROM session_queues", &[])?),
    );
    Ok(stringify(&Json::Obj(o)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use liteplus_jsjson::parse;

    fn obj(text: &str) -> Object {
        match parse(&units(text)) {
            Some(Json::Obj(o)) => o,
            _ => panic!("{text}"),
        }
    }

    #[test]
    fn keeps_the_newest_version() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let s = |u: Units| String::from_utf16_lossy(&u);
        assert_eq!(
            s(get(&db, "a").unwrap()),
            r#"{"sessionId":"a","items":null,"automation":null,"updatedAt":0}"#
        );
        assert!(apply(&db, &obj(r#"{"type":"queue_update","sessionId":"a","items":[{"id":1}],"automation":{"paused":true},"updatedAt":5,"originClientId":null}"#)).unwrap());
        assert!(!apply(
            &db,
            &obj(r#"{"sessionId":"a","items":[],"automation":null,"updatedAt":5}"#)
        )
        .unwrap());
        assert!(!apply(
            &db,
            &obj(r#"{"sessionId":"a","items":[],"automation":null,"updatedAt":4}"#)
        )
        .unwrap());
        assert!(apply(
            &db,
            &obj(r#"{"sessionId":"b","items":[],"automation":null,"updatedAt":1}"#)
        )
        .unwrap());
        assert!(!apply(&db, &obj(r#"{"sessionId":"c","items":"x","updatedAt":1}"#)).unwrap());
        assert_eq!(
            s(get(&db, "a").unwrap()),
            r#"{"sessionId":"a","items":[{"id":1}],"automation":{"paused":true},"updatedAt":5}"#
        );
        assert_eq!(
            s(all(&db).unwrap()),
            r#"{"queues":[{"sessionId":"a","items":[{"id":1}],"automation":{"paused":true},"updatedAt":5},{"sessionId":"b","items":[],"automation":null,"updatedAt":1}]}"#
        );
        replace_all(
            &db,
            &[Json::Obj(obj(
                r#"{"sessionId":"b","items":[2],"automation":null,"updatedAt":9}"#,
            ))],
        )
        .unwrap();
        assert_eq!(
            s(all(&db).unwrap()),
            r#"{"queues":[{"sessionId":"b","items":[2],"automation":null,"updatedAt":9}]}"#
        );
    }
}
