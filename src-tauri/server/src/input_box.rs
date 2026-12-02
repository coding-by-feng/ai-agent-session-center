//! `inputBoxCapture.ts`: takes the text out of Claude's input box for the queue.
use std::sync::LazyLock;

use liteplus_jsjson::{units, Units};

use crate::launch_line::is_js_space;
use crate::screen::{tail, Pattern};
use crate::suggestion::{glyph, text_of, RULE, TOP_RULE};
use crate::text16::{lossy, trim, trim_end};
use crate::vt::Drawn;

const TYPED_CAP: usize = 16 * 1024;
const RIGHT_MARGIN: usize = 2;
const MAX_BOX_ROWS: usize = 60;
const MAX_FOOTER_ROWS: usize = 6;
const CTRL_U: &str = "\x15";
pub const CLEAR_SETTLE_MS: u64 = 400;
const SEND_PENDING_MS: f64 = 8_000.0;
const EXTENSIONS: [&str; 5] = ["png", "jpeg", "jpg", "gif", "webp"];

static PASTE: LazyLock<Pattern> = LazyLock::new(|| Pattern::new(r"\[Pasted text #[0-9]+[^\]]*\]"));
static IMAGE: LazyLock<Pattern> = LazyLock::new(|| Pattern::new(r"\[Image #[0-9]+[^\]]*\]"));
static IMAGE_RUN: LazyLock<Pattern> =
    LazyLock::new(|| Pattern::new(r"(?: ?\[Image #[0-9]+[^\]]*\])+ ?"));

#[derive(Clone, Debug, PartialEq)]
pub struct Reading {
    pub text: String,
    pub rows: usize,
}

struct BoxLine {
    text: Units,
    /// The text reaches the box's right edge.
    full: bool,
    width: usize,
}

fn cjk(unit: Option<&u16>) -> bool {
    unit.is_some_and(|u| {
        matches!(u, 0x3040..=0x30ff | 0x3400..=0x4dbf | 0x4e00..=0x9fff | 0xac00..=0xd7af | 0xff00..=0xffef)
    })
}

/// `joinRows`: a wrap and a line break look alike, so rows join with a space, but for a word cut in two.
fn join(lines: &[BoxLine]) -> Units {
    const SPACE: u16 = 0x20;
    let mut out: Units = Vec::new();
    let mut before: Option<(&BoxLine, &[u16])> = None;
    for line in lines {
        let text = trim(&line.text);
        if text.is_empty() {
            continue;
        }
        if let Some((prev, last)) = before {
            let last_word = last.rsplit(|u| *u == SPACE).next().map_or(0, <[u16]>::len);
            let first_word = text.split(|u| *u == SPACE).next().map_or(0, <[u16]>::len);
            let cut = prev.full && (last_word + first_word) as i64 > prev.width as i64;
            if !cut && !cjk(out.last()) && !cjk(text.first()) {
                out.push(SPACE);
            }
        }
        out.extend(text);
        before = Some((line, text));
    }
    out
}

/// `parseInputBox`: the live box at the bottom of the screen.
pub fn parse(rows: &[Vec<Drawn>]) -> Option<Reading> {
    let texts: Vec<String> = rows.iter().map(|r| text_of(r)).collect();
    let close = texts.iter().rposition(|t| RULE.is_match(t))?;
    if close < 2 {
        return None;
    }
    let blank = |t: &&String| t.trim_matches(is_js_space).is_empty();
    let footer: Vec<&String> = texts[close + 1..].iter().filter(|t| !blank(t)).collect();
    if footer.len() > MAX_FOOTER_ROWS || footer.iter().any(|t| glyph(t).is_some()) {
        return None;
    }
    let lowest = close.saturating_sub(MAX_BOX_ROWS + 2);
    let top = (lowest..close)
        .rev()
        .find(|at| TOP_RULE.is_match(&texts[*at]))?;
    if top == close - 1 {
        return None;
    }
    let glyph = glyph(&texts[top + 1])?;
    let lines: Vec<BoxLine> = rows[top + 1..close]
        .iter()
        .enumerate()
        .map(|(i, cells)| {
            let typed: String = cells
                .iter()
                .map(|c| if c.dim { " " } else { c.ch.as_str() })
                .collect();
            let typed = units(&typed);
            let reach = trim_end(&typed).len();
            let skip = if i == 0 { glyph.min(typed.len()) } else { 0 };
            BoxLine {
                full: reach + RIGHT_MARGIN >= cells.len(),
                width: cells.len().saturating_sub(glyph + RIGHT_MARGIN),
                text: typed[skip..].to_vec(),
            }
        })
        .collect();
    Some(Reading {
        text: lossy(&join(&lines)),
        rows: lines.len(),
    })
}

/// `clearKeysFor`.
pub fn clear_keys(rows: usize) -> String {
    CTRL_U.repeat(rows.max(1) * 2 + 2)
}

/// Why nothing was taken.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Refusal {
    NoTerminal,
    NoInputBox,
    NotAgent,
    SendInProgress,
    HasPaste,
    UnknownImage,
}

pub fn has_paste(text: &str) -> bool {
    PASTE.is_match(text)
}

