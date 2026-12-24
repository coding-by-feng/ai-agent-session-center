//! `server/db.ts`: the SQLite history (sessions.db). Schema and statements are copied from it;
//! only the tables hooks write are here so far.
use liteplus_jsjson::{Json, Object};
use rusqlite::{params, Connection, Transaction};

pub use rusqlite::Error;

const SCHEMA: &str = "
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, project_path TEXT, project_name TEXT, title TEXT, model TEXT, status TEXT,
    source TEXT DEFAULT 'hook', label TEXT, summary TEXT, remark TEXT, team_id TEXT, team_role TEXT,
    character_model TEXT, accent_color TEXT, started_at INTEGER, ended_at INTEGER,
    last_activity_at INTEGER, total_prompts INTEGER DEFAULT 0, total_tool_calls INTEGER DEFAULT 0,
    archived INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_project_path ON sessions(project_path);
  CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
  CREATE INDEX IF NOT EXISTS idx_sessions_started_at ON sessions(started_at);
  CREATE INDEX IF NOT EXISTS idx_sessions_last_activity_at ON sessions(last_activity_at);
  CREATE TABLE IF NOT EXISTS prompts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, text TEXT, timestamp INTEGER,
    FOREIGN KEY (session_id) REFERENCES sessions(id)
  );
  CREATE INDEX IF NOT EXISTS idx_prompts_session_id ON prompts(session_id);
  CREATE INDEX IF NOT EXISTS idx_prompts_timestamp ON prompts(timestamp);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_prompts_dedup ON prompts(session_id, timestamp);
  CREATE TABLE IF NOT EXISTS responses (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, text_excerpt TEXT,
    timestamp INTEGER, FOREIGN KEY (session_id) REFERENCES sessions(id)
  );
  CREATE INDEX IF NOT EXISTS idx_responses_session_id ON responses(session_id);
  CREATE INDEX IF NOT EXISTS idx_responses_timestamp ON responses(timestamp);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_responses_dedup ON responses(session_id, timestamp);
  CREATE TABLE IF NOT EXISTS tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, tool_name TEXT,
    tool_input_summary TEXT, timestamp INTEGER, FOREIGN KEY (session_id) REFERENCES sessions(id)
  );
  CREATE INDEX IF NOT EXISTS idx_tool_calls_session_id ON tool_calls(session_id);
  CREATE INDEX IF NOT EXISTS idx_tool_calls_timestamp ON tool_calls(timestamp);
  CREATE INDEX IF NOT EXISTS idx_tool_calls_tool_name ON tool_calls(tool_name);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_calls_dedup ON tool_calls(session_id, timestamp, tool_name);
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, event_type TEXT, detail TEXT,
    timestamp INTEGER, FOREIGN KEY (session_id) REFERENCES sessions(id)
  );
  CREATE INDEX IF NOT EXISTS idx_events_session_id ON events(session_id);
  CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp);
  CREATE TABLE IF NOT EXISTS session_queues (
    session_id TEXT PRIMARY KEY, items TEXT NOT NULL, automation TEXT, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS daily_reviews (
    day TEXT PRIMARY KEY, summary TEXT NOT NULL, model TEXT NOT NULL, prompt_count INTEGER NOT NULL,
    session_count INTEGER NOT NULL, fingerprint TEXT NOT NULL, generated_at INTEGER NOT NULL
  );
";

const UPSERT_SESSION: &str = "
    INSERT INTO sessions (id, project_path, project_name, title, model, status, source, summary, remark, team_id, team_role, character_model, accent_color, started_at, ended_at, last_activity_at, total_prompts, total_tool_calls, archived)
    VALUES (:id, :project_path, :project_name, :title, :model, :status, :source, :summary, :remark, :team_id, :team_role, :character_model, :accent_color, :started_at, :ended_at, :last_activity_at, :total_prompts, :total_tool_calls, :archived)
    ON CONFLICT(id) DO UPDATE SET
      project_path = :project_path, project_name = :project_name, title = :title,
      model = :model, status = :status, source = :source,
      summary = :summary, remark = :remark, team_id = :team_id, team_role = :team_role,
      character_model = :character_model, accent_color = :accent_color,
      ended_at = :ended_at, last_activity_at = :last_activity_at,
      total_prompts = :total_prompts, total_tool_calls = :total_tool_calls, archived = :archived";
const INSERT_PROMPT: &str =
    "INSERT OR IGNORE INTO prompts (session_id, text, timestamp) VALUES (?, ?, ?)";

/// A bound value as better-sqlite3 binds a JS value (numbers as REAL; the column affinity stores
/// an integral one as INTEGER).
#[derive(Debug, Clone, PartialEq)]
pub enum Val {
    Null,
    Num(f64),
    Text(String),
}

impl rusqlite::ToSql for Val {
    fn to_sql(&self) -> rusqlite::Result<rusqlite::types::ToSqlOutput<'_>> {
        use rusqlite::types::{ToSqlOutput, Value};
        Ok(ToSqlOutput::Owned(match self {
            Val::Null => Value::Null,
            Val::Num(n) => Value::Real(*n),
            Val::Text(t) => Value::Text(t.clone()),
        }))
    }
}

fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(Json::Num(n)) => *n != 0.0 && !n.is_nan(),
        Some(Json::Str(t)) => !t.is_empty(),
        _ => true,
    }
}

/// A JS value bound as-is (`undefined` and objects are not reached by the recorded hooks).
fn val(v: Option<&Json>) -> Val {
    match v {
        Some(Json::Num(n)) => Val::Num(*n),
        Some(Json::Bool(b)) => Val::Num(f64::from(u8::from(*b))),
        Some(Json::Str(t)) => Val::Text(String::from_utf16_lossy(t)),
        _ => Val::Null,
    }
}

/// `v || fallback`.
fn or(v: Option<&Json>, fallback: Val) -> Val {
    if truthy(v) {
        val(v)
    } else {
        fallback
    }
}

fn text(t: &str) -> Val {
    Val::Text(t.into())
}

fn items<'a>(o: &'a Object, key: &str) -> &'a [Json] {
    match o.get(&liteplus_jsjson::units(key)) {
        Some(Json::Arr(a)) => a,
        _ => &[],
    }
}

fn at<'a>(o: &'a Json, key: &str) -> Option<&'a Json> {
    match o {
        Json::Obj(o) => o.get(&liteplus_jsjson::units(key)),
        _ => None,
    }
}

pub struct Db {
    conn: Connection,
}

impl Db {
    /// Opens (or creates) the database with Node's pragmas and schema.
    pub fn open(path: &std::path::Path) -> Result<Db, Error> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        // better-sqlite3 builds with SQLITE_DEFAULT_FOREIGN_KEYS=1: say it, not rely on this build.
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.execute_batch(SCHEMA)?;
        for ddl in [
            "ALTER TABLE sessions ADD COLUMN remote_visible INTEGER DEFAULT 0",
            "ALTER TABLE sessions ADD COLUMN ai_popup_enabled INTEGER DEFAULT 1",
        ] {
            let _ = conn.execute(ddl, []); // present already: as db.ts, skip
        }
        Ok(Db { conn })
    }

    /// `insertFullPrompt`: errors are ignored, as in db.ts.
    pub fn insert_full_prompt(&self, session_id: &str, prompt: &str, timestamp: f64) {
        let _ = self.conn.execute(
            INSERT_PROMPT,
            params![session_id, prompt, Val::Num(timestamp)],
        );
    }

    /// `upsertSession` (`persistSessionTx`): the row, then every kept prompt, response, tool call
    /// and event (events have no dedup index: each upsert adds them again, as in db.ts).
    pub fn upsert_session(&mut self, session: &Object) -> Result<(), Error> {
        let tx = self.conn.transaction()?;
        persist(&tx, session)?;
        tx.commit()
    }

    /// `migrateSessionId`: a re-keyed session's rows move to its new id, in one transaction. The
    /// old `sessions` row is dropped when the new one exists, else renamed. `notes` only when that
    /// table has been made.
    pub fn migrate_session_id(&mut self, old: &str, new: &str) -> Result<(), Error> {
        if old == new {
            return Ok(());
        }
        let tx = self.conn.transaction()?;
        let has_notes: bool = tx
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notes'",
                [],
                |_| Ok(true),
            )
            .unwrap_or(false);
        let mut tables = vec!["prompts", "responses", "tool_calls", "events"];
        if has_notes {
            tables.push("notes");
        }
        for t in tables {
            tx.execute(
                &format!("UPDATE {t} SET session_id = ?1 WHERE session_id = ?2"),
                [new, old],
            )?;
        }
        let exists: bool = tx
            .query_row("SELECT 1 FROM sessions WHERE id = ?1", [new], |_| Ok(true))
            .unwrap_or(false);
        if exists {
            tx.execute("DELETE FROM sessions WHERE id = ?1", [old])?;
        } else {
            tx.execute("UPDATE sessions SET id = ?1 WHERE id = ?2", [new, old])?;
        }
        tx.commit()
    }
}

