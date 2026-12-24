//! Which of Node's visibility gates a remote request meets (`apiRouter.ts` `requireVisibleSession`,
//! `requireVisibleTerminal`, `requireLocalOnly`, the history and note gates; `chatRouter.ts` `visibleSession`;
//! `diskUsage.ts`), in the order Express reaches them. Express matches paths in any case and allows one trailing
//! slash; ids are taken from the path as written, percent-decoded. The front door looks the ids up.

/// A gate and what it needs to decide.
#[derive(Debug, PartialEq)]
pub enum Guard {
    /// The chat router's: a visible session or 404 `{success:false, error:'Session not found'}`.
    ChatSession(String),
    /// `requireVisibleSession`: a visible session or 404 `{error:'Session not found'}`.
    Session(String),
    /// `requireLocalOnly` (and the fixed `/sessions/<name>` routes that are the Mac's): 404 `{error:'Not found'}`.
    LocalOnly,
    /// `GET /sessions/:id/disk`: 404 `{ok:false, error:'Not found'}`.
    DiskLocalOnly,
    /// `POST /sessions/spawn-floating`: the origin session and the asking terminal must be visible.
    Floating,
    /// `requireVisibleTerminal`: a terminal of a visible session or 404 `{error:'Terminal not found'}`.
    Terminal(String),
    /// `requireSharedHistory`: a visible session or 403 `HISTORY_HOST_ONLY`.
    SharedHistory(String),
    /// `requireLocalForHistory`: 403 `HISTORY_HOST_ONLY`.
    HostHistory,
    /// `requireNoteOfSharedSession`: the note's session visible or 404 `{error:'Note not found'}`.
    Note(String),
    /// `requireMediaOfSharedSession`: the media's session visible or 404 `{error:'Not found'}`.
    Media(String),
}

/// `decodeURIComponent`, or the text as written when it is not valid.
pub fn decode(seg: &str) -> String {
    let bytes = seg.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = seg
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok());
            match hex {
                Some(b) => {
                    out.push(b);
                    i += 3;
                    continue;
                }
                None => return seg.to_string(),
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| seg.to_string())
}

/// The path's segments, with one trailing slash allowed (`/a/b/` is `/a/b`); none for a path with an empty
/// segment inside (`/a//b`), which no `:param` matches.
fn segments(path: &str) -> Option<Vec<&str>> {
    let path = path.strip_prefix('/')?;
    let path = path.strip_suffix('/').unwrap_or(path);
    let parts: Vec<&str> = path.split('/').collect();
    (!parts.iter().any(|p| p.is_empty())).then_some(parts)
}

/// `str(req.query[key])`: the first value of a repeated key, '' when missing.
pub fn query_value(query: Option<&str>, key: &str) -> String {
    let Some(q) = query else { return String::new() };
    for pair in q.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if decode(&k.replace('+', " ")) == key {
            return decode(&v.replace('+', " "));
        }
    }
    String::new()
}

