//! The launch lines of every agent AASC starts: `simpleCommands`, Codex's launch flags (`codexNoDaemon.ts`),
//! OpenCode's and Antigravity's lines (`agentKinds.ts`), a central's MCP flags off a stored line
//! (`mcp/launch.ts` `stripCentralLaunch`).
use std::ops::Range;
use std::sync::LazyLock;

use regex::Regex;

use crate::launch_line::{
    drop_flag, is_js_space, js_trim, sanitize_model_id, sanitize_model_in_command, JS_NONSPACE,
    JS_SPACE,
};
use crate::session_store::agent_kind_of_command;

pub(crate) fn js_re(pattern: &str) -> Option<Regex> {
    Regex::new(&pattern.replace(r"\s", JS_SPACE).replace(r"\S", JS_NONSPACE)).ok()
}

/// `simpleCommands`: a shell line's commands, each a list of words.
pub fn simple_commands(line: &str) -> Vec<Vec<Range<usize>>> {
    let mut commands: Vec<Vec<Range<usize>>> = vec![Vec::new()];
    let mut word: Option<usize> = None;
    let mut quote: Option<char> = None;
    let mut chars = line.char_indices();
    while let Some((at, ch)) = chars.next() {
        if let Some(q) = quote {
            if ch == '\\' && q == '"' {
                chars.next();
            } else if ch == q {
                quote = None;
            }
            continue;
        }
        match ch {
            '\\' => {
                word.get_or_insert(at);
                chars.next();
            }
            '\'' | '"' => {
                word.get_or_insert(at);
                quote = Some(ch);
            }
            ' ' | '\t' | '\n' | '\r' | ';' | '&' | '|' | '(' | ')' => {
                if let (Some(from), Some(last)) = (word.take(), commands.last_mut()) {
                    last.push(from..at);
                }
                if !matches!(ch, ' ' | '\t') && commands.last().is_some_and(|c| !c.is_empty()) {
                    commands.push(Vec::new());
                }
            }
            _ => {
                word.get_or_insert(at);
            }
        }
    }
    if let (Some(from), Some(last)) = (word, commands.last_mut()) {
        last.push(from..line.len());
    }
    commands
}

/// A word and the blanks in front of it.
fn with_blanks(line: &str, word: &Range<usize>) -> Range<usize> {
    line[..word.start].trim_end_matches([' ', '\t']).len()..word.end
}

// ---- Codex ----

pub const CODEX_FLAGS: [&str; 2] = ["--no-daemon", "--no-alt-screen"];
/// `OPT_OUT_ENV`, in the flags' order.
pub const CODEX_OPT_OUTS: [&str; 2] = [
    "AASC_DISABLE_CODEX_NO_DAEMON",
    "AASC_DISABLE_CODEX_NO_ALT_SCREEN",
];

const CODEX_VALUE_OPTIONS: [&str; 20] = [
    "-c",
    "--config",
    "--enable",
    "--disable",
    "--remote",
    "--remote-auth-token-env",
    "-i",
    "--image",
    "-m",
    "--model",
    "--local-provider",
    "-p",
    "--profile",
    "-s",
    "--sandbox",
    "-a",
    "--ask-for-approval",
    "-C",
    "--cd",
    "--add-dir",
];
const CODEX_OTHER_SUBCOMMANDS: [&str; 29] = [
    "agents",
    "exec",
    "e",
    "review",
    "login",
    "logout",
    "mcp",
    "plugin",
    "app-server",
    "remote-control",
    "app",
    "completion",
    "update",
    "doctor",
    "sandbox",
    "debug",
    "apply",
    "a",
    "queue",
    "archive",
    "delete",
    "migrate-rollouts",
    "unarchive",
    "cloud",
    "exec-server",
    "features",
    "help",
    "mcp-server",
    "proto",
];

/// A word that is one of `CODEX_FLAGS`, and which.
type FlagWord = (Range<usize>, usize);

/// `readCodexLaunch`: where the flags belong, and those the command has.
fn read_codex(line: &str, words: &[Range<usize>]) -> Option<(usize, Vec<FlagWord>)> {
    let (first, rest) = words.split_first()?;
    if &line[first.clone()] != "codex" {
        return None;
    }
    let (mut at, mut flags, mut subcommand) = (first.end, Vec::new(), false);
    let mut rest = rest.iter();
    while let Some(word) = rest.next() {
        let text = &line[word.clone()];
        if let Some(flag) = CODEX_FLAGS.iter().position(|f| *f == text) {
            flags.push((word.clone(), flag));
        } else if subcommand {
        } else if text.starts_with('-') {
            if CODEX_VALUE_OPTIONS.contains(&text) {
                rest.next();
            }
        } else {
            subcommand = true;
            if matches!(text, "resume" | "fork") {
                at = word.end;
            } else if CODEX_OTHER_SUBCOMMANDS.contains(&text) {
                return None;
            }
        }
    }
    Some((at, flags))
}

