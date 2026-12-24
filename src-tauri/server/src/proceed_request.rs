//! `server/proceedRequest.ts` `asksForProceed` (does an answer end by asking for "proceed"?) and
//! `server/codexMemoryCitation.ts`. Regexes run on one char per UTF-16 unit, so lengths and limits
//! count what JavaScript counts; `\b`, `\w` and case folding are ASCII, as without the `u` flag.
use std::sync::LazyLock;

use liteplus_jsjson::{parse, units, Json, Units};
use regex::Regex;

use crate::launch_line::is_js_space;

/// `PROCEED_TAIL_CHARS`.
const TAIL: usize = 600;
/// What JavaScript's `\s` matches.
const SPACE: &str = r"[\t\n\x0b\x0c\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]";

/// `B` is `\b`, `S` is `\s`, `~s` is `\S` (JavaScript's), and letters are folded in ASCII only.
fn pattern(source: &str) -> Option<Regex> {
    let not_space = SPACE.replacen('[', "[^", 1);
    let mut out = String::new();
    let mut chars = source.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            'B' => out.push_str(r"(?-u:\b)"),
            'S' => out.push_str(SPACE),
            'N' => out.push_str(&not_space),
            'W' => out.push_str("[A-Za-z0-9_]"),
            c if c.is_ascii_lowercase() => {
                out.push('[');
                out.push(c);
                out.push(c.to_ascii_uppercase());
                out.push(']');
            }
            '\\' => {
                out.push('\\');
                out.extend(chars.next());
            }
            c => out.push(c),
        }
    }
    Regex::new(&out).ok()
}

static CODE_BLOCK: LazyLock<Option<Regex>> =
    LazyLock::new(|| Regex::new(r"(?s)```.*?(?:```|\z)").ok());
static QUOTED_CODE: LazyLock<Option<Regex>> =
    LazyLock::new(|| Regex::new(&format!(r"`[^`\n]*{SPACE}[^`\n]*`")).ok());
static NEGATED: LazyLock<Option<Regex>> =
    LazyLock::new(|| pattern(r"(?:Bno need to|Bdont|Bdo not|Bnever|Bnot)S+(?:W+S+){0,3}\z"));
static ASKS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"B(?:reply|say|type|send|answer|respond)(?:S+with)?S*[:：]?S*proceedB",
        r"B(?:reply|say|type|send)S+N+S+orS+proceedB",
        r"Bwait(?:ing)?S+forS+(?:your|my|a|an)?S*(?:explicitS+)?proceedB",
        r"B(?:shall|should)S+iS+proceedB[^?\n]{0,160}\?",
        r"B(?:want|like)S+meS+toS+proceedB[^?\n]{0,160}\?",
        r"BreadyS+toS+proceedB[^?\n]{0,160}\?",
        r"(?:回复|回覆|输入|輸入|发送|發送|键入)S*proceedB",
    ]
    .iter()
    .filter_map(|p| pattern(p))
    .collect()
});

/// One char per UTF-16 unit (a surrogate, which no pattern names, is U+FFFD).
fn unit_chars(text: &[u16]) -> String {
    text.iter()
        .map(|u| char::from_u32(u32::from(*u)).unwrap_or('\u{fffd}'))
        .collect()
}
fn last_chars(text: &str, n: usize) -> &str {
    let start = text.char_indices().rev().nth(n.saturating_sub(1));
    start.map_or(text, |(i, _)| &text[i..])
}

/// `asksForProceed`.
pub fn asks_for_proceed(text: &[u16]) -> bool {
    let (Some(block), Some(quoted), Some(negated)) =
        (CODE_BLOCK.as_ref(), QUOTED_CODE.as_ref(), NEGATED.as_ref())
    else {
        return false;
    };
    let text = unit_chars(text);
    let prose = block.replace_all(&text, " ");
    let prose: String = quoted
        .replace_all(&prose, " ")
        .chars()
        .filter(|c| !"*_`\"'“”‘’「」『』＂＇《》".contains(*c))
        .collect();
    let tail = last_chars(&prose, TAIL);
    ASKS.iter().any(|re| {
        re.find_iter(tail)
            .any(|m| !negated.is_match(last_chars(&tail[..m.start()], 40)))
    })
}

