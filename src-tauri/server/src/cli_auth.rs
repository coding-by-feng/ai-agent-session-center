//! `cliAuth.ts` without the processes: what `claude auth status` and `codex login status` mean, which CLIs the
//! settings enable, and the login line a terminal types. The app runs the commands and keeps the cache.
use std::sync::LazyLock;

use liteplus_jsjson::{units, Json, Object, Units};
use regex::Regex;

/// `CLI_AUTH_TTL_MS`, `CLI_AUTH_MIN_REFRESH_MS`, `CLI_AUTH_TIMEOUT_MS`.
pub const TTL_MS: f64 = 5.0 * 60_000.0;
pub const MIN_REFRESH_MS: f64 = 10_000.0;
pub const TIMEOUT_MS: u64 = 15_000;
/// `ERROR_CAP` (`cliVersions.ts`): a `lastLine` keeps this many UTF-16 units.
const ERROR_CAP: usize = 200;

/// `AGENT_CLIS`, in order.
pub const AGENT_CLIS: [&str; 2] = ["claude", "codex"];

/// `COMMANDS[cli].authStatus`.
pub fn status_command(cli: &str) -> &'static str {
    match cli {
        "codex" => "codex login status",
        _ => "claude auth status",
    }
}

/// `CLI_AUTH_LABELS`.
pub fn label(cli: &str) -> &'static str {
    match cli {
        "codex" => "Codex",
        _ => "Claude Code",
    }
}

/// `loginLineFor`, with cliLoginTerminal's `&& exit\r`: only fixed strings.
pub fn login_line(cli: &str, local: bool, headless: bool) -> String {
    let line = match cli {
        "claude" => "claude auth login",
        _ if local && !headless => "codex login",
        _ => "codex login --device-auth",
    };
    format!("{line} && exit\r")
}

/// What one run of a status command gave (`CliRunResult`).
pub struct Run {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

/// `Pick<CliAuthInfo, 'state' | 'method' | 'detail'>`.
#[derive(Clone, Debug, PartialEq)]
pub struct Parsed {
    pub state: &'static str,
    pub method: Option<String>,
    pub detail: Option<Units>,
}

/// `unknown(detail)`: an empty detail is none.
pub fn unknown(detail: Units) -> Parsed {
    Parsed {
        state: "unknown",
        method: None,
        detail: Some(detail).filter(|d| !d.is_empty()),
    }
}

fn plain(state: &'static str, method: Option<String>) -> Parsed {
    Parsed {
        state,
        method,
        detail: None,
    }
}

/// JS `\s`: WhiteSpace and LineTerminator.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{B}' | '\u{C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// JS `\s` as a regex class.
const WS: &str = r"[\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";

/// `lastLine`: the last non-blank line of the plain text, trimmed, at most 200 UTF-16 units (a pair cut in half
/// stays cut, as in Node).
pub fn last_line(text: &str) -> Units {
    let plain = crate::screen::strip_ansi(text);
    let last = plain
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l).trim_matches(js_space))
        .rfind(|l| !l.is_empty())
        .unwrap_or("");
    let mut out = units(last);
    out.truncate(ERROR_CAP);
    out
}

/// The shell could not find the command (exit 127, or it said so).
fn missing(r: &Run) -> bool {
    static NOT_FOUND: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i-u:command not found)").expect("fixed pattern"));
    r.code == Some(127) || NOT_FOUND.is_match(&r.stderr)
}

/// `parseClaudeAuthStatus`: `{ "loggedIn": bool, "authMethod": … }` somewhere in stdout.
pub fn parse_claude(r: &Run) -> Parsed {
    if missing(r) {
        return plain("missing", None);
    }
    let text = units(&crate::screen::strip_ansi(&r.stdout));
    let start = text.iter().position(|&u| u == u16::from(b'{'));
    let end = text.iter().rposition(|&u| u == u16::from(b'}'));
    if let (Some(start), Some(end)) = (start, end) {
        if end > start {
            if let Some(Json::Obj(o)) = liteplus_jsjson::parse(&text[start..=end]) {
                if let Some(Json::Bool(logged_in)) = o.get(&units("loggedIn")) {
                    let method = match o.get(&units("authMethod")) {
                        Some(Json::Str(m)) if *m != units("none") => {
                            Some(String::from_utf16_lossy(m))
                        }
                        _ => None,
                    };
                    return match logged_in {
                        true => plain("logged-in", method),
                        false => plain("logged-out", None),
                    };
                }
            }
        }
    }
    unknown(last_line(&format!("{}\n{}", r.stdout, r.stderr)))
}

/// JS multiline `^`, `$` and `.` treat CR, LS and PS as line ends too; each is one unit, and `\s` matches all
/// four, so turning them into `\n` changes no match and no capture.
fn js_lines(text: &str) -> String {
    text.replace(['\r', '\u{2028}', '\u{2029}'], "\n")
}

