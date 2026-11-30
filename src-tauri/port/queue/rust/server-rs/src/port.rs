//! The Rust port of `server/sessionQueueCodec.ts`.
//!
//! Values cross as JSON with markers for what JSON cannot hold (`$undefined`, `$num`, `$utf16`).
//! `JSON.stringify` is written out over UTF-16 units. `JSON.parse` goes through serde_json after
//! a lexing pass that turns what serde_json cannot hold (lone surrogates, `-0`, numbers out of
//! range) into sentinel strings, which `restore` turns back into JS values.

#![forbid(unsafe_code)]

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value};

use crate::js;

/// Starts a sentinel: `S` + 4 hex digits is one lone surrogate; `S` + `n` + text is a number.
const S: char = '\u{10FFFD}';
static NUMBER: LazyLock<Option<Regex>> =
    LazyLock::new(|| Regex::new(r"^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$").ok());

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

/// `JSON.stringify(v)`; `None` where JS returns `undefined`.
fn stringify(v: &Value) -> Option<Vec<u16>> {
    let wrap = |open: &str, parts: Vec<Vec<u16>>, close: &str| {
        Some([units(open), parts.join(&u16::from(b',')), units(close)].concat())
    };
    match view(v) {
        J::Undef => None,
        J::Null => Some(units("null")),
        J::Bool(b) => Some(units(&b.to_string())),
        J::Num(n) if n.is_finite() => Some(units(&js::number_to_string(n))),
        J::Num(_) => Some(units("null")),
        J::Str(u) => Some(quote(&u)),
        J::Arr(a) => wrap(
            "[",
            a.iter()
                .map(|e| stringify(e).unwrap_or(units("null")))
                .collect(),
            "]",
        ),
        J::Obj(o) => {
            let field = |(k, e): (&String, &Value)| {
                Some([quote(&units(k)), units(":"), stringify(e)?].concat())
            };
            wrap("{", o.iter().filter_map(field).collect(), "}")
        }
    }
}

/// A JSON string literal, escaped as `JSON.stringify` escapes it (lone surrogates as `\uXXXX`).
fn quote(u: &[u16]) -> Vec<u16> {
    let mut out = units("\"");
    for r in char::decode_utf16(u.iter().copied()) {
        let escaped = match r {
            Err(lone) => format!("\\u{:04x}", lone.unpaired_surrogate()),
            Ok(c @ ('"' | '\\' | '\u{8}' | '\u{c}' | '\n' | '\r' | '\t')) => {
                serde_json::to_string(&c)
                    .unwrap_or_default()
                    .trim_matches('"')
                    .to_string()
            }
            Ok(c) if c < ' ' => format!("\\u{:04x}", c as u32),
            Ok(c) => c.to_string(),
        };
        out.extend(units(&escaped));
    }
    out.extend(units("\""));
    out
}

/// A JSON string's contents from `t[*i]` (just past its opening quote); `None` where it is invalid.
fn string_units(t: &[u16], i: &mut usize) -> Option<Vec<u16>> {
    let mut out = Vec::new();
    loop {
        let c = *t.get(*i)?;
        *i += 1;
        match c {
            0x22 => return Some(out),
            0x00..=0x1F => return None,
            0x5C => {
                let e = char::from_u32(u32::from(*t.get(*i)?))?;
                *i += 1;
                let hex = || {
                    String::from_utf16(t.get(*i..*i + 4)?)
                        .ok()
                        .filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()))
                };
                let unit = match e {
                    'u' => u16::from_str_radix(&hex()?, 16).ok()?,
                    '"' | '\\' | '/' => e as u16,
                    'b' => 8,
                    'f' => 12,
                    'n' => 10,
                    'r' => 13,
                    't' => 9,
                    _ => return None,
                };
                *i += if e == 'u' { 4 } else { 0 };
                out.push(unit);
            }
            _ => out.push(c),
        }
    }
}

