//! The prompt route's rules (`server/promptRouter.ts`, `promptSubmit.ts`, `src/lib/submitConfirm.ts`,
//! `terminalSend.ts`): what a prompt body may hold and zod's 400 for one it may not, the text as it is typed, which
//! bare commands open a picker, when an unconfirmed Enter is pressed again, and the request-key cache.
use std::collections::VecDeque;

use liteplus_jsjson::{stringify, units, Json, Object, Units};
use sha2::{Digest, Sha256};

use crate::zod;

/// `MAX_PROMPT_IMAGES`.
pub const MAX_PROMPT_IMAGES: usize = 10;
/// `MAX_PROMPT_TEXT`, in UTF-16 units.
pub const MAX_PROMPT_TEXT: usize = 65_536;
/// `MAX_HELD_PER_CARD`.
pub const MAX_HELD_PER_CARD: usize = 2;
/// `AGENT_START_WAIT_MS`, `AGENT_START_POLL_MS`.
pub const AGENT_START_WAIT_MS: f64 = 90_000.0;
pub const AGENT_START_POLL_MS: u64 = 500;
/// `INTERRUPT_WAIT_MS`, `INTERRUPT_CANCEL_GRACE_MS`, `PREVIOUS_PROMPT_WAIT_MS`, `SLASH_SETTLE_MS`,
/// `UNKNOWN_COMMAND_WAIT_MS`, `BUSY_PARK_CHECK_MS`, `BUSY_PARK_MAX_MS`.
pub const INTERRUPT_WAIT_MS: u64 = 10_000;
pub const INTERRUPT_CANCEL_GRACE_MS: f64 = 5_000.0;
pub const PREVIOUS_PROMPT_WAIT_MS: u64 = 90_000;
pub const SLASH_SETTLE_MS: f64 = 3_000.0;
pub const UNKNOWN_COMMAND_WAIT_MS: u64 = 1_500;
pub const UNKNOWN_WATCH_MAX_CHARS: usize = 16 * 1024;
pub const BUSY_PARK_CHECK_MS: u64 = 5_000;
pub const BUSY_PARK_MAX_MS: f64 = 15.0 * 60_000.0;
/// `PROMPT_KEY_TTL_MS`, `PROMPT_KEY_MAX`.
pub const PROMPT_KEY_TTL_MS: f64 = 5.0 * 60_000.0;
pub const PROMPT_KEY_MAX: usize = 1_000;
/// `MAX_PER_TERMINAL`: prompts in one terminal's line.
pub const MAX_PER_TERMINAL: usize = 2;
/// `SUBMIT_RETRY_AFTER_MS`, `SUBMIT_GIVE_UP_GRACE_MS`.
pub const SUBMIT_RETRY_AFTER_MS: [f64; 5] = [3_000.0, 8_000.0, 15_000.0, 30_000.0, 60_000.0];
pub const SUBMIT_GIVE_UP_GRACE_MS: f64 = 15_000.0;

const BARE_PICKER_COMMANDS: &[&str] = &[
    "model",
    "effort",
    "resume",
    "config",
    "settings",
    "permissions",
    "allowed-tools",
    "agents",
    "mcp",
    "hooks",
    "memory",
    "theme",
    "output-style",
    "add-dir",
    "login",
    "logout",
    "export",
    "status",
    "help",
    "doctor",
    "ide",
    "plugin",
    "plugins",
    "rewind",
    "terminal-setup",
    "privacy-settings",
    "install-github-app",
    "bashes",
    "usage",
    "context",
    "feedback",
    "bug",
    "approvals",
    "mention",
    "diff",
];

/// JS `\s`.
pub fn is_js_space(c: u16) -> bool {
    matches!(
        c,
        0x09..=0x0d | 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff
    )
}

/// JS `\s`, for a char.
fn js_space(c: char) -> bool {
    u16::try_from(u32::from(c)).is_ok_and(is_js_space)
}