/// `applyCodexLaunchFlags`: which flags (of `CODEX_FLAGS`) to put on, and which to take off.
pub fn apply_codex_flags(line: &str, add: [bool; 2], remove: [bool; 2]) -> String {
    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    let typed: String = (0..2)
        .filter(|f| add[*f])
        .map(|f| format!(" {}", CODEX_FLAGS[f]))
        .collect();
    for words in simple_commands(line) {
        let Some((at, flags)) = read_codex(line, &words) else {
            continue;
        };
        for (word, flag) in flags {
            if add[flag] || remove[flag] {
                edits.push((with_blanks(line, &word), String::new()));
            }
        }
        if !typed.is_empty() {
            edits.push((at..at, typed.clone()));
        }
    }
    // Right to left; at one offset the removal goes first.
    edits.sort_by(|(a, _), (b, _)| b.start.cmp(&a.start).then(b.end.cmp(&a.end)));
    let mut out = line.to_string();
    for (range, text) in edits {
        out.replace_range(range, &text);
    }
    out
}

pub fn strip_codex_flags(line: &str) -> String {
    apply_codex_flags(line, [false; 2], [true; 2])
}

/// `hasCodexLaunch`.
pub fn has_codex_launch(line: &str) -> bool {
    simple_commands(line)
        .iter()
        .any(|words| read_codex(line, words).is_some())
}

/// `helpAdvertises`.
pub fn help_advertises(help: &str, flag: &str) -> bool {
    help.split(is_js_space).any(|word| word == flag)
}

static CODEX_PATH_RE: LazyLock<Option<Regex>> = LazyLock::new(|| js_re(r"^\S*/codex"));
static CODEX_SESSION_RE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    js_re(r#"\s+(?:resume|fork)(?:\s+--last)?(?:\s+'[^']*'|\s+"[^"]*"|\s+[a-zA-Z0-9_-]+)?"#)
});
static CODEX_WORD_RE: LazyLock<Option<Regex>> = LazyLock::new(|| js_re(r"^(?:\S*/)?codex(?-u:\b)"));
static CODEX_EFFORT_RE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    js_re(
        r#"\s+(?:-c|--config)(?:=|\s+)(?:'model_reasoning_effort=[^']*'|"model_reasoning_effort=(?:[^"\\]|\\[^\n\r\x{2028}\x{2029}])*"|model_reasoning_effort=\S+)"#,
    )
});
static CODEX_HAS_MODEL_RE: LazyLock<Option<Regex>> =
    LazyLock::new(|| js_re(r"(?:^|\s)(?:--model(?:=|\s)|-m(?:=|\s))"));
/// `CODEX_EFFORT_LEVELS`.
const CODEX_EFFORTS: [&str; 5] = ["minimal", "low", "medium", "high", "xhigh"];

fn without(re: &Option<Regex>, text: &str) -> String {
    match re {
        Some(re) => re.replace_all(text, "").into_owned(),
        None => text.into(),
    }
}

/// `stripCodexSessionSubcommand`.
pub fn strip_codex_session(command: &str) -> String {
    let bare = match CODEX_PATH_RE.as_ref() {
        Some(re) => re.replace(command, "codex").into_owned(),
        None => command.into(),
    };
    js_trim(&without(&CODEX_SESSION_RE, &strip_codex_flags(&bare))).to_string()
}

/// A JS replacement string, as `replace(text, …)` reads it.
fn js_replacement(pattern: &str, matched: &str, before: &str, after: &str) -> String {
    let mut out = String::new();
    let mut rest = pattern;
    while let Some(at) = rest.find('$') {
        out.push_str(&rest[..at]);
        let tail = &rest[at + 1..];
        let part = match tail.bytes().next() {
            Some(b'$') => "$",
            Some(b'&') => matched,
            Some(b'`') => before,
            Some(b'\'') => after,
            _ => {
                out.push('$');
                rest = tail;
                continue;
            }
        };
        out.push_str(part);
        rest = &tail[1..];
    }
    out + rest
}

