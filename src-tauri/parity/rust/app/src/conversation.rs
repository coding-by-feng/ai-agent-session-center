//! `GET /api/sessions/:id/{transcript,source,chat,changes,changes/:fileIndex,context-breakdown,context-usage}`
//! and `/subagents/:agentId/transcript` (`server/apiRouter.ts`, `chat/chatRouter.ts`,
//! `subagentTranscript.ts`), answered for plainly local requests in switched mode: a phone's or another
//! device's are Node's, which shows only shared sessions and hides what touched a secret file. A chat that
//! was read is watched for a minute, and its dashboards told when it grows (`chat/transcriptWatch.ts`).
use std::io;
use std::os::unix::fs::MetadataExt;
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, units};
use liteplus_server::chat::ASSISTANT_TEXT_CAP_MAX;
use liteplus_server::chat_page::{self, Failed};
use liteplus_server::conversation::{Homes, Reader, answer, is_ours, source as source_of};
use liteplus_server::subagent_page;
use liteplus_server::text16::{object, put};

use crate::closing::{card, error, resolve};
use crate::native::json;
use crate::notes::param;
use crate::original::{self, Original};

const LEASE: Duration = Duration::from_secs(60);
const LOOK_EVERY: Duration = Duration::from_millis(25);
/// `COALESCE_MS`: what is written meanwhile is told with it.
const COALESCE: Duration = Duration::from_millis(75);
const MAX_WATCHED: usize = 8;
/// How many conversations are read at once.
static SEATS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
/// As many as Node's parser takes.
const MAX_KEYS: usize = 1000;
const MAX_SNAPSHOT_BYTES: u64 = 16 * 1024;

static READER: LazyLock<Reader> = LazyLock::new(|| {
    Reader::new(Homes {
        home: crate::terminals::home().into(),
        claude: std::env::var("CLAUDE_CONFIG_DIR").ok(),
        rollout: Box::new(crate::runtime_watch::find_rollout),
    })
});

// ---- What was asked --------------------------------------------------------------

/// The request's query.
struct Query(Vec<(String, String)>);

/// A value that is not one, or was given more than once.
struct BadQuery;

impl Query {
    fn of(req: &Request) -> Query {
        let query = req.uri().query().unwrap_or("").as_bytes();
        Query(
            form_urlencoded::parse(query)
                .into_owned()
                .take(MAX_KEYS)
                .collect(),
        )
    }

    fn get(&self, key: &str) -> Result<Option<&str>, BadQuery> {
        let mut found = self.0.iter().filter(|(k, _)| k == key);
        let first = found.next().map(|(_, v)| v.as_str());
        match found.next() {
            Some(_) => Err(BadQuery),
            None => Ok(first),
        }
    }

    /// A whole number of at most `digits` digits, from `min` to `max`.
    fn number(
        &self,
        key: &str,
        digits: usize,
        min: u64,
        max: u64,
    ) -> Result<Option<u64>, BadQuery> {
        let Some(t) = self.get(key)? else {
            return Ok(None);
        };
        let is_number = (1..=digits).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_digit());
        let n = t.parse().ok().filter(|n| (min..=max).contains(n));
        n.filter(|_| is_number).map(Some).ok_or(BadQuery)
    }

    fn cursor(&self, key: &str) -> Result<Option<String>, BadQuery> {
        match self.get(key)? {
            Some(t) if t.is_empty() || t.encode_utf16().count() > 64 => Err(BadQuery),
            t => Ok(t.map(Into::into)),
        }
    }

    fn page(&self) -> Result<chat_page::Options, BadQuery> {
        let most = chat_page::PAGE_ENTRIES;
        let limit = self.number("limit", 3, 1, most as u64)?;
        let opts = chat_page::Options {
            before: self.cursor("before")?,
            after: self.cursor("after")?,
            limit: limit.map_or(most, |n| n as usize),
            ..Default::default()
        };
        match opts.before.is_some() && opts.after.is_some() {
            true => Err(BadQuery),
            false => Ok(opts),
        }
    }

    fn subagent_page(&self) -> Result<subagent_page::Options, BadQuery> {
        let most = subagent_page::PAGE_ENTRIES;
        let limit = self.number("limit", 3, 1, most as u64)?;
        let opts = subagent_page::Options {
            before: self.number("before", 15, 0, u64::MAX)?,
            from: self.number("from", 15, 0, u64::MAX)?,
            limit: limit.map_or(most, |n| n as usize),
            ..Default::default()
        };
        match opts.before.is_some() && opts.from.is_some() {
            true => Err(BadQuery),
            false => Ok(opts),
        }
    }
}

