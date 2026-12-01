//! `src/lib/dailyReview.ts`: one local day of typed prompts, grouped project › room › session, and
//! the text its summary is written from. Days follow JS `Date` in the system time zone (`TZ`
//! included): `new Date(y, m, d)` is a local midnight (a daylight-saving gap moves it later), years
//! below 100 are not real days, and day overflow rolls over. Ties sort with `localeCompare`,
//! here an `en` ICU collator (Node's default locale is en-US).
use std::cmp::Ordering;
use std::sync::LazyLock;

use icu_collator::{options::CollatorOptions, Collator, CollatorBorrowed};
use jiff::civil::Date;
use jiff::tz::TimeZone;
use jiff::{Timestamp, ZonedDateTime as Zoned};
use liteplus_jsjson::{units, Json, Object, Units};

pub const NO_ROOM: &str = "No room";
const UNKNOWN_PROJECT: &str = "Unknown project";
pub const DAILY_PROMPT_CHARS: usize = 300;
pub const DAILY_INPUT_MAX: usize = 24_000;
pub const DAILY_SUMMARY_LINES: usize = 8;
pub const DAILY_LINE_CHARS: usize = 300;
pub const DAILY_TEXT_MAX: usize = 4_000;
const DAY_NAMES: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/// Node's default locale: the environment's, or `en-US` when it names none it knows.
pub fn locale() -> icu_locale::Locale {
    let names =
        ["LC_ALL", "LC_MESSAGES", "LANG"].map(|name| std::env::var(name).unwrap_or_default());
    let name = names
        .iter()
        .find(|n| !n.is_empty())
        .cloned()
        .unwrap_or_default();
    let name = name
        .split(['.', '@'])
        .next()
        .unwrap_or("")
        .replace('_', "-");
    let known = name.parse::<icu_locale::Locale>().ok();
    let other = |l: &icu_locale::Locale| l.id.language.is_unknown();
    known
        .filter(|l| !other(l))
        .unwrap_or(icu_locale::locale!("en-US"))
}

static COLLATOR: LazyLock<Option<CollatorBorrowed<'static>>> = LazyLock::new(|| {
    let locale = locale();
    Collator::try_new((&locale).into(), CollatorOptions::default()).ok()
});

/// `a.localeCompare(b)`.
pub fn locale_compare(a: &[u16], b: &[u16]) -> Ordering {
    match COLLATOR.as_ref() {
        Some(c) => c.compare_utf16(a, b),
        None => a.cmp(b),
    }
}

/// One row of `getTypedPromptsInRange`.
#[derive(Clone, Debug)]
pub struct Row {
    pub id: f64,
    pub session_id: Units,
    pub text: Option<Units>,
    pub timestamp: f64,
    pub project_name: Option<Units>,
    pub project_path: Option<Units>,
    pub session_title: Option<Units>,
}

fn zone() -> TimeZone {
    TimeZone::system()
}

fn local(ms: f64) -> Option<Zoned> {
    let ms = ms.trunc();
    if !ms.is_finite() {
        return None;
    }
    Timestamp::from_millisecond(ms as i64)
        .ok()
        .map(|t| t.to_zoned_datetime(zone()))
}

/// `new Date(y, m - 1, d).getTime()` for a valid civil date.
fn midnight(date: Date) -> Option<f64> {
    date.to_zoned_datetime(zone())
        .ok()
        .map(|z| z.timestamp().as_millisecond() as f64)
}

/// `parts`: YYYY-MM-DD naming a real day (JS reads years 0–99 as 1900–1999, so they never match).
fn parts(day: &str) -> Option<Date> {
    let b = day.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let digits = |r: std::ops::Range<usize>| -> Option<i32> {
        b[r].iter().try_fold(0i32, |n, c| {
            c.is_ascii_digit().then(|| n * 10 + i32::from(c - b'0'))
        })
    };
    let (y, m, d) = (digits(0..4)?, digits(5..7)?, digits(8..10)?);
    if y < 100 {
        return None;
    }
    Date::new(
        i16::try_from(y).ok()?,
        i8::try_from(m).ok()?,
        i8::try_from(d).ok()?,
    )
    .ok()
}

/// `isDayKey`.
pub fn is_day_key(day: &str) -> bool {
    parts(day).is_some()
}

fn day_key(date: Date) -> String {
    format!("{}-{:02}-{:02}", date.year(), date.month(), date.day())
}

