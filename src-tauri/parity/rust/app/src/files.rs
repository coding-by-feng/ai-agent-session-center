//! The project browser's routes (`server/apiRouter.ts`, `/api/files/*`), answered for plainly local
//! requests in switched mode; a remote or paired device's, and a body that is not a JSON object, are Node's.
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::process::Stdio;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, Units, parse, stringify, units};
use liteplus_server::file_index::Entry;
use liteplus_server::project_files as pf;
use tokio::io::AsyncReadExt;

use crate::closing::{error, json_text, mine};
use crate::file_cache;
use crate::native::json;
use crate::original::{self, Original};

/// Above `express.json({ limit: '50mb' })`.
const MAX_BODY: usize = 51 * 1024 * 1024;
const MAX_PATH: usize = 1024;
/// The write route's own cap, in UTF-16 units.
const MAX_CONTENT: usize = 14 * 1024 * 1024;
const GREP_OUTPUT: usize = 2 * 1024 * 1024;
const GREP_TIME: Duration = Duration::from_secs(10);
const SEARCHES_A_SECOND: u32 = 20;
const CHUNK: usize = 64 * 1024;

/// An answer Node gives instead of the file: a status and what went wrong.
struct Refused(u16, Json);

fn refuse<T>(status: u16, why: &str) -> Result<T, Refused> {
    Err(Refused(status, object(&[("error", text(why))])))
}
fn text(s: &str) -> Json {
    Json::Str(units(s))
}
fn object(pairs: &[(&str, Json)]) -> Json {
    let mut o = Object::default();
    for (key, value) in pairs {
        o.set(units(key), value.clone());
    }
    Json::Obj(o)
}
fn said(answer: Result<Json, Refused>) -> Response {
    let (status, body) = match answer {
        Ok(body) => (200, body),
        Err(Refused(status, body)) => (status, body),
    };
    let body = String::from_utf16_lossy(&stringify(&body));
    match status {
        200 => json(body),
        status => error(status, &body),
    }
}

/// The query's values by key, first one first.
struct Query(Vec<(String, String)>);
impl Query {
    fn of(req: &Request) -> Query {
        let query = req.uri().query().unwrap_or("");
        Query(
            form_urlencoded::parse(query.as_bytes())
                .into_owned()
                .collect(),
        )
    }
    /// `str(req.query.key)`.
    fn get(&self, key: &str) -> &str {
        let found = self.0.iter().find(|(k, _)| k == key);
        found.map_or("", |(_, v)| v)
    }
}

fn long(path: &str) -> bool {
    path.encode_utf16().count() > MAX_PATH
}

/// The full path a root and a relative path name.
fn located(root: &str, path: &str) -> Result<String, Refused> {
    if root.is_empty() {
        return refuse(400, "root query param required");
    }
    if !pf::allowed_root(root) {
        return refuse(400, "Invalid project root");
    }
    if long(path) {
        return refuse(400, "Invalid path");
    }
    match pf::project_path(root, path) {
        Some(full) => Ok(full),
        None => refuse(400, "Path outside project root"),
    }
}

/// Runs `work` off the request threads, for a request that is ours; a drive path's is Node's.
async fn local_get<F>(node: Original, req: Request, key: &str, work: F) -> Response
where
    F: FnOnce(Query) -> Response + Send + 'static,
{
    let query = Query::of(&req);
    if !mine(&req) || pf::is_drive_path(pf::trim(query.get(key))) {
        return original::proxy(State(node), req).await;
    }
    let done = tokio::task::spawn_blocking(move || work(query)).await;
    done.unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

// ---- reading ---------------------------------------------------------------------

/// `date.toISOString()` of a file's modification time.
fn modified(meta: &fs::Metadata) -> Option<Json> {
    use std::os::unix::fs::MetadataExt;
    let ms = meta.mtime() as f64 * 1000.0 + meta.mtime_nsec() as f64 / 1e6;
    let at = pf::iso((ms + 0.5).floor())?;
    Some(text(&at))
}

fn listed(q: &Query) -> Result<Json, Refused> {
    let path = match q.get("path") {
        "" => "/",
        path => path,
    };
    let full = located(q.get("root"), path)?;
    let Ok(meta) = fs::metadata(&full) else {
        return refuse(404, "Directory not found");
    };
    if !meta.is_dir() {
        return refuse(400, "Not a directory");
    }
    let Ok(read) = fs::read_dir(&full) else {
        return refuse(500, "Failed to list directory");
    };
    let show_hidden = q.get("showHidden") == "true";
    let mut items = Vec::new();
    let mut entries: Vec<fs::DirEntry> = read.flatten().collect();
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        let dir = entry.file_type().is_ok_and(|t| t.is_dir());
        if dir && pf::hidden(&name, show_hidden) {
            continue;
        }
        let kind = if dir { "dir" } else { "file" };
        let mut item = vec![("name", text(&name)), ("type", text(kind))];
        if let Ok(meta) = fs::metadata(entry.path()) {
            if !dir {
                item.push(("size", Json::Num(meta.len() as f64)));
            }
            item.extend(modified(&meta).map(|at| ("mtime", at)));
        }
        items.push((dir, name, object(&item)));
    }
    items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| pf::compare_names(&a.1, &b.1)));
    let items = Json::Arr(items.into_iter().map(|(_, _, item)| item).collect());
    Ok(object(&[("path", text(path)), ("items", items)]))
}

