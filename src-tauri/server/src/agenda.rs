//! Agenda tasks (`server/apiRouter.ts` `/agenda` routes, `server/db.ts` agenda functions): the zod
//! schemas with zod 4's messages, the task shapes in JS key order, and the table.
use liteplus_jsjson::{parse, stringify, units, Json, Object};

use crate::db::{Db, Error, Val};

const PRIORITIES: [&str; 4] = ["low", "medium", "high", "urgent"];

fn kind(v: Option<&Json>) -> &'static str {
    match v {
        None => "undefined",
        Some(Json::Null) => "null",
        Some(Json::Bool(_)) => "boolean",
        Some(Json::Num(_)) => "number",
        Some(Json::Str(_)) => "string",
        Some(Json::Arr(_)) => "array",
        Some(Json::Obj(_)) => "object",
    }
}

/// zod 4's `.min()`/`.max()` length checks: they run on anything with a numeric length, even after
/// the type check failed, and name the value's own kind.
fn length_issues(path: &str, v: &Json, min: Option<usize>, max: usize, out: &mut Vec<String>) {
    let (len, what, unit) = match v {
        Json::Str(t) => (t.len() as f64, "string", "characters"),
        Json::Arr(a) => (a.len() as f64, "array", "items"),
        Json::Obj(o) => match o.get(&units("length")) {
            Some(Json::Num(n)) => (*n, "unknown", ""),
            _ => return,
        },
        _ => return,
    };
    let say = |big: bool, n: usize| {
        let (word, op) = if big {
            ("Too big", "<=")
        } else {
            ("Too small", ">=")
        };
        if unit.is_empty() {
            format!("{path}: {word}: expected {what} to be {op}{n}")
        } else {
            format!("{path}: {word}: expected {what} to have {op}{n} {unit}")
        }
    };
    if let Some(min) = min.filter(|m| len < *m as f64) {
        out.push(say(false, min));
    }
    if len > max as f64 {
        out.push(say(true, max));
    }
}

fn expected(path: &str, want: &str, v: Option<&Json>) -> String {
    format!(
        "{path}: Invalid input: expected {want}, received {}",
        kind(v)
    )
}

/// `z.string().min?.max()`.
fn string(path: &str, v: Option<&Json>, min: Option<usize>, max: usize, out: &mut Vec<String>) {
    if !matches!(v, Some(Json::Str(_))) {
        out.push(expected(path, "string", v));
    }
    if let Some(v) = v {
        length_issues(path, v, min, max, out);
    }
}

fn priority(v: Option<&Json>, out: &mut Vec<String>) {
    let ok = matches!(v, Some(Json::Str(p)) if PRIORITIES.iter().any(|k| units(k) == *p));
    if !ok {
        out.push(
            r#"priority: Invalid option: expected one of "low"|"medium"|"high"|"urgent""#.into(),
        );
    }
}

/// `z.array(z.string().max(100)).max(20)`.
fn tags(v: Option<&Json>, out: &mut Vec<String>) {
    match v {
        Some(Json::Arr(items)) => {
            for (i, item) in items.iter().enumerate() {
                string(&format!("tags.{i}"), Some(item), None, 100, out);
            }
        }
        _ => out.push(expected("tags", "array", v)),
    }
    if let Some(v) = v {
        length_issues("tags", v, None, 20, out);
    }
}

fn key<'a>(body: &'a Object, k: &str) -> Option<&'a Json> {
    body.get(&units(k))
}