fn persist(tx: &Transaction, s: &Object) -> Result<(), Error> {
    let get = |k: &str| s.get(&liteplus_jsjson::units(k));
    let id = val(get("sessionId"));
    let prompts = items(s, "promptHistory");
    let named: [(&str, Val); 19] = [
        (":id", id.clone()),
        (":project_path", or(get("projectPath"), text(""))),
        (":project_name", or(get("projectName"), text(""))),
        (":title", or(get("title"), text(""))),
        (":model", or(get("model"), text(""))),
        (":status", or(get("status"), text(""))),
        (":source", or(get("source"), text("hook"))),
        (":summary", or(get("summary"), Val::Null)),
        (":remark", or(get("remark"), Val::Null)),
        (":team_id", or(get("teamId"), Val::Null)),
        (":team_role", or(get("teamRole"), Val::Null)),
        (":character_model", or(get("characterModel"), Val::Null)),
        (":accent_color", or(get("accentColor"), Val::Null)),
        (":started_at", or(get("startedAt"), Val::Null)),
        (":ended_at", or(get("endedAt"), Val::Null)),
        (":last_activity_at", or(get("lastActivityAt"), Val::Null)),
        (":total_prompts", Val::Num(prompts.len() as f64)),
        (
            ":total_tool_calls",
            or(get("totalToolCalls"), Val::Num(0.0)),
        ),
        (":archived", or(get("archived"), Val::Num(0.0))),
    ];
    let named: Vec<(&str, &dyn rusqlite::ToSql)> = named
        .iter()
        .map(|(k, v)| (*k, v as &dyn rusqlite::ToSql))
        .collect();
    tx.execute(UPSERT_SESSION, named.as_slice())?;
    for p in prompts {
        tx.execute(
            INSERT_PROMPT,
            params![id, val(at(p, "text")), val(at(p, "timestamp"))],
        )?;
    }
    for r in items(s, "responseLog") {
        tx.execute(
            "INSERT OR IGNORE INTO responses (session_id, text_excerpt, timestamp) VALUES (?, ?, ?)",
            params![id, val(at(r, "text")), val(at(r, "timestamp"))],
        )?;
    }
    for t in items(s, "toolLog") {
        tx.execute(
            "INSERT OR IGNORE INTO tool_calls (session_id, tool_name, tool_input_summary, timestamp) VALUES (?, ?, ?, ?)",
            params![id, val(at(t, "tool")), val(at(t, "input")), val(at(t, "timestamp"))],
        )?;
    }
    for e in items(s, "events") {
        tx.execute(
            "INSERT INTO events (session_id, event_type, detail, timestamp) VALUES (?, ?, ?, ?)",
            params![
                id,
                val(at(e, "type")),
                or(at(e, "detail"), text("")),
                val(at(e, "timestamp"))
            ],
        )?;
    }
    Ok(())
}

/// `searchSessions` parameters, after the route's `str()` and clamping.
#[derive(Default, Debug)]
pub struct SessionSearch {
    pub query: Option<String>,
    pub project: Option<String>,
    pub status: Option<String>,
    pub date_from: Option<f64>,
    pub date_to: Option<f64>,
    pub archived: Option<String>,
    pub sort_by: String,
    pub sort_dir: String,
    pub page: f64,
    pub page_size: f64,
}

/// A result row as better-sqlite3 gives it: columns in order, numbers, text or null.
fn row_object(row: &rusqlite::Row, names: &[String]) -> Result<Json, Error> {
    use rusqlite::types::ValueRef;
    let mut o = Object::default();
    for (i, name) in names.iter().enumerate() {
        let v = match row.get_ref(i)? {
            ValueRef::Null => Json::Null,
            ValueRef::Integer(n) => Json::Num(n as f64),
            ValueRef::Real(n) => Json::Num(n),
            ValueRef::Text(t) => Json::Str(liteplus_jsjson::units(&String::from_utf8_lossy(t))),
            ValueRef::Blob(_) => Json::Null, // no blob column in these tables
        };
        o.set(liteplus_jsjson::units(name), v);
    }
    Ok(Json::Obj(o))
}

impl Db {
    /// `.all(...)`: every row as an object.
    pub fn all(&self, sql: &str, args: &[Val]) -> Result<Vec<Json>, Error> {
        let mut stmt = self.conn.prepare(sql)?;
        let names: Vec<String> = stmt.column_names().iter().map(|n| n.to_string()).collect();
        let args: Vec<&dyn rusqlite::ToSql> =
            args.iter().map(|a| a as &dyn rusqlite::ToSql).collect();
        let rows = stmt.query_map(args.as_slice(), |row| row_object(row, &names))?;
        rows.collect()
    }

    /// Runs statements with no result.
    pub fn exec(&self, sql: &str) -> Result<(), Error> {
        self.conn.execute_batch(sql)
    }

    /// The rowid the last insert made (`info.lastInsertRowid`).
    pub fn last_insert_rowid(&self) -> i64 {
        self.conn.last_insert_rowid()
    }