/// `GET /api/files/list`.
pub async fn list(State(node): State<Original>, req: Request) -> Response {
    local_get(node, req, "root", |q| said(listed(&q))).await
}

/// A file opened for reading, never waiting for a pipe's writer; only a regular file is read.
pub fn open(path: &str) -> Option<(fs::File, u64)> {
    let mut options = fs::OpenOptions::new();
    let file = options.read(true).custom_flags(libc::O_NONBLOCK).open(path);
    let file = file.ok()?;
    let meta = file.metadata().ok().filter(fs::Metadata::is_file)?;
    Some((file, meta.len()))
}

fn shown(q: &Query) -> Result<Json, Refused> {
    let path = q.get("path");
    let full = located(q.get("root"), path)?;
    let Ok(meta) = fs::metadata(&full) else {
        return refuse(404, "File not found");
    };
    if meta.is_dir() {
        return refuse(400, "Path is a directory, not a file");
    }
    let (name, size) = (pf::basename(&full), meta.len());
    let ext = pf::extension(name);
    let too_large = |max: &str| {
        let size = pf::megabytes(size);
        refuse(413, &format!("File too large ({size} MB, max {max} MB)"))
    };
    let about = [("size", Json::Num(size as f64)), ("name", text(name))];
    let bare = ext.strip_prefix('.').unwrap_or("");
    if pf::streamed(&ext).is_some() {
        if pf::refuses_size(&ext, size) {
            return too_large("100");
        }
        let flags = [
            ("path", text(path)),
            ("streamable", Json::Bool(true)),
            ("ext", text(bare)),
        ];
        return Ok(object(&[&flags[..], &about].concat()));
    }
    if size > pf::MAX_FILE_SIZE {
        return too_large("10");
    }
    if !pf::is_text(name) {
        let flags = [("path", text(path)), ("binary", Json::Bool(true))];
        return Ok(object(&[&flags[..], &about].concat()));
    }
    let mut bytes = Vec::new();
    let read = open(&full).map(|(file, _)| file.take(pf::MAX_FILE_SIZE).read_to_end(&mut bytes));
    let Some(Ok(_)) = read else {
        return refuse(500, "Failed to read file");
    };
    let content = [
        ("path", text(path)),
        ("content", text(&String::from_utf8_lossy(&bytes))),
        ("ext", text(if bare.is_empty() { "text" } else { bare })),
    ];
    Ok(object(&[&content[..], &about].concat()))
}

/// `GET /api/files/read`.
pub async fn read(State(node): State<Original>, req: Request) -> Response {
    local_get(node, req, "root", |q| said(shown(&q))).await
}

/// The bytes of an open file as a body that is read as it is sent.
pub fn body(file: fs::File, start: u64, length: u64) -> Option<Body> {
    let mut file = file;
    file.seek(SeekFrom::Start(start)).ok()?;
    let file = tokio::fs::File::from_std(file);
    let stream = futures_util::stream::try_unfold((file, length), |(mut file, left)| async move {
        let mut chunk = vec![0; CHUNK.min(usize::try_from(left).unwrap_or(CHUNK))];
        let n = file.read(&mut chunk).await?;
        if n == 0 {
            return Ok::<_, std::io::Error>(None);
        }
        chunk.truncate(n);
        Ok(Some((Bytes::from(chunk), (file, left - n as u64))))
    });
    Some(Body::from_stream(stream))
}