/// `localDayKey`.
pub fn local_day_key(ms: f64) -> String {
    local(ms).map_or_else(|| "NaN-NaN-NaN".into(), |z| day_key(z.date()))
}

/// `Nov 18`, in this machine's time zone.
pub fn local_month_day(ms: f64) -> Option<String> {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let date = local(ms)?.date();
    let month = MONTHS.get(usize::try_from(date.month() - 1).ok()?)?;
    Some(format!("{month} {}", date.day()))
}

/// `dayBounds`: `(from, to)` local midnights, `to` exclusive.
pub fn day_bounds(day: &str) -> Option<(f64, f64)> {
    let date = parts(day)?;
    Some((midnight(date)?, midnight(date.tomorrow().ok()?)?))
}

/// `shiftDay` for whole-day `delta`s.
pub fn shift_day(day: &str, delta: i64) -> String {
    let Some(date) = parts(day) else {
        return day.into();
    };
    match date.checked_add(jiff::Span::new().days(delta)) {
        Ok(d) => midnight(d).map_or_else(|| "NaN-NaN-NaN".into(), local_day_key),
        Err(_) => "NaN-NaN-NaN".into(),
    }
}

fn is_space(c: u16) -> bool {
    matches!(c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}
fn trim(u: &[u16]) -> &[u16] {
    let start = u.iter().position(|c| !is_space(*c)).unwrap_or(u.len());
    let end = u
        .iter()
        .rposition(|c| !is_space(*c))
        .map_or(start, |e| e + 1);
    &u[start..end]
}
fn is_word(c: u16) -> bool {
    c < 128 && (c as u8).is_ascii_alphanumeric() || c == u16::from(b'_')
}

/// `isBareCommand`: `/^[/$][\w:.-]+$/` on the trimmed text.
pub fn is_bare_command(text: &[u16]) -> bool {
    let t = trim(text);
    t.len() >= 2
        && (t[0] == u16::from(b'/') || t[0] == u16::from(b'$'))
        && t[1..]
            .iter()
            .all(|c| is_word(*c) || b":.-".iter().any(|x| u16::from(*x) == *c))
}

/// `bucket`: groups in first-seen order.
fn bucket<T: Clone>(items: &[T], key: impl Fn(&T) -> Units) -> Vec<(Units, Vec<T>)> {
    let mut out: Vec<(Units, Vec<T>)> = Vec::new();
    for item in items {
        let k = key(item);
        match out.iter_mut().find(|(x, _)| *x == k) {
            Some((_, list)) => list.push(item.clone()),
            None => out.push((k, vec![item.clone()])),
        }
    }
    out
}

fn put(o: &mut Object, k: &str, v: Json) {
    o.set(units(k), v);
}
fn str_or_null(v: &Option<Units>) -> Json {
    v.clone().map_or(Json::Null, Json::Str)
}
/// JS `a - b` as a sort key result.
fn num_cmp(a: f64, b: f64) -> Ordering {
    let d = a - b;
    if d < 0.0 {
        Ordering::Less
    } else if d > 0.0 {
        Ordering::Greater
    } else {
        Ordering::Equal
    }
}

struct Session {
    first_at: f64,
    json: Json,
}

fn to_session(rows: &[Row]) -> Session {
    let mut sorted = rows.to_vec();
    sorted.sort_by(|a, b| num_cmp(a.timestamp, b.timestamp).then(num_cmp(a.id, b.id)));
    let first = &sorted[0];
    let title = first
        .session_title
        .as_deref()
        .map(trim)
        .filter(|t| !t.is_empty());
    let project = first
        .project_name
        .as_deref()
        .map(trim)
        .filter(|t| !t.is_empty());
    let title = title
        .or(project)
        .map_or_else(|| units("Unnamed"), <[u16]>::to_vec);
    let mut o = Object::default();
    put(&mut o, "sessionId", Json::Str(first.session_id.clone()));
    put(&mut o, "title", Json::Str(title));
    put(&mut o, "promptCount", Json::Num(sorted.len() as f64));
    put(&mut o, "firstAt", Json::Num(first.timestamp));
    put(
        &mut o,
        "lastAt",
        Json::Num(sorted[sorted.len() - 1].timestamp),
    );
    let prompts = sorted
        .iter()
        .map(|r| {
            let mut p = Object::default();
            put(&mut p, "id", Json::Num(r.id));
            put(&mut p, "text", str_or_null(&r.text));
            put(&mut p, "timestamp", Json::Num(r.timestamp));
            Json::Obj(p)
        })
        .collect();
    put(&mut o, "prompts", Json::Arr(prompts));
    Session {
        first_at: first.timestamp,
        json: Json::Obj(o),
    }
}

fn to_rooms(rows: &[Row], room_of: &dyn Fn(&Units) -> Option<Units>) -> (Vec<Json>, usize) {
    let no_room = units(NO_ROOM);
    let mut rooms: Vec<(Units, usize, Vec<Session>)> = bucket(rows, |r| {
        room_of(&r.session_id).unwrap_or_else(|| no_room.clone())
    })
    .into_iter()
    .map(|(name, items)| {
        let mut sessions: Vec<Session> = bucket(&items, |r| r.session_id.clone())
            .iter()
            .map(|(_, b)| to_session(b))
            .collect();
        sessions.sort_by(|a, b| num_cmp(a.first_at, b.first_at));
        (name, items.len(), sessions)
    })
    .collect();
    rooms.sort_by(|a, b| {
        (a.0 == no_room)
            .cmp(&(b.0 == no_room))
            .then(b.1.cmp(&a.1))
            .then_with(|| locale_compare(&a.0, &b.0))
    });
    let total = rooms.iter().map(|r| r.2.len()).sum();
    let json = rooms
        .into_iter()
        .map(|(name, count, sessions)| {
            let mut o = Object::default();
            put(&mut o, "name", Json::Str(name));
            put(&mut o, "promptCount", Json::Num(count as f64));
            put(
                &mut o,
                "sessions",
                Json::Arr(sessions.into_iter().map(|s| s.json).collect()),
            );
            Json::Obj(o)
        })
        .collect();
    (json, total)
}

/// `buildDailyReview` (without `summary` / `summarizing`).
pub fn build(day: &str, rows: &[Row], room_of: &dyn Fn(&Units) -> Option<Units>) -> Object {
    let typed: Vec<Row> = rows
        .iter()
        .filter(|r| {
            r.text
                .as_ref()
                .is_some_and(|t| !trim(t).is_empty() && !is_bare_command(t))
        })
        .cloned()
        .collect();
    let mut projects: Vec<(Units, usize, Json)> = bucket(&typed, |r| {
        r.project_path.clone().unwrap_or_else(|| {
            [units("name:"), r.project_name.clone().unwrap_or_default()].concat()
        })
    })
    .into_iter()
    .map(|(_, items)| {
        let first = &items[0];
        let last_segment = first.project_path.as_ref().and_then(|p| {
            p.split(|c| *c == u16::from(b'/'))
                .rfind(|s| !s.is_empty())
                .map(<[u16]>::to_vec)
        });
        let name = first
            .project_name
            .clone()
            .filter(|n| !n.is_empty())
            .or(last_segment)
            .unwrap_or_else(|| units(UNKNOWN_PROJECT));
        let (rooms, sessions) = to_rooms(&items, room_of);
        let mut o = Object::default();
        put(&mut o, "name", Json::Str(name.clone()));
        put(&mut o, "path", str_or_null(&first.project_path));
        put(&mut o, "promptCount", Json::Num(items.len() as f64));
        put(&mut o, "sessionCount", Json::Num(sessions as f64));
        put(&mut o, "rooms", Json::Arr(rooms));
        (name, items.len(), Json::Obj(o))
    })
    .collect();
    projects.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| locale_compare(&a.0, &b.0)));
    let mut sessions: Vec<&Units> = Vec::new();
    for r in &typed {
        if !sessions.contains(&&r.session_id) {
            sessions.push(&r.session_id);
        }
    }
    let mut o = Object::default();
    put(&mut o, "day", Json::Str(units(day)));
    put(&mut o, "promptCount", Json::Num(typed.len() as f64));
    put(&mut o, "sessionCount", Json::Num(sessions.len() as f64));
    put(&mut o, "projectCount", Json::Num(projects.len() as f64));
    put(
        &mut o,
        "projects",
        Json::Arr(projects.into_iter().map(|p| p.2).collect()),
    );
    o
}

