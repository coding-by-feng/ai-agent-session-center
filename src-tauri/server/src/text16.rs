//! JS string operations on UTF-16 text, shared by the conversation readers.
use liteplus_jsjson::{units, Json, Object, Units};

/// `\s`.
pub fn is_space(u: u16) -> bool {
    crate::command_index::is_space(u)
}

pub fn trim_end(t: &[u16]) -> &[u16] {
    let end = t.iter().rposition(|u| !is_space(*u)).map_or(0, |i| i + 1);
    &t[..end]
}

pub fn trim_start(t: &[u16]) -> &[u16] {
    let start = t.iter().position(|u| !is_space(*u)).unwrap_or(t.len());
    &t[start..]
}

pub fn trim(t: &[u16]) -> &[u16] {
    trim_start(trim_end(t))
}

pub fn is_blank(t: &[u16]) -> bool {
    t.iter().all(|u| is_space(*u))
}

/// `t.indexOf(part, from)`; `part` is ASCII.
pub fn find(t: &[u16], part: &str, from: usize) -> Option<usize> {
    let part = part.as_bytes();
    let first = u16::from(*part.first()?);
    let last = t.len().checked_sub(part.len())?;
    (from..=last)
        .find(|&at| t[at] == first && t[at..].iter().zip(part).all(|(u, b)| *u == u16::from(*b)))
}

pub fn contains(t: &[u16], part: &str) -> bool {
    find(t, part, 0).is_some()
}

/// What follows `part` at the start of `t`; `part` is ASCII.
pub fn after<'a>(t: &'a [u16], part: &str) -> Option<&'a [u16]> {
    let n = part.len();
    let same = t.len() >= n && t.iter().zip(part.bytes()).all(|(u, b)| *u == u16::from(b));
    same.then(|| &t[n..])
}

/// What is between the first `open` and the next `close`.
pub fn between<'a>(t: &'a [u16], open: &str, close: &str) -> Option<&'a [u16]> {
    let start = find(t, open, 0)? + open.len();
    Some(&t[start..find(t, close, start)?])
}

/// `\w`.
pub fn is_word(u: u16) -> bool {
    u8::try_from(u).is_ok_and(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// `text.slice(0, max)`, with `…` when that cut it.
pub fn ellipsis(t: &[u16], max: usize) -> Units {
    match t.len() > max {
        true => [&t[..max], &[0x2026]].concat(),
        false => t.to_vec(),
    }
}

/// `text.replace(/\s+/g, ' ').trim()`.
pub fn one_line(t: &[u16]) -> Units {
    let mut out = Vec::with_capacity(t.len());
    for &u in trim(t) {
        match is_space(u) {
            false => out.push(u),
            true if out.last() != Some(&0x20) => out.push(0x20),
            true => {}
        }
    }
    out
}

pub fn lossy(t: &[u16]) -> String {
    String::from_utf16_lossy(t)
}

pub fn obj(v: &Json) -> Option<&Object> {
    match v {
        Json::Obj(o) => Some(o),
        _ => None,
    }
}

pub fn field<'a>(o: &'a Object, key: &str) -> Option<&'a Json> {
    o.get(&units(key))
}

/// The field, when it is an object.
pub fn rec<'a>(o: &'a Object, key: &str) -> Option<&'a Object> {
    field(o, key).and_then(obj)
}

/// The field, when it is a string.
pub fn string<'a>(o: &'a Object, key: &str) -> Option<&'a Units> {
    match field(o, key) {
        Some(Json::Str(t)) => Some(t),
        _ => None,
    }
}

/// `typeof v === 'string' ? v : ''`.
pub fn str<'a>(o: &'a Object, key: &str) -> &'a [u16] {
    string(o, key).map_or(&[], |t| t)
}

/// `o[key] === '<word>'`.
pub fn says(o: &Object, key: &str, word: &str) -> bool {
    string(o, key).is_some_and(|t| *t == units(word))
}

pub fn is_true(o: &Object, key: &str) -> bool {
    field(o, key) == Some(&Json::Bool(true))
}

/// The field's items, when it is an array.
pub fn items<'a>(o: &'a Object, key: &str) -> Option<&'a [Json]> {
    match field(o, key) {
        Some(Json::Arr(a)) => Some(a),
        _ => None,
    }
}

pub fn text(t: &str) -> Json {
    Json::Str(units(t))
}

pub fn object<const N: usize>(pairs: [(&str, Json); N]) -> Object {
    let mut o = Object::default();
    for (key, value) in pairs {
        o.set(units(key), value);
    }
    o
}

pub fn put(o: &mut Object, key: &str, value: Json) {
    o.set(units(key), value);
}

/// `Date.parse(text)`, for the ISO times the CLIs write.
pub fn date(t: &[u16]) -> Option<f64> {
    crate::iso_date::parse(&lossy(t))
}

/// `t.includes(part)`.
pub fn includes(t: &[u16], part: &[u16]) -> bool {
    part.is_empty() || Bytes::of(t).find(&Bytes::of(part), 0).is_some()
}

/// A text as its bytes, to look for others in.
pub struct Bytes(Vec<u8>);

impl Bytes {
    pub fn of(t: &[u16]) -> Bytes {
        Bytes(t.iter().flat_map(|u| u.to_le_bytes()).collect())
    }

    /// Where `part` is, at or after `from` (both in units).
    pub fn find(&self, part: &Bytes, from: usize) -> Option<usize> {
        let finder = memchr::memmem::Finder::new(&part.0);
        let mut at = 2 * from;
        loop {
            at += finder.find(self.0.get(at..)?)?;
            // Half a unit off is no match.
            if at.is_multiple_of(2) {
                return Some(at / 2);
            }
            at += 1;
        }
    }
}

/// A stamp as `new Date(stamp).getTime()` takes it: a text's ISO time, a number, or none.
pub fn time(stamp: Option<&Json>) -> Option<f64> {
    match stamp? {
        Json::Str(t) if !t.is_empty() => date(t),
        Json::Num(n) if *n != 0.0 && n.abs() <= 8.64e15 => Some(n.trunc()),
        Json::Bool(true) => Some(1.0),
        _ => None,
    }
}
