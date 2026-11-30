//! The Rust port of `server/planUsageCodec.ts`.
//!
//! The codec's inputs are untrusted JSON, and the original is plain JavaScript on them: property
//! reads that throw on `null`, `===` that compares objects by identity, `<` that turns arrays into
//! strings, `-` that turns anything into a number. The port keeps those rules (the `J` view
//! below) so it fails and succeeds on the same inputs. Values stay borrowed from the arguments
//! until a result is built, so identity (`Arr`/`Obj` pointers) means what it means in JS.

#![forbid(unsafe_code)]

use std::borrow::Cow;

use serde_json::{Map, Value};

type R<T> = Result<T, String>;

const FIVE_HOUR_MINUTES: f64 = 300.0;
const WEEK_MINUTES: f64 = 10_080.0;
const MERGE_HORIZON_MS: f64 = 6.0 * 60.0 * 60.0 * 1000.0;
const SAME_WINDOW_TOLERANCE_MS: f64 = 5.0 * 60.0 * 1000.0;
const RESET_DROP_POINTS: f64 = 10.0;
const MAX_FUTURE_SKEW_MS: f64 = 5.0 * 60.0 * 1000.0;
const MAX_RESET_AHEAD_MS: f64 = 14.0 * 24.0 * 60.0 * 60.0 * 1000.0;
const MS_THRESHOLD: f64 = 1e12;
const SECONDS_FLOOR: f64 = 1e9;
const MINUS_ONE: J<'static> = J::Num(-1.0);
const NEG_INF: J<'static> = J::Num(f64::NEG_INFINITY);

/// A JSON object, built in key order.
macro_rules! obj {
    ($($k:expr => $v:expr),* $(,)?) => {{
        let mut m = Map::new();
        $(m.insert($k.to_string(), $v);)*
        m
    }};
}

// ---------------------------------------------------------------------------
// JS values over JSON
// ---------------------------------------------------------------------------

/// A JS value as the original sees it, borrowed from a JSON argument. Strings are UTF-16 units.
#[derive(Clone, Debug)]
enum J<'a> {
    Undef,
    Null,
    Bool(bool),
    Num(f64),
    Str(Cow<'a, [u16]>),
    Arr(&'a Vec<Value>),
    Obj(&'a Map<String, Value>),
}

/// A primitive, after `ToPrimitive`.
enum Prim {
    Undef,
    Null,
    Bool(bool),
    Num(f64),
    Str(Vec<u16>),
}

fn view(v: &Value) -> J<'_> {
    match v {
        Value::Null => J::Null,
        Value::Bool(b) => J::Bool(*b),
        Value::Number(n) => J::Num(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => J::Str(Cow::Owned(s.encode_utf16().collect())),
        Value::Array(a) => J::Arr(a),
        Value::Object(_) if crate::js::is_undefined(v) => J::Undef,
        Value::Object(o) => match (crate::js::as_number(v), o.contains_key("$utf16")) {
            (Some(n), _) => J::Num(n),
            (None, true) if o.len() == 1 => {
                crate::js::string_units(v).map_or(J::Obj(o), |u| J::Str(Cow::Owned(u)))
            }
            _ => J::Obj(o),
        },
    }
}

fn js_str(s: &str) -> J<'static> {
    J::Str(Cow::Owned(s.encode_utf16().collect()))
}

fn err(what: &str) -> String {
    format!("TypeError: {what}")
}

fn index_key(key: &str) -> Option<usize> {
    key.parse::<usize>().ok().filter(|i| i.to_string() == key)
}

/// `v[key]`: throws on `null` and `undefined`, as JS does.
fn get<'a>(v: &J<'a>, key: &str) -> R<J<'a>> {
    Ok(match v {
        J::Undef | J::Null => return Err(err(&format!("Cannot read properties ('{key}')"))),
        J::Obj(o) => o.get(key).map_or(J::Undef, view),
        J::Arr(a) if key == "length" => J::Num(a.len() as f64),
        J::Arr(a) => index_key(key).and_then(|i| a.get(i)).map_or(J::Undef, view),
        J::Str(u) if key == "length" => J::Num(u.len() as f64),
        J::Str(u) => match index_key(key).and_then(|i| u.get(i)) {
            Some(c) => J::Str(Cow::Owned(vec![*c])),
            None => J::Undef,
        },
        J::Bool(_) | J::Num(_) => J::Undef,
    })
}

fn is_obj(v: &J<'_>) -> bool {
    matches!(v, J::Obj(_))
}

fn nullish(v: &J<'_>) -> bool {
    matches!(v, J::Undef | J::Null)
}

fn truthy(v: &J<'_>) -> bool {
    match v {
        J::Undef | J::Null => false,
        J::Bool(b) => *b,
        J::Num(n) => *n != 0.0 && !n.is_nan(),
        J::Str(u) => !u.is_empty(),
        J::Arr(_) | J::Obj(_) => true,
    }
}

/// `a === b`.
fn strict_eq(a: &J<'_>, b: &J<'_>) -> bool {
    match (a, b) {
        (J::Undef, J::Undef) | (J::Null, J::Null) => true,
        (J::Bool(x), J::Bool(y)) => x == y,
        (J::Num(x), J::Num(y)) => x == y,
        (J::Str(x), J::Str(y)) => x == y,
        (J::Arr(x), J::Arr(y)) => std::ptr::eq(*x, *y),
        (J::Obj(x), J::Obj(y)) => std::ptr::eq(*x, *y),
        _ => false,
    }
}

fn is_str(v: &J<'_>, s: &str) -> bool {
    strict_eq(v, &js_str(s))
}

