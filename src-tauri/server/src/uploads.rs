//! Files that come in with a note, a queued prompt or a terminal's prompt (`server/noteMedia.ts`,
//! `queueMediaRouter.ts`, `terminalFilesRouter.ts` and the `/queue-images` route): what is accepted, and
//! the name each is saved under.
use icu_normalizer::ComposingNormalizerBorrowed;
use liteplus_jsjson::{units, Json, Object, Units};

use crate::command_index::is_space;
use crate::db::{Db, Error, Val};
use crate::notes::Answer;
use crate::project_files::from_base64;
use crate::zod::{expected, length_issues, string};

/// `MAX_MEDIA_BYTES`.
const MAX_MEDIA: usize = 25 * 1024 * 1024;
const MAX_DATA_URL: usize = 40 * 1024 * 1024;
/// `MAX_QUEUE_MEDIA_BYTES`, `MAX_TERMINAL_FILE_BYTES`.
pub const MAX_UPLOAD: u64 = 100 * 1024 * 1024;
/// `QUEUE_IMAGE_TTL_MS`, `TERMINAL_FILE_TTL_MS`.
pub const UPLOAD_TTL_MS: f64 = 24.0 * 3_600_000.0;
/// `ORPHAN_TTL_MS`.
pub const ORPHAN_TTL_MS: f64 = 3_600_000.0;
const MAX_NAME: usize = 120;
const MAX_EXTENSION: usize = 16;

fn ascii(text: &[u16]) -> Option<String> {
    let bytes: Option<Vec<u8>> = text.iter().map(|u| u8::try_from(*u).ok()).collect();
    String::from_utf8(bytes?).ok().filter(|t| t.is_ascii())
}

/// What a `data:` URL holds: `/^data:([a-z]+\/[a-z0-9.+-]+);base64,(.+)$/i`. `.` is no line's end.
fn data_url(url: &[u16]) -> Option<(String, &[u16])> {
    let head = url.get(..5).and_then(ascii)?;
    let end = url.iter().position(|u| *u == u16::from(b';'))?;
    let mime = url.get(5..end).and_then(ascii)?.to_ascii_lowercase();
    let mark = url.get(end..end + 8).and_then(ascii)?;
    let data = url.get(end + 8..)?;
    let (kind, sub) = mime.split_once('/')?;
    let letters = !kind.is_empty() && kind.bytes().all(|b| b.is_ascii_lowercase());
    let named = !sub.is_empty()
        && sub
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b));
    let broken = |u: &u16| matches!(*u, 0x0A | 0x0D | 0x2028 | 0x2029);
    let whole = !data.is_empty() && !data.iter().any(broken);
    let marked = head.eq_ignore_ascii_case("data:") && mark.eq_ignore_ascii_case(";base64,");
    (letters && named && whole && marked).then_some((mime, data))
}

/// `ALLOWED_MIME`: never SVG, which can carry script.
fn media_extension(mime: &str) -> Option<&'static str> {
    Some(match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/avif" => "avif",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        "video/ogg" => "ogv",
        _ => return None,
    })
}

/// A note's upload that may be saved.
pub struct NoteMedia {
    pub name: String,
    pub mime: String,
    pub ext: &'static str,
    pub bytes: Vec<u8>,
}

fn object(pairs: &[(&str, Json)]) -> Json {
    let mut o = Object::default();
    for (key, value) in pairs {
        o.set(units(key), value.clone());
    }
    Json::Obj(o)
}
fn text(t: &str) -> Json {
    Json::Str(units(t))
}

/// `{ error }`.
pub fn error(status: u16, why: &str) -> Answer {
    (status, object(&[("error", text(why))]))
}

/// `POST /api/db/sessions/:id/note-media`: what its body holds, or the 400.
pub fn note_media(body: Option<&Json>) -> Result<NoteMedia, Answer> {
    let bad = |why: String| {
        (
            400,
            object(&[("success", Json::Bool(false)), ("error", text(&why))]),
        )
    };
    let Some(Json::Obj(body)) = body else {
        return Err(bad(expected("", "object", body)));
    };
    let (name, url) = (body.get(&units("name")), body.get(&units("dataUrl")));
    let mut issues = Vec::new();
    if name.is_some() {
        string("name", name, None, 255, &mut issues);
    }
    string("dataUrl", url, Some(1), MAX_DATA_URL, &mut issues);
    if !issues.is_empty() {
        return Err(bad(issues.join("; ")));
    }
    let read = |v: Option<&Json>| match v {
        Some(Json::Str(t)) => t.clone(),
        _ => Units::new(),
    };
    let url = read(url);
    let found = data_url(&url);
    let Some((mime, data)) = found else {
        return Err(error(400, "Not a valid base64 data URL"));
    };
    let Some(ext) = media_extension(&mime) else {
        let why = "Unsupported file type — images (PNG/JPEG/GIF/WebP/AVIF) and video (MP4/WebM/MOV/OGV) only";
        return Err(error(400, why));
    };
    let bytes = from_base64(data);
    if bytes.is_empty() {
        return Err(error(400, "Not a valid base64 data URL"));
    }
    if bytes.len() > MAX_MEDIA {
        return Err(error(400, "File exceeds the 25 MB limit"));
    }
    let name = String::from_utf16_lossy(&read(name));
    Ok(NoteMedia {
        name,
        mime,
        ext,
        bytes,
    })
}

