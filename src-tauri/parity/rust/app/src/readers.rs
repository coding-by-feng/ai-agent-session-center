//! What AASC reads off a terminal's screen: failures, `/btw` answers, Claude's suggested next prompt, and the text
//! in its input box (`POST /api/terminals/:id/take-input`).
use std::io::Read;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;
use std::time::Duration;

use axum::extract::{Request, State};
use axum::response::Response;
use base64::Engine;
use liteplus_jsjson::{Json, stringify, units};
use liteplus_server::input_box::{self, Refusal};
use liteplus_server::text16::{object, text};
use liteplus_server::vt::{self, Drawn, Screen};
use liteplus_server::{btw, interruption, suggestion};
use tokio::time::Instant;

use crate::closing::{error, mine, path_id};
use crate::native::{STORE, json, now_ms};
use crate::original::{self, Original};
use crate::{broadcast, terminals, uploads};

/// `MAX_TAKEN_IMAGE_BYTES`.
const MAX_IMAGE: u64 = 6 * 1024 * 1024;

/// A look at the screen to come; a later one takes its place.
#[derive(Default)]
struct Due {
    at: Option<Instant>,
    waiting: bool,
}

/// What one terminal's output and input are read for.
#[derive(Default)]
pub struct Readers {
    fault: interruption::Detector,
    btw: btw::Watch,
    btw_due: Due,
    suggestion: suggestion::Watch,
    suggestion_due: Due,
    typed: input_box::Typed,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Look {
    Btw,
    Suggestion,
}

impl Readers {
    fn due(&mut self, look: Look) -> &mut Due {
        match look {
            Look::Btw => &mut self.btw_due,
            Look::Suggestion => &mut self.suggestion_due,
        }
    }

    fn disarm(&mut self) {
        self.suggestion.disarm();
        self.suggestion_due.at = None;
    }

