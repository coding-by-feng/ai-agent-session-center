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