/// `POST /api/queue-images`: the images its body holds, each as extension and bytes; `None` is the 400.
pub fn queue_images(body: Option<&Json>) -> Option<Vec<(String, Vec<u8>)>> {
    let Some(Json::Obj(body)) = body else {
        return None;
    };
    let Some(Json::Arr(images)) = body.get(&units("images")) else {
        return None;
    };
    if images.len() > 10 {
        return None;
    }
    let mut found = Vec::new();
    for image in images {
        let Json::Obj(image) = image else { return None };
        let (name, url) = (image.get(&units("name")), image.get(&units("dataUrl")));
        let (Some(Json::Str(name)), Some(Json::Str(url))) = (name, url) else {
            return None;
        };
        let mut issues = Vec::new();
        length_issues("", &Json::Str(name.clone()), None, 255, &mut issues);
        if !issues.is_empty() {
            return None;
        }
        found.extend(queue_image(url));
    }
    Some(found)
}

/// `/^data:image\/(\w+);base64,(.+)$/`.
fn queue_image(url: &[u16]) -> Option<(String, Vec<u8>)> {
    let rest = url.strip_prefix(&units("data:image/")[..])?;
    let end = rest.iter().position(|u| *u == u16::from(b';'))?;
    let ext = ascii(&rest[..end])?;
    let data = rest[end..].strip_prefix(&units(";base64,")[..])?;
    let word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    let broken = |u: &u16| matches!(*u, 0x0A | 0x0D | 0x2028 | 0x2029);
    if ext.is_empty() || !ext.bytes().all(word) || data.is_empty() || data.iter().any(broken) {
        return None;
    }
    let ext = if ext == "jpeg" { "jpg".into() } else { ext };
    Some((ext, from_base64(data)))
}

/// `QUEUE_MEDIA_TYPES`: the extension a video of this content type is saved under.
pub fn queue_media(content_type: &str) -> Option<&'static str> {
    Some(match bare_type(content_type).as_str() {
        "video/mp4" => "mp4",
        "video/quicktime" => "mov",
        "video/webm" => "webm",
        "video/x-m4v" => "m4v",
        _ => return None,
    })
}

/// A content type without its parameters.
pub fn bare_type(content_type: &str) -> String {
    let bare = content_type.split(';').next().unwrap_or("");
    let units: Units = bare.encode_utf16().collect();
    let start = units.iter().take_while(|u| is_space(**u)).count();
    let end = units.len() - units.iter().rev().take_while(|u| is_space(**u)).count();
    String::from_utf16_lossy(units.get(start..end).unwrap_or_default()).to_lowercase()
}

/// `safeFileName`: one path segment that needs no quoting.
pub fn safe_file_name(raw: &str) -> String {
    let last = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let last = ComposingNormalizerBorrowed::new_nfc().normalize(last);
    let shell = |c: char| "'\"`$&;|<>()*?[]{}!#~%^=,@+:".contains(c);
    let space = |c: char| u16::try_from(u32::from(c)).is_ok_and(is_space);
    let mut name = String::new();
    for c in last
        .chars()
        .filter(|c| !matches!(c, '\0'..='\x1f' | '\x7f'))
    {
        let c = if shell(c) || space(c) { '-' } else { c };
        match c {
            // Runs of `-` are one, and none stands beside a `.`.
            '-' if name.ends_with(['-', '.']) => {}
            '.' => {
                name.truncate(name.trim_end_matches('-').len());
                name.push('.');
            }
            c => name.push(c),
        }
    }
    let name = name.trim_matches(['.', '-']);
    let all = units(name);
    if all.is_empty() {
        return "file".into();
    }
    if all.len() <= MAX_NAME {
        return name.into();
    }
    let dot = all.iter().rposition(|u| *u == u16::from(b'.'));
    let ext = match dot {
        Some(dot) if dot > 0 && all.len() - dot <= MAX_EXTENSION => &all[dot..],
        _ => &[],
    };
    String::from_utf16_lossy(&[&all[..MAX_NAME - ext.len()], ext].concat())
}

// ---- A note's media in the history -----------------------------------------------

/// One row of `note_media`.
pub struct Stored {
    pub id: String,
    pub ext: String,
    pub mime: String,
    row: Json,
}

/// `ID_RE`: an id of ours.
pub fn is_media_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn stored(row: Json) -> Option<Stored> {
    let Json::Obj(o) = &row else { return None };
    let read = |key: &str| match o.get(&units(key)) {
        Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    };
    let (id, ext, mime) = (read("id")?, read("ext")?, read("mime")?);
    Some(Stored { id, ext, mime, row })
}

