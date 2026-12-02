//! `promptSuggestionCapture.ts` and `claudeInputBoxRules.ts`: Claude's suggested next prompt, drawn dim in its
//! input box after a turn, and how that box is drawn.
use std::sync::LazyLock;

use liteplus_jsjson::{units, Json, Object, Units};

use crate::launch_line::is_js_space;
use crate::screen::{Pattern, SPACE};
use crate::text16::{after, one_line, put};
use crate::vt::Drawn;

const WATCH_MS: f64 = 10_000.0;
pub const SETTLE_MS: f64 = 600.0;
const RECENT_DIM_MS: f64 = 5_000.0;
const CAP: usize = 500;
const MAX_BOX_ROWS: usize = 6;

/// `RULE_RE`.
pub(crate) static RULE: LazyLock<Pattern> =
    LazyLock::new(|| Pattern::new(&format!("^{SPACE}*─{{10,}}{SPACE}*$")));
/// `TOP_RULE_RE`: plain, or with the session's name at its right end.
pub(crate) static TOP_RULE: LazyLock<Pattern> = LazyLock::new(|| {
    let dark = format!("[^{}", &SPACE[1..]);
    let dot = r"[^\n\r\u{2028}\u{2029}]";
    Pattern::new(&format!(
        "^(?:{SPACE}*─{{10,}}{SPACE}*|{SPACE}*─*{SPACE}+{dark}{dot}*{SPACE}─{SPACE}*)$"
    ))
});
static PROMPT: LazyLock<Pattern> =
    LazyLock::new(|| Pattern::new(&format!("^{SPACE}*[❯>]{SPACE}?")));
static DIM: LazyLock<Pattern> =
    LazyLock::new(|| Pattern::new(r"\x1b\[(?:[0-9;]*;)?2(?:;[0-9;]*)?m"));
const HINTS: [&str; 4] = [
    "Press up to ",
    "Message @",
    "Try \"",
    "Showing fewer prompt suggestions",
];

pub fn text_of(cells: &[Drawn]) -> String {
    cells.iter().map(|c| c.ch.as_str()).collect()
}

/// The prompt glyph that starts the box's first row, in UTF-16 units.
pub fn glyph(row: &str) -> Option<usize> {
    PROMPT.first(row).map(|(g, _)| g.encode_utf16().count())
}

/// `parseSuggestionScreen`.
pub fn parse(rows: &[Vec<Drawn>]) -> Option<Units> {
    let texts: Vec<String> = rows.iter().map(|r| text_of(r)).collect();
    let (at, glyph) = (1..rows.len()).rev().find_map(|i| {
        let glyph = glyph(&texts[i])?;
        TOP_RULE.is_match(&texts[i - 1]).then_some((i, glyph))
    })?;
    let below =
        (at + 1..rows.len().min(at + MAX_BOX_ROWS + 1)).take_while(|j| !RULE.is_match(&texts[*j]));
    let gap = Drawn {
        ch: " ".into(),
        dim: true,
    };
    let mut drawn: Vec<&Drawn> = rows[at].iter().skip(glyph).collect();
    for j in below {
        drawn.push(&gap);
        drawn.extend(&rows[j]);
    }
    let blank = |c: &Drawn| c.ch.trim_matches(is_js_space).is_empty();
    if drawn.iter().any(|c| !blank(c) && !c.dim) {
        return None;
    }
    let text: String = drawn.iter().map(|c| c.ch.as_str()).collect();
    let text = String::from_utf16_lossy(&one_line(&units(&text)));
    if text.is_empty() || HINTS.iter().any(|h| text.starts_with(h)) {
        return None;
    }
    let mut text = units(&text);
    text.truncate(CAP);
    Some(text)
}

/// How many of the first units are one mouse report (SGR, or X10's three units after `ESC [ M`).
fn mouse_report(t: &[u16]) -> Option<usize> {
    if let Some(sgr) = after(t, "\x1b[<") {
        let text = sgr.split(|u| [0x4d, 0x6d].contains(u)).next()?;
        let digits = |n: &[u16]| !n.is_empty() && n.iter().all(|u| (0x30..=0x39).contains(u));
        let numbers: Vec<&[u16]> = text.split(|u| *u == 0x3b).collect();
        let whole = numbers.len() == 3 && numbers.into_iter().all(digits);
        return (whole && text.len() < sgr.len()).then_some(text.len() + 4);
    }
    (after(t, "\x1b[M")?.len() >= 3).then_some(6)
}

/// `isTypingInput`: more than mouse reports.
pub fn is_typing(data: &str) -> bool {
    let data = units(data);
    let mut rest = &data[..];
    while let Some(len) = mouse_report(rest) {
        rest = &rest[len..];
    }
    !rest.is_empty()
}

/// One terminal's watch. The caller keeps the timer, which it drops with the watch.
#[derive(Default)]
pub struct Watch {
    until: Option<f64>,
    last_dim: Option<f64>,
    /// Which arming this is: a look begun for an older one is void.
    pub turn: u64,
}

impl Watch {
    /// `armSuggestionWatch`: whether to look at the screen once it settles.
    pub fn arm(&mut self, now: f64) -> bool {
        self.disarm();
        self.until = Some(now + WATCH_MS);
        self.last_dim.is_some_and(|at| now - at <= RECENT_DIM_MS)
    }

    /// `noteSuggestionChunk`: the same, for output.
    pub fn note(&mut self, chunk: &str, now: f64) -> bool {
        if !DIM.is_match(chunk) {
            return false;
        }
        self.last_dim = Some(now);
        match self.until {
            Some(until) if now > until => {
                self.disarm();
                false
            }
            until => until.is_some(),
        }
    }

    pub fn disarm(&mut self) {
        self.until = None;
        self.turn += 1;
    }

    /// A look begun in `turn` found a suggestion: is it still wanted? The watch ends with it.
    pub fn found(&mut self, turn: u64) -> bool {
        let wanted = self.until.is_some() && self.turn == turn;
        if wanted {
            self.disarm();
        }
        wanted
    }
}

/// A card's `promptSuggestion`.
pub fn card(text: Units, now: f64) -> Json {
    let mut o = Object::default();
    put(&mut o, "text", Json::Str(text));
    put(&mut o, "at", Json::Num(now));
    Json::Obj(o)
}

#[cfg(test)]
mod tests {
    use super::is_typing;

    #[test]
    fn a_mouse_report_is_no_typing() {
        assert!(!is_typing("\x1b[<0;10;5M"));
        assert!(!is_typing(""));
        assert!(is_typing("x"));
        assert!(is_typing("\x1b[<0;10;5Mx"));
    }
}