/// What Claude Code writes as a user entry without the user replying.
const HARNESS: [&str; 9] = [
    "<command-name",
    "<command-message",
    "<command-args",
    "<local-command-",
    "<system-reminder",
    "<task-notification",
    "<bash-input",
    "<bash-stdout",
    "<bash-stderr",
];

/// `lastAnswerAsksForProceed`: does the transcript end on an answer that asks, with nothing typed since?
pub fn last_answer_asks(lines: &[Units]) -> bool {
    let trimmed = |u: &[u16]| {
        let blank = |c: &u16| char::from_u32(u32::from(*c)).is_some_and(is_js_space);
        let start = u.iter().position(|c| !blank(c)).unwrap_or(u.len());
        let end = u.iter().rposition(|c| !blank(c)).map_or(start, |e| e + 1);
        u[start..end].to_vec()
    };
    for raw in lines.iter().rev() {
        let Some(Json::Obj(e)) = parse(&trimmed(raw)) else {
            continue;
        };
        let field = |k: &str| e.get(&units(k));
        let flag = |k: &str| field(k) == Some(&Json::Bool(true));
        if flag("isMeta") || flag("isSidechain") {
            continue;
        }
        let kind = |want: &str| field("type") == Some(&Json::Str(units(want)));
        let content = match field("message") {
            Some(Json::Obj(m)) => m.get(&units("content")),
            _ => None,
        };
        let is = |b: &Json, want: &str| matches!(b, Json::Obj(b) if b.get(&units("type")) == Some(&Json::Str(units(want))));
        let text_of = |b: &Json| match b {
            Json::Obj(b) => match b.get(&units("text")) {
                Some(Json::Str(t)) => Some(t.clone()),
                _ => None,
            },
            _ => None,
        };
        let blocks: &[Json] = match content {
            Some(Json::Arr(a)) => a,
            _ => &[],
        };
        let whole = match content {
            Some(Json::Str(t)) => Some(t.clone()),
            _ => None,
        };
        if kind("user") {
            if blocks
                .iter()
                .any(|b| is(b, "tool_result") || is(b, "image"))
            {
                return false;
            }
            let typed =
                whole.unwrap_or_else(|| blocks.iter().filter_map(text_of).flatten().collect());
            let typed = trimmed(&typed);
            let harness = HARNESS.iter().any(|lead| typed.starts_with(&units(lead)));
            if !typed.is_empty() && !harness {
                return false;
            }
        } else if kind("assistant") {
            if blocks.iter().any(|b| is(b, "tool_use")) {
                return false;
            }
            let said: Vec<Units> = match whole {
                Some(t) => vec![t],
                None => blocks
                    .iter()
                    .filter(|b| is(b, "text"))
                    .filter_map(text_of)
                    .collect(),
            };
            if !said.is_empty() {
                return asks_for_proceed(&said.join(&u16::from(b'\n')));
            }
        }
    }
    false
}

/// `stripCodexMemoryCitation`.
pub fn strip_codex_memory_citation(text: &[u16]) -> Units {
    let (open, close) = (units("<oai-mem-citation>"), units("</oai-mem-citation>"));
    let blank = |u: &u16| char::from_u32(u32::from(*u)).is_some_and(is_js_space);
    let Some(start) = text.windows(open.len()).rposition(|w| w == open) else {
        return text.to_vec();
    };
    if start > 0 && !blank(&text[start - 1]) {
        return text.to_vec();
    }
    let before = &text[..start];
    if String::from_utf16_lossy(before).matches("```").count() % 2 == 1 {
        return text.to_vec();
    }
    let after = text[start..].windows(close.len()).position(|w| w == close);
    if after.is_some_and(|i| !text[start + i + close.len()..].iter().all(blank)) {
        return text.to_vec();
    }
    let end = before.iter().rposition(|u| !blank(u)).map_or(0, |i| i + 1);
    before[..end].to_vec()
}
