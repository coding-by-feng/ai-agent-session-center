//! The Rust port of `server/interruptionDetector.ts` (with `stripAnsi` from `src/lib/ansi.ts`).
//!
//! Text is handled as UTF-16 units, as JS indexes it: a tail slice can cut a surrogate pair, and
//! the matched line goes back exactly as it was. The regexes keep each JS flag set: the first
//! (`/iu`) folds case by Unicode, so `ſ` and the Kelvin sign are word characters; the others
//! (`/i`) fold ASCII only, and their `\b` and `\d` are ASCII.

#![forbid(unsafe_code)]

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use regex::Regex;
use serde_json::{Map, Value};

const MAX_FAULT_LINE: usize = 200;
const CARRY_UNITS: usize = 512;
const MAX_SCAN_UNITS: usize = 8192;
const DEDUPE_MS: f64 = 60_000.0;
const ESC: u16 = 0x1B;

/// JS `\s` (and what `trim` strips).
const JS_SPACE: &str = r"[\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";

/// The four JS patterns, most specific first.
static FAULT_PATTERNS: LazyLock<Vec<(&'static str, Regex)>> = LazyLock::new(|| {
    let b = r"(?-u:\b)";
    let usage = r"(?i)^[^\p{L}\p{N}]{0,6}(?:You(?:['’]ve| have) hit your (?:[A-Za-z0-9_-]+ ){0,2}limit(?:$|[^A-Za-z0-9_])|Claude (?:AI )?usage limit reached)";
    let rate = format!(
        r"{b}(?:(?i-u:rate[ _-]?limit(?:ed|ing)?|too many requests|usage limit reached)|(?i-u:api error:?){JS_SPACE}*429){b}"
    );
    let api = format!(
        r"{b}(?i-u:api error:?){JS_SPACE}*5[0-9][0-9]{b}|{b}(?i-u:overloaded|internal server error|service unavailable){b}"
    );
    let network = format!(
        r"{b}(?i-u:connection error|connection reset|connection refused|fetch failed|socket hang up|network error|econnreset|econnrefused|etimedout|enotfound|eai_again){b}"
    );
    [
        ("usage_limit", usage.to_string()),
        ("rate_limit", rate),
        ("api_error", api),
        ("network", network),
    ]
    .into_iter()
    .filter_map(|(kind, re)| Regex::new(&re).ok().map(|re| (kind, re)))
    .collect()
});

/// Per-terminal scan state: the carried tail, and the last reported banner and when.
struct State {
    carry: Vec<u16>,
    last_sig: Vec<u16>,
    last_at: f64,
}

static STATES: LazyLock<Mutex<HashMap<String, State>>> = LazyLock::new(Default::default);