/// `ToPrimitive`. A JSON object's own `toString` key shadows `Object.prototype.toString` with
/// something that cannot be called, so JS has no primitive for it and throws. Arrays join.
fn to_prim(v: &J<'_>) -> R<Prim> {
    Ok(match v {
        J::Undef => Prim::Undef,
        J::Null => Prim::Null,
        J::Bool(b) => Prim::Bool(*b),
        J::Num(n) => Prim::Num(*n),
        J::Str(u) => Prim::Str(u.to_vec()),
        J::Obj(o) if o.contains_key("toString") => {
            return Err(err("Cannot convert object to primitive value"));
        }
        J::Obj(_) => Prim::Str("[object Object]".encode_utf16().collect()),
        J::Arr(a) => {
            let mut out = Vec::new();
            for (i, e) in a.iter().enumerate() {
                if i > 0 {
                    out.push(u16::from(b','));
                }
                match to_prim(&view(e))? {
                    Prim::Undef | Prim::Null => {}
                    Prim::Bool(b) => out.extend(b.to_string().encode_utf16()),
                    Prim::Num(n) => out.extend(crate::js::number_to_string(n).encode_utf16()),
                    Prim::Str(u) => out.extend(u),
                }
            }
            Prim::Str(out)
        }
    })
}

fn prim_number(p: &Prim) -> f64 {
    match p {
        Prim::Undef => f64::NAN,
        Prim::Null => 0.0,
        Prim::Bool(b) => f64::from(u8::from(*b)),
        Prim::Num(n) => *n,
        Prim::Str(u) => string_to_number(u),
    }
}

/// `ToNumber` (what `-`, `Math.round` and `Math.max` do to an operand).
fn num(v: &J<'_>) -> R<f64> {
    Ok(prim_number(&to_prim(v)?))
}

/// `a < b`; `None` is the spec's `undefined` (a NaN was involved).
fn less(a: &J<'_>, b: &J<'_>) -> R<Option<bool>> {
    let (pa, pb) = (to_prim(a)?, to_prim(b)?);
    if let (Prim::Str(x), Prim::Str(y)) = (&pa, &pb) {
        return Ok(Some(x < y));
    }
    let (x, y) = (prim_number(&pa), prim_number(&pb));
    Ok((!x.is_nan() && !y.is_nan()).then_some(x < y))
}

fn gt(a: &J<'_>, b: &J<'_>) -> R<bool> {
    Ok(less(b, a)? == Some(true))
}

fn ge(a: &J<'_>, b: &J<'_>) -> R<bool> {
    Ok(less(a, b)? == Some(false))
}

fn le(a: &J<'_>, b: &J<'_>) -> R<bool> {
    Ok(less(b, a)? == Some(false))
}

/// `Math.max(a, b)` of two numbers (`+0` beats `-0`).
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == b && a.is_sign_negative() {
        b
    } else {
        a.max(b)
    }
}

/// `x ?? fallback`.
fn or<'a>(x: J<'a>, fallback: J<'a>) -> J<'a> {
    if nullish(&x) { fallback } else { x }
}

/// The values `for (const x of v)` visits: an array's elements, a string's code points.
fn iterate<'a>(v: &J<'a>) -> R<Vec<J<'a>>> {
    match v {
        J::Arr(a) => Ok(a.iter().map(view).collect()),
        J::Str(u) => {
            let mut out: Vec<J<'a>> = Vec::new();
            for r in char::decode_utf16(u.iter().copied()) {
                let mut units = vec![0; 2];
                let unit = match r {
                    Ok(c) => c.encode_utf16(&mut units).to_vec(),
                    Err(e) => vec![e.unpaired_surrogate()],
                };
                out.push(J::Str(Cow::Owned(unit)));
            }
            Ok(out)
        }
        _ => Err(err("value is not iterable")),
    }
}

/// The elements an array method (`map`, `find`, `filter`, `every`) visits: arrays only.
fn items<'a>(v: &J<'a>, method: &str) -> R<Vec<J<'a>>> {
    match v {
        J::Arr(a) => Ok(a.iter().map(view).collect()),
        _ => get(v, method).and(Err(err(&format!("{method} is not a function")))),
    }
}