/// `String.prototype.trim`.
pub fn trim(t: &[u16]) -> &[u16] {
    let start = t.iter().position(|c| !is_js_space(*c)).unwrap_or(t.len());
    let end = t
        .iter()
        .rposition(|c| !is_js_space(*c))
        .map_or(start, |e| e + 1);
    &t[start..end.max(start)]
}

/// `isBarePickerCommand`: `/name` alone, for a command that opens a picker.
pub fn is_bare_picker(text: &[u16]) -> bool {
    let t = String::from_utf16_lossy(trim(text));
    let Some(name) = t.strip_prefix('/') else {
        return false;
    };
    let mut chars = name.chars();
    let first_ok = chars.next().is_some_and(|c| c.is_ascii_alphabetic());
    let rest_ok = chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ':' | '-'));
    let lower = name.to_ascii_lowercase();
    first_ok && rest_ok && BARE_PICKER_COMMANDS.contains(&lower.as_str())
}

/// `cleanPromptText`: CRLF and CR to LF, control characters out (tab and LF kept), trailing white space off.
pub fn clean_text(text: &[u16]) -> Units {
    let mut out: Units = Vec::with_capacity(text.len());
    let mut i = 0;
    while i < text.len() {
        let c = text[i];
        if c == 0x0d {
            out.push(0x0a);
            if text.get(i + 1) == Some(&0x0a) {
                i += 1;
            }
        } else if !(c <= 0x08 || (0x0b..=0x1f).contains(&c) || (0x7f..=0x9f).contains(&c)) {
            out.push(c);
        }
        i += 1;
    }
    let end = out
        .iter()
        .rposition(|c| !is_js_space(*c))
        .map_or(0, |e| e + 1);
    out.truncate(end);
    out
}

/// `PROMPT_KEY_RE`.
pub fn is_key(key: &[u16]) -> bool {
    !key.is_empty()
        && key.iter().all(|c| {
            char::from_u32(u32::from(*c))
                .is_some_and(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
        })
}

/// `'now' | 'interrupt'`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Now,
    Interrupt,
}

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Mode::Now => "now",
            Mode::Interrupt => "interrupt",
        }
    }
}

/// A prompt body the schema took.
#[derive(Clone, Debug, PartialEq)]
pub struct PromptBody {
    pub text: Units,
    pub images: Vec<Units>,
    pub mode: Mode,
    pub key: Units,
}

/// `promptBodySchema.safeParse(req.body)`: the body, or the 400's `error` (`<path>: <message>; …`). A wrong type
/// stops zod before the `refine`; a failed length or pattern check does not.
pub fn parse_body(body: Option<&Json>) -> Result<PromptBody, String> {
    let Some(Json::Obj(o)) = body else {
        return Err(zod::expected("", "object", body));
    };
    let mut issues = Vec::new();
    let mut aborted = false;
    let field = |k: &str| o.get(&units(k));
    let text = match field("text") {
        None => Units::new(),
        Some(Json::Str(t)) => {
            let before = issues.len();
            zod::string("text", field("text"), None, MAX_PROMPT_TEXT, &mut issues);
            // Past its length the transform is not run: the refine sees the text as sent.
            match issues.len() == before {
                true => clean_text(t),
                false => t.clone(),
            }
        }
        Some(v) => {
            aborted = true;
            zod::string("text", Some(v), None, MAX_PROMPT_TEXT, &mut issues);
            Units::new()
        }
    };
    let images = match field("images") {
        None => Vec::new(),
        Some(v) => {
            let mut kept = Vec::new();
            match v {
                Json::Arr(items) => {
                    for (i, item) in items.iter().enumerate() {
                        aborted |= !matches!(item, Json::Str(_));
                        zod::string(&format!("images.{i}"), Some(item), None, 80, &mut issues);
                        if let Json::Str(t) = item {
                            kept.push(t.clone());
                        }
                    }
                }
                other => {
                    aborted = true;
                    issues.push(zod::expected("images", "array", Some(other)));
                }
            }
            zod::length_issues("images", v, None, MAX_PROMPT_IMAGES, &mut issues);
            kept
        }
    };
    let mode = match field("mode") {
        None => Mode::Now,
        Some(Json::Str(m)) if *m == units("now") => Mode::Now,
        Some(Json::Str(m)) if *m == units("interrupt") => Mode::Interrupt,
        Some(_) => {
            aborted = true;
            issues.push("mode: Invalid option: expected one of \"now\"|\"interrupt\"".into());
            Mode::Now
        }
    };
    let key = field("key");
    aborted |= !matches!(key, Some(Json::Str(_)));
    zod::string("key", key, Some(8), 64, &mut issues);
    if let Some(Json::Str(k)) = key {
        if !is_key(k) {
            issues.push("key: Letters, digits and . _ : - only".into());
        }
    }
    if !aborted && trim(&text).is_empty() && images.is_empty() {
        issues.push("text: Type a prompt".into());
    }
    if !issues.is_empty() {
        return Err(issues.join("; "));
    }
    let key = match key {
        Some(Json::Str(k)) => k.clone(),
        _ => Units::new(),
    };
    Ok(PromptBody {
        text,
        images,
        mode,
        key,
    })
}