fn is_space(c: u16) -> bool {
    matches!(c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A)
        || matches!(c, 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

fn trim(u: &[u16]) -> &[u16] {
    let keep = |c: &u16| !is_space(*c);
    let start = u.iter().position(keep).unwrap_or(u.len());
    let end = u.iter().rposition(keep).map_or(start, |e| e + 1);
    &u[start..end]
}

fn tail(u: &[u16], n: usize) -> &[u16] {
    &u[u.len().saturating_sub(n)..]
}

/// One `String.prototype.replace(re, '')` pass: `matched(u, i)` is the end of a match at `i`.
fn remove(u: &[u16], matched: impl Fn(&[u16], usize) -> Option<usize>) -> Vec<u16> {
    let (mut out, mut i) = (Vec::with_capacity(u.len()), 0);
    while i < u.len() {
        match matched(u, i) {
            Some(end) => i = end,
            None => {
                out.push(u[i]);
                i += 1;
            }
        }
    }
    out
}

fn in_range(u: &[u16], i: usize, lo: u16, hi: u16) -> bool {
    u.get(i).is_some_and(|c| (lo..=hi).contains(c))
}

/// `stripAnsi`: OSC, then CSI, then single-character escapes, then lone carriage returns.
fn strip_ansi(input: &[u16]) -> Vec<u16> {
    let osc = remove(input, |u, i| {
        if u[i] != ESC || u.get(i + 1) != Some(&u16::from(b']')) {
            return None;
        }
        let j = (i + 2..u.len()).find(|&j| u[j] == 0x07 || u[j] == ESC)?;
        match u[j] {
            0x07 => Some(j + 1),
            _ => (u.get(j + 1) == Some(&u16::from(b'\\'))).then_some(j + 2),
        }
    });
    let csi = remove(&osc, |u, i| {
        if u[i] != ESC || u.get(i + 1) != Some(&u16::from(b'[')) {
            return None;
        }
        let mut j = i + 2;
        while in_range(u, j, 0x30, 0x3F) {
            j += 1;
        }
        while in_range(u, j, 0x20, 0x2F) {
            j += 1;
        }
        in_range(u, j, 0x40, 0x7E).then_some(j + 1)
    });
    let single = remove(&csi, |u, i| {
        (u[i] == ESC && in_range(u, i + 1, 0x40, 0x5F)).then_some(i + 2)
    });
    let lf = u16::from(b'\n');
    remove(&single, |u, i| {
        (u[i] == u16::from(b'\r') && u.get(i + 1) != Some(&lf)).then_some(i + 1)
    })
}

/// The newest banner in `text`: its kind and its line (trimmed, as UTF-16 units).
fn match_units(text: &[u16]) -> Option<(&'static str, Vec<u16>)> {
    let stripped = strip_ansi(tail(text, MAX_SCAN_UNITS));
    for raw in stripped.split(|c| *c == u16::from(b'\n')).rev() {
        let raw = raw.strip_suffix(&[u16::from(b'\r')]).unwrap_or(raw);
        let line = trim(raw);
        if line.is_empty() || line.len() > MAX_FAULT_LINE {
            continue;
        }
        // A lone surrogate reads as U+FFFD: like it, not a letter, digit, word character or space.
        let text = String::from_utf16_lossy(line);
        if let Some((kind, _)) = FAULT_PATTERNS.iter().find(|(_, re)| re.is_match(&text)) {
            return Some((kind, line.to_vec()));
        }
    }
    None
}

fn fault_value(kind: &str, line: &[u16]) -> Value {
    let mut m = Map::new();
    m.insert("kind".into(), Value::String(kind.into()));
    m.insert("line".into(), crate::js::utf16_string(line));
    Value::Object(m)
}

/// Port of `matchFault` (`server/interruptionDetector.ts:50`).
pub fn match_fault(text: Value) -> Result<Option<serde_json::Value>, String> {
    let units = crate::js::string_units(&text).unwrap_or_default();
    Ok(match_units(&units).map(|(kind, line)| fault_value(kind, &line)))
}

fn now_ms() -> f64 {
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    since.map_or(0.0, |d| d.as_millis() as f64)
}

/// Port of `scanChunk` (`server/interruptionDetector.ts:77`).
pub fn scan_chunk(
    terminal_id: String,
    chunk: Value,
    now: Option<f64>,
) -> Result<Option<serde_json::Value>, String> {
    let chunk = crate::js::string_units(&chunk).unwrap_or_default();
    if chunk.is_empty() {
        return Ok(None);
    }
    let now = now.unwrap_or_else(now_ms);
    let mut states = STATES
        .lock()
        .map_err(|_| "Error: detector state poisoned".to_string())?;
    let prev = states.remove(&terminal_id);
    let mut text = prev.as_ref().map(|p| p.carry.clone()).unwrap_or_default();
    text.extend(chunk);
    let carry = tail(&text, CARRY_UNITS).to_vec();
    let (last_sig, last_at) = prev.map_or((Vec::new(), 0.0), |p| (p.last_sig, p.last_at));
    let Some((kind, line)) = match_units(&text) else {
        states.insert(
            terminal_id,
            State {
                carry,
                last_sig,
                last_at,
            },
        );
        return Ok(None);
    };
    let mut sig: Vec<u16> = format!("{kind}:").encode_utf16().collect();
    sig.extend(&line);
    if sig == last_sig && now - last_at < DEDUPE_MS {
        states.insert(
            terminal_id,
            State {
                carry,
                last_sig: sig,
                last_at,
            },
        );
        return Ok(None);
    }
    states.insert(
        terminal_id,
        State {
            carry: Vec::new(),
            last_sig: sig,
            last_at: now,
        },
    );
    Ok(Some(fault_value(kind, &line)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(text: &str) -> Option<String> {
        match_fault(text.into())
            .unwrap()
            .map(|v| v["kind"].as_str().unwrap_or("").to_string())
    }

    #[test]
    fn classifies_banners() {
        assert_eq!(
            kind("  ⎿  API Error: 529 overloaded").as_deref(),
            Some("api_error")
        );
        assert_eq!(
            kind("API Error: 429 rate limited").as_deref(),
            Some("rate_limit")
        );
        assert_eq!(
            kind("■ You've hit your usage limit. Try again in 2 days").as_deref(),
            Some("usage_limit")
        );
        assert_eq!(kind("fetch failed\r\n").as_deref(), Some("network"));
        assert_eq!(
            kind("\x1b[31mECONNRESET\x1b[0m").as_deref(),
            Some("network")
        );
        assert_eq!(kind("the agent wrote: You've hit your limit"), None);
        assert_eq!(kind("all good"), None);
    }

    #[test]
    fn keeps_each_flag_set() {
        // `/i` without `u`: the Kelvin sign is not `k`, and non-ASCII letters are not word characters.
        assert_eq!(kind("socket hang up\u{212A}").as_deref(), Some("network"));
        assert_eq!(kind("é\u{212A}ECONNRESET"), kind("é ECONNRESET"));
        // `/iu`: the long s folds to `s`, and a Kelvin sign after `limit` is a word character.
        assert_eq!(kind("You've hit your weekly limit\u{212A}"), None);
    }

    #[test]
    fn reports_a_banner_once() {
        let id = "test-term".to_string();
        let first = scan_chunk(id.clone(), "API Error: 500\n".into(), Some(1_000.0)).unwrap();
        assert!(first.is_some());
        let again = scan_chunk(id.clone(), "API Error: 500\n".into(), Some(2_000.0)).unwrap();
        assert!(again.is_none());
        let later = scan_chunk(id, "API Error: 500\n".into(), Some(70_000.0)).unwrap();
        assert!(later.is_some());
    }
}
