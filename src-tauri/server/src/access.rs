//! Who may reach what from another device (Lite Plus S2): the paired phone's deny-by-default route table
//! (`server/mobile/phoneProfile.ts` PHONE_ROUTES, phoneRuleFor, opensTerminal, PHONE_ROOM_OPS) and which sessions a
//! remote client may see (`server/sessionVisibility.ts`). Pure: no request, socket or store.
use std::sync::LazyLock;

use liteplus_jsjson::{units, Json, Object};
use regex::Regex;

/// How a phone request is judged once the table lets it through (phoneProfile.ts `PhoneRule`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PhoneRule {
    Allow,
    Terminal,
    Type,
    Prompt,
    Answer,
    Files,
    Commands,
    Upload,
    Launch,
    Folders,
    Origin,
    RoomOp,
}

impl PhoneRule {
    pub fn name(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Terminal => "terminal",
            Self::Type => "type",
            Self::Prompt => "prompt",
            Self::Answer => "answer",
            Self::Files => "files",
            Self::Commands => "commands",
            Self::Upload => "upload",
            Self::Launch => "launch",
            Self::Folders => "folders",
            Self::Origin => "origin",
            Self::RoomOp => "room-op",
        }
    }
}

use PhoneRule::*;

/// Node's table as written there (paths relative to /api), in its order: the first match wins.
const TABLE: &[(&str, &str, PhoneRule)] = &[
    ("GET", "/config", Allow),
    ("GET", "/health-check", Allow),
    ("GET", "/sessions", Allow),
    ("GET", "/queues", Allow),
    ("GET", "/terminals", Allow),
    ("GET", "/known-projects", Allow),
    ("GET", "/commands", Commands),
    ("GET", "/codex/models", Allow),
    ("GET", "/claude/models", Allow),
    ("GET", "/presence", Allow),
    (
        "POST",
        "/presence/control/(claim|release|release-all|request|grant)",
        Allow,
    ),
    ("GET|POST", "/agenda", Allow),
    ("PUT|DELETE", "/agenda/:id", Allow),
    ("PATCH", "/agenda/:id/toggle", Allow),
    ("POST", "/tts/(synthesize|status)", Allow),
    ("GET", "/sessions/:id/(source|transcript|queue)", Allow),
    ("GET", "/sessions/:id/subagents/[^/]+/transcript", Allow),
    (
        "GET",
        "/sessions/:id/(chat|changes|context-breakdown)",
        Allow,
    ),
    ("GET", r"/sessions/:id/changes/\d+", Allow),
    (
        "PUT",
        "/sessions/:id/(queue|title|remark|muted|alerted|pinned|accent-color|character-model|ai-popup)",
        Allow,
    ),
    ("PUT", "/pinned-order", Allow),
    (
        "POST",
        "/sessions/:id/(queue/resume|kill|resume|restart-terminal|reconnect-terminal|fork|clone)",
        Allow,
    ),
    ("POST", "/sessions/:id/recap", Allow),
    ("DELETE", "/sessions/:id", Allow),
    ("POST", "/sessions/spawn-floating", Origin),
    ("POST", "/queue-images", Upload),
    ("POST", "/queue-media", Upload),
    ("POST", "/terminal-files", Upload),
    ("POST", "/sessions/:id/queue/items", Upload),
    ("GET|POST", "/sessions/:id/queue/sent", Allow),
    ("GET|POST", "/snippets", Allow),
    ("PATCH|DELETE", "/snippets/:id", Allow),
    ("POST", "/snippets/:id/use", Allow),
    ("GET", "/rooms", Allow),
    ("POST", "/rooms/ops", RoomOp),
    ("GET", "/alerts", Allow),
    ("POST", "/alerts/:id/dismiss", Allow),
    ("GET", "/db/sessions/:id", Allow),
    ("GET|POST", "/db/sessions/:id/notes", Allow),
    ("POST", "/db/sessions/:id/note-media", Upload),
    ("PUT|DELETE", "/db/notes/:id", Allow),
    ("GET", "/note-media/:id", Allow),
    ("GET", "/db/prompts", Allow),
    ("GET", "/terminals/:id/output", Terminal),
    ("POST", "/terminals/:id/write", Type),
    ("POST", "/sessions/:id/prompt", Prompt),
    ("GET", "/sessions/:id/prompt/[A-Za-z0-9._:-]+", Allow),
    ("POST", "/sessions/:id/requests/[^/]+/answer", Answer),
    ("GET", "/voice/status", Allow),
    ("POST", "/voice/call", Allow),
    ("POST", "/voice/call/:id/end", Allow),
    ("GET", "/voice/call/:id/progress", Allow),
    ("POST", "/voice/call/:id/attach", Upload),
    ("POST", "/voice/call/:id/skill", Upload),
    ("DELETE", "/voice/call/:id/attach/[^/]+", Allow),
    ("GET", "/voice/memory", Allow),
    ("POST", "/voice/memory/:id", Allow),
    ("POST", "/voice/dictate", Allow),
    ("DELETE", "/terminals/:id", Terminal),
    ("POST", "/terminals", Launch),
    ("GET", "/folders", Folders),
    (
        "GET",
        "/files/(list|read|stream|search|grep|resolve)",
        Files,
    ),
    ("GET", "/skill-notes/favorites", Allow),
    ("GET", "/phone-cloud/(status|browse)", Allow),
    ("GET", "/phone-cloud/resources/:id/versions", Allow),
    ("GET", "/phone-resources/(library|sync|projects)", Allow),
    ("GET", "/phone-resources/item/[a-f0-9]{16}(/file)?", Allow),
    ("GET", "/cli-versions", Allow),
    ("POST", "/cli-versions/(claude|codex)/update", Allow),
    ("GET", "/cli-auth", Allow),
    ("POST", "/cli-auth/(claude|codex)/login", Allow),
    ("GET", "/phone-confirms", Allow),
    ("POST", "/phone-confirms/[^/]+", Allow),
];