fn failed(status: u16, message: &str) -> Response {
    error(
        status,
        &format!(r#"{{"success":false,"error":"{message}"}}"#),
    )
}

fn done(read: io::Result<Json>, message: &str) -> Response {
    match read {
        Ok(data) => json(answer(&data)),
        Err(_) => failed(500, message),
    }
}

/// Runs `work` with the session's card off the request threads. A session that is not ours, or that Rust does
/// not have, is Node's (which answers 404).
async fn with_card<F>(node: Original, req: Request, work: F) -> Response
where
    F: FnOnce(&str, &Object, Query) -> Response + Send + 'static,
{
    let served = *crate::terminals::SWITCHED && crate::local::is_served(&req);
    let filter = crate::local::phone_of(&req).and(phone_filter(req.uri().path()));
    let asked = param(&req, 3).filter(|_| served);
    let found = asked.and_then(|asked| Some((card(&resolve(&asked)?)?, asked)));
    let Some((card, asked)) = found.filter(|(card, _)| is_ours(card)) else {
        return original::proxy(State(node), req).await;
    };
    let query = Query::of(&req);
    let Ok(seat) = SEATS.acquire().await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    // It keeps its seat until it is done, also when its sender has left.
    let answer = tokio::task::spawn_blocking(move || {
        let _seat = seat;
        work(&asked, &card, query)
    });
    match answer.await {
        Ok(_) if !crate::local::is_open() => failed(401, "Authentication required"),
        Ok(answer) => match filter {
            Some(f) => filtered(answer, f).await,
            None => answer,
        },
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

type Filter = fn(&Json) -> Json;

/// phoneProfile's `chatRoute`: what a phone sees of the chat, its changes and the transcripts (a secret file's
/// content never). Node matches the path as written.
fn phone_filter(path: &str) -> Option<Filter> {
    use liteplus_server::phone_filters as f;
    static ROUTE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"^/api/sessions/[^/]+/(chat|changes|transcript|subagents/[^/]+/transcript)(?:/[^/]+)?/?$")
            .expect("fixed pattern")
    });
    let kind = ROUTE.captures(path)?.get(1)?.as_str();
    Some(match kind {
        "chat" => f::chat,
        "transcript" => f::transcript,
        "changes" => f::changes,
        _ => f::subagent_transcript,
    })
}

/// The JSON answer through a phone's filter (`res.json` wrapped), any status.
async fn filtered(answer: Response, filter: Filter) -> Response {
    let (parts, body) = answer.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, usize::MAX).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let parsed = std::str::from_utf8(&bytes)
        .ok()
        .and_then(|t| liteplus_jsjson::parse(&units(t)));
    let body = match parsed {
        Some(j) => axum::body::Body::from(String::from_utf16_lossy(&liteplus_jsjson::stringify(
            &filter(&j),
        ))),
        None => axum::body::Body::from(bytes),
    };
    let mut parts = parts;
    parts.headers.remove(axum::http::header::CONTENT_LENGTH);
    Response::from_parts(parts, body)
}

// ---- The routes --------------------------------------------------------------------

