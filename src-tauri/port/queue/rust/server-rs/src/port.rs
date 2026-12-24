//! The Rust port of `server/sessionQueueCodec.ts`.
//!
//! Values cross as JSON with markers for what JSON cannot hold (`$undefined`, `$num`, `$utf16`).
//! `JSON.stringify` and `JSON.parse` go through serde_json. What it cannot hold (lone surrogates,
//! JS number text, `-0`, numbers out of range) travels as sentinels: `S` + 4 hex digits is one
//! lone surrogate, and a string `S` + `n` + text is a number.

#![forbid(unsafe_code)]

use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::{Map, Value};

use crate::js;

const S: char = '\u{10FFFD}';
static RE: LazyLock<Option<[Regex; 4]>> = LazyLock::new(|| {
    let token = r#""(?:[^"\\]|\\.)*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?"#;
    let lone = r"\\u([dD][89a-fA-F][0-9a-fA-F]{2})|\\.";
    let (number, sentinel) = ("\"\u{10FFFD}n([^\"]*)\"", "\u{10FFFD}([0-9a-fA-F]{4})");
    let all = [token, lone, number, sentinel].map(Regex::new);
    let all: Vec<Regex> = all.into_iter().collect::<Result<_, _>>().ok()?;
    all.try_into().ok()
});

