//! `interruptionDetector.ts`: the API, rate-limit and network failures an agent CLI prints when a turn dies. The
//! hooks never say so: the turn ends as a finished one does.
use std::sync::LazyLock;

use liteplus_jsjson::{units, Json, Object};

use crate::launch_line::is_js_space;
use crate::screen::{loose, strip_ansi, tail, Pattern, SPACE};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    UsageLimit,
    RateLimit,
    ApiError,
    Network,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::UsageLimit => "usage_limit",
            Kind::RateLimit => "rate_limit",
            Kind::ApiError => "api_error",
            Kind::Network => "network",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Fault {
    pub kind: Kind,
    pub line: String,
}

const MAX_LINE: usize = 200;
const CARRY: usize = 512;
const MAX_SCAN: usize = 8192;
const DEDUPE_MS: f64 = 60_000.0;

/// One of `phrases` between ASCII word boundaries, letters in either case.
fn phrase(phrases: &[&str]) -> Pattern {
    let any: Vec<String> = phrases.iter().map(|p| loose(p)).collect();
    Pattern::new(&format!(r"(?-u:\b)(?:{})(?-u:\b)", any.join("|")))
}

/// The plan's limit, at the start of the line. `u` and `i` together: ſ and K are word characters.
static USAGE_LIMIT: LazyLock<Pattern> = LazyLock::new(|| {
    Pattern::new(
        r"^(?i:[^\p{L}\p{N}]{0,6}(?:You(?:['’]ve| have) hit your (?:[0-9A-Za-z_ſK-]+ ){0,2}limit(?:[^0-9A-Za-z_ſK]|$)|Claude (?:AI )?usage limit reached))",
    )
});
static RATE_LIMIT: LazyLock<Pattern> = LazyLock::new(|| {
    let error = format!("{}:?{SPACE}*429", loose("api error"));
    let rate = format!(
        "{}[ _-]?{}(?:{}|{})?",
        loose("rate"),
        loose("limit"),
        loose("ed"),
        loose("ing")
    );
    let rest = [
        loose("too many requests"),
        error,
        loose("usage limit reached"),
    ]
    .join("|");
    Pattern::new(&format!(r"(?-u:\b)(?:{rate}|{rest})(?-u:\b)"))
});
static API_ERROR: LazyLock<Pattern> = LazyLock::new(|| {
    let error = format!("{}:?{SPACE}*5[0-9][0-9]", loose("api error"));
    let rest = ["overloaded", "internal server error", "service unavailable"].map(loose);
    let rest = rest.join("|");
    Pattern::new(&format!(r"(?-u:\b)(?:{error}|{rest})(?-u:\b)"))
});
static NETWORK: LazyLock<Pattern> = LazyLock::new(|| {
    phrase(&[
        "connection error",
        "connection reset",
        "connection refused",
        "fetch failed",
        "socket hang up",
        "network error",
        "econnreset",
        "econnrefused",
        "etimedout",
        "enotfound",
        "eai_again",
    ])
});

/// `matchFault`: the newest failure line of `text`.
pub fn match_fault(text: &str) -> Option<Fault> {
    let plain = match text.len() > MAX_SCAN {
        true => strip_ansi(&tail(text, MAX_SCAN)),
        false => strip_ansi(text),
    };
    let kinds = [
        (Kind::UsageLimit, &USAGE_LIMIT),
        (Kind::RateLimit, &RATE_LIMIT),
        (Kind::ApiError, &API_ERROR),
        (Kind::Network, &NETWORK),
    ];
    plain.rsplit('\n').find_map(|line| {
        let line = line.trim_matches(is_js_space);
        if line.is_empty() || line.encode_utf16().count() > MAX_LINE {
            return None;
        }
        let (kind, _) = kinds.iter().find(|(_, p)| p.is_match(line))?;
        Some(Fault {
            kind: *kind,
            line: line.into(),
        })
    })
}

/// One terminal's scan.
#[derive(Default)]
pub struct Detector {
    carry: String,
    last: Option<(Fault, f64)>,
}

impl Detector {
    /// `scanChunk`: a failure not reported before.
    pub fn scan(&mut self, chunk: &str, now: f64) -> Option<Fault> {
        if chunk.is_empty() {
            return None;
        }
        let text = std::mem::take(&mut self.carry) + chunk;
        let found = match_fault(&text);
        let known = |f: &Fault| {
            let same = self.last.as_ref().filter(|(last, _)| last == f);
            same.is_some_and(|(_, at)| now - at < DEDUPE_MS)
        };
        match found {
            Some(fault) if !known(&fault) => {
                self.last = Some((fault.clone(), now));
                Some(fault)
            }
            _ => {
                self.carry = tail(&text, CARRY);
                None
            }
        }
    }
}

/// A card's `interruption`.
pub fn card(fault: &Fault, now: f64) -> Json {
    let mut o = Object::default();
    o.set(units("kind"), Json::Str(units(fault.kind.name())));
    o.set(units("line"), Json::Str(units(&fault.line)));
    o.set(units("detectedAt"), Json::Num(now));
    Json::Obj(o)
}

#[cfg(test)]
mod tests {
    use super::{match_fault, Detector, Kind};

    #[test]
    fn a_failure_is_told_once_a_minute_and_a_long_line_is_none() {
        let found = match_fault("\r\n  ⎿  Rate limited, retrying\r\n").unwrap();
        assert!(found.kind == Kind::RateLimit && found.line == "⎿  Rate limited, retrying");
        assert!(match_fault(&format!("{} API Error: 500", "x".repeat(201))).is_none());
        let mut d = Detector::default();
        assert!(d.scan("\r\nAPI Error: 529 x\r\n", 0.0).is_some());
        assert!(d.scan("\r\nAPI Error: 529 x\r\n", 59_999.0).is_none());
        assert!(d.scan("\r\nAPI Error: 529 x\r\n", 60_000.0).is_some());
        // Split over two chunks, it is still read.
        let mut d = Detector::default();
        assert!(d.scan("\r\nAPI Er", 0.0).is_none());
        assert_eq!(
            d.scan("ror: 503 gone\r\n", 1.0).unwrap().line,
            "API Error: 503 gone"
        );
    }
}