/// The JSON text as serde_json can read it, sentinels in place of what it cannot hold.
fn lexed(t: &[u16]) -> Option<String> {
    let (mut out, mut i) = (String::with_capacity(t.len()), 0);
    while let Some(&c) = t.get(i) {
        i += 1;
        if c == 0x22 {
            let mut s = String::new();
            for r in char::decode_utf16(string_units(t, &mut i)?) {
                match r {
                    Ok(ch) => s.push(ch),
                    Err(lone) => s.push_str(&format!("{S}{:04x}", lone.unpaired_surrogate())),
                }
            }
            out.push_str(&serde_json::to_string(&s).ok()?);
        } else if c == u16::from(b'-') || (0x30..=0x39).contains(&c) {
            let end = (i..t.len())
                .find(|&j| !b"+-.eE0123456789".iter().any(|&b| u16::from(b) == t[j]))
                .unwrap_or(t.len());
            let token = String::from_utf16(&t[i - 1..end]).ok()?;
            i = end;
            let n: f64 = token
                .parse()
                .ok()
                .filter(|_| NUMBER.as_ref().is_some_and(|re| re.is_match(&token)))?;
            let keep = n.is_finite() && !(n == 0.0 && n.is_sign_negative());
            out.push_str(&if keep {
                token
            } else {
                serde_json::to_string(&format!("{S}n{token}")).ok()?
            });
        } else {
            out.push(char::from_u32(u32::from(c)).unwrap_or('\u{FFFD}'));
        }
    }
    Some(out)
}

/// Turns sentinels back into JS values, and every number into the double JS reads.
fn restore(v: Value) -> Value {
    match v {
        Value::Number(n) => js::number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) if s.starts_with(&format!("{S}n")) => {
            js::number(s[S.len_utf8() + 1..].parse().unwrap_or(f64::NAN))
        }
        Value::String(s) if s.contains(S) => {
            let mut out = Vec::new();
            for (i, part) in s.split(S).enumerate() {
                let lone = u16::from_str_radix(part.get(..4).unwrap_or(""), 16)
                    .ok()
                    .filter(|_| i > 0);
                let rest = match lone {
                    Some(_) => part[4..].to_string(),
                    None if i > 0 => format!("{S}{part}"),
                    None => part.to_string(),
                };
                out.extend(lone.into_iter().chain(units(&rest)));
            }
            js::utf16_string(&out)
        }
        Value::Array(a) => Value::Array(a.into_iter().map(restore).collect()),
        Value::Object(o) => Value::Object(o.into_iter().map(|(k, e)| (k, restore(e))).collect()),
        other => other,
    }
}