fn items<'a>(o: &'a Object, k: &str) -> &'a [Json] {
    match o.get(&units(k)) {
        Some(Json::Arr(a)) => a,
        _ => &[],
    }
}
fn obj(v: &Json) -> Option<&Object> {
    if let Json::Obj(o) = v {
        Some(o)
    } else {
        None
    }
}
fn text_of<'a>(o: &'a Object, k: &str) -> &'a [u16] {
    match o.get(&units(k)) {
        Some(Json::Str(s)) => s,
        _ => &[],
    }
}
fn num_of(o: &Object, k: &str) -> f64 {
    match o.get(&units(k)) {
        Some(Json::Num(n)) => *n,
        _ => f64::NAN,
    }
}

/// `clipDailyText`: each prompt cut to `DAILY_TEXT_MAX`, with `fullLength`.
pub fn clip(review: &Object) -> Object {
    fn map_list(o: &Object, key: &str, f: &dyn Fn(&Object) -> Object) -> Object {
        let mut out = o.clone();
        let list = items(o, key)
            .iter()
            .map(|v| obj(v).map_or_else(|| v.clone(), |x| Json::Obj(f(x))))
            .collect();
        put(&mut out, key, Json::Arr(list));
        out
    }
    let prompt = |p: &Object| {
        let t = text_of(p, "text");
        if t.len() <= DAILY_TEXT_MAX {
            return p.clone();
        }
        let mut q = p.clone();
        put(&mut q, "text", Json::Str(t[..DAILY_TEXT_MAX].to_vec()));
        put(&mut q, "fullLength", Json::Num(t.len() as f64));
        q
    };
    let session = |s: &Object| map_list(s, "prompts", &prompt);
    let room = |r: &Object| map_list(r, "sessions", &session);
    let project = |p: &Object| map_list(p, "rooms", &room);
    map_list(review, "projects", &project)
}

