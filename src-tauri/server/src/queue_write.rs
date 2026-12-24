//! What a window may write of the shared prompt queue (`apiRouter.ts`: the save and the append), and the record of
//! what the queue sent (`queueSent.ts`).
use liteplus_jsjson::{stringify, units, Json, Object, Units};

use crate::db::{Db, Error, Val};
use crate::queue_codec::{append_paused, encode, is_stale_write, next_version, Image};
use crate::queue_mirror;
use crate::text16::{lossy, one_line, trim};
use crate::zod::{expected, length_issues, string};

pub const MAX_PAYLOAD: usize = 8 * 1024 * 1024;
const MAX_TEXT: usize = 64 * 1024;
const MAX_IMAGES: usize = 10;
const MAX_IMAGE_NAME: usize = 120;
const MAX_IMAGE: usize = 2_900_000;
const MAX_IMAGES_TOGETHER: usize = 6_000_000;
const MAX_ORIGIN: usize = 200;
const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
const TOO_LARGE: &str =
    ": Queue payload too large to sync (over 8MB — likely oversized image attachments)";
const IMAGE_PATTERN: &str = r"Invalid string: must match pattern /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/";

fn get<'a>(o: &'a Object, key: &str) -> Option<&'a Json> {
    o.get(&units(key))
}

/// The field, unless it is missing or null (`.nullish()`).
fn given<'a>(o: &'a Object, key: &str) -> Option<&'a Json> {
    get(o, key).filter(|v| **v != Json::Null)
}

/// `z.number().int()`: what is wrong with it, with `.nonnegative()` or `.positive()` after it.
pub(crate) fn whole(path: &str, v: &Json, least: Option<(f64, &str)>, out: &mut Vec<String>) {
    let Json::Num(n) = v else {
        return out.push(expected(path, "number", Some(v)));
    };
    if !n.is_finite() {
        return out.push(expected(path, "number", Some(v)));
    }
    if n.fract() != 0.0 {
        return out.push(expected(path, "int", Some(v)));
    }
    if *n > MAX_SAFE {
        out.push(format!(
            "{path}: Too big: expected int to be <=9007199254740991"
        ));
    }
    if *n < -MAX_SAFE {
        out.push(format!(
            "{path}: Too small: expected int to be >=-9007199254740991"
        ));
    }
    if let Some((_, said)) = least.filter(|(least, _)| *n < *least) {
        out.push(format!("{path}: Too small: expected number to be {said}"));
    }
}

/// Whether a check on the whole body still runs after these.
fn goes_on(issues: &[String]) -> bool {
    !issues.iter().any(|i| i.contains(": Invalid input: "))
}

fn body_object(body: Option<&Json>) -> Result<&Object, String> {
    match body {
        Some(Json::Obj(o)) => Ok(o),
        other => Err(expected("", "object", other)),
    }
}

/// A queue save (`sessionQueueSchema`).
pub struct Save<'a> {
    pub items: &'a [Json],
    pub automation: &'a Json,
    pub origin: &'a Json,
    pub base: Option<f64>,
}

pub fn save(body: Option<&Json>) -> Result<Save<'_>, String> {
    let o = body_object(body)?;
    let mut out = Vec::new();
    let items = match get(o, "items") {
        Some(Json::Arr(items)) => items.as_slice(),
        other => {
            out.push(expected("items", "array", other));
            &[]
        }
    };
    let automation = given(o, "automation").unwrap_or(&Json::Null);
    if !matches!(automation, Json::Null | Json::Obj(_)) {
        out.push(expected("automation", "record", Some(automation)));
    }
    let origin = given(o, "originClientId").unwrap_or(&Json::Null);
    if *origin != Json::Null {
        string("originClientId", Some(origin), None, MAX_ORIGIN, &mut out);
    }
    let base = given(o, "baseUpdatedAt");
    if let Some(v) = base {
        whole("baseUpdatedAt", v, Some((0.0, ">=0")), &mut out);
    }
    if goes_on(&out) && is_too_large(items) {
        out.push(TOO_LARGE.into());
    }
    if !out.is_empty() {
        return Err(out.join("; "));
    }
    let base = match base {
        Some(Json::Num(n)) => Some(*n),
        _ => None,
    };
    Ok(Save {
        items,
        automation,
        origin,
        base,
    })
}

pub fn is_too_large(items: &[Json]) -> bool {
    stringify(&Json::Arr(items.to_vec())).len() > MAX_PAYLOAD
}

fn is_image_url(t: &[u16]) -> bool {
    let t = lossy(t);
    let Some(rest) = t.strip_prefix("data:image/") else {
        return false;
    };
    let mut kinds = ["png", "jpeg", "webp", "gif"].iter();
    let Some(data) = kinds.find_map(|k| rest.strip_prefix(k)?.strip_prefix(";base64,")) else {
        return false;
    };
    let bytes = data.strip_suffix("==").or_else(|| data.strip_suffix('='));
    let bytes = bytes.unwrap_or(data);
    let is_code = |c: char| c.is_ascii_alphanumeric() || c == '+' || c == '/';
    !bytes.is_empty() && bytes.chars().all(is_code)
}

