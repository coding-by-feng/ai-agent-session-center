//! Which sessions may sleep (`server/sessionSleep.ts`) and which are worth closing
//! (`server/closeSuggestions.ts`). Nothing here stops or changes a session.
use std::sync::LazyLock;

use liteplus_jsjson::{units, Json, Object, Units};
use regex::Regex;

use crate::launch_line::js_trim;
use crate::session_store::{field, num, obj, s, text, truthy};

/// `SLEEP_CHOICES`: minutes of quiet before a session sleeps; 0 is off.
pub const SLEEP_CHOICES: [u32; 10] = [0, 15, 30, 60, 120, 240, 1440, 2880, 4320, 10080];
/// `CLOSE_QUIET_CHOICES`.
pub const CLOSE_CHOICES: [u32; 4] = [30, 60, 240, 1440];
/// `DEFAULT_CLOSE_QUIET_MINUTES`.
pub const CLOSE_DEFAULT: u32 = 60;
const MINUTE_MS: f64 = 60_000.0;

/// What the rules ask about a card's terminal and its queue.
pub trait Surroundings {
    /// The terminal is open, and not a window onto tmux (closing it would not stop the agent).
    fn sleepable(&self, terminal: &Units) -> bool;
    fn last_output(&self, terminal: &Units) -> Option<f64>;
    /// The card's queue holds an item that is switched on, or cannot be read.
    fn has_armed_queue(&self, id: &Units) -> bool;
}

/// `isChoice`, of a setting's value.
pub fn sleep_choice(v: Option<&Json>) -> Option<u32> {
    match v {
        Some(Json::Num(n)) => SLEEP_CHOICES.into_iter().find(|c| f64::from(*c) == *n),
        _ => None,
    }
}

/// The saved setting; off when it cannot be read.
pub fn saved_minutes(file: &str) -> u32 {
    match liteplus_jsjson::parse(&units(file)) {
        Some(Json::Obj(o)) => sleep_choice(field(&o, "idleMinutes")).unwrap_or(0),
        _ => 0,
    }
}

/// `commandWord`: the CLI a launch line starts, after any `VAR=value`.
fn command_word(line: &str) -> String {
    static VAR: LazyLock<Option<Regex>> =
        LazyLock::new(|| Regex::new(r"^[A-Za-z_][A-Za-z0-9_]*=").ok());
    let is_space = |c: char| js_trim(c.encode_utf8(&mut [0; 4])).is_empty();
    let mut words = js_trim(line).split(is_space).filter(|w| !w.is_empty());
    let is_var = |w: &&str| VAR.as_ref().is_some_and(|re| re.is_match(w));
    let word = words.find(|w| !is_var(w)).unwrap_or_default();
    word.rsplit('/').next().unwrap_or_default().to_string()
}

fn lossy(t: Option<&Units>) -> String {
    t.map(|t| String::from_utf16_lossy(t)).unwrap_or_default()
}

fn status_is(card: &Object, any: &[&str]) -> bool {
    any.iter().any(|v| field(card, "status") == Some(&s(v)))
}

/// `UUID_RE`.
fn is_uuid(id: &Units) -> bool {
    id.len() == 36
        && id.iter().enumerate().all(|(i, u)| match i {
            8 | 13 | 18 | 23 => *u == u16::from(b'-'),
            _ => u8::try_from(*u).is_ok_and(|b| b.is_ascii_hexdigit()),
        })
}