/// `applyClaudeLaunchFlags`' Codex half; `None` when the line is not Codex's.
pub fn codex_flags(
    command: &str,
    model: Option<&str>,
    effort: Option<&str>,
    replace: bool,
) -> Option<String> {
    let word = CODEX_WORD_RE.as_ref()?.find(command)?.as_str();
    let model = sanitize_model_id(model);
    let effort = effort.filter(|e| CODEX_EFFORTS.contains(e));
    let mut line = sanitize_model_in_command(command);
    if replace && !model.is_empty() {
        line = drop_flag(&line, "(?:--model|-m)");
    }
    if replace {
        line = without(&CODEX_EFFORT_RE, &line);
    }
    let mut flags = Vec::new();
    if !model.is_empty() && !CODEX_HAS_MODEL_RE.as_ref()?.is_match(&line) {
        flags.push(format!("--model {model}"));
    }
    if let Some(e) = effort.filter(|_| !line.contains("model_reasoning_effort")) {
        flags.push(format!("-c 'model_reasoning_effort=\"{e}\"'"));
    }
    if flags.is_empty() {
        return Some(line);
    }
    let Some(at) = line.find(word) else {
        return Some(line);
    };
    let (before, after) = (&line[..at], &line[at + word.len()..]);
    let new = js_replacement(&format!("{word} {}", flags.join(" ")), word, before, after);
    Some(format!("{before}{new}{after}"))
}

// ---- OpenCode and Antigravity ----

const OPENCODE_NON_TUI: [&str; 16] = [
    "upgrade",
    "update",
    "uninstall",
    "acp",
    "api",
    "debug",
    "auth",
    "mcp",
    "plugin",
    "models",
    "stats",
    "run",
    "session",
    "service",
    "serve",
    "mini",
];

fn words(text: &str) -> Vec<&str> {
    text.split(is_js_space).filter(|w| !w.is_empty()).collect()
}

/// `withOpencodeStandalone`.
pub fn with_opencode_standalone(line: &str) -> String {
    let Some(start) = line.find(|c| !is_js_space(c)) else {
        return line.into();
    };
    let end = line[start..]
        .find(is_js_space)
        .map_or(line.len(), |n| start + n);
    let (exe, rest) = (&line[start..end], &line[end..]);
    if agent_kind_of_command(exe) != Some("opencode") {
        return line.into();
    }
    let args = words(rest);
    let picks = |w: &&str| *w == "--standalone" || *w == "--server" || w.starts_with("--server=");
    if args.iter().any(picks) || args.first().is_some_and(|w| OPENCODE_NON_TUI.contains(w)) {
        return line.into();
    }
    format!("{}{exe} --standalone{rest}", &line[..start])
}

/// `RESUME_ID_RE`.
fn extra_agent_id(kind: &str, id: &str) -> bool {
    match kind {
        "opencode" => id.strip_prefix("ses_").is_some_and(|rest| {
            (8..=64).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_alphanumeric())
        }),
        _ => id.len() == 36 && crate::launch_line::has_session_uuid(id),
    }
}

/// `extraAgentFreshLine`.
pub fn extra_agent_fresh(kind: &str, base: &str) -> String {
    let opencode = kind == "opencode";
    if agent_kind_of_command(base) != Some(kind) {
        return if opencode { "opencode" } else { "agy" }.into();
    }
    let values: &[&str] = if opencode {
        &["-s", "--session"]
    } else {
        &["--conversation"]
    };
    let prompts: &[&str] = if opencode {
        &["--prompt"]
    } else {
        &["-p", "--prompt", "--print"]
    };
    let named = |set: &[&str], w: &str| {
        set.iter()
            .any(|f| w.strip_prefix(f).is_some_and(|rest| rest.starts_with('=')))
    };
    let mut out = Vec::new();
    let all: Vec<&str> = js_trim(base)
        .split(is_js_space)
        .filter(|w| !w.is_empty())
        .collect();
    let mut rest = all.into_iter();
    while let Some(w) = rest.next() {
        if prompts.contains(&w) || named(prompts, w) {
            break;
        }
        if values.contains(&w) {
            rest.next();
        } else if !matches!(w, "-c" | "--continue") && !named(values, w) {
            out.push(w);
        }
    }
    out.join(" ")
}

/// `extraAgentResumeLine`.
pub fn extra_agent_resume(kind: &str, id: &str, base: &str) -> Option<String> {
    let flag = if kind == "opencode" {
        "-s"
    } else {
        "--conversation"
    };
    extra_agent_id(kind, id).then(|| format!("{} {flag} {id}", extra_agent_fresh(kind, base)))
}

// ---- a central's MCP flags ----

const TOKEN_ENV: &str = "AASC_MCP_TOKEN";
const CODEX_KEY: &str = "mcp_servers.aasc.";
const ANY_PORT: &str = "@port@";

/// `valueForms`, for a flag's value with the port left open.
fn value_forms(text: &str) -> String {
    let pattern = |t: &str| regex::escape(t).replace(ANY_PORT, r"[0-9]+");
    let bare = text.replace('"', "");
    format!("'{}'|{}|{}", pattern(text), pattern(text), pattern(&bare))
}