/// `formatDayLabel`.
pub fn format_day_label(day: &str) -> String {
    let Some(z) = day_bounds(day).and_then(|(from, _)| local(from)) else {
        return day.into();
    };
    let wd = z.weekday().to_sunday_zero_offset() as usize;
    format!(
        "{} {} {} {}",
        DAY_NAMES[wd],
        z.day(),
        MONTHS[z.month() as usize - 1],
        z.year()
    )
}

/// `flat`: whitespace runs to one space, trimmed, cut to `max` with an ellipsis.
fn flat(text: &[u16], max: usize) -> Units {
    let mut one: Units = Vec::with_capacity(text.len());
    let mut in_space = false;
    for &c in text {
        if is_space(c) {
            if !in_space {
                one.push(0x20);
            }
            in_space = true;
        } else {
            one.push(c);
            in_space = false;
        }
    }
    let one = trim(&one).to_vec();
    if one.len() > max {
        [one[..max].to_vec(), vec![0x2026]].concat()
    } else {
        one
    }
}

fn clock(ms: f64) -> String {
    local(ms).map_or_else(
        || "NaN:NaN".into(),
        |z| format!("{:02}:{:02}", z.hour(), z.minute()),
    )
}

fn plural(n: f64, word: &str) -> String {
    let n_text = String::from_utf16_lossy(&liteplus_jsjson::stringify(&Json::Num(n)));
    format!("{n_text} {word}{}", if n == 1.0 { "" } else { "s" })
}

/// `dailySummaryInput`.
pub fn summary_input(review: &Object) -> Units {
    let day = String::from_utf16_lossy(text_of(review, "day"));
    let head = format!(
        "{}: {} in {} across {}.",
        format_day_label(&day),
        plural(num_of(review, "promptCount"), "prompt"),
        plural(num_of(review, "sessionCount"), "session"),
        plural(num_of(review, "projectCount"), "project"),
    );
    let compose = |chars: usize| -> Units {
        let mut lines: Vec<Units> = vec![units(&head)];
        for project in items(review, "projects").iter().filter_map(obj) {
            lines.push(Vec::new());
            lines.push([units("Project: "), flat(text_of(project, "name"), 80)].concat());
            for room in items(project, "rooms").iter().filter_map(obj) {
                let name = text_of(room, "name");
                if name != units(NO_ROOM) {
                    lines.push([units("Room: "), flat(name, 60)].concat());
                }
                for session in items(room, "sessions").iter().filter_map(obj) {
                    lines.push([units("Session: "), flat(text_of(session, "title"), 80)].concat());
                    for p in items(session, "prompts").iter().filter_map(obj) {
                        let line = format!("- {} ", clock(num_of(p, "timestamp")));
                        lines.push([units(&line), flat(text_of(p, "text"), chars)].concat());
                    }
                }
            }
        }
        lines.join(&0x0A)
    };
    for chars in [DAILY_PROMPT_CHARS, 200, 120, 80, 50] {
        let text = compose(chars);
        if text.len() <= DAILY_INPUT_MAX {
            return text;
        }
    }
    let text = compose(50);
    let note = units("\n(The rest of the day was left out to keep this short.)");
    let cut = &text[..(DAILY_INPUT_MAX - note.len()).min(text.len())]; // JS slice clamps
                                                                       // `cut.slice(0, cut.lastIndexOf('\n'))`: with no newline, slice(0, -1) drops the last unit.
    let end = cut
        .iter()
        .rposition(|c| *c == 0x0A)
        .unwrap_or(cut.len().saturating_sub(1));
    [cut[..end].to_vec(), note].concat()
}

