//! Saved prompts (`promptSnippets.ts`): the one list this computer keeps.
use liteplus_jsjson::{units, Json, Object, Units};

use crate::db::{Db, Error, Val};
use crate::queue_write::{object, refused, whole, Done};
use crate::text16::{lossy, trim};
use crate::zod::string;

const MAX: usize = 500;
const MAX_TEXT: usize = 64 * 1024;
const MAX_LABEL: usize = 120;
const MAX_USES: f64 = 1_000_000.0;

/// The list's revision: never behind the clock, never repeated.
#[derive(Default)]
pub struct Revision(f64);

impl Revision {
    fn bump(&mut self, now: f64) -> f64 {
        self.0 = now.max(self.0 + 1.0);
        self.0
    }

    fn current(&mut self, now: f64) -> f64 {
        match self.0 == 0.0 {
            true => self.bump(now),
            false => self.0,
        }
    }
}

fn get<'a>(o: &'a Object, key: &str) -> Option<&'a Json> {
    o.get(&units(key))
}

impl Db {
    fn snippet_schema(&self) -> Result<(), Error> {
        self.exec(
            "CREATE TABLE IF NOT EXISTS prompt_snippets (
            id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL UNIQUE, label TEXT NOT NULL DEFAULT '',
            use_count INTEGER NOT NULL DEFAULT 0, last_used_at INTEGER, created_at INTEGER NOT NULL)",
        )
    }

    fn snippets(&self) -> Result<Json, Error> {
        let rows = self.all(
            "SELECT * FROM prompt_snippets ORDER BY created_at DESC, id DESC",
            &[],
        )?;
        let of = |row: &Json| match row {
            Json::Obj(o) => {
                let get = |k| get(o, k).cloned().unwrap_or(Json::Null);
                object([
                    ("id", get("id")),
                    ("text", get("text")),
                    ("label", get("label")),
                    ("useCount", get("use_count")),
                    ("lastUsedAt", get("last_used_at")),
                    ("createdAt", get("created_at")),
                ])
            }
            _ => Json::Null,
        };
        Ok(Json::Arr(rows.iter().map(of).collect()))
    }

    fn snippet_with(&self, text: &str) -> Result<Option<Json>, Error> {
        let rows = self.all(
            "SELECT id FROM prompt_snippets WHERE text = ?",
            &[Val::Text(text.into())],
        )?;
        Ok(rows.first().and_then(|row| match row {
            Json::Obj(o) => get(o, "id").cloned(),
            _ => None,
        }))
    }

    fn snippet_count(&self) -> Result<usize, Error> {
        Ok(self.all("SELECT id FROM prompt_snippets", &[])?.len())
    }

    fn add_snippet(&self, s: &Snippet, now: f64) -> Result<f64, Error> {
        self.run(
            "INSERT INTO prompt_snippets (text, label, use_count, last_used_at, created_at) VALUES (?, ?, ?, ?, ?)",
            &[
                Val::Text(lossy(&s.text)),
                Val::Text(lossy(&s.label)),
                Val::Num(s.uses),
                s.last.map_or(Val::Null, Val::Num),
                Val::Num(s.created.unwrap_or(now)),
            ],
        )?;
        Ok(self.last_insert_rowid() as f64)
    }
}

/// A list's change and the answer it gets: the fields before the list.
fn answer<const N: usize>(
    db: &Db,
    revision: f64,
    first: [(&str, Json); N],
    tell: bool,
) -> Result<Done, Error> {
    let list = [
        ("revision", Json::Num(revision)),
        ("snippets", db.snippets()?),
    ];
    let mut body = Object::default();
    body.set(units("success"), Json::Bool(true));
    let mut told = Object::default();
    told.set(units("type"), Json::Str(units("snippets_update")));
    for (key, value) in first {
        body.set(units(key), value);
    }
    for (key, value) in list {
        told.set(units(key), value.clone());
        body.set(units(key), value);
    }
    Ok((200, Json::Obj(body), tell.then_some(Json::Obj(told))))
}

/// `z.string().max().transform(trim)`, and for a text `.pipe(min(1))`.
fn words(v: Option<&Json>, max: usize, needed: bool) -> Option<Units> {
    let mut out = Vec::new();
    string("", v, None, max, &mut out);
    match v {
        Some(Json::Str(t)) if out.is_empty() => {
            Some(trim(t).to_vec()).filter(|t| !needed || !t.is_empty())
        }
        _ => None,
    }
}

/// An optional label: the name, or none of a valid kind.
fn label(o: &Object) -> Option<Units> {
    match get(o, "label") {
        None => Some(Units::new()),
        v => words(v, MAX_LABEL, false),
    }
}

/// A route's id.
fn id_of(raw: &str) -> Option<f64> {
    let n = crate::notes::js_number(raw);
    (n.fract() == 0.0 && n > 0.0 && n <= 9_007_199_254_740_991.0).then_some(n)
}

/// `GET /snippets`.
pub fn list(db: &Db, rev: &mut Revision, now: f64) -> Result<Done, Error> {
    db.snippet_schema()?;
    answer(db, rev.current(now), [], false)
}

struct Snippet {
    text: Units,
    label: Units,
    uses: f64,
    last: Option<f64>,
    created: Option<f64>,
}