/// The gate a remote request to `path` (below `/api`) meets first, if any.
pub fn guard(method: &str, path: &str, query: Option<&str>) -> Option<Guard> {
    let lower = path.to_ascii_lowercase();
    let low = segments(&lower).unwrap_or_default();
    let raw = segments(path).unwrap_or_default();
    let low: Vec<&str> = low.to_vec();
    let id = |i: usize| raw.get(i).map(|s| decode(s)).unwrap_or_default();
    let is = |m: &str| method.eq_ignore_ascii_case(m);
    let n = low.len();
    // The chat router, mounted before the API router.
    if is("GET") && n >= 3 && low[0] == "sessions" {
        let chat = matches!(
            (n, low[2]),
            (
                3,
                "chat" | "changes" | "context-breakdown" | "context-usage"
            ) | (4, "changes")
        );
        if chat {
            return Some(Guard::ChatSession(id(1)));
        }
    }
    if is("GET") && n == 3 && low[0] == "sessions" && low[2] == "disk" {
        return Some(Guard::DiskLocalOnly);
    }
    // `router.use('/sessions/:id', requireVisibleSession)`: any method, the id and anything below it. A
    // path with an empty segment matches no `:id`.
    if n >= 2 && low[0] == "sessions" && segments(&lower).is_some() {
        if n == 2 {
            match (low[1], method.to_ascii_uppercase().as_str()) {
                ("clear-all", "POST") | ("history", "GET") | ("resume-command", "GET") => {
                    return Some(Guard::LocalOnly)
                }
                ("spawn-floating", "POST") => return Some(Guard::Floating),
                _ => {}
            }
        }
        return Some(Guard::Session(id(1)));
    }
    let exact =
        |want: &[&str]| n == want.len() && low.iter().zip(want).all(|(a, b)| *b == "*" || a == b);
    if (is("GET") || is("POST")) && exact(&["config", "keep-awake"])
        || is("POST") && exact(&["config", "terminal-buffer"])
        || is("POST") && exact(&["terminals", "register"])
        || is("POST") && exact(&["terminals", "*", "prefill-output"])
    {
        return Some(Guard::LocalOnly);
    }
    if is("DELETE") && exact(&["terminals", "*"])
        || is("GET") && exact(&["terminals", "*", "output"])
        || is("POST") && exact(&["terminals", "*", "write"])
        || is("POST") && exact(&["terminals", "*", "take-input"])
    {
        return Some(Guard::Terminal(id(1)));
    }
    // Prefix mounts: the segment boundary, any method.
    let under = |name: &[&str]| lower_under(&lower, name);
    if under(&["db", "sessions"]) {
        let first = path
            .splitn(4, '/')
            .nth(3)
            .and_then(|rest| rest.split('/').find(|s| !s.is_empty()))
            .map(decode)
            .unwrap_or_default();
        return Some(Guard::SharedHistory(first));
    }
    if under(&["db", "prompts"]) {
        return Some(Guard::SharedHistory(query_value(query, "session")));
    }
    if under(&["db", "search"]) || under(&["db", "projects"]) || under(&["daily-review"]) {
        return Some(Guard::HostHistory);
    }
    if (is("PUT") || is("DELETE")) && exact(&["db", "notes", "*"]) {
        return Some(Guard::Note(id(2)));
    }
    if is("GET") && exact(&["note-media", "*"]) {
        return Some(Guard::Media(id(1)));
    }
    None
}

/// `router.use('/<a>/<b>')`: the path is that or below it.
fn lower_under(lower: &str, name: &[&str]) -> bool {
    let prefix = format!("/{}", name.join("/"));
    lower == prefix
        || lower
            .strip_prefix(&prefix)
            .is_some_and(|r| r.starts_with('/'))
}

#[cfg(test)]
mod tests {
    use super::*;
    use Guard::*;

    #[test]
    fn gates_like_express() {
        assert_eq!(
            guard("GET", "/sessions/Ab/CHAT/", None),
            Some(ChatSession("Ab".into()))
        );
        assert_eq!(
            guard("POST", "/sessions/a%20b/prompt", None),
            Some(Session("a b".into()))
        );
        assert_eq!(guard("GET", "/sessions/a/disk", None), Some(DiskLocalOnly));
        assert_eq!(guard("POST", "/sessions/clear-all", None), Some(LocalOnly));
        assert_eq!(
            guard("GET", "/sessions/clear-all", None),
            Some(Session("clear-all".into()))
        );
        assert_eq!(
            guard("POST", "/sessions/spawn-floating/", None),
            Some(Floating)
        );
        assert_eq!(guard("GET", "/sessions", None), None);
        assert_eq!(
            guard("POST", "/terminals/t1/write", None),
            Some(Terminal("t1".into()))
        );
        assert_eq!(
            guard("POST", "/terminals/t1/prefill-output", None),
            Some(LocalOnly)
        );
        assert_eq!(
            guard("GET", "/db/sessions/x/notes", None),
            Some(SharedHistory("x".into()))
        );
        assert_eq!(
            guard("GET", "/db/sessions", None),
            Some(SharedHistory(String::new()))
        );
        assert_eq!(
            guard("GET", "/db/prompts", Some("session=s1&session=s2")),
            Some(SharedHistory("s1".into()))
        );
        assert_eq!(
            guard("GET", "/daily-review/2026-01-01/summary", None),
            Some(HostHistory)
        );
        assert_eq!(guard("GET", "/db/searchx", None), None);
        assert_eq!(guard("DELETE", "/db/notes/7", None), Some(Note("7".into())));
        assert_eq!(
            guard("GET", "/note-media/ab", None),
            Some(Media("ab".into()))
        );
        assert_eq!(guard("GET", "/note-media/ab/meta", None), None);
    }
}
