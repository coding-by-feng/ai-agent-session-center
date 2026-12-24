//! `GET /api/commands`, `/api/known-projects`, `/api/db/prompts`, `/api/db/search` and
//! `/api/db/sessions/:id` (`server/apiRouter.ts`), answered for plainly local requests in switched mode; a
//! remote or paired device's are Node's, which counts and shows only what it may see.
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, Units, stringify, units};
use liteplus_server::command_index::{self as commands, Cli, Entry, Homes};
use liteplus_server::{command_usage, known_projects as known, prompt_search as search};

use crate::closing::{error, mine};
use crate::history::{int, number};
use crate::native::{DB, READ, STORE, json, now_ms};
use crate::original::{self, Original};

const INDEX_KEPT: Duration = Duration::from_secs(30);
const USAGE_KEPT: Duration = Duration::from_secs(60);
/// The folders whose list is kept at once (Node keeps every one).
const MAX_LISTS: usize = 64;
const SEARCHES_A_SECOND: u32 = 5;
const TRACES_A_SECOND: u32 = 10;

struct Query(Vec<(String, String)>);
impl Query {
    fn of(req: &Request) -> Query {
        let query = req.uri().query().unwrap_or("").as_bytes();
        Query(form_urlencoded::parse(query).into_owned().collect())
    }
    /// `str(req.query.key)`.
    fn get(&self, key: &str) -> &str {
        let found = self.0.iter().find(|(k, _)| k == key);
        found.map_or("", |(_, v)| v)
    }
    /// `String(req.query.key)`: a repeated key's values, joined by a comma.
    fn joined(&self, key: &str) -> String {
        let all = self.0.iter().filter(|(k, _)| k == key);
        let all: Vec<&str> = all.map(|(_, v)| v.as_str()).collect();
        all.join(",")
    }
    fn page(&self) -> (f64, f64) {
        let read = |key, fallback, max| int(Some(self.joined(key)), fallback, max);
        (read("page", 1.0, 1000.0), read("pageSize", 50.0, 200.0))
    }
}

fn said(body: &Json) -> Response {
    json(String::from_utf16_lossy(&stringify(body)))
}
fn object(pairs: [(&str, Json); 2]) -> Json {
    let mut o = Object::default();
    for (key, value) in pairs {
        o.set(units(key), value);
    }
    Json::Obj(o)
}

/// Runs `work` off the request threads. `None` from it, or a request that is not ours, is Node's.
async fn local<F>(node: Original, req: Request, work: F) -> Response
where
    F: FnOnce(Query) -> Option<Response> + Send + 'static,
{
    let ours = mine(&req);
    answer_with(ours, node, req, work).await
}

/// `local` for a route ported for remote clients too.
async fn served<F>(node: Original, req: Request, work: F) -> Response
where
    F: FnOnce(Query) -> Option<Response> + Send + 'static,
{
    let ours = *crate::terminals::SWITCHED && crate::local::is_served(&req);
    answer_with(ours, node, req, work).await
}

