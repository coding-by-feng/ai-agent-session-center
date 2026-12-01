//! Session notes (`server/apiRouter.ts` notes routes, `server/db.ts` note functions).
use liteplus_jsjson::{units, Json, Object};

use crate::db::{Db, Error, Val};
use crate::zod::{expected, string};

/// One route's answer: status and JSON body.
pub type Answer = (u16, Json);

/// `noteSchema` (`text: z.string().min(1).max(50000)`): the text, or the 400 message.
fn validate(body: Option<&Json>) -> Result<Vec<u16>, String> {
    let Some(Json::Obj(b)) = body else {
        return Err(expected("", "object", body));
    };
    let text = b.get(&units("text"));
    let mut issues = Vec::new();
    string("text", text, Some(1), 50_000, &mut issues);
    match text {
        Some(Json::Str(t)) if issues.is_empty() => Ok(t.clone()),
        _ => Err(issues.join("; ")),
    }
}

fn is_space(c: u16) -> bool {
    matches!(c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A)
        || matches!(c, 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

/// `String.prototype.trim`.
fn trim(u: &[u16]) -> String {
    let start = u.iter().position(|c| !is_space(*c)).unwrap_or(u.len());
    let end = u
        .iter()
        .rposition(|c| !is_space(*c))
        .map_or(start, |e| e + 1);
    String::from_utf16_lossy(&u[start..end])
}

/// `{ error }`.
fn error(status: u16, msg: &str) -> Answer {
    let mut o = Object::default();
    o.set(units("error"), Json::Str(units(msg)));
    (status, Json::Obj(o))
}

/// `validateBody`'s 400: `{ success: false, error }`.
fn bad_body(msg: String) -> Answer {
    let mut o = Object::default();
    o.set(units("success"), Json::Bool(false));
    o.set(units("error"), Json::Str(units(&msg)));
    (400, Json::Obj(o))
}

impl Db {
    pub(crate) fn notes_schema(&self) -> Result<(), Error> {
        self.exec(
            "CREATE TABLE IF NOT EXISTS notes (
               id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, text TEXT,
               created_at INTEGER, updated_at INTEGER, FOREIGN KEY (session_id) REFERENCES sessions(id));
             CREATE INDEX IF NOT EXISTS idx_notes_session_id ON notes(session_id);",
        )
    }
}

fn internal() -> Answer {
    (500, Json::Str(units("Internal Server Error")))
}

/// `GET /db/sessions/:id/notes`.
pub fn list(db: &Db, session: &str) -> Answer {
    let rows = db.notes_schema().and_then(|()| {
        db.all(
            "SELECT * FROM notes WHERE session_id = ? ORDER BY created_at DESC",
            &[Val::Text(session.into())],
        )
    });
    rows.map_or_else(|_| internal(), |r| (200, Json::Arr(r)))
}

/// `POST /db/sessions/:id/notes`: `addNote`.
pub fn add(db: &Db, session: &str, body: Option<&Json>, now: f64) -> Answer {
    let text = match validate(body) {
        Ok(t) => trim(&t),
        Err(msg) => return bad_body(msg),
    };
    let id = db.notes_schema().and_then(|()| {
        db.run(
            "INSERT INTO notes (session_id, text, created_at, updated_at) VALUES (?, ?, ?, ?)",
            &[
                Val::Text(session.into()),
                Val::Text(text.clone()),
                Val::Num(now),
                Val::Num(now),
            ],
        )?;
        Ok(db.last_insert_rowid())
    });
    let Ok(id) = id else { return internal() };
    let mut o = Object::default();
    o.set(units("id"), Json::Num(id as f64));
    o.set(units("session_id"), Json::Str(units(session)));
    o.set(units("text"), Json::Str(units(&text)));
    o.set(units("created_at"), Json::Num(now));
    o.set(units("updated_at"), Json::Num(now));
    (200, Json::Obj(o))
}

pub fn is_js_space(c: char) -> bool {
    u16::try_from(u32::from(c)).is_ok_and(is_space)
}

/// JS `Number(text)` for a route parameter: decimal, `0x`/`0o`/`0b`, surrounding spaces.
pub fn js_number(text: &str) -> f64 {
    let t = text.trim_matches(is_js_space);
    let radix = |p: &str, r: u32| {
        t.strip_prefix(p)
            .or_else(|| t.strip_prefix(&p.to_uppercase()))
            .map(|d| {
                if d.is_empty() {
                    f64::NAN
                } else {
                    u128::from_str_radix(d, r)
                        .ok()
                        .filter(|_| !d.starts_with('+'))
                        .map_or(f64::NAN, |n| n as f64)
                }
            })
    };
    if let Some(n) = radix("0x", 16)
        .or_else(|| radix("0o", 8))
        .or_else(|| radix("0b", 2))
    {
        return n;
    }
    match t {
        "" => 0.0,
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ if t.chars().all(|c| c.is_ascii_digit() || "+-.eE".contains(c))
            && t.chars().any(|c| c.is_ascii_digit()) =>
        {
            t.parse().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

/// `PUT /db/notes/:id`: validate, then the id, then `updateNote`.
pub fn update(db: &Db, id: &str, body: Option<&Json>, now: f64) -> Answer {
    let text = match validate(body) {
        Ok(t) => trim(&t),
        Err(msg) => return bad_body(msg),
    };
    let id = js_number(id);
    if !(id.is_finite() && id.fract() == 0.0) {
        return error(400, "Invalid note id");
    }
    let changed = db.notes_schema().and_then(|()| {
        db.changes(
            "UPDATE notes SET text = ?, updated_at = ? WHERE id = ?",
            &[Val::Text(text), Val::Num(now), Val::Num(id)],
        )
    });
    match changed {
        Ok(0) => error(404, "Note not found"),
        Ok(_) => match db.all("SELECT * FROM notes WHERE id = ?", &[Val::Num(id)]) {
            Ok(rows) => rows
                .into_iter()
                .next()
                .map_or_else(|| error(404, "Note not found"), |r| (200, r)),
            Err(_) => internal(),
        },
        Err(_) => internal(),
    }
}

/// `DELETE /db/notes/:id`: always `{ ok: true }`.
pub fn delete(db: &Db, id: &str) -> Answer {
    let gone = db
        .notes_schema()
        .and_then(|()| db.run("DELETE FROM notes WHERE id = ?", &[Val::Num(js_number(id))]));
    if gone.is_err() {
        return internal();
    }
    let mut o = Object::default();
    o.set(units("ok"), Json::Bool(true));
    (200, Json::Obj(o))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_as_js() {
        assert_eq!(js_number(" 2 "), 2.0);
        assert_eq!(js_number("0x10"), 16.0);
        assert_eq!(js_number(""), 0.0);
        assert!(js_number("1a").is_nan());
        assert!(js_number("0x").is_nan());
        assert_eq!(js_number("1e1"), 10.0);
    }

    #[test]
    fn note_schema() {
        let v = |t: &str| validate(liteplus_jsjson::parse(&units(t)).as_ref());
        assert_eq!(
            v("{}"),
            Err("text: Invalid input: expected string, received undefined".into())
        );
        assert_eq!(
            v(r#"{"text":""}"#),
            Err("text: Too small: expected string to have >=1 characters".into())
        );
        assert_eq!(trim(&v(r#"{"text":"  hi \n"}"#).unwrap_or_default()), "hi");
    }
}
