//! A note's images and videos, and files uploaded for a prompt (`server/noteMedia.ts`, the `/queue-images`,
//! `/queue-media` and `/terminal-files` routes), the deletion of a session's history, the SSH key names and a
//! folder's resume line. All for plainly local requests in switched mode; the rest are Node's.
//! `LITEPLUS_TMP` is the folder the prompts' files go in (`/tmp`).
use std::fs;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use liteplus_jsjson::{Json, stringify, units};
use liteplus_server::db::Db;
use liteplus_server::send::{self, Asked};
use liteplus_server::{relaunch, uploads};
use tokio::io::AsyncWriteExt;

use crate::agenda::{Parsed, answer, body};
use crate::closing::{error, mine, text};
use crate::files;
use crate::native::{DB, STORE, json, now_ms};
use crate::notes::param;
use crate::original::{self, Original};

const SWEEP_EVERY: Duration = Duration::from_secs(3600);

fn tmp() -> PathBuf {
    std::env::var_os("LITEPLUS_TMP").map_or_else(|| "/tmp".into(), PathBuf::from)
}
fn images_dir() -> PathBuf {
    tmp().join("claude-queue-images")
}
fn files_dir() -> PathBuf {
    let uid = liteplus_server::pty::own_uid();
    tmp().join(format!("claude-terminal-files-{uid}"))
}
/// Beside the history, as in Node's data folder.
fn media_dir() -> Option<PathBuf> {
    let db = std::env::var_os("LITEPLUS_DB")?;
    Some(Path::new(&db).parent()?.join("note-media"))
}

/// `<ms>-<six random characters>`.
fn stamp() -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let random = uuid::Uuid::new_v4();
    let random = random.as_bytes().iter().take(6);
    let random: String = random
        .map(|b| char::from(DIGITS[usize::from(b % 36)]))
        .collect();
    format!("{}-{random}", now_ms())
}

fn modified_ms(meta: &fs::Metadata) -> f64 {
    meta.mtime() as f64 * 1000.0 + meta.mtime_nsec() as f64 / 1e6
}

/// Removes what is older than a day: the files or folders of `dir` whose name begins so.
fn sweep(dir: &Path, prefix: &str) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if !entry.file_name().to_string_lossy().starts_with(prefix) {
            continue;
        }
        let old = fs::metadata(&path);
        if !old.is_ok_and(|m| now_ms() - modified_ms(&m) > uploads::UPLOAD_TTL_MS) {
            continue;
        }
        let folder = fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir());
        // The images are files: Node's `rmSync` refuses a folder there.
        let _ = match folder {
            true if prefix.is_empty() => fs::remove_dir_all(&path),
            true => Ok(()),
            false => fs::remove_file(&path),
        };
    }
}

fn remove_file_of(media: &uploads::Stored) {
    if let Some(dir) = media_dir() {
        let _ = fs::remove_file(dir.join(media.file()));
    }
}

fn remove_media(db: &Db, media: &uploads::Stored) {
    remove_file_of(media);
    let _ = db.delete_media(&media.id);
}

/// An upload folder is this user's own: `/tmp` is everyone's, and a link there could name any folder.
fn own_dir(dir: &Path) -> std::io::Result<()> {
    if let Err(e) = fs::DirBuilder::new().mode(0o777).create(dir)
        && e.kind() != std::io::ErrorKind::AlreadyExists
    {
        fs::create_dir_all(dir)?;
    }
    match fs::symlink_metadata(dir) {
        Ok(m) if m.is_dir() && m.uid() == liteplus_server::pty::own_uid() => Ok(()),
        _ => Err(std::io::ErrorKind::PermissionDenied.into()),
    }
}

/// `sweepOrphanNoteMedia`.
fn sweep_media() {
    let Some(Ok(db)) = DB.as_ref().map(|db| db.lock()) else {
        return;
    };
    let orphans = db.orphan_media(now_ms() - uploads::ORPHAN_TTL_MS);
    let orphans = orphans.unwrap_or_default();
    for media in &orphans {
        let _ = db.delete_media(&media.id);
    }
    drop(db);
    orphans.iter().for_each(remove_file_of);
}

fn sweep_own(dir: &Path, prefix: &str) {
    if dir.exists() && own_dir(dir).is_ok() {
        sweep(dir, prefix);
    }
}

/// The hourly sweeps, and the first ones now.
pub fn start() {
    if !*crate::terminals::SWITCHED {
        return;
    }
    std::thread::spawn(|| {
        loop {
            sweep_own(&images_dir(), "queue-img-");
            sweep_media();
            std::thread::sleep(SWEEP_EVERY);
            sweep_own(&files_dir(), "");
        }
    });
}