/// `GET /api/sessions/:id/source`.
pub async fn source(State(node): State<Original>, req: Request) -> Response {
    with_card(node, req, |_, card, _| json(source_of(Some(card)))).await
}

/// `GET /api/sessions/:id/transcript`.
pub async fn transcript(State(node): State<Original>, req: Request) -> Response {
    with_card(node, req, |asked, card, _| {
        let entries = READER.transcript(card, asked);
        json(answer(&liteplus_server::transcript::as_json(entries)))
    })
    .await
}

/// `GET /api/sessions/:id/chat`.
pub async fn chat(State(node): State<Original>, req: Request) -> Response {
    with_card(node, req, |_, card, query| {
        let Ok(mut opts) = query.page() else {
            let what = "before and after are cursors from an earlier page, and only one is allowed; limit is a whole number from 1 to 200";
            return failed(400, what);
        };
        match query.number("assistantCap", 5, 1, ASSISTANT_TEXT_CAP_MAX as u64) {
            Ok(cap) => opts.assistant_cap = cap.map_or(opts.assistant_cap, |n| n as usize),
            Err(BadQuery) => {
                return failed(400, "assistantCap is a whole number from 1 to 20000");
            }
        }
        let (page, read) = READER.chat(card, &opts);
        if let Some(path) = read {
            watch(&liteplus_server::conversation::path_of(card, "sessionId"), path);
        }
        match page {
            Ok(page) => json(answer(&page)),
            Err(Failed::Cursor) => failed(400, "Not a cursor from this conversation"),
            Err(Failed::Io(_)) => failed(500, "Could not read the conversation"),
        }
    })
    .await
}

const CHANGES_FAILED: &str = "Could not read what this session changed";

/// `GET /api/sessions/:id/changes`.
pub async fn changes(State(node): State<Original>, req: Request) -> Response {
    with_card(node, req, |_, card, _| {
        done(READER.changes(card), CHANGES_FAILED)
    })
    .await
}

/// `GET /api/sessions/:id/changes/:fileIndex`.
pub async fn changed_file(State(node): State<Original>, req: Request) -> Response {
    let Some(index) = param(&req, 5) else {
        return original::proxy(State(node), req).await;
    };
    with_card(node, req, move |_, card, _| {
        let is_index = index.len() <= 4 && index.bytes().all(|b| b.is_ascii_digit());
        let Some(index) = index.parse().ok().filter(|_| is_index) else {
            return failed(400, "fileIndex is a file’s index in the changes list");
        };
        match READER.changed_file(card, index) {
            Ok(None) => failed(404, "No such file in this session’s changes"),
            read => done(read.map(|file| file.unwrap_or(Json::Null)), CHANGES_FAILED),
        }
    })
    .await
}

/// `GET /api/sessions/:id/context-breakdown`.
pub async fn context(State(node): State<Original>, req: Request) -> Response {
    let what = "Could not read what fills the context window";
    with_card(node, req, move |_, card, _| {
        done(READER.context(card), what)
    })
    .await
}

/// `readStatusLineCost`.
fn cost(id: &str) -> Option<f64> {
    use crate::runtime_watch::{read_whole, runtime_dir, trusted};
    let dir = runtime_dir().filter(|d| trusted(d).is_some())?;
    let path = dir.join(format!("{id}.json"));
    let meta = std::fs::symlink_metadata(&path).ok()?;
    let fits = meta.is_file() && meta.len() <= MAX_SNAPSHOT_BYTES;
    let snapshot = read_whole(&path, MAX_SNAPSHOT_BYTES).filter(|_| fits)?;
    liteplus_server::usage::snapshot_cost(&snapshot)
}