    /// `.run(...).changes`.
    pub fn changes(&self, sql: &str, args: &[Val]) -> Result<usize, Error> {
        self.conn
            .execute(sql, rusqlite::params_from_iter(args.iter()))
    }

    /// `deleteSessionCascade`.
    pub fn delete_session(&self, id: &str) -> Result<(), Error> {
        self.notes_schema()?;
        let tx = self.conn.unchecked_transaction()?;
        for table in [
            "prompts",
            "responses",
            "tool_calls",
            "events",
            "notes",
            "session_queues",
        ] {
            tx.execute(&format!("DELETE FROM {table} WHERE session_id = ?1"), [id])?;
        }
        tx.execute("DELETE FROM sessions WHERE id = ?1", [id])?;
        tx.commit()
    }

    /// `.run(...)`.
    pub fn run(&self, sql: &str, args: &[Val]) -> Result<(), Error> {
        self.conn
            .execute(sql, rusqlite::params_from_iter(args.iter()))
            .map(|_| ())
    }

    /// `getAllPersistedSessions` / `getSessionsByProjectPath`.
    pub fn history(&self, project_path: Option<&str>) -> Result<Vec<Json>, Error> {
        match project_path {
            Some(p) => self.all(
                "SELECT * FROM sessions WHERE project_path = ? ORDER BY last_activity_at DESC",
                &[text(p)],
            ),
            None => self.all("SELECT * FROM sessions ORDER BY last_activity_at DESC", &[]),
        }
    }

    /// `getDistinctProjects`.
    pub fn distinct_projects(&self) -> Result<Vec<Json>, Error> {
        self.all("SELECT DISTINCT project_path, project_name FROM sessions WHERE project_path IS NOT NULL AND project_path != '' ORDER BY project_name", &[])
    }

    /// `searchSessions`: `{ sessions, total, page, pageSize }`.
    pub fn search_sessions(&self, p: &SessionSearch) -> Result<Json, Error> {
        let (mut conditions, mut args): (Vec<&str>, Vec<Val>) = (Vec::new(), Vec::new());
        let mut add = |cond: &'static str, v: Val| {
            conditions.push(cond);
            args.push(v);
        };
        if let Some(v) = &p.project {
            add("project_path = ?", text(v));
        }
        if let Some(v) = &p.status {
            add("status = ?", text(v));
        }
        if let Some(v) = p.date_from.filter(|v| *v != 0.0 && !v.is_nan()) {
            add("started_at >= ?", Val::Num(v));
        }
        if let Some(v) = p.date_to.filter(|v| *v != 0.0 && !v.is_nan()) {
            add("started_at <= ?", Val::Num(v));
        }
        match p.archived.as_deref() {
            Some("true") => conditions.push("archived = 1"),
            Some("all") => {}
            _ => conditions.push("(archived = 0 OR archived IS NULL)"),
        }
        if let Some(q) = &p.query {
            conditions.push("id IN (SELECT DISTINCT session_id FROM prompts WHERE text LIKE ?)");
            args.push(Val::Text(format!("%{q}%")));
        }
        const SORTS: [&str; 6] = [
            "started_at",
            "last_activity_at",
            "project_name",
            "status",
            "total_prompts",
            "total_tool_calls",
        ];
        let col = SORTS
            .iter()
            .find(|c| **c == p.sort_by)
            .unwrap_or(&"started_at");
        let dir = if p.sort_dir == "asc" { "ASC" } else { "DESC" };
        let filter = if conditions.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", conditions.join(" AND "))
        };
        let (page, size) = (
            if p.page != 0.0 { p.page } else { 1.0 },
            if p.page_size != 0.0 {
                p.page_size
            } else {
                50.0
            },
        );
        let count: f64 = self.conn.query_row(
            &format!("SELECT COUNT(*) as cnt FROM sessions {filter}"),
            rusqlite::params_from_iter(args.iter()),
            |r| r.get::<_, i64>(0),
        )? as f64;
        let mut paged = args.clone();
        paged.extend([Val::Num(size), Val::Num((page - 1.0) * size)]);
        let rows = self.all(
            &format!(
                "SELECT * FROM sessions {filter} ORDER BY {col} {dir}, id {dir} LIMIT ? OFFSET ?"
            ),
            &paged,
        )?;
        let mut o = Object::default();
        o.set(liteplus_jsjson::units("sessions"), Json::Arr(rows));
        o.set(liteplus_jsjson::units("total"), Json::Num(count));
        o.set(liteplus_jsjson::units("page"), Json::Num(page));
        o.set(liteplus_jsjson::units("pageSize"), Json::Num(size));
        Ok(Json::Obj(o))
    }
}