/// `validateBody`: the parsed body in schema order, or the 400 message.
fn validate(body: Option<&Json>, create: bool) -> Result<Object, String> {
    let Some(Json::Obj(b)) = body else {
        return Err(expected("", "object", body));
    };
    let mut issues = Vec::new();
    let present = |k: &str| key(b, k).filter(|_| true);
    let title = present("title");
    if create || title.is_some() {
        string("title", title, Some(1), 500, &mut issues);
    }
    if let Some(d) = present("description") {
        string("description", Some(d), None, 5000, &mut issues);
    }
    if let Some(p) = present("priority") {
        priority(Some(p), &mut issues);
    }
    if let Some(t) = present("tags") {
        tags(Some(t), &mut issues);
    }
    match present("dueDate") {
        Some(Json::Null) if !create => {}
        Some(d) => string("dueDate", Some(d), None, usize::MAX, &mut issues),
        None => {}
    }
    if !create {
        if let Some(c) = present("completed").filter(|c| !matches!(c, Json::Bool(_))) {
            issues.push(expected("completed", "boolean", Some(c)));
        }
    }
    if !issues.is_empty() {
        return Err(issues.join("; "));
    }
    let mut out = Object::default();
    for k in [
        "title",
        "description",
        "priority",
        "tags",
        "dueDate",
        "completed",
    ] {
        let v = match (key(b, k), create, k) {
            (Some(v), _, _) => v.clone(),
            (None, true, "priority") => Json::Str(units("medium")),
            (None, true, "tags") => Json::Arr(Vec::new()),
            _ => continue,
        };
        if create && k == "completed" {
            continue;
        }
        out.set(units(k), v);
    }
    Ok(out)
}

/// `new Date(ms).toISOString()`.
pub fn iso(ms: f64) -> String {
    let ms = ms as i64;
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    let (h, mi, s, f) = (
        rem / 3_600_000,
        rem / 60_000 % 60,
        rem / 1000 % 60,
        rem % 1000,
    );
    format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{f:03}Z")
}

fn s(t: &str) -> Json {
    Json::Str(units(t))
}

/// `rowToAgendaTask`: every key, `undefined` ones kept as `None` (JSON leaves them out; a spread
/// keeps their place).
type Task = Vec<(&'static str, Option<Json>)>;

fn set(task: &mut Task, k: &str, v: Option<Json>) {
    if let Some(slot) = task.iter_mut().find(|(name, _)| *name == k) {
        slot.1 = v;
    }
}

fn get<'a>(task: &'a Task, k: &str) -> Option<&'a Json> {
    task.iter()
        .find(|(name, _)| *name == k)
        .and_then(|(_, v)| v.as_ref())
}

fn to_json(task: &Task) -> Json {
    let mut o = Object::default();
    for (k, v) in task {
        if let Some(v) = v {
            o.set(units(k), v.clone());
        }
    }
    Json::Obj(o)
}

fn from_row(row: &Json) -> Task {
    let col = |k: &str| match row {
        Json::Obj(o) => o.get(&units(k)).cloned().filter(|v| *v != Json::Null),
        _ => None,
    };
    let tags = match col("tags") {
        Some(Json::Str(t)) => parse(&t),
        _ => None,
    };
    vec![
        ("id", col("id")),
        ("title", col("title")),
        ("description", col("description")),
        ("priority", col("priority")),
        ("tags", tags),
        ("dueDate", col("due_date")),
        (
            "completed",
            Some(Json::Bool(col("completed") == Some(Json::Num(1.0)))),
        ),
        ("completedAt", col("completed_at")),
        ("createdAt", col("created_at")),
        ("updatedAt", col("updated_at")),
    ]
}

fn val(v: Option<&Json>) -> Val {
    match v {
        Some(Json::Str(t)) => Val::Text(String::from_utf16_lossy(t)),
        Some(Json::Num(n)) => Val::Num(*n),
        _ => Val::Null,
    }
}

impl Db {
    fn agenda_schema(&self) -> Result<(), Error> {
        self.exec(
            "CREATE TABLE IF NOT EXISTS agenda_tasks (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT,
            priority TEXT NOT NULL DEFAULT 'medium', tags TEXT NOT NULL DEFAULT '[]', due_date TEXT,
            completed INTEGER NOT NULL DEFAULT 0, completed_at TEXT, created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS idx_agenda_tasks_priority ON agenda_tasks(priority);
          CREATE INDEX IF NOT EXISTS idx_agenda_tasks_completed ON agenda_tasks(completed);",
        )
    }