/// `list.find(pred)`, `undefined` when nothing matches.
fn find<'a>(list: &J<'a>, mut pred: impl FnMut(&J<'a>) -> R<bool>) -> R<J<'a>> {
    for x in items(list, "find")? {
        if pred(&x)? {
            return Ok(x);
        }
    }
    Ok(J::Undef)
}

/// The JSON a JS value is written as.
fn out(v: &J<'_>) -> Value {
    match v {
        J::Undef => crate::js::undefined(),
        J::Null => Value::Null,
        J::Bool(b) => Value::Bool(*b),
        J::Num(n) => crate::js::number(*n),
        J::Str(u) => crate::js::utf16_string(u),
        J::Arr(a) => Value::Array((*a).clone()),
        J::Obj(o) => Value::Object((*o).clone()),
    }
}

/// `{ ...v }`.
fn spread(v: &J<'_>) -> Map<String, Value> {
    match v {
        J::Obj(o) => (*o).clone(),
        J::Arr(a) => a
            .iter()
            .enumerate()
            .map(|(i, e)| (i.to_string(), e.clone()))
            .collect(),
        J::Str(u) => {
            let unit = |c: &u16| crate::js::utf16_string(&[*c]);
            u.iter()
                .enumerate()
                .map(|(i, c)| (i.to_string(), unit(c)))
                .collect()
        }
        _ => Map::new(),
    }
}

/// JS `\s`, and what `trim` and `Number()` strip.
fn is_space(c: u16) -> bool {
    matches!(c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A)
        || matches!(c, 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

fn trim(u: &[u16]) -> &[u16] {
    let start = u.iter().position(|c| !is_space(*c)).unwrap_or(u.len());
    let end = u
        .iter()
        .rposition(|c| !is_space(*c))
        .map_or(start, |e| e + 1);
    &u[start..end]
}

/// `Number(string)`. Rust's float grammar is JS's decimal one once letters other than the
/// exponent are refused (Rust also reads `inf` and `nan`).
fn string_to_number(units: &[u16]) -> f64 {
    let t = trim(units);
    let Ok(s) = String::from_utf16(t) else {
        return f64::NAN;
    };
    let radix = match s.get(..2) {
        _ if s.is_empty() => return 0.0,
        Some("0x" | "0X") => 16,
        Some("0o" | "0O") => 8,
        Some("0b" | "0B") => 2,
        _ => 10,
    };
    let digits = if radix == 10 { s.as_str() } else { &s[2..] };
    if radix != 10 {
        let mut n = 0.0;
        for c in digits.chars() {
            let Some(d) = c.to_digit(radix) else {
                return f64::NAN;
            };
            n = n * f64::from(radix) + f64::from(d);
        }
        return if digits.is_empty() { f64::NAN } else { n };
    }
    match digits.strip_prefix(['+', '-']).unwrap_or(digits) {
        "Infinity" if digits.starts_with('-') => f64::NEG_INFINITY,
        "Infinity" => f64::INFINITY,
        rest if rest
            .bytes()
            .all(|c| c.is_ascii_digit() || b".eE+-".contains(&c)) =>
        {
            digits.parse().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

/// Days from 1970-01-01 to the first of `month` (1–12) of `year`, proleptic Gregorian.
fn days_from_civil(year: i64, month: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let (era, mp) = (y.div_euclid(400), (month + 9) % 12);
    let yoe = y - era * 400;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + (153 * mp + 2) / 5 - 719_468
}

/// A cursor over a date string.
struct Scan<'s> {
    b: &'s [u8],
    i: usize,
}

impl Scan<'_> {
    fn eat(&mut self, set: &[u8]) -> Option<u8> {
        let c = *self.b.get(self.i).filter(|c| set.contains(c))?;
        self.i += 1;
        Some(c)
    }

    fn digits(&mut self, n: usize) -> Option<i64> {
        let part = self
            .b
            .get(self.i..self.i + n)
            .filter(|p| p.iter().all(u8::is_ascii_digit))?;
        self.i += n;
        std::str::from_utf8(part).ok()?.parse().ok()
    }
}

/// `Date.parse` for the ISO shapes V8 accepts with a zone, or date-only (UTC); NaN for anything
/// else. V8's extras are kept: `t`/space for `T`, `z`, `+HHmm`, any number of fraction digits,
/// `24:00`, and days 29–31 rolling into the next month.
fn date_parse(s: &str) -> f64 {
    let mut c = Scan {
        b: s.as_bytes(),
        i: 0,
    };
    let parsed = (|| -> Option<f64> {
        let year = match c.eat(b"+-") {
            Some(sign) => c.digits(6)? * if sign == b'-' { -1 } else { 1 },
            None => c.digits(4)?,
        };
        let (mut month, mut day) = (1, 1);
        if c.eat(b"-").is_some() {
            month = c.digits(2)?;
            if c.eat(b"-").is_some() {
                day = c.digits(2)?;
            }
        }
        let (mut h, mut m, mut sec, mut ms, mut has_time) = (0, 0, 0, 0.0, false);
        if c.eat(b"Tt ").is_some() {
            has_time = true;
            h = c.digits(2)?;
            c.eat(b":")?;
            m = c.digits(2)?;
            if c.eat(b":").is_some() {
                sec = c.digits(2)?;
                if c.eat(b".").is_some() {
                    let start = c.i;
                    while c.eat(b"0123456789").is_some() {}
                    let frac = format!("{:0<3}", s.get(start..c.i.min(start + 3))?);
                    ms = if c.i == start {
                        return None;
                    } else {
                        frac.parse().ok()?
                    };
                }
            }
        }
        let offset = match c.eat(b"Zz+-") {
            None => None,
            Some(b'Z' | b'z') => Some(0),
            Some(sign) => {
                let oh = c.digits(2)?;
                c.eat(b":");
                let om = c.digits(2)?;
                (oh <= 23 && om <= 59).then_some(if sign == b'-' { -1 } else { 1 } * (oh * 60 + om))
            }
        };
        let bad_time = h > 24 || h == 24 && (m, sec, ms) != (0, 0, 0.0) || m > 59 || sec > 59;
        let bad_date = !(1..=12).contains(&month) || !(1..=31).contains(&day);
        if c.i != c.b.len() || has_time && offset.is_none() || bad_time || bad_date {
            return None;
        }
        let minutes = (days_from_civil(year, month) + day - 1) * 1440 + h * 60 + m;
        Some(((minutes - offset.unwrap_or(0)) * 60 + sec) as f64 * 1000.0 + ms)
    })();
    parsed.filter(|t| t.abs() <= 8.64e15).unwrap_or(f64::NAN)
}

/// `JSON.parse`, or `undefined` when it throws.
fn parse_json(text: &str) -> Option<Value> {
    let mut de = serde_json::Deserializer::from_str(text);
    de.disable_recursion_limit();
    let v = <Value as serde::Deserialize>::deserialize(&mut de).ok()?;
    de.end().ok().map(|()| v)
}

/// `Array.prototype.sort(compare)` where the comparator can throw.
fn sort_by<T>(list: &mut [T], mut compare: impl FnMut(&T, &T) -> R<f64>) -> R<()> {
    let mut failed: Option<String> = None;
    crate::js::sort(list, |a, b| match failed {
        Some(_) => 0.0,
        None => compare(a, b).unwrap_or_else(|e| {
            failed = Some(e);
            0.0
        }),
    });
    failed.map_or(Ok(()), Err)
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

fn epoch_ms(value: &J<'_>) -> Option<f64> {
    let n = match value {
        J::Num(n) => *n,
        J::Str(u) if trim(u).is_empty() => return None,
        J::Str(u) => match string_to_number(u) {
            n if n.is_nan() => {
                let parsed = String::from_utf16(u).map_or(f64::NAN, |s| date_parse(&s));
                return parsed.is_finite().then_some(parsed);
            }
            n => n,
        },
        _ => return None,
    };
    match n {
        _ if !n.is_finite() || n < SECONDS_FLOOR => None,
        _ if n >= MS_THRESHOLD => Some(n),
        _ => Some(n * 1000.0),
    }
}

fn percent(value: &J<'_>) -> Option<f64> {
    match value {
        J::Num(n) if n.is_finite() => {
            let clamped = if *n > 0.0 { n.min(100.0) } else { 0.0 };
            Some(crate::js::math_round(clamped * 10.0) / 10.0)
        }
        _ => None,
    }
}

fn number_or_null(n: Option<f64>) -> Value {
    n.map_or(Value::Null, crate::js::number)
}

/// Port of `toEpochMs` (`server/planUsageCodec.ts:80`).
pub fn to_epoch_ms(value: serde_json::Value) -> Result<Option<f64>, String> {
    Ok(epoch_ms(&view(&value)))
}

/// Port of `toPercent` (`server/planUsageCodec.ts:100`).
pub fn to_percent(value: serde_json::Value) -> Result<Option<f64>, String> {
    Ok(percent(&view(&value)))
}

fn window(minutes: f64, used: f64, resets_at: Option<f64>) -> Value {
    Value::Object(obj! {
        "minutes" => crate::js::number(minutes),
        "usedPercent" => crate::js::number(used),
        "resetsAt" => number_or_null(resets_at),
    })
}

/// The parsed reading: `cli`, `windows`, `plan`?, `limitReached`?, `asOf`.
fn usage(cli: Value, windows: Value, plan: Option<Value>, reached: bool, as_of: Value) -> Value {
    let mut u = obj! { "cli" => cli, "windows" => windows };
    if let Some(plan) = plan {
        u.insert("plan".into(), plan);
    }
    if reached {
        u.insert("limitReached".into(), Value::Bool(true));
    }
    u.insert("asOf".into(), as_of);
    Value::Object(u)
}

fn codex_window(raw: &J<'_>) -> R<Option<Value>> {
    if !is_obj(raw) {
        return Ok(None);
    }
    let minutes = match get(raw, "window_minutes")? {
        J::Num(n) if n.is_finite() => crate::js::math_round(n),
        _ => 0.0,
    };
    Ok(match percent(&get(raw, "used_percent")?) {
        Some(used) if minutes > 0.0 => {
            Some(window(minutes, used, epoch_ms(&get(raw, "resets_at")?)))
        }
        _ => None,
    })
}

fn codex_line(line: &str, fallback_as_of: Option<f64>) -> R<Option<Value>> {
    let root = match line
        .contains("token_count")
        .then(|| parse_json(line))
        .flatten()
    {
        Some(root) => root,
        None => return Ok(None),
    };
    let root = view(&root);
    if !is_obj(&root) || !is_str(&get(&root, "type")?, "event_msg") {
        return Ok(None);
    }
    let payload = get(&root, "payload")?;
    if !is_obj(&payload) || !is_str(&get(&payload, "type")?, "token_count") {
        return Ok(None);
    }
    let limits = get(&payload, "rate_limits")?;
    let limit_id = if is_obj(&limits) {
        get(&limits, "limit_id")?
    } else {
        return Ok(None);
    };
    if !nullish(&limit_id) && !is_str(&limit_id, "codex") {
        return Ok(None);
    }
    let mut windows = Vec::new();
    for key in ["primary", "secondary"] {
        windows.extend(codex_window(&get(&limits, key)?)?);
    }
    let as_of = epoch_ms(&get(&root, "timestamp")?).or(fallback_as_of);
    let (Some(as_of), false) = (as_of, windows.is_empty()) else {
        return Ok(None);
    };
    let plan = match get(&limits, "plan_type")? {
        J::Str(u) => String::from_utf16(&u).ok().filter(|p| {
            (1..=32).contains(&p.len())
                && p.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b" _.-".contains(&c))
        }),
        _ => None,
    };
    let reached = !nullish(&get(&limits, "rate_limit_reached_type")?);
    let (cli, as_of) = (Value::String("codex".into()), crate::js::number(as_of));
    let plan = plan.map(Value::String);
    Ok(Some(usage(
        cli,
        Value::Array(windows),
        plan,
        reached,
        as_of,
    )))
}

/// Port of `parseCodexLine` (`server/planUsageCodec.ts:135`).
pub fn parse_codex_line(
    line: String,
    fallback_as_of: Option<f64>,
) -> Result<Option<serde_json::Value>, String> {
    codex_line(&line, fallback_as_of)
}

/// Port of `latestCodexUsage` (`server/planUsageCodec.ts:174`).
pub fn latest_codex_usage(
    text: String,
    fallback_as_of: Option<f64>,
) -> Result<Option<serde_json::Value>, String> {
    for line in text.split('\n').rev() {
        if let Some(usage) = codex_line(line, fallback_as_of)? {
            return Ok(Some(usage));
        }
    }
    Ok(None)
}

/// Port of `parseClaudeSnapshot` (`server/planUsageCodec.ts:194`).
pub fn parse_claude_snapshot(raw: String) -> Result<Option<serde_json::Value>, String> {
    let Some(root) = parse_json(&raw) else {
        return Ok(None);
    };
    let root = view(&root);
    let limits = if is_obj(&root) {
        get(&root, "rate_limits")?
    } else {
        J::Undef
    };
    if !is_obj(&limits) {
        return Ok(None);
    }
    let Some(as_of) = epoch_ms(&get(&root, "ts")?) else {
        return Ok(None);
    };
    let (mut windows, mut reached) = (Vec::new(), false);
    for (key, minutes) in [
        ("five_hour", FIVE_HOUR_MINUTES),
        ("seven_day", WEEK_MINUTES),
    ] {
        let w = get(&limits, key)?;
        let used = if is_obj(&w) {
            percent(&get(&w, "used_percentage")?)
        } else {
            None
        };
        if let Some(used) = used {
            reached |= used >= 100.0;
            windows.push(window(minutes, used, epoch_ms(&get(&w, "resets_at")?)));
        }
    }
    if windows.is_empty() {
        return Ok(None);
    }
    let (cli, as_of) = (Value::String("claude".into()), crate::js::number(as_of));
    Ok(Some(usage(
        cli,
        Value::Array(windows),
        None,
        reached,
        as_of,
    )))
}

// ---------------------------------------------------------------------------
// Merging
// ---------------------------------------------------------------------------

fn same_inst(a: &J<'_>, b: &J<'_>) -> R<bool> {
    if !strict_eq(&get(a, "minutes")?, &get(b, "minutes")?) {
        return Ok(false);
    }
    let (ra, rb) = (get(a, "resetsAt")?, get(b, "resetsAt")?);
    if matches!(ra, J::Null) || matches!(rb, J::Null) {
        return Ok(strict_eq(&ra, &rb));
    }
    Ok((num(&ra)? - num(&rb)?).abs() <= SAME_WINDOW_TOLERANCE_MS)
}

/// Port of `sameInstance` (`server/planUsageCodec.ts:228`).
pub fn same_instance(a: serde_json::Value, b: serde_json::Value) -> Result<bool, String> {
    same_inst(&view(&a), &view(&b))
}

fn fuller(candidate: &J<'_>, best: &J<'_>) -> R<bool> {
    let (cu, bu) = (get(candidate, "usedPercent")?, get(best, "usedPercent")?);
    if gt(&cu, &bu)? || !strict_eq(&cu, &bu) {
        return gt(&cu, &bu);
    }
    let (cr, br) = (get(candidate, "resetsAt")?, get(best, "resetsAt")?);
    gt(&or(cr, MINUS_ONE), &or(br, MINUS_ONE))
}

fn newest_plan<'a>(observations: &[J<'a>]) -> R<J<'a>> {
    let mut sorted = observations.to_vec();
    sort_by(&mut sorted, |a, b| {
        Ok(num(&get(b, "asOf")?)? - num(&get(a, "asOf")?)?)
    })?;
    for o in &sorted {
        let plan = get(o, "plan")?;
        if truthy(&plan) {
            return Ok(plan);
        }
    }
    Ok(J::Undef)
}

fn plan_of<'a>(winner: &J<'a>, peers: &[J<'a>]) -> R<Option<Value>> {
    let plan = get(winner, "plan")?;
    let plan = if nullish(&plan) {
        newest_plan(peers)?
    } else {
        plan
    };
    Ok(truthy(&plan).then(|| out(&plan)))
}

fn newest_wins(winner: &J<'_>, peers: &[J<'_>]) -> R<Value> {
    let plan = plan_of(winner, peers)?;
    let windows = items(&get(winner, "windows")?, "map")?;
    let windows = windows.iter().map(|w| Value::Object(spread(w))).collect();
    let reached = truthy(&get(winner, "limitReached")?);
    let (cli, as_of) = (out(&get(winner, "cli")?), out(&get(winner, "asOf")?));
    Ok(usage(cli, Value::Array(windows), plan, reached, as_of))
}