/// `POST /snippets`.
pub fn add(db: &Db, rev: &mut Revision, body: Option<&Json>, now: f64) -> Result<Done, Error> {
    db.snippet_schema()?;
    let said = match body {
        Some(Json::Obj(o)) => words(get(o, "text"), MAX_TEXT, true).zip(label(o)),
        _ => None,
    };
    let Some((text, label)) = said else {
        let why = "A saved prompt needs text (at most 64 KB) and an optional name";
        return Ok(refused(400, why));
    };
    let duplicate = |id, is| [("id", id), ("duplicate", Json::Bool(is))];
    if let Some(id) = db.snippet_with(&lossy(&text))? {
        return answer(db, rev.current(now), duplicate(id, true), false);
    }
    if db.snippet_count()? >= MAX {
        return Ok(refused(409, "At most 500 saved prompts; remove one first"));
    }
    let snippet = Snippet {
        text,
        label,
        uses: 0.0,
        last: None,
        created: None,
    };
    let id = Json::Num(db.add_snippet(&snippet, now)?);
    answer(db, rev.bump(now), duplicate(id, false), true)
}

fn gone() -> Done {
    refused(404, "No such saved prompt")
}

/// `PATCH /snippets/:id`.
pub fn rename(
    db: &Db,
    rev: &mut Revision,
    raw: &str,
    body: Option<&Json>,
    now: f64,
) -> Result<Done, Error> {
    db.snippet_schema()?;
    let name = match body {
        Some(Json::Obj(o)) => words(get(o, "label"), MAX_LABEL, false),
        _ => None,
    };
    let Some((id, name)) = id_of(raw).zip(name) else {
        return Ok(refused(400, "A name is at most 120 characters"));
    };
    let args = [Val::Text(lossy(&name)), Val::Num(id)];
    match db.changes("UPDATE prompt_snippets SET label = ? WHERE id = ?", &args)? {
        0 => Ok(gone()),
        _ => answer(db, rev.bump(now), [], true),
    }
}

/// `POST /snippets/:id/use`.
pub fn used(db: &Db, rev: &mut Revision, raw: &str, now: f64) -> Result<Done, Error> {
    db.snippet_schema()?;
    let sql = "UPDATE prompt_snippets SET use_count = use_count + 1, last_used_at = ? WHERE id = ?";
    let changed = match id_of(raw) {
        Some(id) => db.changes(sql, &[Val::Num(now), Val::Num(id)])?,
        None => 0,
    };
    match changed {
        0 => Ok(gone()),
        _ => answer(db, rev.bump(now), [], true),
    }
}

/// `DELETE /snippets/:id`: one already gone is not an error.
pub fn remove(db: &Db, rev: &mut Revision, raw: &str, now: f64) -> Result<Done, Error> {
    db.snippet_schema()?;
    let Some(id) = id_of(raw) else {
        return Ok(refused(400, "Bad id"));
    };
    let args = [Val::Num(id)];
    match db.changes("DELETE FROM prompt_snippets WHERE id = ?", &args)? {
        0 => answer(db, rev.current(now), [], false),
        _ => answer(db, rev.bump(now), [], true),
    }
}

/// One of `importSchema`'s snippets.
fn imported(v: &Json) -> Option<Snippet> {
    let Json::Obj(o) = v else {
        return None;
    };
    let number = |key: &str, least: f64, most: f64| match get(o, key) {
        None => Some(None),
        Some(v) => {
            let mut out = Vec::new();
            whole("", v, Some((least, "")), &mut out);
            match v {
                Json::Num(n) if out.is_empty() && *n <= most => Some(Some(*n)),
                _ => None,
            }
        }
    };
    let last = match get(o, "lastUsedAt") {
        Some(Json::Null) => None,
        _ => number("lastUsedAt", 1.0, f64::MAX)?,
    };
    Some(Snippet {
        text: words(get(o, "text"), MAX_TEXT, true)?,
        label: label(o)?,
        uses: number("useCount", 0.0, MAX_USES)?.unwrap_or(0.0),
        last,
        created: number("createdAt", 1.0, f64::MAX)?,
    })
}

/// `POST /snippets/import`: a browser's own list, merged by text.
pub fn import(db: &Db, rev: &mut Revision, body: Option<&Json>, now: f64) -> Result<Done, Error> {
    db.snippet_schema()?;
    let list = match body {
        Some(Json::Obj(o)) => match get(o, "snippets") {
            Some(Json::Arr(a)) if a.len() <= MAX => a.iter().map(imported).collect(),
            _ => None,
        },
        _ => None,
    };
    let Some(list): Option<Vec<Snippet>> = list else {
        return Ok(refused(400, "Not a list of saved prompts"));
    };
    let (mut added, mut skipped) = (0.0, 0.0);
    for s in &list {
        if db.snippet_with(&lossy(&s.text))?.is_some() {
            continue;
        }
        if db.snippet_count()? >= MAX {
            skipped += 1.0;
            continue;
        }
        db.add_snippet(s, now)?;
        added += 1.0;
    }
    let said = [("added", Json::Num(added)), ("skipped", Json::Num(skipped))];
    match added > 0.0 {
        true => answer(db, rev.bump(now), said, true),
        false => answer(db, rev.current(now), said, false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_is_a_whole_number_above_zero() {
        assert_eq!(id_of("12"), Some(12.0));
        assert_eq!(id_of("0x10"), Some(16.0));
        for bad in ["0", "-1", "1.5", "x", "", "1e300"] {
            assert_eq!(id_of(bad), None, "{bad}");
        }
    }
}