/// `JSON.parse(String(v))`; `None` where it throws.
fn parse(v: &Value) -> Option<Value> {
    let text = match view(v) {
        J::Undef | J::Obj(_) => return None,
        J::Arr(a) => join(a)?,
        _ => to_string(v),
    };
    let json = lexed(&text)?;
    let mut de = serde_json::Deserializer::from_str(&json);
    de.disable_recursion_limit();
    let value = serde::Deserialize::deserialize(&mut de).ok()?;
    de.end().ok().map(|()| restore(value))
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

fn nullish(v: &Value) -> bool {
    matches!(view(v), J::Undef | J::Null)
}

/// `row[key]` on a truthy value.
fn field(row: &Value, key: &str) -> Value {
    match view(row) {
        J::Obj(o) => o.get(key).cloned().unwrap_or_else(js::undefined),
        _ => js::undefined(),
    }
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
    let Some(items @ Value::Array(_)) = truthy.then(|| parse(&field(&row, "items"))).flatten()
    else {
        return Ok(None);
    };
    let automation = field(&row, "automation");
    let automation = if nullish(&automation) {
        None
    } else {
        parse(&automation)
    };
    let updated = field(&row, "updated_at");
    let updated = if matches!(view(&updated), J::Num(_)) {
        updated
    } else {
        Value::from(0)
    };
    let pairs = vec![("sessionId", field(&row, "session_id")), ("items", items)];
    Ok(Some(record(
        [
            pairs,
            vec![
                ("automation", automation.unwrap_or(Value::Null)),
                ("updatedAt", updated),
            ],
        ]
        .concat(),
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
    match (a.is_nan() || b.is_nan(), a == b) {
        (true, _) => f64::NAN,
        (_, true) => {
            if a.is_sign_negative() {
                b
            } else {
                a
            }
        }
        _ => a.max(b),
    }
}

/// `[...items]` for what `for...of` accepts: arrays, and strings by code point.
fn iterate(items: &Value) -> Result<(Vec<Value>, usize), String> {
    match view(items) {
        J::Arr(a) => Ok((a.to_vec(), a.len())),
        J::Str(u) => {
            let point = |r: Result<char, std::char::DecodeUtf16Error>| match r {
                Ok(c) => Value::String(c.to_string()),
                Err(lone) => js::utf16_string(&[lone.unpaired_surrogate()]),
            };
            Ok((
                char::decode_utf16(u.iter().copied()).map(point).collect(),
                u.len(),
            ))
        }
        _ => Err(type_error("items is not iterable")),
    }
}

/// A finite number at `item[key]`, for an object item.
fn finite(item: &Value, key: &str) -> Option<f64> {
    match view(&field(item, key)) {
        J::Num(n) if n.is_finite() => Some(n),
        _ => None,
    }
}

/// `images.length > 0 ? images.map(({ name, dataUrl }) => ({ name, dataUrl })) : none`.
fn copied_images(images: &Value) -> Result<Option<Value>, String> {
    let not_a_function = Err(type_error("images.map is not a function"));
    let list = match view(images) {
        J::Null => {
            return Err(type_error(
                "Cannot read properties of null (reading 'length')",
            ));
        }
        J::Arr(a) if !a.is_empty() => a,
        J::Str(u) if !u.is_empty() => return not_a_function,
        J::Obj(o) => match o.get("length").map(view) {
            Some(J::Num(n)) if n > 0.0 => return not_a_function,
            Some(J::Bool(true) | J::Str(_)) => return not_a_function,
            _ => return Ok(None),
        },
        _ => return Ok(None),
    };
    let copy = |image: &Value| match view(image) {
        J::Undef => Err(type_error(
            "Cannot destructure property 'name' of 'undefined' as it is undefined.",
        )),
        J::Null => Err(type_error(
            "Cannot destructure property 'name' of 'null' as it is null.",
        )),
        _ => Ok(record(vec![
            ("name", field(image, "name")),
            ("dataUrl", field(image, "dataUrl")),
        ])),
    };
    Ok(Some(Value::Array(
        list.iter().map(copy).collect::<Result<_, _>>()?,
    )))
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
    let max_id = list
        .iter()
        .filter_map(|item| finite(item, "id"))
        .fold(0.0, max);
    let max_position = list
        .iter()
        .filter_map(|item| finite(item, "position"))
        .fold(-1.0, max);
    let mut added = vec![
        ("id", js::number(max(now, max_id + 1.0))),
        ("sessionId", Value::String(session_id)),
    ];
    added.push(("text", Value::String(text)));
    added.push((
        "position",
        js::number(max(max_position + 1.0, length as f64)),
    ));
    added.extend([
        ("createdAt", js::number(now)),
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
        let out = encode_queue(
            json!([1, {"$undefined": true}, {"a": {"$undefined": true}}]),
            Value::Null,
        )
        .unwrap();
        assert_eq!(out, json!({"items": "[1,null,{}]", "automation": null}));
        let out = encode_queue(
            json!([{"$num": "NaN"}, {"$num": "-0"}, "\n\u{1}", {"$utf16": [55357]}]),
            json!({"p": true}),
        );
        assert_eq!(
            out.unwrap(),
            json!({"items": "[null,0,\"\\n\\u0001\",\"\\ud83d\"]", "automation": "{\"p\":true}"})
        );
    }

    #[test]
    fn decodes_and_rejects() {
        let row = json!({"session_id": "s", "items": "[1e400, -0, 12345678901234567890, \"\\ud800x\"]", "automation": "{", "updated_at": "x"});
        let out = decode_queue_row(row).unwrap().unwrap();
        let items = json!([{"$num": "Infinity"}, {"$num": "-0"}, 12345678901234567000.0, {"$utf16": [55296, 120]}]);
        assert_eq!(
            out,
            json!({"sessionId": "s", "items": items, "automation": null, "updatedAt": 0})
        );
        for bad in [
            json!({"items": "{}"}),
            json!({"items": "[1] x"}),
            json!({"items": "[01]"}),
            json!({"items": "[-0.]"}),
            Value::Null,
        ] {
            assert!(decode_queue_row(bad).unwrap().is_none());
        }
    }

    #[test]
    fn versions_and_appends() {
        assert_eq!(next_queue_version(Some(5.0), 5.0), Ok(6.0));
        assert_eq!(next_queue_version(None, 3.0), Ok(3.0));
        assert_eq!(is_stale_queue_write(Some(1.0), Some(2.0)), Ok(true));
        assert_eq!(is_stale_queue_write(Some(1.0), None), Ok(false));
        let out = append_paused_item(
            json!([{"id": 7, "position": 4}]),
            "s".into(),
            "t".into(),
            3.0,
            js::undefined(),
        )
        .unwrap();
        assert_eq!((&out[1]["id"], &out[1]["position"]), (&json!(8), &json!(5)));
        assert!(append_paused_item(json!(true), "s".into(), "t".into(), 1.0, Value::Null).is_err());
    }
}