/// `flagPattern`, less its lookahead (`$` or something that ends a word), which `remove_exact` reads.
fn flag_pattern(flag: &str, values: &[String]) -> Option<Regex> {
    let forms: Vec<String> = values.iter().map(|v| value_forms(v)).collect();
    Regex::new(&format!(
        r"(?:^|[ \t]+){flag}(?:[ \t]+|=)(?:{})",
        forms.join("|")
    ))
    .ok()
}

static CLAUDE_MCP_RE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    let json = format!(
        r#"{{"mcpServers":{{"aasc":{{"type":"http","url":"http://127.0.0.1:{ANY_PORT}/mcp","headers":{{"Authorization":"Bearer ${{{TOKEN_ENV}}}"}}}}}}}}"#
    );
    flag_pattern("--mcp-config", &[json])
});
static CODEX_MCP_RE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    let values = [
        format!(r#"url="http://127.0.0.1:{ANY_PORT}/mcp""#),
        format!(r#"bearer_token_env_var="{TOKEN_ENV}""#),
        "tool_timeout_sec=120".into(),
        "startup_timeout_sec=20".into(),
        r#"default_tools_approval_mode="approve""#.into(),
    ];
    flag_pattern(
        "(?:-c|--config)",
        &values.map(|v| format!("{CODEX_KEY}{v}")),
    )
});

fn remove_exact(line: &str, re: &Option<Regex>) -> String {
    let Some(re) = re else { return line.into() };
    let ends = |c: char| is_js_space(c) || matches!(c, ';' | '&' | '|' | ')');
    let mut out = String::new();
    let (mut copied, mut from) = (0, 0);
    while let Some(m) = re.find_at(line, from) {
        if line[m.end()..].chars().next().is_none_or(ends) {
            out.push_str(&line[copied..m.start()]);
            copied = m.end();
            from = m.end();
        } else {
            from = m.start() + line[m.start()..].chars().next().map_or(1, char::len_utf8);
        }
        if from > line.len() {
            break;
        }
    }
    out + &line[copied..]
}

/// `ownFlagWords`.
fn own_words(line: &str, cli: &str, args: &[Range<usize>]) -> Vec<Range<usize>> {
    let mut own = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let text = &line[args[i].clone()];
        let next = args.get(i + 1);
        let value = next.map_or("", |w| &line[w.clone()]);
        let pair = match cli {
            "claude" => text == "--mcp-config" && value.contains(TOKEN_ENV),
            _ => {
                matches!(text, "-c" | "--config")
                    && value
                        .strip_prefix(['\'', '"'])
                        .unwrap_or(value)
                        .starts_with(CODEX_KEY)
            }
        };
        match next.filter(|_| pair) {
            Some(next) => {
                own.extend([args[i].clone(), next.clone()]);
                i += 1;
            }
            None if cli == "claude"
                && text.starts_with("--mcp-config=")
                && text.contains(TOKEN_ENV) =>
            {
                own.push(args[i].clone());
            }
            None => {}
        }
        i += 1;
    }
    own
}

/// `stripCentralLaunch`.
pub fn strip_central(line: &str) -> String {
    if !line.contains(TOKEN_ENV) && !line.contains(CODEX_KEY) {
        return line.into();
    }
    let line = remove_exact(&remove_exact(line, &CLAUDE_MCP_RE), &CODEX_MCP_RE);
    let mut out = String::new();
    let mut copied = 0;
    for command in simple_commands(&line) {
        let Some((first, args)) = command.split_first() else {
            continue;
        };
        let word = &line[first.clone()];
        if word != "claude" && word != "codex" {
            continue;
        }
        for own in own_words(&line, word, args) {
            let cut = with_blanks(&line, &own);
            out.push_str(&line[copied..cut.start]);
            copied = cut.end;
        }
    }
    out + &line[copied..]
}

/// `apiKeyEnvForCommand`.
pub fn api_key_env(command: &str) -> &'static str {
    let first = js_trim(command).split(is_js_space).next().unwrap_or("");
    // `\S*\/` is greedy, but any slash will do.
    let codex = |at: usize| {
        let word = &first[at..];
        word.get(..5)
            .is_some_and(|w| w.eq_ignore_ascii_case("codex"))
            && !word[5..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
    };
    let starts = std::iter::once(0).chain(first.match_indices('/').map(|(at, _)| at + 1));
    match starts.into_iter().any(codex) {
        true => "OPENAI_API_KEY",
        false => "ANTHROPIC_API_KEY",
    }
}