fn sent(q: &Query, range: Option<&str>) -> Result<Response, Refused> {
    let full = located(q.get("root"), q.get("path"))?;
    let Ok(meta) = fs::metadata(&full) else {
        return refuse(404, "File not found");
    };
    if meta.is_dir() {
        return refuse(400, "Path is a directory");
    }
    let (ext, download) = (pf::extension(&full), q.get("download") == "1");
    let kind = pf::streamed(&ext);
    if !download && kind.is_none() {
        return refuse(400, "File type not streamable");
    }
    if !download && pf::refuses_size(&ext, meta.len()) {
        return refuse(413, "File too large");
    }
    let Some((file, size)) = open(&full) else {
        return refuse(500, "Stream error");
    };
    let kind = kind.unwrap_or("application/octet-stream");
    let name = pf::basename(&full);
    let disposition = match download {
        true => pf::attachment(name),
        false => format!("inline; filename=\"{}\"", pf::plain_name(name)),
    };
    let media = kind.starts_with("video/") || kind.starts_with("audio/");
    let part = match media || download {
        true => pf::byte_range(range, size),
        false => pf::Range::Whole,
    };
    let (status, first, length, said) = match part {
        pf::Range::Whole => (StatusCode::OK, 0, size, None),
        pf::Range::Unsatisfiable => {
            let said = format!("bytes */{size}");
            (StatusCode::RANGE_NOT_SATISFIABLE, 0, 0, Some(said))
        }
        pf::Range::Part(first, last) => {
            let said = format!("bytes {first}-{last}/{size}");
            (
                StatusCode::PARTIAL_CONTENT,
                first,
                last - first + 1,
                Some(said),
            )
        }
    };
    let Some(body) = body(file, first, length) else {
        return refuse(500, "Stream error");
    };
    let mut res = (status, body).into_response();
    let headers = res.headers_mut();
    headers.remove(header::CONTENT_TYPE);
    if status != StatusCode::RANGE_NOT_SATISFIABLE {
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
    }
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    if media || download {
        headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    }
    let values = [
        (header::CONTENT_DISPOSITION, Some(disposition)),
        (header::CONTENT_RANGE, said),
    ];
    for (name, value) in values {
        if let Some(Ok(value)) = value.map(|v| HeaderValue::from_str(&v)) {
            headers.insert(name, value);
        }
    }
    Ok(res)
}

/// `GET /api/files/stream`.
pub async fn stream(State(node): State<Original>, req: Request) -> Response {
    let range = req.headers().get(header::RANGE);
    let range = range.map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned());
    local_get(node, req, "root", move |q| {
        sent(&q, range.as_deref()).unwrap_or_else(|refused| said(Err(refused)))
    })
    .await
}

fn resolved(q: &Query) -> Result<Json, Refused> {
    let raw = pf::trim(q.get("path"));
    if raw.is_empty() {
        return refuse(400, "path required");
    }
    let home = || std::env::var("HOME").unwrap_or_default();
    let expanded = match raw.strip_prefix('~') {
        Some("") => home(),
        Some(rest) if rest.starts_with('/') => format!("{}{rest}", home()),
        _ => raw.to_string(),
    };
    if !expanded.starts_with('/') {
        return refuse(400, "Path must be absolute (or start with ~)");
    }
    let absolute = pf::resolve("/", &expanded);
    let with_path = |status, why: &str| {
        let body = [("error", text(why)), ("absolute", text(&absolute))];
        Err(Refused(status, object(&body)))
    };
    let Ok(meta) = fs::metadata(&absolute) else {
        return with_path(404, "Path does not exist");
    };
    let (kind, root, rel) = match meta.is_dir() {
        true => ("dir", &absolute[..], "/".to_string()),
        false => {
            let rel = format!("/{}", pf::basename(&absolute));
            ("file", pf::dirname(&absolute), rel)
        }
    };
    if !pf::allowed_root(root) {
        return with_path(403, "Path is in a restricted location");
    }
    Ok(object(&[
        ("absolute", text(&absolute)),
        ("kind", text(kind)),
        ("root", text(root)),
        ("rel", text(&rel)),
    ]))
}

/// `GET /api/files/resolve`.
pub async fn resolve(State(node): State<Original>, req: Request) -> Response {
    local_get(node, req, "path", |q| said(resolved(&q))).await
}

// ---- searching -------------------------------------------------------------------