/// One reading of one window instance; `fresh_at` is `None` where the original's key is absent.
struct Reading<'a> {
    window: J<'a>,
    as_of: J<'a>,
    fresh_at: Option<J<'a>>,
    previous: Option<J<'a>>,
}

impl<'a> Reading<'a> {
    fn fresh(&self) -> J<'a> {
        self.fresh_at.clone().unwrap_or(J::Undef)
    }
}

/// What `instanceLevel` decides: the window shown, and the early reset in force (`at`).
struct Level<'a> {
    window: Map<String, Value>,
    at: Option<J<'a>>,
}

fn instance_level<'a>(
    anchor: &J<'a>,
    readings: &[Reading<'a>],
    known: Option<&J<'a>>,
    known_at: &J<'a>,
    mark: Option<&J<'a>>,
) -> R<Level<'a>> {
    let mut at = match mark {
        Some(m) => Some(get(m, "at")?).filter(|a| !nullish(a)),
        None => None,
    };
    let eligible = |r: &Reading<'a>, at: &Option<J<'a>>| match (at, &r.fresh_at) {
        (None, _) => Ok(true),
        (Some(_), None) => Ok(false),
        (Some(at), Some(f)) => ge(f, at),
    };
    let known_eligible = |at: &Option<J<'a>>| match (known, at) {
        (None, _) => Ok(false),
        (Some(_), None) => Ok(true),
        (Some(_), Some(at)) => ge(known_at, at),
    };
    let landed = |r: &Reading<'a>| or(r.fresh(), NEG_INF);

    let mut fresh: Vec<usize> = (0..readings.len())
        .filter(|i| readings[*i].fresh_at.is_some())
        .collect();
    sort_by(&mut fresh, |a, b| {
        let (ra, rb) = (&readings[*a], &readings[*b]);
        let d = num(&ra.fresh())? - num(&rb.fresh())?;
        if d != 0.0 && !d.is_nan() {
            Ok(d)
        } else {
            Ok(num(&ra.as_of)? - num(&rb.as_of)?)
        }
    })?;
    for &ri in &fresh {
        let r = &readings[ri];
        if let Some(a) = &at
            && le(&r.fresh(), a)?
        {
            continue;
        }
        let mut before = f64::NEG_INFINITY;
        for (oi, o) in readings.iter().enumerate() {
            if oi != ri && eligible(o, &at)? && less(&landed(o), &landed(r))? == Some(true) {
                before = js_max(before, num(&get(&o.window, "usedPercent")?)?);
            }
        }
        if let Some(p) = &r.previous
            && same_inst(p, anchor)?
        {
            before = js_max(before, num(&get(p, "usedPercent")?)?);
        }
        if let Some(k) = known
            && known_eligible(&at)?
            && le(known_at, &r.fresh())?
        {
            before = js_max(before, num(&get(k, "usedPercent")?)?);
        }
        if le(
            &get(&r.window, "usedPercent")?,
            &J::Num(before - RESET_DROP_POINTS),
        )? {
            at = Some(r.fresh());
        }
    }

    let mut best: Option<J<'a>> = None;
    let mut consider = |c: &J<'a>| -> R<()> {
        if best.as_ref().map_or(Ok(true), |b| fuller(c, b))? {
            best = Some(c.clone());
        }
        Ok(())
    };
    for r in readings {
        if eligible(r, &at)? {
            consider(&r.window)?;
        }
    }
    if let Some(k) = known
        && known_eligible(&at)?
    {
        consider(k)?;
    }
    Ok(Level {
        window: spread(best.as_ref().unwrap_or(anchor)),
        at,
    })
}