/// What a received value is in JS.
enum J<'a> {
    Undef,
    Null,
    Bool(bool),
    Num(f64),
    Str(Vec<u16>),
    Arr(&'a [Value]),
    Obj(&'a Map<String, Value>),
}

fn view(v: &Value) -> J<'_> {
    match v {
        Value::Null => J::Null,
        Value::Bool(b) => J::Bool(*b),
        Value::Number(n) => J::Num(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => J::Str(s.encode_utf16().collect()),
        Value::Array(a) => J::Arr(a),
        Value::Object(_) if js::is_undefined(v) => J::Undef,
        Value::Object(o) => match (js::as_number(v), js::string_units(v)) {
            (Some(n), _) => J::Num(n),
            (_, Some(u)) => J::Str(u),
            _ => J::Obj(o),
        },
    }
}

fn type_error(msg: &str) -> String {
    format!("TypeError: {msg}")
}

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// UTF-16 units as a `String`, lone surrogates as sentinels.
fn sentinels(u: &[u16]) -> String {
    let piece = |r: Result<char, std::char::DecodeUtf16Error>| match r {
        Ok(S) => format!("{S}dbff{S}dffd"),
        Ok(c) => String::from(c),
        Err(lone) => format!("{S}{:04x}", lone.unpaired_surrogate()),
    };
    char::decode_utf16(u.iter().copied()).map(piece).collect()
}

/// A `String` back as UTF-16 units, sentinels as the lone surrogates they stand for.
fn unsentinel(s: &str, re: &Regex) -> Vec<u16> {
    let (mut out, mut last) = (Vec::new(), 0);
    for c in re.captures_iter(s) {
        let (all, hex) = (c.get(0).map_or(0..0, |m| m.range()), &c[1]);
        out.extend(units(&s[last..all.start]));
        out.extend(u16::from_str_radix(hex, 16).ok());
        last = all.end;
    }
    out.extend(units(&s[last..]));
    out
}

/// `v` as serde_json must print it for `JSON.stringify`; `None` for `undefined`.
fn plain(v: &Value) -> Option<Value> {
    Some(match view(v) {
        J::Undef => return None,
        J::Num(n) if n.is_finite() => Value::String(format!("{S}n{}", js::number_to_string(n))),
        J::Num(_) => Value::Null,
        J::Str(u) => Value::String(sentinels(&u)),
        J::Arr(a) => Value::Array(a.iter().map(|e| plain(e).unwrap_or(Value::Null)).collect()),
        J::Obj(o) => Value::Object(
            o.iter()
                .filter_map(|(k, e)| Some((k.clone(), plain(e)?)))
                .collect(),
        ),
        J::Null | J::Bool(_) => v.clone(),
    })
}

/// `JSON.stringify(v)`; `None` where JS returns `undefined`.
fn stringify(v: &Value) -> Option<Vec<u16>> {
    let [_, _, number, sentinel] = RE.as_ref()?;
    let text = serde_json::to_string(&plain(v)?).ok()?;
    let text = number.replace_all(&text, "$1");
    // A genuine `S` travelled as its own two units.
    let pair = format!("{S}dbff{S}dffd");
    let parts = text.split(&pair);
    let parts: Vec<_> = parts.map(|p| sentinel.replace_all(p, r"\u$1")).collect();
    Some(units(&parts.join(&S.to_string())))
}

/// A JSON token for serde_json: a string with lone surrogate escapes as sentinels, or a number
/// serde_json cannot carry (`-0`, out of range) as a sentinel string.
fn lex(token: &str, lone: &Regex) -> String {
    if token.starts_with('"') {
        let swap = |c: &Captures| {
            c.get(1)
                .map_or(c[0].to_string(), |h| format!("{S}{}", h.as_str()))
        };
        return lone.replace_all(token, swap).into_owned();
    }
    let n: f64 = token.parse().unwrap_or(f64::NAN);
    let keep = n.is_finite() && !(n == 0.0 && token.starts_with('-'));
    if keep {
        token.to_string()
    } else {
        format!("\"{S}n{token}\"")
    }
}

/// Turns sentinels back into JS values, and every number into the double JS reads.
fn restore(v: Value, sentinel: &Regex) -> Value {
    match v {
        Value::Number(n) => js::number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => match s.strip_prefix(S).and_then(|r| r.strip_prefix('n')) {
            Some(text) => js::number(text.parse().unwrap_or(f64::NAN)),
            None => js::utf16_string(&unsentinel(&s, sentinel)),
        },
        Value::Array(a) => Value::Array(a.into_iter().map(|e| restore(e, sentinel)).collect()),
        Value::Object(o) => Value::Object(
            o.into_iter()
                .map(|(k, e)| (k, restore(e, sentinel)))
                .collect(),
        ),
        other => other,
    }
}

/// `JSON.parse(String(v))`; `None` where it throws.
fn parse(v: &Value) -> Option<Value> {
    let [token, lone, _, sentinel] = RE.as_ref()?;
    let text = match view(v) {
        J::Undef | J::Obj(_) => return None,
        J::Arr(a) => join(a)?,
        _ => to_string(v),
    };
    let text = sentinels(&text);
    let json = token.replace_all(&text, |c: &Captures| lex(&c[0], lone));
    let mut de = serde_json::Deserializer::from_str(&json);
    de.disable_recursion_limit();
    let value = serde::Deserialize::deserialize(&mut de).ok()?;
    de.end().ok().map(|()| restore(value, sentinel))
}

/// `String(v)` for a primitive.
fn to_string(v: &Value) -> Vec<u16> {
    match view(v) {
        J::Undef => units("undefined"),
        J::Null => units("null"),
        J::Bool(b) => units(&b.to_string()),
        J::Num(n) => units(&js::number_to_string(n)),
        J::Str(u) => u,
        J::Arr(_) | J::Obj(_) => units("[object Object]"),
    }
}

/// `Array.prototype.join(',')`; `None` where an element prints `[object Object]` (never JSON).
fn join(a: &[Value]) -> Option<Vec<u16>> {
    let part = |e: &Value| match view(e) {
        J::Undef | J::Null => Some(Vec::new()),
        J::Arr(inner) => join(inner),
        J::Obj(_) => None,
        _ => Some(to_string(e)),
    };
    Some(
        a.iter()
            .map(part)
            .collect::<Option<Vec<_>>>()?
            .join(&u16::from(b',')),
    )
}

fn record(pairs: Vec<(&str, Value)>) -> Value {
    Value::Object(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn nullish(v: &Value) -> bool {
    matches!(view(v), J::Undef | J::Null)
}

/// `row[key]`.
fn field(row: &Value, key: &str) -> Value {
    match view(row) {
        J::Obj(o) => o.get(key).cloned().unwrap_or_else(js::undefined),
        _ => js::undefined(),
    }
}

/// Port of `encodeQueue` (`server/sessionQueueCodec.ts:20`).
pub fn encode_queue(items: Value, automation: Value) -> Result<Value, String> {
    let text = |v: &Value| stringify(v).map_or_else(js::undefined, |u| js::utf16_string(&u));
    let automation = if nullish(&automation) {
        Value::Null
    } else {
        text(&automation)
    };
    Ok(record(vec![
        ("items", text(&items)),
        ("automation", automation),
    ]))
}

/// Port of `decodeQueueRow` (`server/sessionQueueCodec.ts:43`).
pub fn decode_queue_row(row: Value) -> Result<Option<Value>, String> {
    let truthy = match view(&row) {
        J::Undef | J::Null => false,
        J::Bool(b) => b,
        J::Num(n) => n != 0.0 && !n.is_nan(),
        J::Str(u) => !u.is_empty(),
        J::Arr(_) | J::Obj(_) => true,
    };
    let items = truthy.then(|| parse(&field(&row, "items"))).flatten();
    let Some(items @ Value::Array(_)) = items else {
        return Ok(None);
    };
    let automation = Some(field(&row, "automation")).filter(|a| !nullish(a));
    let automation = automation.and_then(|a| parse(&a)).unwrap_or(Value::Null);
    let updated = Some(field(&row, "updated_at")).filter(|u| matches!(view(u), J::Num(_)));
    let (id, updated) = (field(&row, "session_id"), updated.unwrap_or(Value::from(0)));
    let pairs = [
        ("sessionId", id),
        ("items", items),
        ("automation", automation),
    ];
    Ok(Some(record(
        [pairs.to_vec(), vec![("updatedAt", updated)]].concat(),
    )))
}

/// Port of `nextQueueVersion` (`server/sessionQueueCodec.ts:73`).
pub fn next_queue_version(previous: Option<f64>, now: f64) -> Result<f64, String> {
    Ok(previous.filter(|p| *p >= now).map_or(now, |p| p + 1.0))
}

/// Port of `isStaleQueueWrite` (`server/sessionQueueCodec.ts:82`).
pub fn is_stale_queue_write(stored: Option<f64>, base: Option<f64>) -> Result<bool, String> {
    Ok(matches!((stored, base), (Some(s), Some(b)) if s != b))
}

/// JS `Math.max(a, b)`: NaN wins, and `+0` beats `-0`.
fn max(a: f64, b: f64) -> f64 {
    match () {
        _ if a.is_nan() || b.is_nan() => f64::NAN,
        _ if a == 0.0 && b == 0.0 => a + b,
        _ => a.max(b),
    }
}

/// `[...items]` for what `for...of` accepts: arrays, and strings by code point.
fn iterate(items: &Value) -> Result<(Vec<Value>, usize), String> {
    let point = |r: Result<char, _>| match r {
        Ok(c) => Value::String(String::from(c)),
        Err(lone) => js::utf16_string(&[std::char::DecodeUtf16Error::unpaired_surrogate(&lone)]),
    };
    match view(items) {
        J::Arr(a) => Ok((a.to_vec(), a.len())),
        J::Str(u) => Ok((
            char::decode_utf16(u.iter().copied()).map(point).collect(),
            u.len(),
        )),
        _ => Err(type_error("items is not iterable")),
    }
}

/// A finite number at `item[key]`.
fn finite(item: &Value, key: &str) -> Option<f64> {
    match view(&field(item, key)) {
        J::Num(n) if n.is_finite() => Some(n),
        _ => None,
    }
}

const NOT_A_FUNCTION: &str = "images.map is not a function";

/// `images.length > 0 ? images.map(({ name, dataUrl }) => ({ name, dataUrl })) : none`.
fn copied_images(images: &Value) -> Result<Option<Value>, String> {
    let long = |v: Option<&Value>| {
        let text = v.and_then(|v| join(std::slice::from_ref(v)));
        let n = text.and_then(|t| String::from_utf16_lossy(&t).trim().parse::<f64>().ok());
        n.is_some_and(|n| n > 0.0) || v == Some(&Value::Bool(true))
    };
    let list: &[Value] = match view(images) {
        J::Null => {
            return Err(type_error(
                "Cannot read properties of null (reading 'length')",
            ));
        }
        J::Arr(a) => a,
        J::Str(u) if !u.is_empty() => return Err(type_error(NOT_A_FUNCTION)),
        J::Obj(o) if long(o.get("length")) => return Err(type_error(NOT_A_FUNCTION)),
        _ => &[],
    };
    let copy = |image: &Value| {
        let what = if image.is_null() { "null" } else { "undefined" };
        let fail = format!("Cannot destructure property 'name' of '{what}' as it is {what}.");
        let pairs = vec![
            ("name", field(image, "name")),
            ("dataUrl", field(image, "dataUrl")),
        ];
        if nullish(image) {
            Err(type_error(&fail))
        } else {
            Ok(record(pairs))
        }
    };
    let copies: Vec<Value> = list.iter().map(copy).collect::<Result<_, _>>()?;
    Ok((!copies.is_empty()).then_some(Value::Array(copies)))
}

/// Port of `appendPausedItem` (`server/sessionQueueCodec.ts:97`).
pub fn append_paused_item(
    items: Value,
    session_id: String,
    text: String,
    now: f64,
    images: Value,
) -> Result<Vec<Value>, String> {
    let (mut list, length) = iterate(&items)?;
    let top = |key, start| {
        list.iter()
            .filter_map(|item| finite(item, key))
            .fold(start, max)
    };
    let (id, position) = (
        max(now, top("id", 0.0) + 1.0),
        max(top("position", -1.0) + 1.0, length as f64),
    );
    let (session_id, text, now) = (
        Value::String(session_id),
        Value::String(text),
        js::number(now),
    );
    let mut added = vec![
        ("id", js::number(id)),
        ("sessionId", session_id),
        ("text", text),
    ];
    added.extend([
        ("position", js::number(position)),
        ("createdAt", now),
        ("disabled", Value::Bool(true)),
    ]);
    added.extend(copied_images(&images)?.map(|copies| ("images", copies)));
    list.push(record(added));
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn encodes_as_json_stringify() {
        let items =
            json!([1e21, {"$undefined": true}, {"$num": "-0"}, "\u{1}", {"$utf16": [55357]}]);
        let out = encode_queue(items, json!({"p": null})).unwrap();
        let text = "[1e+21,null,0,\"\\u0001\",\"\\ud83d\"]";
        assert_eq!(out, json!({"items": text, "automation": "{\"p\":null}"}));
    }

    #[test]
    fn decodes_and_rejects() {
        let text = "[1e400, -0, 12345678901234567890, \"\\ud800x\"]";
        let out = decode_queue_row(json!({"session_id": "s", "items": text, "updated_at": "x"}));
        let items = json!([{"$num": "Infinity"}, {"$num": "-0"}, 1.2345678901234567e19, {"$utf16": [55296, 120]}]);
        assert_eq!(
            out.unwrap(),
            Some(json!({"sessionId": "s", "items": items, "automation": null, "updatedAt": 0}))
        );
        for bad in ["{}", "[1] x", "[01]", "[-0.]", "[\"\\x\"]"] {
            assert_eq!(decode_queue_row(json!({ "items": bad })), Ok(None), "{bad}");
        }
    }

    #[test]
    fn versions_and_appends() {
        assert_eq!(
            (
                next_queue_version(Some(5.0), 5.0),
                next_queue_version(None, 3.0)
            ),
            (Ok(6.0), Ok(3.0))
        );
        assert_eq!(
            (
                is_stale_queue_write(Some(1.0), Some(2.0)),
                is_stale_queue_write(Some(1.0), None)
            ),
            (Ok(true), Ok(false))
        );
        let out = append_paused_item(
            json!([{"id": 7, "position": 4}]),
            "s".into(),
            "t".into(),
            3.0,
            js::undefined(),
        );
        assert_eq!(
            out.map(|o| (o[1]["id"].clone(), o[1]["position"].clone())),
            Ok((json!(8), json!(5)))
        );
        assert!(append_paused_item(json!(true), "s".into(), "t".into(), 1.0, Value::Null).is_err());
    }
}