/// The files behind the box's `[Image #N]`: none when they can't all be told.
pub fn images(text: &str, typed: Vec<String>) -> Option<Vec<String>> {
    let shown = IMAGE.count(text);
    if shown == 0 {
        return Some(Vec::new());
    }
    let paths: Vec<String> = typed
        .into_iter()
        .filter(|p| !text.contains(p.as_str()))
        .collect();
    (paths.len() == shown).then_some(paths)
}

pub fn without_images(text: &str) -> String {
    let text = IMAGE_RUN.replace(text, " ");
    text.trim_matches(is_js_space).into()
}

/// What was typed into one terminal: a send's text still without its Enter, and all since the last Enter.
#[derive(Default)]
pub struct Typed {
    send_at: Option<f64>,
    since_enter: String,
}

/// `BRACKETED_PASTE_RE` removed: an Enter inside a paste is one of its lines.
fn without_pastes(data: &str) -> String {
    const OPEN: &str = "\x1b[200~";
    const SHUT: &str = "\x1b[201~";
    let (mut out, mut rest) = (String::new(), data);
    while let Some((before, paste)) = rest.split_once(OPEN) {
        out += before;
        rest = paste.split_once(SHUT).map_or("", |(_, after)| after);
    }
    out + rest
}

/// An Enter that is not Alt+Enter and not inside a paste.
fn submits(data: &str) -> bool {
    let data = without_pastes(data);
    let mut enters = data.match_indices('\r');
    enters.any(|(at, _)| !data[..at].ends_with('\x1b'))
}

impl Typed {
    /// `noteTerminalWrite`.
    pub fn sent(&mut self, data: &str, now: f64) {
        if data.contains('\r') {
            self.send_at = None;
        } else if !data.starts_with('\x1b') && data.chars().any(|c| c > '\x1f' && c != '\x7f') {
            self.send_at = Some(now);
        }
    }

    /// `isSendPending`.
    pub fn sending(&self, now: f64) -> bool {
        self.send_at.is_some_and(|at| now - at < SEND_PENDING_MS)
    }

    /// `noteTypedInput`.
    pub fn typed(&mut self, data: &str) {
        if submits(data) {
            self.since_enter.clear();
            return;
        }
        self.since_enter.push_str(data);
        // A unit is at least a byte.
        if self.since_enter.len() > TYPED_CAP {
            self.since_enter = tail(&self.since_enter, TYPED_CAP);
        }
    }

    pub fn forget(&mut self) {
        self.since_enter.clear();
    }

    /// `typedImagePaths`: the image files under `roots` named since the last Enter, oldest first.
    pub fn images(&self, roots: &[&str]) -> Vec<String> {
        let (text, mut out, mut at) = (self.since_enter.as_str(), Vec::new(), 0);
        while at < text.len() {
            let rest = &text[at..];
            match roots.iter().find_map(|root| image_path(rest, root)) {
                Some(len) => {
                    out.push(rest[..len].into());
                    at += len;
                }
                None => at += rest.chars().next().map_or(1, char::len_utf8),
            }
        }
        out
    }
}

/// How long the image path is that `text` starts with, under `root`.
fn image_path(text: &str, root: &str) -> Option<usize> {
    let same = text.get(..root.len())?.eq_ignore_ascii_case(root);
    let rest = text[root.len()..]
        .strip_prefix(['/', '\\'])
        .filter(|_| same)?;
    let base = text.len() - rest.len();
    let end = rest
        .find(|c: char| is_js_space(c) || c <= '\x1f' || c == '\'' || c == '"')
        .unwrap_or(rest.len());
    let dots = rest.match_indices('.').map(|(dot, _)| dot + 1);
    // The extension's own letters come after a dot the name may reach.
    let found = dots.take_while(|from| from - 1 <= end).find_map(|from| {
        let ends = EXTENSIONS.iter().filter_map(|ext| {
            let to = from + ext.len();
            let named = rest.get(from..to)?.eq_ignore_ascii_case(ext);
            let next = rest[to..].chars().next();
            let goes_on = next.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.');
            (named && !goes_on).then_some(to)
        });
        ends.min()
    })?;
    Some(base + found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_box_is_cleared_with_ctrl_u_only_and_images_must_all_be_known() {
        assert_eq!(clear_keys(0), "\x15".repeat(4));
        assert_eq!(clear_keys(3), "\x15".repeat(8));
        assert!(has_paste("see [Pasted text #12 +3 lines] now") && !has_paste("[Pasted text]"));
        let typed = vec!["/q/a.png".to_string()];
        assert_eq!(
            images("look at [Image #1] please", typed.clone()),
            Some(typed.clone())
        );
        assert_eq!(images("[Image #1] and [Image #2]", typed.clone()), None);
        assert_eq!(images("no picture", Vec::new()), Some(Vec::new()));
        assert_eq!(
            without_images("look at [Image #1] please"),
            "look at please"
        );
    }

    #[test]
    fn typed_paths_last_until_an_enter_and_a_send_until_its_enter() {
        let mut t = Typed::default();
        t.typed("/q/a.png then /q/b.gif ");
        assert_eq!(t.images(&["/q"]), ["/q/a.png", "/q/b.gif"]);
        assert!(t.images(&["/other"]).is_empty());
        t.typed("\r");
        assert!(t.images(&["/q"]).is_empty());
        t.sent("half a send", 0.0);
        assert!(t.sending(100.0));
        t.sent("\r", 200.0);
        assert!(!t.sending(300.0));
    }
}