fn newer_learned(a: &J<'_>, b: &J<'_>) -> R<bool> {
    let (fa, fb) = (
        or(get(a, "freshAt")?, NEG_INF),
        or(get(b, "freshAt")?, NEG_INF),
    );
    if strict_eq(&fa, &fb) {
        gt(&get(a, "asOf")?, &get(b, "asOf")?)
    } else {
        gt(&fa, &fb)
    }
}

fn current_instance<'a>(w: &J<'a>, now: &J<'a>, recent: &[J<'a>]) -> R<J<'a>> {
    let mut pick: Option<(J<'a>, J<'a>)> = None;
    let mut latest = w.clone();
    for o in recent {
        for c in iterate(&get(o, "windows")?)? {
            if !strict_eq(&get(&c, "minutes")?, &get(w, "minutes")?) {
                continue;
            }
            let resets = get(&c, "resetsAt")?;
            if gt(
                &or(resets.clone(), MINUS_ONE),
                &or(get(&latest, "resetsAt")?, MINUS_ONE),
            )? {
                latest = c.clone();
            }
            if !matches!(resets, J::Null)
                && gt(&resets, now)?
                && pick
                    .as_ref()
                    .map_or(Ok(true), |(_, from)| newer_learned(o, from))?
            {
                pick = Some((c, o.clone()));
            }
        }
    }
    Ok(pick.map_or(latest, |(window, _)| window))
}