/// A shared image's name as it is kept.
fn image_name(t: &[u16]) -> Units {
    let kept: Units = t
        .iter()
        .copied()
        .filter(|u| *u > 0x1F && *u != 0x7F && *u != 0x2F && *u != 0x5C)
        .collect();
    match trim(&kept) {
        [] => units("shared-image"),
        name => name.to_vec(),
    }
}

fn image(path: &str, v: &Json, out: &mut Vec<String>) -> Image {
    let empty = Image {
        name: Units::new(),
        data_url: Units::new(),
    };
    let Json::Obj(o) = v else {
        out.push(expected(path, "object", Some(v)));
        return empty;
    };
    string(
        &format!("{path}.name"),
        get(o, "name"),
        None,
        MAX_IMAGE_NAME,
        out,
    );
    let at = format!("{path}.dataUrl");
    string(&at, get(o, "dataUrl"), None, MAX_IMAGE, out);
    let name = match get(o, "name") {
        Some(Json::Str(t)) => image_name(t),
        _ => Units::new(),
    };
    let data_url = match get(o, "dataUrl") {
        Some(Json::Str(t)) => {
            if !is_image_url(t) {
                out.push(format!("{at}: {IMAGE_PATTERN}"));
            }
            t.clone()
        }
        _ => Units::new(),
    };
    Image { name, data_url }
}

/// One prompt shared to a queue (`queueAppendSchema`): its text and its images.
pub fn shared(body: Option<&Json>) -> Result<(Units, Vec<Image>), String> {
    let o = body_object(body)?;
    let mut out = Vec::new();
    let text = match get(o, "text") {
        Some(v) => {
            string("text", Some(v), None, MAX_TEXT, &mut out);
            match v {
                Json::Str(t) => trim(t).to_vec(),
                _ => Units::new(),
            }
        }
        None => Units::new(),
    };
    let mut images = Vec::new();
    match get(o, "images") {
        None => {}
        Some(v @ Json::Arr(list)) => {
            for (i, v) in list.iter().enumerate() {
                images.push(image(&format!("images.{i}"), v, &mut out));
            }
            length_issues("images", v, None, MAX_IMAGES, &mut out);
        }
        Some(v) => {
            out.push(expected("images", "array", Some(v)));
            length_issues("images", v, None, MAX_IMAGES, &mut out);
        }
    }
    if goes_on(&out) {
        // A text too long is not trimmed: it is there.
        let said = !text.is_empty() || out.iter().any(|i| i.starts_with("text: "));
        if !said && images.is_empty() {
            out.push(": Share some text or an image".into());
        }
        let together: usize = images.iter().map(|i| i.data_url.len()).sum();
        if together > MAX_IMAGES_TOGETHER {
            out.push(": The images are too large together".into());
        }
    }
    match out.is_empty() {
        true => Ok((text, images)),
        false => Err(out.join("; ")),
    }
}

/// `upsertSessionQueue`: the record as it is told to the windows.
pub fn store(
    db: &Db,
    id: &Units,
    items: &[Json],
    automation: &Json,
    now: f64,
) -> Result<f64, Error> {
    let version = next_version(queue_mirror::stored_version(db, id), now);
    let (items, automation) = encode(items, automation);
    let text = |u: &Units| Val::Text(lossy(u));
    db.run(
        "INSERT INTO session_queues (session_id, items, automation, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET items = excluded.items, automation = excluded.automation,
           updated_at = excluded.updated_at",
        &[
            text(id),
            text(&items),
            automation.as_ref().map_or(Val::Null, text),
            Val::Num(version),
        ],
    )?;
    Ok(version)
}

/// `{ type: 'queue_update', … }`.
pub fn told(id: &Units, items: &[Json], automation: &Json, version: f64, origin: &Json) -> Json {
    object([
        ("type", text("queue_update")),
        ("sessionId", Json::Str(id.clone())),
        ("items", Json::Arr(items.to_vec())),
        ("automation", automation.clone()),
        ("updatedAt", Json::Num(version)),
        ("originClientId", origin.clone()),
    ])
}

/// A route's answer, and what the windows are told.
pub type Done = (u16, Json, Option<Json>);

fn text(t: &str) -> Json {
    Json::Str(units(t))
}

pub(crate) fn object<const N: usize>(pairs: [(&str, Json); N]) -> Json {
    let mut o = Object::default();
    for (key, value) in pairs {
        o.set(units(key), value);
    }
    Json::Obj(o)
}

pub(crate) fn refused(status: u16, why: &str) -> Done {
    let body = object([("success", Json::Bool(false)), ("error", text(why))]);
    (status, body, None)
}

fn written(version: f64) -> Json {
    object([("ok", Json::Bool(true)), ("updatedAt", Json::Num(version))])
}