fn sha256_hex(parts: Vec<Json>) -> String {
    let text = String::from_utf16_lossy(&stringify(&Json::Arr(parts)));
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn strings(list: &[Units]) -> Json {
    Json::Arr(list.iter().map(|t| Json::Str(t.clone())).collect())
}

/// `requestDigest`: the same request again, to the same terminal.
pub fn request_digest(terminal: &[u16], b: &PromptBody) -> String {
    sha256_hex(vec![
        Json::Str(terminal.to_vec()),
        Json::Str(b.text.clone()),
        strings(&b.images),
        Json::Str(units(b.mode.name())),
    ])
}

/// `contentDigestOf`: the same prompt, whatever terminal.
pub fn content_digest(b: &PromptBody) -> String {
    sha256_hex(vec![
        Json::Str(b.text.clone()),
        strings(&b.images),
        Json::Str(units(b.mode.name())),
    ])
}

/// `retriesElapsed`.
pub fn retries_elapsed(elapsed: f64) -> usize {
    SUBMIT_RETRY_AFTER_MS
        .iter()
        .filter(|a| **a <= elapsed)
        .count()
}

/// `mayConfirmSubmit(text, true)`: not a slash command.
pub fn may_confirm_submit(text: &[u16]) -> bool {
    let start = text
        .iter()
        .position(|c| !is_js_space(*c))
        .unwrap_or(text.len());
    text.get(start) != Some(&u16::from(b'/'))
}

/// `submitRetryDecision`'s answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Retry {
    Retry,
    Wait,
    Done,
    GiveUp,
}

/// `submitRetryDecision` with no activity marks and `autoEnter` on.
pub fn submit_retry_decision(
    enter_at: f64,
    attempts: usize,
    now: f64,
    status: &str,
    same_terminal: bool,
    user_cancelled: bool,
) -> Retry {
    if user_cancelled || !same_terminal || !matches!(status, "waiting" | "idle") {
        return Retry::Done;
    }
    let elapsed = now - enter_at;
    match SUBMIT_RETRY_AFTER_MS.get(attempts) {
        None => {
            let last = SUBMIT_RETRY_AFTER_MS[SUBMIT_RETRY_AFTER_MS.len() - 1];
            match elapsed >= last + SUBMIT_GIVE_UP_GRACE_MS {
                true => Retry::GiveUp,
                false => Retry::Wait,
            }
        }
        Some(due) if elapsed >= *due => Retry::Retry,
        Some(_) => Retry::Wait,
    }
}

/// `submitDelayFor`: how long after the text its Enter is pressed.
pub fn submit_delay_for(images: usize) -> u64 {
    match images {
        0 => 1_000,
        n => 2_500 + (n as u64 - 1) * 300,
    }
}