/// `sleepRefusal`: why the card must stay awake, or `None` when it may sleep.
pub fn sleep_refusal(
    card: &Object,
    now: f64,
    minutes: u32,
    around: &dyn Surroundings,
) -> Option<&'static str> {
    if minutes == 0 {
        return Some("off");
    }
    if truthy(field(card, "asleepAt")) {
        return Some("asleep");
    }
    if !status_is(card, &["idle", "waiting"]) {
        return Some("busy");
    }
    let Some(terminal) = text(card, "terminalId").filter(|t| around.sleepable(t)) else {
        return Some("no-terminal");
    };
    for (key, why) in [
        ("pinned", "pinned"),
        ("central", "central"),
        ("handsOff", "hands-off"),
        ("isFloating", "floating"),
        ("isFork", "floating"),
    ] {
        if truthy(field(card, key)) {
            return Some(why);
        }
    }
    if num(card, "backgroundTaskCount") > 0.0 {
        return Some("background-shells");
    }
    if truthy(field(card, "pendingRequest")) {
        return Some("asking");
    }
    let empty = Units::new();
    let id = text(card, "sessionId").unwrap_or(&empty);
    if !is_uuid(id) {
        return Some("not-resumable");
    }
    let config = match field(card, "sshConfig") {
        Some(Json::Obj(c)) => Some(c),
        _ => None,
    };
    let line = text(card, "startupCommand").or_else(|| config.and_then(|c| text(c, "command")));
    if !["claude", "codex"].contains(&command_word(&lossy(line)).as_str()) {
        return Some("not-resumable");
    }
    let host = lossy(config.and_then(|c| text(c, "host")));
    if !["", "localhost", "127.0.0.1", "::1"].contains(&host.as_str()) {
        return Some("remote");
    }
    let quiet_since =
        num(card, "lastActivityAt").max(around.last_output(terminal).unwrap_or_default());
    if now - quiet_since < f64::from(minutes) * MINUTE_MS {
        return Some("recent");
    }
    around.has_armed_queue(id).then_some("queue-armed")
}

fn prompts(card: &Object) -> &[Json] {
    match field(card, "promptHistory") {
        Some(Json::Arr(a)) => a,
        _ => &[],
    }
}

/// `lastUsedAt`: the newest prompt, else the start.
fn last_used(card: &Object) -> f64 {
    let newest = prompts(card).iter().fold(0.0, |at: f64, p| match p {
        Json::Obj(p) => at.max(num(p, "timestamp")),
        _ => at,
    });
    newest.max(num(card, "startedAt"))
}

/// `closeRefusal`: why the card is not suggested, or `None` when it is.
pub fn close_refusal(
    card: &Object,
    now: f64,
    minutes: u32,
    around: &dyn Surroundings,
) -> Option<&'static str> {
    if status_is(card, &["ended"]) || truthy(field(card, "asleepAt")) {
        return Some("ended");
    }
    if !status_is(card, &["idle", "waiting"]) {
        return Some("busy");
    }
    if truthy(field(card, "isExternal")) || text(card, "terminalId").is_none() {
        return Some("no-terminal");
    }
    for (key, why) in [
        ("pinned", "pinned"),
        ("central", "central"),
        ("handsOff", "hands-off"),
        ("isFloating", "floating"),
    ] {
        if truthy(field(card, key)) {
            return Some(why);
        }
    }
    if field(card, "teamRole") == Some(&s("member")) || truthy(field(card, "isSubagent")) {
        return Some("team-member");
    }
    if num(card, "backgroundTaskCount") > 0.0 {
        return Some("background-shells");
    }
    if truthy(field(card, "pendingRequest")) {
        return Some("asking");
    }
    if now - last_used(card) < f64::from(minutes) * MINUTE_MS {
        return Some("recent");
    }
    let empty = Units::new();
    let id = text(card, "sessionId").unwrap_or(&empty);
    around.has_armed_queue(id).then_some("queue-armed")
}

/// `listCloseSuggestions`, in the order given.
pub fn close_suggestions<'a>(
    cards: impl Iterator<Item = &'a Object>,
    now: f64,
    minutes: u32,
    around: &dyn Surroundings,
) -> Vec<Json> {
    let kept = cards.filter(|c| close_refusal(c, now, minutes, around).is_none());
    kept.map(|c| {
        let unused = prompts(c).is_empty();
        obj(vec![
            (
                "sessionId",
                field(c, "sessionId").cloned().unwrap_or(Json::Null),
            ),
            ("reason", s(if unused { "unused" } else { "idle" })),
            ("quietMs", Json::Num(now - last_used(c))),
        ])
    })
    .collect()
}
