//! What a terminal's last output says about its agent: `isAgentBusyOutput` (`approvalDetector.ts`) and
//! `dialogClosedAndBusy` (`dialogCloseWatch.ts`). JS regexes without the `u` flag: `\b` and letter case
//! are ASCII, `\s` is JS's.
use std::sync::LazyLock;

use regex::Regex;

/// `getTerminalOutputTail`'s default.
pub const TAIL_BYTES: usize = 2048;

const SPACE: &str = r"[\t\n\x0b\x0c\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}]";

/// ASCII letters in either case, `~` for `\s*`.
fn loose(phrase: &str) -> String {
    phrase
        .chars()
        .map(|c| match c {
            '~' => format!("{SPACE}*"),
            'a'..='z' => format!("[{c}{}]", c.to_ascii_uppercase()),
            '?' => r"\?".into(),
            other => other.to_string(),
        })
        .collect()
}

/// `BUSY_SPINNER_RE`.
fn spinner() -> String {
    let part = |unit: &str| format!("(?:{SPACE}*[0-9]+{SPACE}*{})?", loose(unit));
    let cue = ["esc to interrupt", "thinking", "token"]
        .map(loose)
        .join("|");
    format!(
        r"\({}{}{SPACE}*[0-9]+{SPACE}*{}(?-u:\b)[^)\n]*?(?:{cue})",
        part("h"),
        part("m"),
        loose("s")
    )
}

/// A pattern that does not compile matches nothing (the tests below would fail).
struct Pattern(Option<Regex>);
impl Pattern {
    fn new(pattern: &str) -> Self {
        Self(Regex::new(pattern).ok())
    }
    fn last(&self, text: &str) -> Option<usize> {
        self.0.as_ref()?.find_iter(text).last().map(|m| m.start())
    }
    fn strip(&self, text: &str) -> String {
        match &self.0 {
            Some(r) => r.replace_all(text, "").into_owned(),
            None => text.into(),
        }
    }
}

static BUSY: LazyLock<Pattern> = LazyLock::new(|| Pattern::new(&spinner()));
static BUSY_CUE: LazyLock<Pattern> =
    LazyLock::new(|| Pattern::new(&format!("{}|{}", spinner(), loose("esc~to~interrupt"))));
static DIALOG: LazyLock<Pattern> = LazyLock::new(|| {
    Pattern::new(
        &[
            "do~you~want~to",
            "would~you~like~to",
            "esc~to~cancel",
            "enter~to~select",
            "enter~to~confirm",
            "allow~command?",
        ]
        .map(loose)
        .join("|"),
    )
});
static OSC: LazyLock<Pattern> =
    LazyLock::new(|| Pattern::new(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)"));
static CSI: LazyLock<Pattern> =
    LazyLock::new(|| Pattern::new(r"\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]"));
static SINGLE: LazyLock<Pattern> = LazyLock::new(|| Pattern::new(r"\x1b[\x40-\x5f]"));

/// `stripAnsi`.
pub fn strip_ansi(text: &str) -> String {
    let plain = SINGLE.strip(&CSI.strip(&OSC.strip(text)));
    let mut out = String::with_capacity(plain.len());
    let mut chars = plain.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\r' || chars.peek() == Some(&'\n') {
            out.push(c);
        }
    }
    out
}

/// The last `max` UTF-16 units; a pair cut in half becomes one replacement character.
fn tail(text: &str, max: usize) -> String {
    let all: Vec<u16> = text.encode_utf16().collect();
    String::from_utf16_lossy(&all[all.len().saturating_sub(max)..])
}

/// `isAgentBusyOutput`.
pub fn agent_busy(output: &str) -> bool {
    BUSY.last(&tail(&strip_ansi(output), 600)).is_some()
}

/// `dialogClosedAndBusy`: a busy cue drawn after the last dialog line.
pub fn dialog_closed_and_busy(output: &str) -> bool {
    let text = tail(&strip_ansi(output), 3000);
    BUSY_CUE.last(&text) > DIALOG.last(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn busy() {
        assert!(agent_busy(
            "x \x1b[1m(2m 44s · ↓ 6.8k Tokens · almost done)"
        ));
        assert!(!agent_busy("(2m 44s)"));
        assert!(!agent_busy(""));
        assert!(!agent_busy(&format!("(2s thinking){}", "y".repeat(600))));
    }

    #[test]
    fn dialogs() {
        assert!(dialog_closed_and_busy(
            "Doyouwanttoproceed? … esctointerrupt"
        ));
        assert!(!dialog_closed_and_busy("esc to interrupt … Esc to cancel"));
        assert!(!dialog_closed_and_busy("nothing"));
    }
}