impl Stored {
    /// The name of its file.
    pub fn file(&self) -> String {
        format!("{}.{}", self.id, self.ext)
    }
    /// `GET /api/note-media/:id/meta`.
    pub fn about(&self) -> Json {
        let Json::Obj(row) = &self.row else {
            return Json::Null;
        };
        let read = |key: &str| row.get(&units(key)).cloned().unwrap_or(Json::Null);
        object(&[
            ("id", read("id")),
            ("sessionId", read("session_id")),
            ("name", read("name")),
            ("mime", read("mime")),
            ("bytes", read("bytes")),
            ("createdAt", read("created_at")),
            ("url", text(&format!("/api/note-media/{}", self.id))),
        ])
    }
}

impl Db {
    fn media_schema(&self) -> Result<(), Error> {
        self.exec(
            "CREATE TABLE IF NOT EXISTS note_media (
               id TEXT PRIMARY KEY, session_id TEXT NOT NULL, name TEXT, mime TEXT NOT NULL,
               ext TEXT NOT NULL, bytes INTEGER NOT NULL, created_at INTEGER NOT NULL);
             CREATE INDEX IF NOT EXISTS idx_note_media_session_id ON note_media(session_id);
             CREATE INDEX IF NOT EXISTS idx_note_media_created_at ON note_media(created_at);",
        )
    }
    fn media(&self, what: &str, arg: Val) -> Result<Vec<Stored>, Error> {
        self.media_schema()?;
        let rows = self.all(&format!("SELECT * FROM note_media WHERE {what}"), &[arg])?;
        Ok(rows.into_iter().filter_map(stored).collect())
    }
    pub fn note_media(&self, id: &str) -> Option<Stored> {
        let mut found = self.media("id = ?", Val::Text(id.into())).ok()?;
        found.pop()
    }
    pub fn note_media_of(&self, session: &str) -> Result<Vec<Stored>, Error> {
        self.media("session_id = ?", Val::Text(session.into()))
    }
    /// The uploads no note shows that are older than this (`sweepOrphanNoteMedia`).
    pub fn orphan_media(&self, before: f64) -> Result<Vec<Stored>, Error> {
        self.notes_schema()?;
        let old = self.media("created_at < ?", Val::Num(before))?;
        let mut orphans = Vec::new();
        for media in old {
            let like = Val::Text(format!("%{}%", media.id));
            if self
                .all("SELECT 1 FROM notes WHERE text LIKE ? LIMIT 1", &[like])?
                .is_empty()
            {
                orphans.push(media);
            }
        }
        Ok(orphans)
    }
    pub fn delete_media(&self, id: &str) -> Result<(), Error> {
        self.run(
            "DELETE FROM note_media WHERE id = ?",
            &[Val::Text(id.into())],
        )
    }
    /// Keeps an upload's row, and says what the route answers.
    pub fn add_media(
        &self,
        id: &str,
        session: &str,
        m: &NoteMedia,
        now: f64,
    ) -> Result<Json, Error> {
        self.media_schema()?;
        let name = match m.name.as_str() {
            "" => Val::Null,
            name => Val::Text(name.into()),
        };
        self.run(
            "INSERT INTO note_media (id, session_id, name, mime, ext, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            &[
                Val::Text(id.into()),
                Val::Text(session.into()),
                name,
                Val::Text(m.mime.clone()),
                Val::Text(m.ext.into()),
                Val::Num(m.bytes.len() as f64),
                Val::Num(now),
            ],
        )?;
        Ok(object(&[
            ("id", text(id)),
            ("url", text(&format!("/api/note-media/{id}"))),
            ("mime", text(&m.mime)),
            ("bytes", Json::Num(m.bytes.len() as f64)),
        ]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn add(db: &Db, id: &str, at: f64) {
        let media = NoteMedia {
            name: String::new(),
            mime: "image/png".into(),
            ext: "png",
            bytes: vec![1],
        };
        db.add_media(id, "s", &media, at).unwrap();
    }

    #[test]
    fn only_old_uploads_no_note_shows_are_orphans() {
        let dir = std::env::temp_dir().join(format!("aasc-uploads-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open(&dir.join("t.db")).unwrap();
        db.notes_schema().unwrap();
        for (id, at) in [("old", 1.0), ("shown", 1.0), ("young", 10.0)] {
            add(&db, id, at);
        }
        db.run("PRAGMA foreign_keys=OFF", &[]).unwrap();
        let note = "INSERT INTO notes (session_id, text, created_at, updated_at) VALUES ('s', '![x](/api/note-media/shown)', 1, 1)";
        db.run(note, &[]).unwrap();
        let orphans = db.orphan_media(10.0).unwrap();
        let ids: Vec<&str> = orphans.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["old"]);
        assert_eq!(db.note_media_of("s").unwrap().len(), 3);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