/// `parseCodexLoginStatus`: "Logged in using …" or "Not logged in".
pub fn parse_codex(r: &Run) -> Parsed {
    static NOT_IN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(r"(?m)^{WS}*(?i-u:not logged in)(?-u:\b)")).expect("fixed pattern")
    });
    static USING: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(
            r"(?m)^{WS}*(?i-u:logged in using){WS}+(.+?){WS}*$"
        ))
        .expect("fixed pattern")
    });
    static API_KEY: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i-u:api key)").expect("fixed pattern"));
    static ARTICLE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(&format!(r"^(?i-u:an?){WS}+")).expect("fixed pattern"));
    if missing(r) {
        return plain("missing", None);
    }
    let text = crate::screen::strip_ansi(&format!("{}\n{}", r.stdout, r.stderr));
    let lines = js_lines(&text);
    if NOT_IN.is_match(&lines) {
        return plain("logged-out", None);
    }
    if let Some(using) = USING.captures(&lines).and_then(|c| c.get(1)) {
        // The key itself (even masked) never leaves the host.
        let method = match API_KEY.is_match(using.as_str()) {
            true => "API key".to_string(),
            false => ARTICLE.replace(using.as_str(), "").into_owned(),
        };
        return plain("logged-in", Some(method));
    }
    unknown(last_line(&text))
}

/// `PARSERS[cli](result)`, a timeout first.
pub fn parse(cli: &str, r: &Run) -> Parsed {
    match (r.timed_out, cli) {
        (true, _) => unknown(units("timed out")),
        (_, "codex") => parse_codex(r),
        _ => parse_claude(r),
    }
}

/// Where Node's `enabledAgentClis()` throws: the setting has no `includes`.
#[derive(Debug, PartialEq)]
pub struct Throws;

/// `enabledAgentClis()` over `server-config.json`'s text (none: no file): `config = { ...DEFAULTS, ...file }`, then
/// `AGENT_CLIS.filter((cli) => config.enabledClis.includes(cli))`. `Err` where Node throws (`enabledClis` null,
/// a number, a boolean or an object: none has `includes`).
pub fn enabled_clis(config: Option<&str>) -> Result<Vec<&'static str>, Throws> {
    let file = config.and_then(|t| liteplus_jsjson::parse(&units(t)));
    let listed = match &file {
        Some(Json::Obj(o)) => o.get(&units("enabledClis")),
        _ => None,
    };
    let has = |cli: &str| -> Result<bool, Throws> {
        match listed {
            None => Ok(cli == "claude"),
            Some(Json::Arr(a)) => Ok(a.contains(&Json::Str(units(cli)))),
            Some(Json::Str(s)) => {
                let cli = units(cli);
                Ok(s.windows(cli.len()).any(|w| w == cli.as_slice()))
            }
            Some(_) => Err(Throws),
        }
    };
    let mut out = Vec::new();
    for cli in AGENT_CLIS {
        if has(cli)? {
            out.push(cli);
        }
    }
    Ok(out)
}

/// One CLI's `CliAuthInfo`.
pub fn info(cli: &str, p: &Parsed, checked_at: f64) -> Json {
    let mut o = Object::default();
    let text = |t: &str| Json::Str(units(t));
    o.set(units("cli"), text(cli));
    o.set(units("state"), text(p.state));
    o.set(
        units("method"),
        p.method.as_deref().map_or(Json::Null, text),
    );
    o.set(
        units("detail"),
        p.detail.clone().map_or(Json::Null, Json::Str),
    );
    o.set(units("checkedAt"), Json::Num(checked_at));
    Json::Obj(o)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(code: i32, stdout: &str, stderr: &str) -> Run {
        Run {
            code: Some(code),
            stdout: stdout.into(),
            stderr: stderr.into(),
            timed_out: false,
        }
    }

    #[test]
    fn claude_reads_its_json() {
        let r = run(
            0,
            "\x1b[2m{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}\n",
            "",
        );
        assert_eq!(
            parse("claude", &r),
            plain("logged-in", Some("claude.ai".into()))
        );
        let r = run(1, "{\"loggedIn\":false,\"authMethod\":\"none\"}", "");
        assert_eq!(parse("claude", &r), plain("logged-out", None));
        let r = run(1, "", "error: unknown command 'auth'\n  \n");
        assert_eq!(
            parse("claude", &r).detail,
            Some(units("error: unknown command 'auth'"))
        );
        assert_eq!(parse("claude", &run(127, "", "")).state, "missing");
    }

    #[test]
    fn codex_reads_its_lines() {
        let r = run(0, "Logged in using an API key - sk-xyz", "");
        assert_eq!(parse("codex", &r).method.as_deref(), Some("API key"));
        let r = run(0, "Logged in using ChatGPT\n", "");
        assert_eq!(parse("codex", &r).method.as_deref(), Some("ChatGPT"));
        assert_eq!(
            parse("codex", &run(1, "", "Not logged in")).state,
            "logged-out"
        );
        assert_eq!(
            parse("codex", &run(1, "Not logged inside", "")).state,
            "unknown"
        );
    }

    #[test]
    fn enabled_follows_node_s_spread_and_includes() {
        assert_eq!(enabled_clis(None), Ok(vec!["claude"]));
        assert_eq!(
            enabled_clis(Some("{\"enabledClis\":[\"codex\"]}")),
            Ok(vec!["codex"])
        );
        assert_eq!(
            enabled_clis(Some("{\"enabledClis\":\"claude,codex\"}")),
            Ok(vec!["claude", "codex"])
        );
        assert_eq!(enabled_clis(Some("{\"enabledClis\":null}")), Err(Throws));
        assert_eq!(enabled_clis(Some("[1]")), Ok(vec!["claude"]));
    }
}