/// JS's `\d` is ASCII, Rust's is Unicode; and JS matches without Unicode classes here.
fn js_pattern(p: &str) -> String {
    p.replace(r"\d", "[0-9]")
}

/// Node's `route()`: `:id` (a whole word) becomes one path segment, and one trailing slash is allowed.
fn path_pattern(path: &str) -> String {
    static ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r":id\b").expect("fixed pattern"));
    format!("^{}/?$", js_pattern(&ID.replace_all(path, "[^/]+")))
}

struct Route {
    method: Regex,
    path: Regex,
    rule: PhoneRule,
}

static ROUTES: LazyLock<Vec<Route>> = LazyLock::new(|| {
    TABLE
        .iter()
        .map(|(m, p, rule)| Route {
            method: Regex::new(&format!("^(?:{m})$")).expect("fixed pattern"),
            path: Regex::new(&path_pattern(p)).expect("fixed pattern"),
            rule: *rule,
        })
        .collect()
});

/// `phoneRuleFor(method, path)`: the rule for a phone request (path relative to /api, as Express's `req.path`
/// under the `/api` mount), or none when phones may not call it at all.
pub fn phone_rule_for(method: &str, path: &str) -> Option<PhoneRule> {
    ROUTES
        .iter()
        .find(|r| r.method.is_match(method) && r.path.is_match(path))
        .map(|r| r.rule)
}

/// `opensTerminal(method, path)`: the routes that open a new agent terminal (they count against the phone's
/// per-minute terminal budget).
pub fn opens_terminal(method: &str, path: &str) -> bool {
    static OPENING: LazyLock<[Regex; 4]> = LazyLock::new(|| {
        [
            r"^/terminals/?$",
            r"^/sessions/[^/]+/(resume|restart-terminal|reconnect-terminal|fork|clone)/?$",
            r"^/sessions/spawn-floating/?$",
            r"^/cli-auth/(claude|codex)/login/?$",
        ]
        .map(|p| Regex::new(p).expect("fixed pattern"))
    });
    // JS's toUpperCase of a method is ASCII for every method an HTTP parser accepts.
    method.to_uppercase() == "POST" && OPENING.iter().any(|r| r.is_match(path))
}

/// PHONE_ROOM_OPS: the room changes a phone's own screens make.
pub fn is_phone_room_op(kind: &str) -> bool {
    matches!(
        kind,
        "create" | "rename" | "color" | "delete" | "move" | "reorder"
    )
}

/// Per-minute budgets of one phone (phoneProfile.ts).
pub const PHONE_UPLOADS_PER_MINUTE: u32 = 20;
pub const PHONE_TERMINALS_PER_MINUTE: u32 = 10;
pub const PHONE_PROMPTS_PER_MINUTE: u32 = 20;
pub const PHONE_FOLDER_LISTS_PER_MINUTE: u32 = 60;

/// `canSeeSession(isLocalClient, session)`: this machine sees every session; another device only one opted in
/// (`remoteVisible === true`). A missing session is not visible, so "no such id" and "hidden" look alike.
pub fn can_see_session(is_local: bool, session: Option<&Json>) -> bool {
    if is_local {
        return true;
    }
    match session {
        Some(Json::Obj(o)) => o.get(&units("remoteVisible")) == Some(&Json::Bool(true)),
        _ => false,
    }
}

/// `filterVisibleSessions`: the sessions this client may see, in their order.
pub fn filter_visible(is_local: bool, sessions: &Object) -> Object {
    if is_local {
        return sessions.clone();
    }
    let mut out = Object::default();
    for (id, s) in sessions.iter() {
        if can_see_session(false, Some(s)) {
            out.set(id, s.clone());
        }
    }
    out
}

/// `countHiddenSessions`: how many are withheld, shown to the remote user as "N hidden".
pub fn count_hidden(is_local: bool, sessions: &Object) -> usize {
    if is_local {
        return 0;
    }
    sessions
        .iter()
        .filter(|(_, s)| !can_see_session(false, Some(s)))
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_denies_by_default() {
        assert_eq!(phone_rule_for("GET", "/sessions"), Some(Allow));
        assert_eq!(phone_rule_for("GET", "/sessions/"), Some(Allow));
        assert_eq!(phone_rule_for("GET", "/Sessions"), None);
        assert_eq!(phone_rule_for("POST", "/sessions"), None);
        assert_eq!(phone_rule_for("POST", "/terminals"), Some(Launch));
        assert_eq!(phone_rule_for("GET", "/sessions/a/changes/12"), Some(Allow));
        assert_eq!(phone_rule_for("GET", "/sessions/a/changes/١٢"), None);
        assert_eq!(phone_rule_for("GET", "/config/x"), None);
        assert_eq!(phone_rule_for("GET", "/resources"), None);
        assert!(opens_terminal("post", "/sessions/x/fork/"));
        assert!(!opens_terminal("GET", "/terminals"));
    }

    #[test]
    fn only_opted_in_sessions_reach_remote() {
        let on = liteplus_jsjson::parse(&units(r#"{"remoteVisible":true}"#));
        let off = liteplus_jsjson::parse(&units(r#"{"remoteVisible":1}"#));
        assert!(can_see_session(false, on.as_ref()));
        assert!(!can_see_session(false, off.as_ref()));
        assert!(!can_see_session(false, None));
        assert!(can_see_session(true, None));
    }
}