/// `PUT /sessions/:id/queue`.
pub fn put(db: &Db, id: &Units, body: Option<&Json>, now: f64) -> Result<Done, Error> {
    let save = match save(body) {
        Ok(save) => save,
        Err(why) => return Ok(refused(400, &why)),
    };
    let current = match save.base {
        Some(_) => queue_mirror::record(db, id)?,
        None => None,
    };
    if let Some(now) = current.filter(|c| is_stale_write(Some(c.updated_at), save.base)) {
        let queue = object([
            ("items", Json::Arr(now.items)),
            ("automation", now.automation),
            ("updatedAt", Json::Num(now.updated_at)),
        ]);
        let body = object([
            ("success", Json::Bool(false)),
            ("code", text("stale")),
            (
                "error",
                text("The queue changed since this list was loaded"),
            ),
            ("queue", queue),
        ]);
        return Ok((409, body, None));
    }
    let version = store(db, id, save.items, save.automation, now)?;
    let told = told(id, save.items, save.automation, version, save.origin);
    Ok((200, written(version), Some(told)))
}

/// `POST /sessions/:id/queue/items`: the prompt is added paused.
pub fn append(db: &Db, id: &Units, body: Option<&Json>, now: f64) -> Result<Done, Error> {
    let (said, images) = match shared(body) {
        Ok(shared) => shared,
        Err(why) => return Ok(refused(400, &why)),
    };
    let current = queue_mirror::record(db, id)?;
    let (items, automation) = current.map_or((Vec::new(), Json::Null), |c| (c.items, c.automation));
    let items = append_paused(&items, id.clone(), said, now, &images);
    if is_too_large(&items) {
        return Ok(refused(413, "This queue is full; remove some items first"));
    }
    let version = store(db, id, &items, &automation, now)?;
    let told = told(id, &items, &automation, version, &Json::Null);
    Ok((200, written(version), Some(told)))
}

const SENT_CAP: usize = 300;
const SENT_KEEP: f64 = (SENT_CAP * 4) as f64;
const MAX_SENT: usize = 256 * 1024;
const MATCH_PREFIX: usize = 80;

impl Db {
    fn queue_sent_schema(&self) -> Result<(), Error> {
        self.exec(
            "CREATE TABLE IF NOT EXISTS queue_sent (
            id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, text TEXT NOT NULL,
            sent_at INTEGER NOT NULL)",
        )
    }
}

/// `GET /sessions/:id/queue/sent`. `resolve`: the id a stored one now goes by.
pub fn sent(db: &Db, target: &str, resolve: &dyn Fn(&str) -> String) -> Result<Done, Error> {
    db.queue_sent_schema()?;
    let rows = db.all(
        "SELECT session_id, text, sent_at FROM queue_sent ORDER BY id",
        &[],
    )?;
    let mut sent = Vec::new();
    for row in &rows {
        let Json::Obj(row) = row else { continue };
        let of = match get(row, "session_id") {
            Some(Json::Str(t)) => lossy(t),
            _ => continue,
        };
        if of == target || resolve(&of) == target {
            sent.push(object([
                ("text", get(row, "text").cloned().unwrap_or(Json::Null)),
                ("sentAt", get(row, "sent_at").cloned().unwrap_or(Json::Null)),
            ]));
        }
    }
    let from = sent.len().saturating_sub(SENT_CAP);
    let body = object([
        ("success", Json::Bool(true)),
        ("sent", Json::Arr(sent.split_off(from))),
    ]);
    Ok((200, body, None))
}

/// `POST /sessions/:id/queue/sent`, for the id the session goes by.
pub fn add_sent(db: &Db, target: &str, body: Option<&Json>, now: f64) -> Result<Done, Error> {
    let said = match body {
        Some(Json::Obj(o)) => {
            let mut out = Vec::new();
            string("text", get(o, "text"), Some(1), MAX_SENT, &mut out);
            if let Some(v) = get(o, "sentAt") {
                whole("sentAt", v, Some((f64::MIN_POSITIVE, ">0")), &mut out);
            }
            match (get(o, "text"), get(o, "sentAt")) {
                (Some(Json::Str(t)), Some(Json::Num(at))) if out.is_empty() => Some((t, *at)),
                (Some(Json::Str(t)), None) if out.is_empty() => Some((t, now)),
                _ => None,
            }
        }
        _ => None,
    };
    let Some((said, at)) = said else {
        return Ok(refused(400, "A send needs its text"));
    };
    let head = one_line(said);
    let head = &head[..head.len().min(MATCH_PREFIX)];
    let answer = |stored| {
        object([
            ("success", Json::Bool(true)),
            ("stored", Json::Bool(stored)),
        ])
    };
    if head.is_empty() {
        return Ok((200, answer(false), None));
    }
    db.queue_sent_schema()?;
    db.run(
        "INSERT INTO queue_sent (session_id, text, sent_at) VALUES (?, ?, ?)",
        &[
            Val::Text(target.into()),
            Val::Text(lossy(head)),
            Val::Num(at),
        ],
    )?;
    db.run(
        "DELETE FROM queue_sent WHERE id <= (SELECT MAX(id) FROM queue_sent) - ?",
        &[Val::Num(SENT_KEEP)],
    )?;
    let told = object([
        ("type", text("queue_sent")),
        ("sessionId", text(target)),
        ("text", Json::Str(head.to_vec())),
        ("sentAt", Json::Num(at)),
    ]);
    Ok((200, answer(true), Some(told)))
}