fn row(entry: &Entry, score: f64) -> Json {
    let kind = if entry.dir { "dir" } else { "file" };
    object(&[
        ("path", Json::Str([&units("/")[..], &entry.path].concat())),
        ("name", Json::Str(entry.name.clone())),
        ("type", text(kind)),
        ("score", Json::Num(score)),
    ])
}

/// `isRateLimited`: how many searches this second, from when it began.
static SEARCHES: LazyLock<Mutex<(Instant, u32)>> =
    LazyLock::new(|| Mutex::new((Instant::now(), 0)));

fn too_many() -> bool {
    let Ok(mut bucket) = SEARCHES.lock() else {
        return false;
    };
    if bucket.1 == 0 || bucket.0.elapsed() > Duration::from_secs(1) {
        *bucket = (Instant::now(), 1);
        return false;
    }
    bucket.1 += 1;
    bucket.1 > SEARCHES_A_SECOND
}

fn searched(q: &Query) -> Result<Json, Refused> {
    let root = q.get("root");
    if root.is_empty() {
        return refuse(400, "root query param required");
    }
    if !pf::allowed_root(root) {
        return refuse(400, "Invalid project root");
    }
    let query = pf::trim(q.get("q"));
    let index = file_cache::ready(root);
    let rows = match &index {
        None => Vec::new(),
        Some(all) if query.is_empty() => {
            let top = liteplus_server::file_index::top(all, 20);
            top.into_iter().map(|e| row(e, 0.0)).collect()
        }
        Some(all) => {
            let found = liteplus_server::file_index::search(all, query, 50);
            found.into_iter().map(|(e, score)| row(e, score)).collect()
        }
    };
    Ok(object(&[
        ("results", Json::Arr(rows)),
        ("indexing", Json::Bool(index.is_none())),
    ]))
}

/// `GET /api/files/search`.
pub async fn search(State(node): State<Original>, req: Request) -> Response {
    if mine(&req) && too_many() {
        return said(refuse(429, "Rate limit exceeded"));
    }
    local_get(node, req, "root", |q| said(searched(&q))).await
}

enum Ran {
    Said(Vec<u8>),
    Missing,
    Refused,
}

/// What a command printed, up to a size and a time; its exit code says nothing (`rg` exits 1 for no match).
async fn run(command: &str, args: &[String], cwd: &str) -> Ran {
    let child = tokio::process::Command::new(command)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn();
    let mut child = match child {
        Ok(child) => child,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ran::Missing,
        Err(e) if e.kind() == std::io::ErrorKind::InvalidInput => return Ran::Refused,
        Err(_) => return Ran::Said(Vec::new()),
    };
    let mut said = Vec::new();
    if let Some(out) = child.stdout.take() {
        let read = async {
            let _ = out.take(GREP_OUTPUT as u64).read_to_end(&mut said).await;
        };
        let _ = tokio::time::timeout(GREP_TIME, read).await;
    }
    Ran::Said(said)
}

/// `GET /api/files/grep`.
pub async fn grep(State(node): State<Original>, req: Request) -> Response {
    let q = Query::of(&req);
    let root = q.get("root");
    if !mine(&req) || pf::is_drive_path(root) {
        return original::proxy(State(node), req).await;
    }
    if root.is_empty() {
        return said(refuse(400, "root query param required"));
    }
    if !pf::allowed_root(root) {
        return said(refuse(400, "Invalid project root"));
    }
    let query = pf::trim(q.get("q"));
    if query.is_empty() {
        return said(refuse(400, "q query param required"));
    }
    if query.encode_utf16().count() > 500 {
        return said(refuse(400, "Query too long"));
    }
    let glob = Some(pf::trim(q.get("glob"))).filter(|g| !g.is_empty());
    // A folder that is not there is a command that is not there, for `rg` and `grep` alike.
    let ran = match run("rg", &pf::rg_args(query, glob), root).await {
        Ran::Missing => run("grep", &pf::grep_args(query), root).await,
        ran => ran,
    };
    let Ran::Said(out) = ran else {
        return said(refuse(500, "Grep search failed"));
    };
    let (found, truncated) = pf::matches(&units(&String::from_utf8_lossy(&out)));
    let one = |m: pf::Match| {
        object(&[
            ("file", Json::Str(m.file)),
            ("line", Json::Num(m.line)),
            ("text", Json::Str(m.text)),
        ])
    };
    let found = Json::Arr(found.into_iter().map(one).collect());
    said(Ok(object(&[
        ("matches", found),
        ("truncated", Json::Bool(truncated)),
    ])))
}

