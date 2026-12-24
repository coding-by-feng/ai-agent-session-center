//! zod 4's issue messages for the schemas the routes use, as `validateBody` joins them:
//! `<path>: <message>`.
use liteplus_jsjson::{units, Json};

pub(crate) fn kind(v: Option<&Json>) -> &'static str {
    match v {
        None => "undefined",
        Some(Json::Null) => "null",
        Some(Json::Bool(_)) => "boolean",
        Some(Json::Num(_)) => "number",
        Some(Json::Str(_)) => "string",
        Some(Json::Arr(_)) => "array",
        Some(Json::Obj(_)) => "object",
    }
}

/// zod 4's `.min()`/`.max()` length checks: they run on anything with a numeric length, even after
/// the type check failed, and name the value's own kind.
pub(crate) fn length_issues(
    path: &str,
    v: &Json,
    min: Option<usize>,
    max: usize,
    out: &mut Vec<String>,
) {
    let (len, what, unit) = match v {
        Json::Str(t) => (t.len() as f64, "string", "characters"),
        Json::Arr(a) => (a.len() as f64, "array", "items"),
        Json::Obj(o) => match o.get(&units("length")) {
            Some(Json::Num(n)) => (*n, "unknown", ""),
            _ => return,
        },
        _ => return,
    };
    let say = |big: bool, n: usize| {
        let (word, op) = if big {
            ("Too big", "<=")
        } else {
            ("Too small", ">=")
        };
        if unit.is_empty() {
            format!("{path}: {word}: expected {what} to be {op}{n}")
        } else {
            format!("{path}: {word}: expected {what} to have {op}{n} {unit}")
        }
    };
    if let Some(min) = min.filter(|m| len < *m as f64) {
        out.push(say(false, min));
    }
    if len > max as f64 {
        out.push(say(true, max));
    }
}

pub(crate) fn expected(path: &str, want: &str, v: Option<&Json>) -> String {
    format!(
        "{path}: Invalid input: expected {want}, received {}",
        kind(v)
    )
}

/// `z.string().min?.max()`.
pub(crate) fn string(
    path: &str,
    v: Option<&Json>,
    min: Option<usize>,
    max: usize,
    out: &mut Vec<String>,
) {
    if !matches!(v, Some(Json::Str(_))) {
        out.push(expected(path, "string", v));
    }
    if let Some(v) = v {
        length_issues(path, v, min, max, out);
    }
}