/// Runs `work` off the request threads.
async fn off<F>(work: F) -> Response
where
    F: FnOnce() -> Response + Send + 'static,
{
    let done = tokio::task::spawn_blocking(work).await;
    done.unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn with_db(work: impl FnOnce(&Db) -> Response) -> Response {
    match DB.as_ref().map(|db| db.lock()) {
        Some(Ok(db)) => work(&db),
        _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// The decoded `:id` of a request that is ours.
fn owned(req: &Request, index: usize) -> Option<String> {
    let ours = mine(req) && DB.is_some();
    param(req, index).filter(|_| ours)
}

// ---- A note's media ----------------------------------------------------------------

/// `POST /api/db/sessions/:id/note-media`.
pub async fn add_media(State(node): State<Original>, req: Request) -> Response {
    let Some(session) = owned(&req, 4) else {
        return original::proxy(State(node), req).await;
    };
    let given = match body(req).await {
        (Parsed::Body(given), _) => given,
        (Parsed::Pass, req) => return original::proxy(State(node), req).await,
        (Parsed::TooLarge, _) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
    };
    off(move || {
        let media = match uploads::note_media(given.as_ref()) {
            Ok(media) => media,
            Err(refused) => return answer(refused),
        };
        let id = uuid::Uuid::new_v4().simple().to_string();
        let file = media_dir().map(|dir| (dir.join(format!("{id}.{}", media.ext)), dir));
        let written = file.map(|(file, dir)| {
            fs::create_dir_all(dir).and_then(|()| fs::write(file, &media.bytes))
        });
        if !matches!(written, Some(Ok(()))) {
            return answer(uploads::error(500, "Could not save the file"));
        }
        with_db(|db| match db.add_media(&id, &session, &media, now_ms()) {
            Ok(said) => json(String::from_utf16_lossy(&stringify(&said))),
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        })
    })
    .await
}

/// A header's values as Node joins them; of one it keeps the first of, that one.
fn joined(headers: &HeaderMap, name: header::HeaderName) -> String {
    let values = headers.get_all(name).iter();
    let values = values.map(|v| {
        v.as_bytes()
            .iter()
            .map(|b| char::from(*b))
            .collect::<String>()
    });
    values.collect::<Vec<_>>().join(", ")
}
fn first(headers: &HeaderMap, name: header::HeaderName) -> String {
    let value = headers.get(name).map(|v| v.as_bytes().iter());
    value.map_or_else(String::new, |v| v.map(|b| char::from(*b)).collect())
}

/// What decides whether an answer is sent whole, in part, or not at all.
pub fn asked(headers: &HeaderMap) -> Asked {
    Asked {
        if_match: joined(headers, header::IF_MATCH),
        if_none_match: joined(headers, header::IF_NONE_MATCH),
        if_modified_since: first(headers, header::IF_MODIFIED_SINCE),
        if_unmodified_since: first(headers, header::IF_UNMODIFIED_SINCE),
        if_range: joined(headers, header::IF_RANGE),
        cache_control: joined(headers, header::CACHE_CONTROL),
        range: joined(headers, header::RANGE),
    }
}

fn set(headers: &mut HeaderMap, pairs: &[(header::HeaderName, &str)]) {
    for (name, value) in pairs {
        if let Ok(value) = HeaderValue::from_str(value) {
            headers.insert(name, value);
        }
    }
}

/// `res.sendFile` (npm `send`): the whole file, the part asked for, or that the asker has it already.
fn send_file(path: &Path, mime: &str, asked: &Asked, head: bool) -> Option<Response> {
    let (file, size) = files::open(path.to_str()?)?;
    let ms = (modified_ms(&file.metadata().ok()?) + 0.5).floor();
    let modified = send::utc(ms)?;
    let tag = format!("W/\"{size:x}-{:x}\"", ms as i64);
    let (mut status, mut body, mut length) = (StatusCode::OK, Body::empty(), 0);
    let mut said = None;
    if asked.refused(&tag, &modified) {
        status = StatusCode::INTERNAL_SERVER_ERROR;
    } else if !asked.fresh(Some(&tag), Some(&modified)) {
        match asked.part(size, &tag, &modified) {
            Err(()) => {
                status = StatusCode::INTERNAL_SERVER_ERROR;
                said = Some(format!("bytes */{size}"));
            }
            Ok(part) => {
                let (from, to) = part.unwrap_or((0, size.saturating_sub(1)));
                length = if size == 0 { 0 } else { to - from + 1 };
                body = files::body(file, from, length)?;
                if part.is_some() {
                    status = StatusCode::PARTIAL_CONTENT;
                    said = Some(format!("bytes {from}-{to}/{size}"));
                }
            }
        }
    }
    if head && status.is_server_error() {
        // Node says no length for the empty body of a refused HEAD.
        body = Body::from_stream(futures_util::stream::empty::<std::io::Result<Vec<u8>>>());
        length = u64::MAX;
    }
    let mut res = (status, body).into_response();
    let headers = res.headers_mut();
    let always = [
        (header::CONTENT_TYPE, mime),
        (header::ACCEPT_RANGES, "bytes"),
        (header::CACHE_CONTROL, "public, max-age=0"),
        (header::LAST_MODIFIED, &modified),
        (header::ETAG, &tag),
    ];
    set(headers, &always);
    if length != u64::MAX {
        set(headers, &[(header::CONTENT_LENGTH, &length.to_string())]);
    }
    if let Some(said) = said {
        set(headers, &[(header::CONTENT_RANGE, &said)]);
    }
    Some(res)
}

/// `GET /api/note-media/:id`.
pub async fn media(State(node): State<Original>, req: Request) -> Response {
    let Some(id) = owned(&req, 3) else {
        return original::proxy(State(node), req).await;
    };
    let asked = asked(req.headers());
    let head = req.method() == axum::http::Method::HEAD;
    off(move || {
        let found = match uploads::is_media_id(&id) {
            true => DB.as_ref().and_then(|db| db.lock().ok()?.note_media(&id)),
            false => None,
        };
        let file = found.and_then(|m| Some((media_dir()?.join(m.file()), m.mime)));
        match file.filter(|(file, _)| file.exists()) {
            Some((file, mime)) => send_file(&file, &mime, &asked, head)
                .unwrap_or_else(|| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
            None => answer(uploads::error(404, "Not found")),
        }
    })
    .await
}

/// `GET /api/note-media/:id/meta`.
pub async fn media_meta(State(node): State<Original>, req: Request) -> Response {
    let Some(id) = owned(&req, 3) else {
        return original::proxy(State(node), req).await;
    };
    off(move || {
        with_db(|db| {
            let known = uploads::is_media_id(&id)
                .then(|| db.note_media(&id))
                .flatten();
            known.map_or_else(
                || answer(uploads::error(404, "Not found")),
                |media| answer((200, media.about())),
            )
        })
    })
    .await
}

/// `DELETE /api/db/sessions/:id`: the uploads' files first, then every row.
pub async fn forget(State(node): State<Original>, req: Request) -> Response {
    let Some(id) = owned(&req, 4) else {
        return original::proxy(State(node), req).await;
    };
    off(move || {
        with_db(|db| {
            for media in db.note_media_of(&id).unwrap_or_default() {
                remove_media(db, &media);
            }
            match db.delete_session(&id) {
                Ok(()) => json("{\"ok\":true}".into()),
                Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
            }
        })
    })
    .await
}

// ---- Files for a prompt --------------------------------------------------------------

/// `POST /api/queue-images`.
pub async fn queue_images(State(node): State<Original>, req: Request) -> Response {
    if !mine(&req) {
        return original::proxy(State(node), req).await;
    }
    let given = match body(req).await {
        (Parsed::Body(given), _) => given,
        (Parsed::Pass, req) => return original::proxy(State(node), req).await,
        (Parsed::TooLarge, _) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
    };
    off(move || {
        let Some(images) = uploads::queue_images(given.as_ref()) else {
            return error(400, r#"{"ok":false,"error":"Invalid request"}"#);
        };
        let dir = images_dir();
        if own_dir(&dir).is_err() {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        sweep(&dir, "queue-img-");
        let (mut paths, mut ids) = (Vec::new(), Vec::new());
        for (ext, bytes) in images {
            let name = format!("queue-img-{}.{ext}", stamp());
            let path = dir.join(&name);
            if fs::write(&path, bytes).is_ok() {
                paths.push(Json::Str(units(&path.to_string_lossy())));
                ids.push(Json::Str(units(&name)));
            }
        }
        let list = |all: Vec<Json>| String::from_utf16_lossy(&stringify(&Json::Arr(all)));
        json(format!(
            "{{\"ok\":true,\"paths\":{},\"ids\":{}}}",
            list(paths),
            list(ids)
        ))
    })
    .await
}

fn refuse(status: u16, code: &str, why: &str) -> Response {
    error(
        status,
        &format!(r#"{{"ok":false,"code":"{code}","error":"{why}"}}"#),
    )
}

/// Refuses an upload, and reads what its sender still sends: one cut off in the middle would not see the answer.
async fn turn_away(req: Request, status: u16, code: &str, why: &str) -> Response {
    crate::gate::drain(req.into_body().into_data_stream());
    refuse(status, code, why)
}

/// Why a body was not saved.
enum Lost {
    TooLarge,
    Failed,
}

/// Saves a body as it comes in; how many bytes there were. Nothing stays of one that does not end well.
async fn save(req: Request, path: &Path, mode: u32) -> Result<u64, Lost> {
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(path)
        .await
        .map_err(|_| Lost::Failed)?;
    let (mut body, mut seen) = (req.into_body().into_data_stream(), 0);
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|_| Lost::Failed)?;
        seen += chunk.len() as u64;
        if seen > uploads::MAX_UPLOAD {
            return Err(Lost::TooLarge);
        }
        file.write_all(&chunk).await.map_err(|_| Lost::Failed)?;
    }
    file.flush().await.map_err(|_| Lost::Failed)?;
    Ok(seen)
}

/// What its sender says a body's size is.
fn too_large(req: &Request) -> bool {
    let said = req.headers().get(header::CONTENT_LENGTH);
    let said = said.and_then(|v| v.to_str().ok()?.parse::<f64>().ok());
    said.is_some_and(|n| n > uploads::MAX_UPLOAD as f64)
}

fn content_type(req: &Request) -> String {
    first(req.headers(), header::CONTENT_TYPE)
}

/// Removes what an upload left when it did not end well, its request dropped included.
struct Unless(Option<PathBuf>);
impl Drop for Unless {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let folder = fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir());
            let _ = match folder {
                true => fs::remove_dir_all(path),
                false => fs::remove_file(path),
            };
        }
    }
}

/// `POST /api/queue-media`.
pub async fn queue_media(State(node): State<Original>, req: Request) -> Response {
    let kind = content_type(&req);
    // A JSON body is express.json's to refuse first.
    if !mine(&req) || uploads::bare_type(&kind) == "application/json" {
        return original::proxy(State(node), req).await;
    }
    let Some(ext) = uploads::queue_media(&kind) else {
        let why = "Only MP4, MOV, M4V and WebM videos can be attached";
        return turn_away(req, 415, "unsupported_type", why).await;
    };
    if too_large(&req) {
        return turn_away(req, 413, "too_large", "That video is too large to attach").await;
    }
    let dir = images_dir();
    if own_dir(&dir).is_err() {
        return refuse(500, "failed", "The video could not be saved");
    }
    let name = format!("queue-img-{}.{ext}", stamp());
    let path = dir.join(&name);
    let mut left = Unless(Some(path.clone()));
    let bytes = match save(req, &path, 0o666).await {
        Ok(0) => return refuse(400, "empty", "The video was empty"),
        Ok(bytes) => bytes,
        Err(Lost::TooLarge) => {
            return refuse(413, "too_large", "That video is too large to attach");
        }
        Err(Lost::Failed) => return refuse(500, "failed", "The video could not be saved"),
    };
    left.0 = None;
    let path = String::from_utf16_lossy(&stringify(&Json::Str(units(&path.to_string_lossy()))));
    json(format!(
        r#"{{"ok":true,"path":{path},"id":"{name}","bytes":{bytes}}}"#
    ))
}

/// `fileName`: the safe name the request's header asks for.
fn file_name(req: &Request) -> Option<String> {
    let name = header::HeaderName::from_static("x-file-name");
    let raw = joined(req.headers(), name);
    let decoded = crate::notes::decode(&raw).filter(|_| !raw.is_empty())?;
    Some(uploads::safe_file_name(&decoded))
}

/// `POST /api/terminal-files`.
pub async fn terminal_files(State(node): State<Original>, req: Request) -> Response {
    let kind = uploads::bare_type(&content_type(&req));
    if !mine(&req) || kind == "application/json" {
        return original::proxy(State(node), req).await;
    }
    if kind != "application/octet-stream" {
        return turn_away(
            req,
            415,
            "unsupported_type",
            "Send the file as application/octet-stream",
        )
        .await;
    }
    let Some(name) = file_name(&req) else {
        return turn_away(req, 400, "no_name", "The file has no name").await;
    };
    if too_large(&req) {
        return turn_away(req, 413, "too_large", "That file is too large to attach").await;
    }
    let dir = files_dir();
    let folder = dir.join(stamp());
    let made = tokio::task::spawn_blocking({
        let folder = folder.clone();
        move || {
            own_dir(&dir)?;
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
            sweep(&dir, "");
            fs::DirBuilder::new().mode(0o700).create(&folder)?;
            Ok::<_, std::io::Error>(Unless(Some(folder)))
        }
    });
    let path = folder.join(name);
    let Ok(Ok(mut left)) = made.await else {
        return refuse(500, "failed", "The file could not be saved");
    };
    let saved = save(req, &path, 0o600).await;
    let bytes = match saved {
        Ok(0) => return refuse(400, "empty", "The file was empty"),
        Ok(bytes) => bytes,
        Err(Lost::TooLarge) => return refuse(413, "too_large", "That file is too large to attach"),
        Err(Lost::Failed) => return refuse(500, "failed", "The file could not be saved"),
    };
    left.0 = None;
    let path = String::from_utf16_lossy(&stringify(&Json::Str(units(&path.to_string_lossy()))));
    json(format!(r#"{{"ok":true,"path":{path},"bytes":{bytes}}}"#))
}

// ---- The rest ------------------------------------------------------------------------

/// `GET /api/ssh-keys` (`listSshKeys`).
pub async fn ssh_keys(State(node): State<Original>, req: Request) -> Response {
    if !mine(&req) {
        return original::proxy(State(node), req).await;
    }
    off(|| {
        let dir = Path::new(&crate::terminals::home()).join(".ssh");
        let all = liteplus_server::command_index::names(&dir.to_string_lossy());
        let no_key = |n: &str| {
            let starts = ["known_hosts", "config", "authorized_keys", "."];
            n.ends_with(".pub") || starts.iter().any(|s| n.starts_with(s))
        };
        let keys = all.iter().filter(|n| !no_key(n)).map(|n| {
            let said = |t: &str| String::from_utf16_lossy(&stringify(&Json::Str(units(t))));
            format!(
                "{{\"name\":{},\"path\":{}}}",
                said(n),
                said(&format!("~/.ssh/{n}"))
            )
        });
        json(format!(
            "{{\"keys\":[{}]}}",
            keys.collect::<Vec<_>>().join(",")
        ))
    })
    .await
}

/// `GET /api/sessions/resume-command`.
pub async fn resume_command(State(node): State<Original>, req: Request) -> Response {
    if !mine(&req) || DB.is_none() {
        return original::proxy(State(node), req).await;
    }
    off(move || resume_command_of(&req)).await
}

fn resume_command_of(req: &Request) -> Response {
    let query = req.uri().query().unwrap_or("");
    let path = form_urlencoded::parse(query.as_bytes()).find(|(k, _)| k == "path");
    let path = path.map_or_else(String::new, |(_, v)| v.into_owned());
    if path.is_empty() {
        return error(400, r#"{"error":"path is required"}"#);
    }
    let live = STORE.lock().ok().and_then(|store| match store.all() {
        Json::Obj(all) => all.iter().find_map(|(_, card)| match card {
            Json::Obj(card)
                if text(card, "projectPath").as_deref() == Some(path.as_str())
                    && text(card, "status").as_deref() != Some("ended") =>
            {
                Some(card.clone())
            }
            _ => None,
        }),
        _ => None,
    });
    let id = match &live {
        Some(card) => text(card, "sessionId"),
        None => {
            let db = crate::native::READ.as_ref().and_then(|db| db.lock().ok());
            let rows = db.and_then(|db| db.history(Some(&path)).ok());
            match rows.as_ref().and_then(|rows| rows.first()) {
                Some(Json::Obj(row)) => text(row, "id"),
                _ => None,
            }
        }
    };
    let Some(id) = id.filter(|id| !id.starts_with("term-")) else {
        return error(
            404,
            r#"{"error":"No resumable session found for this path"}"#,
        );
    };
    let home = PathBuf::from(crate::terminals::home());
    let line = match &live {
        Some(card) => relaunch::resume_line(card, &id, &home),
        None => {
            let id = id.replace('\'', r#"'"'"'"#);
            Some(format!("claude --resume '{id}' || claude --continue"))
        }
    };
    // Another CLI's card is not one this server starts again.
    let Some(line) = line else {
        return error(
            404,
            r#"{"error":"No resumable session found for this path"}"#,
        );
    };
    let said = |t: &str| String::from_utf16_lossy(&stringify(&Json::Str(units(t))));
    json(format!(
        "{{\"sessionId\":{},\"resumeCommand\":{}}}",
        said(&id),
        said(&line)
    ))
}
