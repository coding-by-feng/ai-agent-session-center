//! Reading the history (`server/db.ts`): the prompt trace, the search across prompts and answers, one
//! session with everything kept of it, and what the command list and the known projects count.
use liteplus_jsjson::{units, Json, Object, Units};

use crate::db::{Db, Error, Val};
use crate::known_projects::Activity;

/// SQLite's bare `trim` takes spaces only.
const WS: &str = "' ' || char(9) || char(10) || char(13)";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Mine,
    Command,
    Agent,
    All,
}

impl Kind {
    pub fn named(text: &str) -> Kind {
        match text {
            "cmd" => Kind::Command,
            "agent" => Kind::Agent,
            "all" => Kind::All,
            _ => Kind::Mine,
        }
    }
    /// `kindCondition`.
    fn sql(self) -> Option<String> {
        let start = format!("ltrim(p.text, {WS})");
        let agent = format!("{start} LIKE '<%'");
        let some = format!("trim(coalesce(p.text, ''), {WS}) <> ''");
        match self {
            Kind::All => None,
            Kind::Agent => Some(agent),
            Kind::Command => Some(format!(
                "NOT ({agent}) AND ({start} LIKE '/%' OR {start} LIKE '$%') AND {some}"
            )),
            Kind::Mine => Some(format!("NOT ({agent}) AND {some}")),
        }
    }
}

/// `searchPrompts` parameters, after the route's `str()` and clamping; an empty text asks nothing.
pub struct PromptSearch {
    pub query: String,
    pub project: String,
    pub session: String,
    pub kind: Kind,
    /// 0 or NaN asks nothing.
    pub from: f64,
    pub to: f64,
    pub oldest_first: bool,
    pub page: f64,
    pub size: f64,
}