    fn task(&self, id: &str) -> Result<Option<Task>, Error> {
        self.agenda_schema()?;
        let rows = self.all(
            "SELECT * FROM agenda_tasks WHERE id = ?",
            &[Val::Text(id.into())],
        )?;
        Ok(rows.first().map(from_row))
    }

    fn upsert_task(&self, t: &Task) -> Result<(), Error> {
        let tags = get(t, "tags").map(|v| Val::Text(String::from_utf16_lossy(&stringify(v))));
        let done = Val::Num(if get(t, "completed") == Some(&Json::Bool(true)) {
            1.0
        } else {
            0.0
        });
        self.run(
            "INSERT INTO agenda_tasks (id, title, description, priority, tags, due_date, completed, completed_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET title = ?2, description = ?3, priority = ?4, tags = ?5,
               due_date = ?6, completed = ?7, completed_at = ?8, updated_at = ?10",
            &[
                val(get(t, "id")), val(get(t, "title")), val(get(t, "description")), val(get(t, "priority")),
                tags.unwrap_or(Val::Null), val(get(t, "dueDate")), done, val(get(t, "completedAt")),
                val(get(t, "createdAt")), val(get(t, "updatedAt")),
            ],
        )
    }
}

/// One route's answer: status and JSON body.
pub type Answer = (u16, Json);

fn ok(data: Option<Json>) -> Json {
    let mut o = Object::default();
    o.set(units("ok"), Json::Bool(true));
    if let Some(d) = data {
        o.set(units("data"), d);
    }
    Json::Obj(o)
}

fn fail(msg: &str) -> Json {
    let mut o = Object::default();
    o.set(units("success"), Json::Bool(false));
    o.set(units("error"), s(msg));
    Json::Obj(o)
}

fn not_found() -> Answer {
    (404, fail("Task not found"))
}

fn server_error(what: &str) -> Answer {
    (
        500,
        fail(&format!(
            "Failed to {what} agenda task{}",
            if what == "list" { "s" } else { "" }
        )),
    )
}

/// `GET /agenda?completed=`.
pub fn list(db: &Db, completed: Option<&str>) -> Answer {
    let rows = db.agenda_schema().and_then(|()| match completed {
        Some("true") => db.all(
            "SELECT * FROM agenda_tasks WHERE completed = ? ORDER BY created_at DESC",
            &[Val::Num(1.0)],
        ),
        Some("false") => db.all(
            "SELECT * FROM agenda_tasks WHERE completed = ? ORDER BY created_at DESC",
            &[Val::Num(0.0)],
        ),
        _ => db.all("SELECT * FROM agenda_tasks ORDER BY created_at DESC", &[]),
    });
    match rows {
        Ok(rows) => (
            200,
            ok(Some(Json::Arr(
                rows.iter().map(|r| to_json(&from_row(r))).collect(),
            ))),
        ),
        Err(_) => server_error("list"),
    }
}

/// `POST /agenda`.
pub fn create(db: &Db, body: Option<&Json>, id: String, now: f64) -> Answer {
    let b = match validate(body, true) {
        Ok(b) => b,
        Err(msg) => return (400, fail(&msg)),
    };
    let at = s(&iso(now));
    let task: Task = vec![
        ("id", Some(s(&id))),
        ("title", key(&b, "title").cloned()),
        ("description", key(&b, "description").cloned()),
        ("priority", key(&b, "priority").cloned()),
        ("tags", key(&b, "tags").cloned()),
        ("dueDate", key(&b, "dueDate").cloned()),
        ("completed", Some(Json::Bool(false))),
        ("createdAt", Some(at.clone())),
        ("updatedAt", Some(at)),
    ];
    match db.agenda_schema().and_then(|()| db.upsert_task(&task)) {
        Ok(()) => (200, ok(Some(to_json(&task)))),
        Err(_) => server_error("create"),
    }
}