async fn answer_with<F>(ours: bool, node: Original, req: Request, work: F) -> Response
where
    F: FnOnce(Query) -> Option<Response> + Send + 'static,
{
    if ours && DB.is_some() {
        let query = Query::of(&req);
        match tokio::task::spawn_blocking(move || work(query)).await {
            Ok(Some(answer)) => return answer,
            Ok(None) => {}
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    }
    original::proxy(State(node), req).await
}

/// `isRateLimited`: how many this second, from when it began.
pub struct Bucket(Mutex<Option<(Instant, u32)>>);
impl Bucket {
    const fn new() -> Bucket {
        Bucket(Mutex::new(None))
    }
    pub fn too_many(&self, most: u32) -> bool {
        let Ok(mut bucket) = self.0.lock() else {
            return false;
        };
        match bucket.as_mut() {
            Some((began, n)) if began.elapsed() <= Duration::from_secs(1) => {
                *n += 1;
                *n > most
            }
            _ => {
                *bucket = Some((Instant::now(), 1));
                false
            }
        }
    }
}
pub static HOOKS: Bucket = Bucket::new();
static SEARCHES: Bucket = Bucket::new();
static TRACES: Bucket = Bucket::new();

fn limited() -> Response {
    error(429, r#"{"error":"Rate limit exceeded"}"#)
}

// ---- commands --------------------------------------------------------------------

type Listed = Arc<Vec<Entry>>;
static LISTS: Mutex<Vec<(Cli, String, Instant, Listed)>> = Mutex::new(Vec::new());
type Counted = Arc<Vec<(Units, f64)>>;
static COUNTS: Mutex<Option<(Instant, Counted)>> = Mutex::new(None);
static HOME: LazyLock<String> = LazyLock::new(crate::terminals::home);

/// `getCommandIndex`.
fn index(cli: Cli, project: &str) -> Listed {
    let kept = LISTS.lock().ok().and_then(|lists| {
        let mut lists = lists.iter();
        let hit =
            lists.find(|(c, p, at, _)| *c == cli && p == project && at.elapsed() < INDEX_KEPT);
        hit.map(|(.., all)| all.clone())
    });
    if let Some(kept) = kept {
        return kept;
    }
    let homes = Homes {
        home: HOME.clone(),
        codex: std::env::var("CODEX_HOME").ok().filter(|h| !h.is_empty()),
    };
    let given = Some(project).filter(|p| !p.is_empty());
    let all = Arc::new(commands::list(cli, given, &homes));
    if let Ok(mut lists) = LISTS.lock() {
        lists.retain(|(c, p, ..)| *c != cli || p != project);
        if lists.len() >= MAX_LISTS {
            lists.remove(0);
        }
        lists.push((cli, project.to_string(), Instant::now(), all.clone()));
    }
    all
}

/// `commandUsage.counts(null)`.
fn counts() -> Counted {
    let kept = COUNTS.lock().ok().and_then(|kept| kept.clone());
    if let Some((at, counts)) = kept
        && at.elapsed() < USAGE_KEPT
    {
        return counts;
    }
    let since = now_ms() - command_usage::WINDOW_MS;
    let texts = DB
        .as_ref()
        .and_then(|db| search::texts_since(&*db.lock().ok()?, since).ok());
    let Some(texts) = texts else {
        return Counted::default();
    };
    let counts = Arc::new(command_usage::count(&texts));
    if let Ok(mut kept) = COUNTS.lock() {
        *kept = Some((Instant::now(), counts.clone()));
    }
    counts
}

/// `GET /api/commands`.
pub async fn command_list(State(node): State<Original>, req: Request) -> Response {
    let answer = |q: Query| {
        let Some(cli) = Cli::named(&q.get("cli").to_lowercase()) else {
            return Some(error(400, r#"{"error":"cli must be one of claude|codex"}"#));
        };
        let project = q.get("projectPath");
        // A relative path is read from Node's own folder.
        if !project.is_empty() && !project.starts_with('/') {
            return None;
        }
        let all = index(cli, project);
        let usage = command_usage::for_entries(&counts(), &all);
        let entries = Json::Arr(all.iter().map(|e| e.json.clone()).collect());
        Some(said(&object([("entries", entries), ("usage", usage)])))
    };
    local(node, req, answer).await
}

// ---- known projects --------------------------------------------------------------

/// `liveProjectActivity`.
fn live() -> Vec<known::Activity> {
    let all = STORE.lock().map(|store| store.all());
    let Ok(Json::Obj(all)) = all else {
        return Vec::new();
    };
    let one = |card: &Json| {
        let Json::Obj(card) = card else { return None };
        let path = match card.get(&units("projectPath")) {
            Some(Json::Str(path)) if !path.is_empty() => String::from_utf16_lossy(path),
            _ => return None,
        };
        match card.get(&units("lastActivityAt")) {
            Some(Json::Num(at)) if *at > 0.0 => Some(known::Activity {
                path,
                recent: 0.0,
                last: Some(*at),
            }),
            _ => None,
        }
    };
    all.iter().filter_map(|(_, card)| one(card)).collect()
}

/// `GET /api/known-projects`.
pub async fn known_projects(State(node): State<Original>, req: Request) -> Response {
    // A phone sees only the folders it may start a session in (phoneProfile's `filterPhoneKnownProjects`).
    let phone = crate::local::phone_of(&req).is_some();
    let answer = move |_: Query| {
        let since = now_ms() - known::WINDOW_MS;
        let mut activity = search::activity(&*DB.as_ref()?.lock().ok()?, since);
        activity.extend(live());
        let paths = known::rank(known::list(&HOME), &activity);
        let paths = Json::Arr(paths.iter().map(|p| Json::Str(units(p))).collect());
        let mut o = Object::default();
        o.set(units("paths"), paths);
        let body = Json::Obj(o);
        let body = match phone {
            true => liteplus_server::phone_filters::known_projects(&body, &HOME),
            false => body,
        };
        Some(said(&body))
    };
    served(node, req, answer).await
}

// ---- the history -----------------------------------------------------------------

fn failed() -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response()
}

/// `GET /api/db/prompts`.
pub async fn prompts(State(node): State<Original>, req: Request) -> Response {
    let answer = |q: Query| {
        if TRACES.too_many(TRACES_A_SECOND) {
            return Some(limited());
        }
        let (page, size) = q.page();
        let asked = search::PromptSearch {
            query: q.get("query").into(),
            project: q.get("project").into(),
            session: q.get("session").into(),
            kind: search::Kind::named(q.get("kind")),
            from: number(q.get("dateFrom")),
            to: number(q.get("dateTo")),
            oldest_first: q.get("sortDir") == "asc",
            page,
            size,
        };
        let found = search::prompts(&*READ.as_ref()?.lock().ok()?, &asked);
        Some(said(&found))
    };
    local(node, req, answer).await
}

/// `GET /api/db/search`.
pub async fn everywhere(State(node): State<Original>, req: Request) -> Response {
    let answer = |q: Query| {
        if SEARCHES.too_many(SEARCHES_A_SECOND) {
            return Some(limited());
        }
        let (page, size) = q.page();
        let kind = match q.joined("type") {
            kind if kind.is_empty() => "all".into(),
            kind => kind,
        };
        let query = q.joined("query");
        let found = search::everywhere(&*READ.as_ref()?.lock().ok()?, &query, &kind, page, size);
        Some(found.map_or_else(|_| failed(), |found| said(&found)))
    };
    local(node, req, answer).await
}

/// `GET /api/db/sessions/:id`.
pub async fn session(State(node): State<Original>, req: Request) -> Response {
    let id = crate::notes::param(&req, 4);
    let answer = move |_: Query| {
        // An id that can't be decoded is Express's to refuse.
        let id = id?;
        let found = search::session(&*READ.as_ref()?.lock().ok()?, &id);
        Some(match found {
            Ok(Some(found)) => said(&found),
            Ok(None) => error(404, r#"{"error":"Session not found"}"#),
            Err(_) => failed(),
        })
    };
    // A remote client reaches it only for a shared session (crate::visibility).
    served(node, req, answer).await
}