/// The length of a leading `[•*-]` or `\d+[.)]` marker, if any.
fn marker(line: &[u16]) -> Option<usize> {
    match line.first()? {
        0x2022 | 0x2A | 0x2D => Some(1),
        c if (0x30..=0x39).contains(c) => {
            let digits = line
                .iter()
                .take_while(|c| (0x30..=0x39).contains(*c))
                .count();
            matches!(line.get(digits), Some(0x2E | 0x29)).then_some(digits + 1)
        }
        _ => None,
    }
}

/// `cleanDailySummary`.
pub fn clean_summary(raw: &[u16]) -> Units {
    let mut lines: Vec<&[u16]> = raw
        .split(|c| *c == 0x0A)
        .map(trim)
        .filter(|l| !l.is_empty())
        .collect();
    if lines.len() > 1 && lines[0].last() == Some(&u16::from(b':')) {
        let listy = marker(lines[0]).is_some_and(|m| lines[0].get(m).is_some_and(|c| is_space(*c)));
        if !listy {
            lines.remove(0);
        }
    }
    let out: Vec<Units> = lines
        .into_iter()
        .take(DAILY_SUMMARY_LINES)
        .map(|line| {
            let body = match marker(line) {
                Some(m) => {
                    let rest = &line[m..];
                    &rest[rest.iter().take_while(|c| is_space(**c)).count()..]
                }
                None => line,
            };
            let body = if body.len() > DAILY_LINE_CHARS {
                [body[..DAILY_LINE_CHARS].to_vec(), vec![0x2026]].concat()
            } else {
                body.to_vec()
            };
            [units("• "), body].concat()
        })
        .collect();
    out.join(&0x0A)
}

// ── The route's reads and writes (`server/dailyReview.ts`, `server/db.ts`) ──────────────────────

/// `kindCondition('mine')`: not a harness line (`<…` after leading whitespace) and not blank.
const WS_CHARS: &str = "' ' || char(9) || char(10) || char(13)";

/// `getTypedPromptsInRange`: a failed read is no prompts.
pub fn typed_prompts(db: &crate::db::Db, from: f64, to: f64) -> Vec<Row> {
    let sql = format!(
        "SELECT p.id, p.session_id, p.text, p.timestamp, s.project_name, s.project_path, s.title AS session_title
         FROM prompts p LEFT JOIN sessions s ON p.session_id = s.id
         WHERE p.timestamp >= ? AND p.timestamp < ? AND (NOT (ltrim(p.text, {WS_CHARS}) LIKE '<%') AND trim(coalesce(p.text, ''), {WS_CHARS}) <> '')
         ORDER BY p.timestamp ASC, p.id ASC"
    );
    let Ok(rows) = db.all(&sql, &[crate::db::Val::Num(from), crate::db::Val::Num(to)]) else {
        return Vec::new();
    };
    let text = |o: &Object, k: &str| match o.get(&units(k)) {
        Some(Json::Str(s)) => Some(s.clone()),
        _ => None,
    };
    rows.iter()
        .filter_map(|r| obj(r))
        .map(|r| Row {
            id: num_of(r, "id"),
            session_id: text(r, "session_id").unwrap_or_default(),
            text: text(r, "text"),
            timestamp: num_of(r, "timestamp"),
            project_name: text(r, "project_name"),
            project_path: text(r, "project_path"),
            session_title: text(r, "session_title"),
        })
        .collect()
}