/// `GET /api/sessions/:id/context-usage`.
pub async fn usage(State(node): State<Original>, req: Request) -> Response {
    let what = "Could not read this session’s token usage";
    with_card(node, req, move |_, card, _| {
        let data = READER.usage(card, cost).map(|mut data| {
            let terminal = crate::closing::text(card, "terminalId");
            let size = terminal.and_then(|id| crate::terminals::geometry(&id));
            if let Some((cols, rows)) = size {
                let size = object([
                    ("cols", Json::Num(cols.into())),
                    ("rows", Json::Num(rows.into())),
                ]);
                put(&mut data, "terminal", Json::Obj(size));
            }
            Json::Obj(data)
        });
        done(data, what)
    })
    .await
}

/// `GET /api/sessions/:id/subagents/:agentId/transcript`.
pub async fn subagent(State(node): State<Original>, req: Request) -> Response {
    let Some(agent) = param(&req, 5) else {
        return original::proxy(State(node), req).await;
    };
    with_card(node, req, move |_, card, query| {
        let Ok(opts) = query.subagent_page() else {
            let what = "before and from are byte offsets, and only one is allowed; limit is a whole number from 1 to 200";
            return failed(400, what);
        };
        match READER.subagent(card, &agent, &opts) {
            None => failed(404, "Subagent not found"),
            Some(page) => done(page, "Could not read the subagent transcript"),
        }
    })
    .await
}

// ---- Telling that a chat grew --------------------------------------------------------

struct Watched {
    session: String,
    path: String,
    /// The file's device and number, and its size.
    file: (u64, u64),
    size: u64,
    /// It grew, and is told of then.
    told_at: Option<Instant>,
    until: Instant,
}

static WATCHED: Mutex<Vec<Watched>> = Mutex::new(Vec::new());
static BEGUN: Condvar = Condvar::new();

fn look(path: &str) -> Option<((u64, u64), u64)> {
    let meta = std::fs::metadata(path).ok()?;
    Some(((meta.dev(), meta.ino()), meta.len()))
}

/// `TranscriptWatch.touch`.
fn watch(session: &str, path: String) {
    let until = Instant::now() + LEASE;
    let Ok(mut all) = WATCHED.lock() else { return };
    if let Some(w) = all
        .iter_mut()
        .find(|w| w.session == session && w.path == path)
    {
        w.until = until;
        return;
    }
    all.retain(|w| w.session != session);
    let Some((file, size)) = look(&path) else {
        return;
    };
    if all.len() >= MAX_WATCHED {
        let first = all.iter().enumerate().min_by_key(|(_, w)| w.until);
        if let Some(at) = first.map(|(at, _)| at) {
            all.remove(at);
        }
    }
    all.push(Watched {
        session: session.into(),
        path,
        file,
        size,
        told_at: None,
        until,
    });
    BEGUN.notify_one();
}

/// The sessions whose chat grew since the last look; a file that was replaced or removed is news once.
fn grown() -> Vec<String> {
    let Ok(mut all) = WATCHED.lock() else {
        return Vec::new();
    };
    let now = Instant::now();
    let mut grown = Vec::new();
    all.retain_mut(|w| {
        if w.until <= now {
            return false;
        }
        let seen = look(&w.path);
        let same = seen.is_some_and(|(file, _)| file == w.file);
        let size = seen.map_or(0, |(_, size)| size);
        if same && size == w.size {
            w.told_at = None;
        } else if !same || w.told_at.is_some_and(|at| at <= now) {
            grown.push(w.session.clone());
            (w.size, w.told_at) = (size, None);
        } else {
            w.told_at.get_or_insert(now + COALESCE);
        }
        same
    });
    grown
}

/// Looks every so often, while a chat is watched.
pub fn start() {
    if !*crate::terminals::SWITCHED {
        return;
    }
    std::thread::spawn(|| {
        loop {
            std::thread::sleep(LOOK_EVERY);
            if let Ok(all) = WATCHED.lock() {
                drop(BEGUN.wait_while(all, |all| all.is_empty()));
            }
            for session in grown() {
                crate::broadcast::chat_grew(&units(&session));
            }
        }
    });
}