/// `PUT /agenda/:id`.
pub fn update(db: &Db, id: &str, body: Option<&Json>, now: f64) -> Answer {
    let b = match validate(body, false) {
        Ok(b) => b,
        Err(msg) => return (400, fail(&msg)),
    };
    let mut task = match db.task(id) {
        Ok(Some(t)) => t,
        Ok(None) => return not_found(),
        Err(_) => return server_error("update"),
    };
    let was_done = get(&task, "completed") == Some(&Json::Bool(true));
    for (k, v) in b.iter() {
        let k = String::from_utf16_lossy(&k);
        set(&mut task, &k, Some(v.clone()));
    }
    let at = s(&iso(now));
    set(&mut task, "id", Some(s(id)));
    set(&mut task, "updatedAt", Some(at.clone()));
    if key(&b, "dueDate") == Some(&Json::Null) {
        set(&mut task, "dueDate", None);
    }
    match key(&b, "completed") {
        Some(Json::Bool(true)) if !was_done => set(&mut task, "completedAt", Some(at)),
        Some(Json::Bool(false)) => set(&mut task, "completedAt", None),
        _ => {}
    }
    match db.upsert_task(&task) {
        Ok(()) => (200, ok(Some(to_json(&task)))),
        Err(_) => server_error("update"),
    }
}

/// `DELETE /agenda/:id`.
pub fn delete(db: &Db, id: &str) -> Answer {
    match db.task(id) {
        Ok(Some(_)) => match db.run(
            "DELETE FROM agenda_tasks WHERE id = ?",
            &[Val::Text(id.into())],
        ) {
            Ok(()) => (200, ok(None)),
            Err(_) => server_error("delete"),
        },
        Ok(None) => not_found(),
        Err(_) => server_error("delete"),
    }
}

/// `PATCH /agenda/:id/toggle`.
pub fn toggle(db: &Db, id: &str, now: f64) -> Answer {
    let mut task = match db.task(id) {
        Ok(Some(t)) => t,
        Ok(None) => return not_found(),
        Err(_) => return server_error("toggle"),
    };
    let done = get(&task, "completed") == Some(&Json::Bool(true));
    let at = s(&iso(now));
    set(&mut task, "completed", Some(Json::Bool(!done)));
    set(
        &mut task,
        "completedAt",
        if done { None } else { Some(at.clone()) },
    );
    set(&mut task, "updatedAt", Some(at));
    match db.upsert_task(&task) {
        Ok(()) => (200, ok(Some(to_json(&task)))),
        Err(_) => server_error("toggle"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(body: &str, create: bool) -> String {
        match validate(parse(&units(body)).as_ref(), create) {
            Ok(o) => String::from_utf16_lossy(&stringify(&Json::Obj(o))),
            Err(e) => e,
        }
    }

    #[test]
    fn zod_messages() {
        assert_eq!(
            check("[]", true),
            ": Invalid input: expected object, received array"
        );
        assert_eq!(
            check("{}", true),
            "title: Invalid input: expected string, received undefined"
        );
        assert_eq!(check(r#"{"title":[]}"#, false), "title: Invalid input: expected string, received array; title: Too small: expected array to have >=1 items");
        assert_eq!(check(r#"{"title":"a","tags":[1,2]}"#, true), "tags.0: Invalid input: expected string, received number; tags.1: Invalid input: expected string, received number");
        assert_eq!(
            check(r#"{"title":"a","extra":1}"#, true),
            r#"{"title":"a","priority":"medium","tags":[]}"#
        );
        assert_eq!(
            check(r#"{"dueDate":null,"completed":true}"#, false),
            r#"{"dueDate":null,"completed":true}"#
        );
        assert_eq!(check(r#"{"title":{"length":0}}"#, true), "title: Invalid input: expected string, received object; title: Too small: expected unknown to be >=1");
    }

    #[test]
    fn iso_dates() {
        assert_eq!(iso(0.0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_796_013_597_925.0), "2026-11-30T04:39:57.925Z");
        assert_eq!(iso(951_782_400_000.0), "2000-02-29T00:00:00.000Z");
    }
}