/// `unknownCommandNeedle`: what the CLI prints for an unknown `/name`, as the watch reads it.
pub fn unknown_command_needle(text: &str) -> Option<String> {
    let rest = text.trim_start_matches(js_space);
    let name = rest.strip_prefix('/')?;
    let name: String = name.chars().take_while(|c| !js_space(*c)).collect();
    (!name.is_empty()).then(|| format!("unknowncommand:/{}", name.to_lowercase()))
}

/// The watch's test: the output so far, its escapes and white space out, holds the needle.
pub fn output_says(raw: &str, needle: &str) -> bool {
    let plain = crate::screen::strip_ansi(raw);
    let squeezed: String = plain.chars().filter(|c| !js_space(*c)).collect();
    squeezed.to_lowercase().contains(needle)
}

/// `createPromptKeyCache`: answers by request key, the oldest dropped after five minutes or past a thousand.
pub struct KeyCache<T> {
    entries: VecDeque<(Units, T, f64)>,
    ttl: f64,
    max: usize,
}

impl<T> Default for KeyCache<T> {
    fn default() -> Self {
        Self {
            entries: VecDeque::new(),
            ttl: PROMPT_KEY_TTL_MS,
            max: PROMPT_KEY_MAX,
        }
    }
}

impl<T> KeyCache<T> {
    /// `createPromptKeyCache({ ttlMs, max })`.
    pub fn with_limits(ttl: f64, max: usize) -> Self {
        Self {
            entries: VecDeque::new(),
            ttl,
            max,
        }
    }

    fn prune(&mut self, now: f64) {
        while let Some((_, _, at)) = self.entries.front() {
            if now - at < self.ttl {
                break;
            }
            self.entries.pop_front();
        }
    }

    pub fn get(&mut self, key: &[u16], now: f64) -> Option<&mut T> {
        self.prune(now);
        self.entries
            .iter_mut()
            .find(|(k, _, _)| k == key)
            .map(|(_, v, _)| v)
    }

    pub fn set(&mut self, key: &[u16], value: T, now: f64) {
        self.prune(now);
        self.entries.retain(|(k, _, _)| k != key);
        self.entries.push_back((key.to_vec(), value, now));
        while self.entries.len() > self.max {
            self.entries.pop_front();
        }
    }
}

/// `refuse(res, status, code, error)`'s body.
pub fn refusal(code: &str, error: &str) -> Json {
    let mut o = Object::default();
    o.set(units("success"), Json::Bool(false));
    o.set(units("error"), Json::Str(units(error)));
    o.set(units("code"), Json::Str(units(code)));
    Json::Obj(o)
}

#[cfg(test)]
mod tests {
    use super::*;
    use liteplus_jsjson::parse;

    #[test]
    fn rules() {
        assert!(is_bare_picker(&units(" /Model ")) && !is_bare_picker(&units("/model x")));
        assert_eq!(clean_text(&units("a\r\nb\rc\u{7}\t \n")), units("a\nb\nc"));
        assert_eq!(
            parse_body(parse(&units(r#"{"key":"short"}"#)).as_ref()),
            Err(
                "key: Too small: expected string to have >=8 characters; text: Type a prompt"
                    .into()
            )
        );
        // A wrong type stops zod before the refine.
        assert_eq!(
            parse_body(parse(&units(r#"{"key":1}"#)).as_ref()),
            Err("key: Invalid input: expected string, received number".into())
        );
        assert_eq!(
            parse_body(parse(&units(r#"{"key":"abcdefgh"}"#)).as_ref()),
            Err("text: Type a prompt".into())
        );
        assert_eq!(
            submit_retry_decision(0.0, 5, 75_000.0, "idle", true, false),
            Retry::GiveUp
        );
        assert_eq!(submit_delay_for(3), 3_100);
        assert_eq!(
            unknown_command_needle("  /Foo bar").as_deref(),
            Some("unknowncommand:/foo")
        );
    }
}