/// The readings, across `peers`, of the window instance `anchor`.
fn readings_of<'a>(anchor: &J<'a>, peers: &[J<'a>]) -> R<Vec<Reading<'a>>> {
    let mut readings = Vec::new();
    for o in peers {
        for c in iterate(&get(o, "windows")?)? {
            if !same_inst(&c, anchor)? {
                continue;
            }
            let previous = match get(o, "previous")? {
                J::Undef | J::Null => J::Undef,
                list => find(&list, |p| {
                    Ok(strict_eq(&get(p, "minutes")?, &get(&c, "minutes")?))
                })?,
            };
            let fresh = get(o, "freshAt")?;
            readings.push(Reading {
                window: c,
                as_of: get(o, "asOf")?,
                fresh_at: (!matches!(fresh, J::Undef)).then_some(fresh),
                previous: truthy(&previous).then_some(previous),
            });
        }
    }
    Ok(readings)
}

fn reconcile_by_instance(
    winner: &J<'_>,
    peers: &[J<'_>],
    known: &J<'_>,
    marks: &J<'_>,
) -> R<Value> {
    let horizon = J::Num(num(&get(winner, "asOf")?)? - MERGE_HORIZON_MS);
    let mut recent = Vec::new();
    for o in peers {
        if ge(&get(o, "asOf")?, &horizon)? {
            recent.push(o.clone());
        }
    }
    let same_cli = truthy(known) && strict_eq(&get(known, "cli")?, &get(winner, "cli")?);
    let known_usage = same_cli.then_some(known);
    let known_at = match known_usage {
        Some(k) => or(get(k, "asOf")?, NEG_INF),
        None => NEG_INF,
    };
    let now = get(winner, "asOf")?;
    let (mut resets, mut windows) = (Vec::new(), Vec::new());
    for w in items(&get(winner, "windows")?, "map")? {
        let anchor = current_instance(&w, &now, &recent)?;
        let readings = readings_of(&anchor, peers)?;
        let known_window = match known_usage {
            Some(k) => Some(find(&get(k, "windows")?, |c| same_inst(c, &anchor))?),
            None => None,
        };
        let mark = find(marks, |m| {
            let probe = obj! {
                "minutes" => out(&get(m, "minutes")?),
                "usedPercent" => Value::from(0),
                "resetsAt" => out(&get(m, "resetsAt")?),
            };
            same_inst(&view(&Value::Object(probe)), &anchor)
        })?;
        let known_window = known_window.filter(|k| !nullish(k));
        let mark = Some(mark).filter(|m| !nullish(m));
        let level = instance_level(
            &anchor,
            &readings,
            known_window.as_ref(),
            &known_at,
            mark.as_ref(),
        )?;
        if let Some(at) = &level.at {
            resets.push(Value::Object(obj! {
                "minutes" => out(&get(&anchor, "minutes")?),
                "resetsAt" => out(&get(&anchor, "resetsAt")?),
                "at" => out(at),
            }));
        }
        windows.push(level.window);
    }

    let plan = plan_of(winner, &recent)?;
    let mut reached = false;
    for w in &windows {
        if ge(&w.get("usedPercent").map_or(J::Undef, view), &J::Num(100.0))? {
            reached = true;
            break;
        }
    }
    let windows = Value::Array(windows.into_iter().map(Value::Object).collect());
    let cli = out(&get(winner, "cli")?);
    Ok(merged(
        usage(cli, windows, plan, reached, out(&now)),
        resets,
    ))
}

fn merged(usage: Value, resets: Vec<Value>) -> Value {
    Value::Object(obj! { "usage" => usage, "resets" => Value::Array(resets) })
}

fn merge_all(observations: &[Value], known: &J<'_>, marks: &J<'_>) -> R<Value> {
    let all: Vec<J<'_>> = observations.iter().map(view).collect();
    let Some(mut winner) = all.first().cloned() else {
        return Ok(merged(Value::Null, vec![]));
    };
    for o in &all[1..] {
        if ge(&get(o, "asOf")?, &get(&winner, "asOf")?)? {
            winner = o.clone();
        }
    }
    let cli = get(&winner, "cli")?;
    let mut peers = Vec::new();
    for o in &all {
        if strict_eq(&get(o, "cli")?, &cli) {
            peers.push(o.clone());
        }
    }
    if is_str(&cli, "codex") {
        return Ok(merged(newest_wins(&winner, &peers)?, vec![]));
    }
    reconcile_by_instance(&winner, &peers, known, marks)
}

fn optional(v: &Option<Value>) -> J<'_> {
    v.as_ref().map_or(J::Null, view)
}

/// Port of `mergeWithEarlyResets` (`server/planUsageCodec.ts:419`).
pub fn merge_with_early_resets(
    observations: Vec<serde_json::Value>,
    known: Option<serde_json::Value>,
    marks: serde_json::Value,
) -> Result<serde_json::Value, String> {
    merge_all(&observations, &optional(&known), &view(&marks))
}

/// Port of `mergeObservations` (`server/planUsageCodec.ts:432`).
pub fn merge_observations(
    observations: Vec<serde_json::Value>,
    known: Option<serde_json::Value>,
) -> Result<Option<serde_json::Value>, String> {
    let empty = Value::Array(vec![]);
    let merged = merge_all(&observations, &optional(&known), &view(&empty))?;
    Ok(merged.get("usage").filter(|u| !u.is_null()).cloned())
}

/// Port of `sanitizeObservation` (`server/planUsageCodec.ts:443`).
pub fn sanitize_observation(
    usage: serde_json::Value,
    now: f64,
) -> Result<Option<serde_json::Value>, String> {
    let u = view(&usage);
    if gt(&get(&u, "asOf")?, &J::Num(now + MAX_FUTURE_SKEW_MS))? {
        return Ok(None);
    }
    let all = items(&get(&u, "windows")?, "filter")?;
    let mut kept = Vec::new();
    for w in &all {
        let resets = get(w, "resetsAt")?;
        if matches!(resets, J::Null) || le(&resets, &J::Num(now + MAX_RESET_AHEAD_MS))? {
            kept.push(out(w));
        }
    }
    Ok(match kept.len() {
        0 => None,
        n if n == all.len() => Some(usage.clone()),
        _ => {
            let mut spread_usage = spread(&u);
            spread_usage.insert("windows".into(), Value::Array(kept));
            Some(Value::Object(spread_usage))
        }
    })
}

fn same_nums(a: &J<'_>, b: &J<'_>) -> R<bool> {
    if !truthy(a) || !truthy(b) {
        return Ok(!truthy(a) && !truthy(b));
    }
    let differs = |key: &str| Ok::<_, String>(!strict_eq(&get(a, key)?, &get(b, key)?));
    let reached = |v: &J<'_>| get(v, "limitReached").map(|r| truthy(&r));
    if differs("cli")? || differs("plan")? || reached(a)? != reached(b)? {
        return Ok(false);
    }
    let (wa, wb) = (get(a, "windows")?, get(b, "windows")?);
    if !strict_eq(&get(&wa, "length")?, &get(&wb, "length")?) {
        return Ok(false);
    }
    for (i, w) in items(&wa, "every")?.iter().enumerate() {
        let o = get(&wb, &i.to_string())?;
        let round =
            |v: &J<'_>| Ok::<_, String>(crate::js::math_round(num(&get(v, "usedPercent")?)?));
        if !same_inst(w, &o)? || round(w)? != round(&o)? {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Port of `sameNumbers` (`server/planUsageCodec.ts:456`).
pub fn same_numbers(
    a: Option<serde_json::Value>,
    b: Option<serde_json::Value>,
) -> Result<bool, String> {
    same_nums(&optional(&a), &optional(&b))
}

// ---------------------------------------------------------------------------
// Which CLI is a session?
// ---------------------------------------------------------------------------

/// `typeof v === 'string' ? v : ''`. A lone surrogate reads as U+FFFD: it matches none of the
/// ASCII names looked for, and is neither a space nor a slash.
fn text(v: &J<'_>) -> String {
    match v {
        J::Str(u) => String::from_utf16_lossy(u),
        _ => String::new(),
    }
}

/// `/(^|\s|\/)name(\s|$)/.test(command)`.
fn names_command(command: &str, name: &str) -> bool {
    let space = |c: char| u16::try_from(u32::from(c)).is_ok_and(is_space);
    command.match_indices(name).any(|(i, _)| {
        let before = command[..i].chars().next_back();
        let after = command[i + name.len()..].chars().next();
        before.is_none_or(|c| c == '/' || space(c)) && after.is_none_or(space)
    })
}

/// Port of `planCliOf` (`server/planUsageCodec.ts:493`).
pub fn plan_cli_of(session: serde_json::Value) -> Result<Option<String>, String> {
    let s = view(&session);
    let explicit = text(&get(&s, "cliSource")?).to_lowercase();
    if explicit == "claude" || explicit == "codex" {
        return Ok(Some(explicit));
    }
    let ssh = get(&s, "sshConfig")?;
    let ssh_command = if is_obj(&ssh) {
        get(&ssh, "command")?
    } else {
        J::Undef
    };
    let parts = [
        get(&s, "startupCommand")?,
        get(&s, "sshCommand")?,
        ssh_command,
    ];
    let parts: Vec<String> = parts.iter().map(text).filter(|p| !p.is_empty()).collect();
    let command = parts.join(" ").to_lowercase();
    let model = text(&get(&s, "model")?).to_lowercase();
    let types: Vec<String> = match get(&s, "events")? {
        J::Arr(events) => {
            let events = events.iter().map(view).filter(is_obj);
            let types = events.filter_map(|e| get(&e, "type").ok());
            types
                .filter(|t| matches!(t, J::Str(_)))
                .map(|t| text(&t))
                .collect()
        }
        _ => vec![],
    };
    let has = |names: &[&str]| names.iter().any(|n| model.contains(n));
    let claude_event = [
        "SessionStart",
        "PreToolUse",
        "PostToolUse",
        "UserPromptSubmit",
    ];
    let cli = if names_command(&command, "claude") {
        Some("claude")
    } else if names_command(&command, "codex") {
        Some("codex")
    } else if has(&["claude", "opus", "sonnet", "haiku"]) {
        Some("claude")
    } else if has(&["gpt", "codex", "o1", "o3", "o4"])
        || types
            .iter()
            .any(|t| t == "agent-turn-complete" || t.starts_with("Codex"))
    {
        Some("codex")
    } else {
        types
            .iter()
            .any(|t| claude_event.contains(&t.as_str()))
            .then_some("claude")
    };
    Ok(cli.map(String::from))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_epochs_and_percents_as_the_original() {
        let ms = |v: Value| to_epoch_ms(v).unwrap();
        assert_eq!(ms(json!(1_791_025_200)), Some(1_791_025_200_000.0));
        assert_eq!(
            ms(json!("2026-10-03T11:00:00+0530")),
            Some(1_791_005_400_000.0)
        );
        assert_eq!(ms(json!("2026-10")), Some(1_790_812_800_000.0));
        assert_eq!(ms(json!("2026-02-30")), Some(1_772_409_600_000.0));
        assert_eq!(ms(json!("2026-10-03T24:00:00Z")), Some(1_791_072_000_000.0));
        assert_eq!(ms(json!("0xE8D4A51000")), Some(1e12));
        assert_eq!(
            (
                ms(json!(" ")),
                ms(json!("infinity")),
                ms(json!("2026-10-03T11Z"))
            ),
            (None, None, None)
        );
        assert_eq!(to_percent(json!(-5)).unwrap(), Some(0.0));
        assert_eq!(to_percent(json!(12.35)).unwrap(), Some(12.4));
        assert_eq!(to_percent(json!("50")).unwrap(), None);
    }

    #[test]
    fn follows_javascript_comparison_rules() {
        assert_eq!(
            less(&view(&json!([10])), &view(&json!([9]))).unwrap(),
            Some(true)
        );
        assert!(num(&view(&json!({ "toString": 1 }))).is_err());
        assert!(get(&J::Null, "x").is_err());
        let c = json!({ "minutes": [300], "resetsAt": null });
        assert!(!same_instance(c.clone(), c).unwrap());
        assert!(same_instance(json!(null), json!({})).is_err());
    }

    #[test]
    fn a_newer_login_wins_over_a_later_reset() {
        let w = |used: i64, resets: i64| json!([{ "minutes": 10080, "usedPercent": used, "resetsAt": resets }]);
        let obs = vec![
            json!({ "cli": "claude", "asOf": 2_000, "freshAt": 1_000, "windows": w(18, 9_000_000_000_000) }),
            json!({ "cli": "claude", "asOf": 1_900, "freshAt": 1_900, "windows": w(87, 8_000_000_000_000) }),
        ];
        let usage = merge_observations(obs, None).unwrap().unwrap();
        assert_eq!(usage["windows"][0]["usedPercent"], json!(87));
    }

    #[test]
    fn names_the_cli() {
        let cli = |v: Value| plan_cli_of(v).unwrap();
        assert_eq!(
            cli(json!({ "startupCommand": "/usr/bin/claude --x" })).as_deref(),
            Some("claude")
        );
        assert_eq!(cli(json!({ "model": "gpt-5" })).as_deref(), Some("codex"));
        assert_eq!(
            cli(json!({ "events": [{ "type": "CodexStart" }] })).as_deref(),
            Some("codex")
        );
        assert_eq!(cli(json!({})), None);
        assert!(plan_cli_of(json!(null)).is_err());
    }
}