/// `escapeLike`.
fn escaped(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        if matches!(c, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn object<const N: usize>(pairs: [(&str, Json); N]) -> Json {
    let mut o = Object::default();
    for (key, value) in pairs {
        o.set(units(key), value);
    }
    Json::Obj(o)
}

fn count(db: &Db, sql: &str, args: &[Val]) -> Result<f64, Error> {
    let rows = db.all(sql, args)?;
    match rows.first() {
        Some(Json::Obj(o)) => match o.get(&units("cnt")) {
            Some(Json::Num(n)) => Ok(*n),
            _ => Ok(0.0),
        },
        _ => Ok(0.0),
    }
}

/// `searchPrompts`: a failed read is no prompts.
pub fn prompts(db: &Db, p: &PromptSearch) -> Json {
    let found = found(db, p);
    let (rows, total) = found.unwrap_or((Vec::new(), 0.0));
    object([
        ("prompts", Json::Arr(rows)),
        ("total", Json::Num(total)),
        ("page", Json::Num(p.page)),
        ("pageSize", Json::Num(p.size)),
    ])
}

fn found(db: &Db, p: &PromptSearch) -> Result<(Vec<Json>, f64), Error> {
    let mut conditions: Vec<String> = p.kind.sql().map(|c| format!("({c})")).into_iter().collect();
    let mut args = Vec::new();
    let given = |t: &str| !t.is_empty();
    let asked = [
        (
            given(&p.query),
            "p.text LIKE ? ESCAPE '\\'",
            Val::Text(format!("%{}%", escaped(&p.query))),
        ),
        (
            given(&p.project),
            "s.project_path = ?",
            Val::Text(p.project.clone()),
        ),
        (
            given(&p.session),
            "p.session_id = ?",
            Val::Text(p.session.clone()),
        ),
        (
            p.from != 0.0 && !p.from.is_nan(),
            "p.timestamp >= ?",
            Val::Num(p.from),
        ),
        (
            p.to != 0.0 && !p.to.is_nan(),
            "p.timestamp <= ?",
            Val::Num(p.to),
        ),
    ];
    for (asked, condition, value) in asked {
        if asked {
            conditions.push(condition.into());
            args.push(value);
        }
    }
    let filter = match conditions.is_empty() {
        true => String::new(),
        false => format!("WHERE {}", conditions.join(" AND ")),
    };
    let from = "FROM prompts p LEFT JOIN sessions s ON p.session_id = s.id";
    let dir = if p.oldest_first { "ASC" } else { "DESC" };
    let total = count(
        db,
        &format!("SELECT COUNT(*) AS cnt {from} {filter}"),
        &args,
    )?;
    args.extend([Val::Num(p.size), Val::Num((p.page - 1.0) * p.size)]);
    let sql = format!(
        "SELECT p.id, p.session_id, p.text, p.timestamp, s.project_name, s.project_path, s.title AS session_title \
         {from} {filter} ORDER BY p.timestamp {dir}, p.id {dir} LIMIT ? OFFSET ?"
    );
    Ok((db.all(&sql, &args)?, total))
}

/// `fullTextSearch`.
pub fn everywhere(db: &Db, query: &str, kind: &str, page: f64, size: f64) -> Result<Json, Error> {
    let answer = |results: Vec<Json>, total: f64| {
        object([
            ("results", Json::Arr(results)),
            ("total", Json::Num(total)),
            ("page", Json::Num(page)),
            ("pageSize", Json::Num(size)),
        ])
    };
    if query.is_empty() {
        return Ok(answer(Vec::new(), 0.0));
    }
    let pattern = Val::Text(format!("%{query}%"));
    let tables = [
        ("prompts", "prompt", "prompts", "text"),
        ("responses", "response", "responses", "text_excerpt"),
    ];
    let (mut found, mut total) = (Vec::new(), 0.0);
    for (asked, label, table, column) in tables {
        if kind != "all" && kind != asked {
            continue;
        }
        let sql = format!("SELECT t.*, s.project_name FROM {table} t JOIN sessions s ON t.session_id = s.id WHERE t.{column} LIKE ? ORDER BY t.timestamp DESC LIMIT ? OFFSET ?");
        let window = [
            pattern.clone(),
            Val::Num(size),
            Val::Num((page - 1.0) * size),
        ];
        for row in db.all(&sql, &window)? {
            let Json::Obj(row) = row else { continue };
            let get = |key: &str| row.get(&units(key)).cloned().unwrap_or(Json::Null);
            let at = match get("timestamp") {
                Json::Num(n) => n,
                _ => 0.0,
            };
            let hit = object([
                ("session_id", get("session_id")),
                ("project_name", get("project_name")),
                ("type", Json::Str(units(label))),
                ("text", get(column)),
                ("timestamp", get("timestamp")),
            ]);
            found.push((at, hit));
        }
        let sql = format!("SELECT COUNT(*) as cnt FROM {table} WHERE {column} LIKE ?");
        total += count(db, &sql, std::slice::from_ref(&pattern))?;
    }
    found.sort_by(|a, b| b.0.total_cmp(&a.0));
    found.truncate(size as usize);
    let results = found.into_iter().map(|(_, hit)| hit).collect();
    Ok(answer(results, total))
}

/// `getSessionDetail`.
pub fn session(db: &Db, id: &str) -> Result<Option<Json>, Error> {
    let one = [Val::Text(id.into())];
    let mut rows = db.all("SELECT * FROM sessions WHERE id = ?", &one)?;
    if rows.is_empty() {
        return Ok(None);
    }
    db.notes_schema()?;
    let of = |table: &str, order: &str| {
        let sql = format!("SELECT * FROM {table} WHERE session_id = ? ORDER BY {order}");
        db.all(&sql, &one).map(Json::Arr)
    };
    Ok(Some(object([
        ("session", rows.swap_remove(0)),
        ("prompts", of("prompts", "timestamp ASC")?),
        ("responses", of("responses", "timestamp ASC")?),
        ("tool_calls", of("tool_calls", "timestamp ASC")?),
        ("events", of("events", "timestamp ASC")?),
        ("notes", of("notes", "created_at DESC")?),
    ])))
}

/// `getPromptTextsSince`: the prompts that may name a command, a long one by its two ends.
pub fn texts_since(db: &Db, since: f64) -> Result<Vec<Units>, Error> {
    let sql = "SELECT CASE WHEN length(text) > 4000 THEN substr(text, 1, 2000) || char(10) || substr(text, -2000) ELSE text END AS text \
               FROM prompts WHERE timestamp >= ? AND text NOT LIKE '<%' AND (instr(text, '/') > 0 OR instr(text, '$') > 0)";
    let text = |row: Json| match row {
        Json::Obj(o) => match o.get(&units("text")) {
            Some(Json::Str(t)) => t.clone(),
            _ => Units::new(),
        },
        _ => Units::new(),
    };
    Ok(db
        .all(sql, &[Val::Num(since)])?
        .into_iter()
        .map(text)
        .collect())
}

/// `getProjectActivity`: empty when the read fails.
pub fn activity(db: &Db, since: f64) -> Vec<Activity> {
    let sql = "SELECT project_path, SUM(CASE WHEN started_at >= ? THEN 1 ELSE 0 END) AS recent, MAX(last_activity_at) AS last \
               FROM sessions WHERE project_path IS NOT NULL AND project_path != '' GROUP BY project_path";
    let number = |o: &Object, key: &str| match o.get(&units(key)) {
        Some(Json::Num(n)) => Some(*n),
        _ => None,
    };
    let one = |row: &Json| match row {
        Json::Obj(o) => match o.get(&units("project_path")) {
            Some(Json::Str(path)) => Some(Activity {
                path: String::from_utf16_lossy(path),
                recent: number(o, "recent").unwrap_or(0.0),
                last: number(o, "last"),
            }),
            _ => None,
        },
        _ => None,
    };
    let rows = db.all(sql, &[Val::Num(since)]).unwrap_or_default();
    rows.iter().filter_map(one).collect()
}