// ---- changing --------------------------------------------------------------------

struct Sent(Object);
impl Sent {
    fn raw(&self, key: &str) -> Option<&Units> {
        match self.0.get(&units(key)) {
            Some(Json::Str(text)) => Some(text),
            _ => None,
        }
    }
    /// A string of at least `min` UTF-16 units, as a path is given to the system.
    fn path(&self, key: &str, min: usize) -> Option<String> {
        let raw = self.raw(key).filter(|t| t.len() >= min)?;
        (key == "root" || raw.len() <= MAX_PATH).then(|| String::from_utf16_lossy(raw))
    }
}

/// `work` on the body, off the request threads, for a request that is ours and carries a JSON object.
async fn local_body<F>(node: Original, req: Request, work: F) -> Response
where
    F: FnOnce(&Sent) -> Result<Json, Refused> + Send + 'static,
{
    let ours = mine(&req);
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let read = json_text(&parts.headers, &bytes).filter(|_| ours);
    let read = tokio::task::block_in_place(|| read.and_then(|t| parse(&units(t))));
    let sent = match read {
        Some(Json::Obj(sent)) => Sent(sent),
        _ => {
            return original::proxy(State(node), Request::from_parts(parts, Body::from(bytes)))
                .await;
        }
    };
    if sent.path("root", 1).is_some_and(|r| pf::is_drive_path(&r)) {
        return original::proxy(State(node), Request::from_parts(parts, Body::from(bytes))).await;
    }
    let done = tokio::task::spawn_blocking(move || said(work(&sent))).await;
    done.unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

/// The root and full path a change names, for a path of at least `min` UTF-16 units.
fn named(sent: &Sent, min: usize) -> Result<(String, String), Refused> {
    let found = sent.path("root", 1).zip(sent.path("path", min));
    let Some((root, path)) = found else {
        return refuse(400, "Invalid request body");
    };
    let full = located(&root, &path)?;
    Ok((root, full))
}

fn given(sent: &Sent) -> Json {
    sent.raw("path")
        .map_or(Json::Null, |p| Json::Str(p.clone()))
}

fn written(sent: &Sent) -> Result<Json, Refused> {
    let base64 = match sent.0.get(&units("encoding")) {
        None => Some(false),
        Some(Json::Str(kind)) if *kind == units("utf8") => Some(false),
        Some(Json::Str(kind)) if *kind == units("base64") => Some(true),
        Some(_) => None,
    };
    let content = sent.raw("content").filter(|c| c.len() <= MAX_CONTENT);
    let Some((base64, content)) = base64.zip(content) else {
        return refuse(400, "Invalid request body");
    };
    let (root, full) = named(sent, 1)?;
    let bytes = match base64 {
        true => pf::from_base64(content),
        false => String::from_utf16_lossy(content).into_bytes(),
    };
    let write = || {
        let parent = Path::new(pf::dirname(&full));
        if !parent.exists() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&full, bytes)?;
        fs::metadata(&full)
    };
    let Ok(meta) = write() else {
        return refuse(500, "Failed to write file");
    };
    file_cache::invalidate(&root);
    Ok(object(&[
        ("ok", Json::Bool(true)),
        ("path", given(sent)),
        ("size", Json::Num(meta.len() as f64)),
    ]))
}

/// `POST /api/files/write`.
pub async fn write(State(node): State<Original>, req: Request) -> Response {
    local_body(node, req, written).await
}

fn done(sent: &Sent, root: &str) -> Result<Json, Refused> {
    file_cache::invalidate(root);
    Ok(object(&[("ok", Json::Bool(true)), ("path", given(sent))]))
}

/// `POST /api/files/mkdir`.
pub async fn mkdir(State(node): State<Original>, req: Request) -> Response {
    let make = |sent: &Sent| {
        let (root, full) = named(sent, 1)?;
        if Path::new(&full).exists() {
            return refuse(409, "Path already exists");
        }
        match fs::create_dir_all(&full) {
            Ok(()) => done(sent, &root),
            Err(_) => refuse(500, "Failed to create directory"),
        }
    };
    local_body(node, req, make).await
}

