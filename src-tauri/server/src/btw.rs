//! `btwCapture.ts`: a `/btw` question and its answer, read off the screen. Claude writes neither anywhere.
use std::sync::LazyLock;

use liteplus_jsjson::{units, Json, Object, Units};

use crate::launch_line::is_js_space;
use crate::screen::{strip_ansi, tail, Pattern, SPACE};
use crate::text16::{field, obj, put, str};

const SETTLE_MS: f64 = 700.0;
const MAX_WAIT_MS: f64 = 2500.0;
const MIN_GAP_MS: f64 = 2000.0;
const CARRY: usize = 256;
pub const QUESTION_CAP: usize = 1024;
pub const ANSWER_CAP: usize = 8 * 1024;
const KEEP: usize = 5;

/// `.`: anything but a line terminator.
const DOT: &str = r"[^\n\r\u{2028}\u{2029}]";

static FOOTER: LazyLock<Pattern> = LazyLock::new(|| {
    Pattern::new(&format!(
        r"c to copy(?-u:\b){DOT}*(?-u:\b)f to fork(?-u:\b)"
    ))
});
static QUESTION: LazyLock<Pattern> = LazyLock::new(|| {
    let text = format!("[^{}{DOT}*", &SPACE[1..]);
    Pattern::new(&format!("^{SPACE}*/btw{SPACE}+({text})$"))
});
static LEAD_GLYPH: LazyLock<Pattern> =
    LazyLock::new(|| Pattern::new(&format!("^[⏺●◻◼○•✻]{SPACE}*")));

fn indent(line: &str) -> usize {
    line.len() - line.trim_start_matches(' ').len()
}

/// `parseBtwScreen`.
pub fn parse(lines: &[String]) -> Option<(String, String)> {
    let footer = lines.iter().rposition(|l| FOOTER.is_match(l))?;
    let start = lines[..footer].iter().rposition(|l| QUESTION.is_match(l))?;
    let (_, question) = QUESTION.first(&lines[start])?;
    let question = question.trim_matches(is_js_space);
    let blank = |l: &&str| l.is_empty();
    let body: Vec<&str> = lines[start + 1..footer]
        .iter()
        .map(|l| l.trim_end_matches(is_js_space))
        .collect();
    let from = body.iter().position(|l| !blank(l))?;
    let to = body.iter().rposition(|l| !blank(l))?;
    let (first, rest) = body[from..=to].split_first()?;
    if question.is_empty() {
        return None;
    }
    let first = first.trim_start_matches(is_js_space);
    let first = LEAD_GLYPH
        .first(first)
        .map_or(first, |(g, _)| &first[g.len()..]);
    let written = rest.iter().filter(|l| !blank(l));
    let dedent = written.map(|l| indent(l)).min().unwrap_or(0);
    let rest = rest.iter().map(|l| &l[dedent.min(indent(l))..]);
    let answer: Vec<&str> = std::iter::once(first).chain(rest).collect();
    let answer = answer.join("\n");
    let answer = answer.trim_matches(is_js_space);
    (!answer.is_empty()).then(|| (question.into(), answer.into()))
}

fn cut(text: &str, max: usize) -> Units {
    let mut text = units(text);
    text.truncate(max);
    text
}

/// What one terminal's `/btw` panel is being watched for. The caller keeps the timer.
#[derive(Default)]
pub struct Watch {
    carry: String,
    first_footer_at: f64,
    last_capture_at: f64,
    last: Option<(Units, Units)>,
}

impl Watch {
    /// `noteBtwChunk`: in how many milliseconds to look at the screen, replacing any look to come.
    pub fn note(&mut self, chunk: &str, now: f64) -> Option<f64> {
        if chunk.is_empty() {
            return None;
        }
        let text = std::mem::take(&mut self.carry) + &strip_ansi(chunk);
        self.carry = tail(&text, CARRY);
        if self.first_footer_at == 0.0 {
            if !FOOTER.is_match(&text) {
                return None;
            }
            self.first_footer_at = now;
        }
        let gap = (self.last_capture_at + MIN_GAP_MS - now).max(0.0);
        let settle = SETTLE_MS.min((MAX_WAIT_MS - (now - self.first_footer_at)).max(0.0));
        Some(gap.max(settle))
    }

    /// The look itself begins.
    pub fn looking(&mut self, now: f64) {
        (self.first_footer_at, self.last_capture_at) = (0.0, now);
    }

    /// What the screen showed, when it is not what it showed before.
    pub fn saw(&mut self, screen: &[String]) -> Option<(Units, Units)> {
        let (question, answer) = parse(screen)?;
        let found = (cut(&question, QUESTION_CAP), cut(&answer, ANSWER_CAP));
        if self.last.as_ref() == Some(&found) {
            return None;
        }
        self.last = Some(found.clone());
        Some(found)
    }
}

/// `withBtwAnswer`: the card's `btwAnswers` with this one.
pub fn with_answer(list: Option<&Json>, question: Units, answer: Units, now: f64) -> Json {
    let mut list = match list {
        Some(Json::Arr(a)) => a.clone(),
        _ => Vec::new(),
    };
    let head = |t: &[u16]| t[..t.len().min(64)].to_vec();
    let last = list.last().and_then(obj);
    let grown = last.filter(|o| {
        let before = str(o, "answer");
        str(o, "question") == question
            && (answer.starts_with(&head(before)) || before.starts_with(&head(&answer)))
    });
    let at = grown.map(|o| field(o, "at").cloned());
    if at.is_some() {
        list.pop();
    }
    let mut o = Object::default();
    put(&mut o, "question", Json::Str(question));
    put(&mut o, "answer", Json::Str(answer));
    match at {
        Some(Some(at)) => put(&mut o, "at", at),
        Some(None) => {}
        None => put(&mut o, "at", Json::Num(now)),
    }
    list.push(Json::Obj(o));
    list.drain(..list.len().saturating_sub(KEEP));
    Json::Arr(list)
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn the_question_and_answer_of_a_panel() {
        let lines: Vec<String> = [
            "  /btw why is it so?",
            "",
            "    ⏺ Because it is.",
            "    Second  line",
            "",
            "  ↑/↓ to scroll · c to copy · f to fork · Esc to close",
        ]
        .map(String::from)
        .to_vec();
        let (q, a) = parse(&lines).unwrap();
        assert_eq!(
            (q.as_str(), a.as_str()),
            ("why is it so?", "Because it is.\nSecond  line")
        );
        assert!(parse(&lines[..5]).is_none());
    }
}