/// One `daily_reviews` row.
#[derive(Clone, Debug, PartialEq)]
pub struct Stored {
    pub day: String,
    pub summary: Units,
    pub model: Units,
    pub prompt_count: f64,
    pub session_count: f64,
    pub fingerprint: String,
    pub generated_at: f64,
}

/// `getDailySummary`.
pub fn get_summary(db: &crate::db::Db, day: &str) -> Option<Stored> {
    let rows = db
        .all(
            "SELECT * FROM daily_reviews WHERE day = ?",
            &[crate::db::Val::Text(day.into())],
        )
        .ok()?;
    let r = obj(rows.first()?)?;
    Some(Stored {
        day: day.into(),
        summary: text_of(r, "summary").to_vec(),
        model: text_of(r, "model").to_vec(),
        prompt_count: num_of(r, "prompt_count"),
        session_count: num_of(r, "session_count"),
        fingerprint: String::from_utf16_lossy(text_of(r, "fingerprint")),
        generated_at: num_of(r, "generated_at"),
    })
}

/// `saveDailySummary`.
pub fn save_summary(db: &crate::db::Db, s: &Stored) -> Result<(), crate::db::Error> {
    use crate::db::Val;
    db.run(
        "INSERT INTO daily_reviews (day, summary, model, prompt_count, session_count, fingerprint, generated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(day) DO UPDATE SET summary = excluded.summary, model = excluded.model,
           prompt_count = excluded.prompt_count, session_count = excluded.session_count,
           fingerprint = excluded.fingerprint, generated_at = excluded.generated_at",
        &[
            Val::Text(s.day.clone()),
            Val::Text(String::from_utf16_lossy(&s.summary)),
            Val::Text(String::from_utf16_lossy(&s.model)),
            Val::Num(s.prompt_count),
            Val::Num(s.session_count),
            Val::Text(s.fingerprint.clone()),
            Val::Num(s.generated_at),
        ],
    )
}

/// `fingerprint`: sha256 of every prompt id, sorted and comma-joined, cut to 32 hex digits.
pub fn fingerprint(review: &Object) -> String {
    use sha2::Digest;
    let mut ids: Vec<f64> = Vec::new();
    for p in items(review, "projects").iter().filter_map(obj) {
        for r in items(p, "rooms").iter().filter_map(obj) {
            for s in items(r, "sessions").iter().filter_map(obj) {
                ids.extend(
                    items(s, "prompts")
                        .iter()
                        .filter_map(obj)
                        .map(|q| num_of(q, "id")),
                );
            }
        }
    }
    ids.sort_by(|a, b| num_cmp(*a, *b));
    let joined: Vec<String> = ids
        .iter()
        .map(|n| String::from_utf16_lossy(&liteplus_jsjson::stringify(&Json::Num(*n))))
        .collect();
    let digest = sha2::Sha256::digest(joined.join(",").as_bytes());
    digest
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>()[..32]
        .to_string()
}

/// `toSummary`.
fn to_summary(row: &Stored, current: &str) -> Json {
    let mut o = Object::default();
    put(&mut o, "text", Json::Str(row.summary.clone()));
    put(&mut o, "model", Json::Str(row.model.clone()));
    put(&mut o, "promptCount", Json::Num(row.prompt_count));
    put(&mut o, "generatedAt", Json::Num(row.generated_at));
    put(&mut o, "stale", Json::Bool(row.fingerprint != current));
    Json::Obj(o)
}

/// `read(day)`'s review: the clipped day, its kept summary, and whether one is being written.
pub fn answer(review: &Object, kept: Option<&Stored>, summarizing: bool) -> Object {
    let mut out = clip(review);
    put(
        &mut out,
        "summary",
        kept.map_or(Json::Null, |k| to_summary(k, &fingerprint(review))),
    );
    put(&mut out, "summarizing", Json::Bool(summarizing));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn days_and_commands() {
        assert!(is_day_key("2026-11-30"));
        assert!(!is_day_key("2026-02-30"));
        assert!(!is_day_key("0050-01-01"));
        assert!(is_bare_command(&units("  /clear ")));
        assert!(!is_bare_command(&units("/clear now")));
        assert_eq!(locale_compare(&units("a"), &units("B")), Ordering::Less);
        assert_eq!(
            clean_summary(&units("Here:\n- one\n2) two")),
            units("• one\n• two")
        );
    }
}