/// `POST /api/files/delete`: a link goes, never what it points at.
pub async fn delete(State(node): State<Original>, req: Request) -> Response {
    let remove = |sent: &Sent| {
        let (root, full) = named(sent, 2)?;
        if full == root {
            return refuse(400, "Cannot delete project root");
        }
        if !Path::new(&full).exists() {
            return refuse(404, "Path not found");
        }
        let gone = match fs::symlink_metadata(&full).map(|m| m.is_dir()) {
            Ok(true) => fs::remove_dir_all(&full),
            _ => fs::remove_file(&full),
        };
        match gone {
            Ok(()) => done(sent, &root),
            Err(_) => refuse(500, "Failed to delete"),
        }
    };
    local_body(node, req, remove).await
}

/// `POST /api/files/search/invalidate`.
pub async fn invalidate(State(node): State<Original>, req: Request) -> Response {
    let forget = |sent: &Sent| {
        if let Some(root) = sent.path("root", 1) {
            file_cache::invalidate(&root);
        }
        Ok(object(&[("ok", Json::Bool(true))]))
    };
    local_body(node, req, forget).await
}

/// What `POST /api/files/reveal` and `/open-external` are asked for, or Node's refusal.
fn to_open(sent: &Sent) -> Result<String, Refused> {
    let root = sent.path("root", 0).unwrap_or_default();
    if root.is_empty() {
        return refuse(400, "root required");
    }
    if !pf::allowed_root(&root) {
        return refuse(400, "Invalid project root");
    }
    let path = match sent.raw("path") {
        Some(path) if !path.is_empty() => String::from_utf16_lossy(path),
        _ => "/".into(),
    };
    let full = located(&root, &path)?;
    match Path::new(&full).exists() {
        true => Ok(full),
        false => refuse(404, "Path not found"),
    }
}

/// `body.root` and `body.path` are strings or not there: another value is Node's to coerce.
fn plain(bytes: &[u8]) -> bool {
    let body = std::str::from_utf8(bytes).ok();
    let Some(Json::Obj(body)) = body.and_then(|t| parse(&units(t))) else {
        return false;
    };
    let keys = ["root", "path"];
    let mut values = keys.iter().map(|k| body.get(&units(k)));
    values.all(|v| matches!(v, None | Some(Json::Str(_))))
}

fn start(command: &str, args: &[&str]) {
    let child = std::process::Command::new(command)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    if let Ok(mut child) = child {
        std::thread::spawn(move || child.wait());
    }
}

async fn shown_by_system(node: Original, req: Request, reveal: bool) -> Response {
    if !mine(&req) {
        return original::proxy(State(node), req).await;
    }
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let plain = tokio::task::block_in_place(|| plain(&bytes));
    let req = Request::from_parts(parts, Body::from(bytes));
    if !plain {
        return original::proxy(State(node), req).await;
    }
    let show = move |sent: &Sent| {
        let full = to_open(sent)?;
        let dir = Path::new(&full).is_dir();
        match (cfg!(target_os = "macos"), reveal && !dir) {
            (true, true) => start("open", &["-R", &full]),
            (true, false) => start("open", &[&full]),
            (false, true) => start("xdg-open", &[pf::dirname(&full)]),
            (false, false) => start("xdg-open", &[&full]),
        }
        Ok(object(&[("ok", Json::Bool(true))]))
    };
    local_body(node, req, show).await
}

/// `POST /api/files/reveal`.
pub async fn reveal(State(node): State<Original>, req: Request) -> Response {
    shown_by_system(node, req, true).await
}

/// `POST /api/files/open-external`.
pub async fn open_external(State(node): State<Original>, req: Request) -> Response {
    shown_by_system(node, req, false).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(pairs: &[(&str, &str)]) -> Query {
        Query(
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
        )
    }

    #[test]
    fn a_pipe_is_not_read() {
        let dir = std::env::temp_dir().join(format!("aasc-files-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let pipe = std::ffi::CString::new(dir.join("p.md").to_str().unwrap()).unwrap();
        // SAFETY: a NUL-terminated path, used for the call only.
        assert_eq!(unsafe { libc::mkfifo(pipe.as_ptr(), 0o600) }, 0);
        let root = dir.to_str().unwrap();
        let q = asked(&[("root", root), ("path", "p.md"), ("download", "1")]);
        assert!(matches!(shown(&q), Err(Refused(500, _))));
        assert!(matches!(sent(&q, None), Err(Refused(500, _))));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn searches_are_counted_by_the_second() {
        assert_eq!((0..25).filter(|_| too_many()).count(), 5);
    }
}