    fn schedule(&mut self, id: &str, look: Look, wait_ms: f64) {
        let due = self.due(look);
        due.at = Some(Instant::now() + Duration::from_millis(wait_ms as u64));
        if !std::mem::replace(&mut due.waiting, true) {
            terminals::run(wait_and_look(id.into(), look));
        }
    }
}

fn with<R>(id: &str, f: impl FnOnce(&mut Readers) -> R) -> Option<R> {
    terminals::readers(id, f)
}

/// Waits until the screen is due to be looked at, however often that is put off meanwhile.
async fn wait_and_look(id: String, look: Look) {
    loop {
        let now = Instant::now();
        let next = with(&id, |r| {
            let due = r.due(look);
            let at = due.at;
            if at.is_none_or(|at| at <= now) {
                *due = Due::default();
                // A /btw look starts as it is taken, as Node's capture does, before any other chunk is read.
                if at.is_some() && look == Look::Btw {
                    r.btw.looking(now_ms());
                }
            }
            at
        });
        let Some(Some(at)) = next else { return };
        if now < at {
            tokio::time::sleep_until(at).await;
            continue;
        }
        let _ = tokio::task::spawn_blocking(move || match look {
            Look::Btw => look_for_btw(&id),
            Look::Suggestion => look_for_suggestion(&id),
        })
        .await;
        return;
    }
}

/// A terminal's output and size; none once it is gone, or before it printed.
fn screen(id: &str) -> Option<Screen> {
    let (cols, rows) = terminals::geometry(id)?;
    let bytes = terminals::snapshot(id).filter(|b| !b.is_empty())?;
    Some(Screen { bytes, cols, rows })
}

fn cells(id: &str) -> Option<Vec<Vec<Drawn>>> {
    screen(id).map(|s| vt::render_cells(&s))
}

/// Announces the card a change was made to.
fn tell(changed: Option<liteplus_jsjson::Units>) {
    if let Some(card) = changed {
        broadcast::now(&card);
    }
}

fn look_for_btw(id: &str) {
    let Some(screen) = screen(id) else { return };
    let lines = vt::render(&screen);
    if let Some(Some(found)) = with(id, |r| r.btw.saw(&lines)) {
        tell(store(|s| s.aside(&units(id), found, now_ms())));
    }
}

fn look_for_suggestion(id: &str) {
    let Some(turn) = with(id, |r| r.suggestion.turn) else {
        return;
    };
    let found = cells(id).and_then(|rows| suggestion::parse(&rows));
    if let Some(text) = found
        && with(id, |r| r.suggestion.found(turn)) == Some(true)
    {
        tell(store(|s| s.suggested(&units(id), text, now_ms())));
    }
}

fn store<R>(f: impl FnOnce(&mut liteplus_server::session_store::Store) -> Option<R>) -> Option<R> {
    STORE.lock().ok().and_then(|mut s| f(&mut s))
}

/// `notePtyOutput`, on the PTY's own thread: the card is changed elsewhere.
pub fn output(id: &str, said: &str) {
    let fault = with(id, |r| {
        let now = now_ms();
        let fault = r.fault.scan(said, now);
        if let Some(wait) = r.btw.note(said, now) {
            r.schedule(id, Look::Btw, wait);
        }
        if r.suggestion.note(said, now) {
            r.schedule(id, Look::Suggestion, suggestion::SETTLE_MS);
        }
        fault
    });
    // On this thread, as Node sets it before the next chunk or hook: nothing is locked here.
    if let Some(Some(fault)) = fault {
        tell(store(|s| s.interrupted(&units(id), &fault, now_ms())));
    }
}

/// `watchTerminalForSuggestion`.
pub fn turn_ended(id: &str) {
    with(id, |r| {
        r.suggestion_due.at = None;
        if r.suggestion.arm(now_ms()) {
            r.schedule(id, Look::Suggestion, suggestion::SETTLE_MS);
        }
    });
}

/// What was written to the terminal as the user's: a suggestion in its box no longer stands.
pub fn written(id: &str, data: &str) {
    if suggestion::is_typing(data) {
        with(id, Readers::disarm);
        tell(store(|s| s.unsuggested(&units(id))));
    }
}

/// `noteTypedInput`.
pub fn typed(id: &str, data: &str) {
    with(id, |r| r.typed.typed(data));
}

/// `noteTerminalWrite`, then the same.
pub fn sent(id: &str, data: &str) {
    with(id, |r| {
        r.typed.sent(data, now_ms());
        r.typed.typed(data);
    });
}

fn refused(why: Refusal) -> Response {
    let (status, code, said) = match why {
        Refusal::NoTerminal => (404, "TERMINAL_NOT_FOUND", "Terminal not found"),
        Refusal::NoInputBox => (
            409,
            "NO_INPUT_BOX",
            "Couldn't find Claude's input box on screen.",
        ),
        Refusal::NotAgent => (409, "NOT_AGENT", "Claude isn't running in this terminal."),
        Refusal::SendInProgress => (
            409,
            "SEND_IN_PROGRESS",
            "A prompt is being sent to this terminal. Try again in a moment.",
        ),
        Refusal::HasPaste => (
            409,
            "HAS_PASTE",
            "Claude's input box holds pasted text, which isn't on screen. Move that prompt by hand.",
        ),
        Refusal::UnknownImage => (
            409,
            "UNKNOWN_IMAGE",
            "Claude's input box holds an image AASC didn't attach (pasted with Claude's own Ctrl+V, or removed since). Move that prompt by hand.",
        ),
    };
    error(
        status,
        &format!("{{\"success\":false,\"code\":\"{code}\",\"error\":\"{said}\"}}"),
    )
}

/// `loadTakenImage`: only a regular file inside AASC's own folders. Unlike Node, a folder (and the file) must
/// be this user's: `/tmp/claude-queue-images` has one name for every user, so another could make it first
/// and swap files in it.
fn load_image(path: &str, roots: &[&Path]) -> Option<Json> {
    let me = liteplus_server::pty::own_uid();
    let real = std::fs::canonicalize(path).ok()?;
    let mine = |r: &Path| std::fs::symlink_metadata(r).is_ok_and(|m| m.is_dir() && m.uid() == me);
    let root = |r: &&Path| {
        mine(r) && std::fs::canonicalize(r).is_ok_and(|r| real.starts_with(&r) && real != r)
    };
    if !roots.iter().any(root) {
        return None;
    }
    let ext = real.extension()?.to_str()?.to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        _ => return None,
    };
    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
        .open(&real)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.uid() != me || meta.len() > MAX_IMAGE {
        return None;
    }
    let mut bytes = Vec::new();
    file.by_ref().take(MAX_IMAGE).read_to_end(&mut bytes).ok()?;
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(Json::Obj(object([
        ("name", text(real.file_name()?.to_str()?)),
        ("dataUrl", text(&format!("data:{mime};base64,{data}"))),
    ])))
}

fn taken(said: &str, cleared: bool, images: Vec<Json>) -> Response {
    let data = object([
        ("text", text(said)),
        ("cleared", Json::Bool(cleared)),
        ("images", Json::Arr(images)),
    ]);
    let body = object([("success", Json::Bool(true)), ("data", Json::Obj(data))]);
    json(String::from_utf16_lossy(&stringify(&Json::Obj(body))))
}

/// `takeInputBox`. Blocks.
fn take(id: &str) -> Result<Response, Refusal> {
    if with(id, |r| r.typed.sending(now_ms())).unwrap_or(false) {
        return Err(Refusal::SendInProgress);
    }
    let rows = cells(id).ok_or(Refusal::NoTerminal)?;
    let home = terminals::home();
    let agent = terminals::foreground(id).is_some_and(|name| {
        liteplus_server::codex_ready::is_agent_process(&name, Path::new(&home))
    });
    if !agent {
        return Err(Refusal::NotAgent);
    }
    let shown = input_box::parse(&rows).ok_or(Refusal::NoInputBox)?;
    if shown.text.is_empty() {
        return Ok(taken("", true, Vec::new()));
    }
    if input_box::has_paste(&shown.text) {
        return Err(Refusal::HasPaste);
    }
    let dirs = [uploads::files_dir(), uploads::images_dir()];
    let names: Vec<String> = dirs
        .iter()
        .map(|d| d.to_string_lossy().into_owned())
        .collect();
    let names: Vec<&str> = names.iter().map(String::as_str).collect();
    let dirs: Vec<&Path> = dirs.iter().map(|d| d.as_path()).collect();
    let typed = with(id, |r| r.typed.images(&names)).unwrap_or_default();
    let paths = input_box::images(&shown.text, typed).ok_or(Refusal::UnknownImage)?;
    let images: Option<Vec<Json>> = paths.iter().map(|p| load_image(p, &dirs)).collect();
    let images = images.ok_or(Refusal::UnknownImage)?;
    terminals::write_input(id, &input_box::clear_keys(shown.rows));
    std::thread::sleep(Duration::from_millis(input_box::CLEAR_SETTLE_MS));
    let left = cells(id).and_then(|rows| input_box::parse(&rows));
    let cleared = left.is_some_and(|box_| box_.text.is_empty());
    if cleared {
        with(id, |r| r.typed.forget());
    }
    let said = match images.is_empty() {
        true => shown.text,
        false => input_box::without_images(&shown.text),
    };
    Ok(taken(&said, cleared, images))
}

pub async fn take_input(State(node): State<Original>, req: Request) -> Response {
    let Some(id) = path_id(&req).filter(|id| mine(&req) && terminals::exists(id)) else {
        return original::proxy(State(node), req).await;
    };
    crate::gate::drain(req.into_body().into_data_stream());
    match tokio::task::spawn_blocking(move || take(&id)).await {
        Ok(Ok(res)) => res,
        Ok(Err(why)) => refused(why),
        Err(_) => error(
            500,
            "{\"success\":false,\"error\":\"Couldn't read Claude's input box\"}",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::load_image;
    use std::path::Path;

    #[test]
    fn an_image_loads_only_from_a_real_folder_of_this_user() {
        let dir = std::env::temp_dir().join(format!("aasc-readers-{}", std::process::id()));
        let own = dir.join("own");
        std::fs::create_dir_all(&own).unwrap();
        let link = dir.join("link");
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink(&own, &link).unwrap();
        std::fs::write(own.join("a.png"), b"pixels").unwrap();
        let file = own.join("a.png");
        let file = file.to_str().unwrap();
        assert!(load_image(file, &[own.as_path()]).is_some());
        // A folder reached through a link may be anyone's: refused, as the file outside every folder is.
        assert!(load_image(file, &[link.as_path()]).is_none());
        assert!(load_image(file, &[Path::new("/nonexistent")]).is_none());
        std::fs::write(own.join("a.txt"), b"x").unwrap();
        assert!(load_image(own.join("a.txt").to_str().unwrap(), &[own.as_path()]).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
