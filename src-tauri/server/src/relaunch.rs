//! The line a relaunch types for a card: `buildResumeCommand`, `reconnectResumeLine`, `relaunchLineOf`, and the
//! fork's and the clone's. A central's card is relaunched as a plain one.
use std::path::Path;
use std::sync::LazyLock;

use liteplus_jsjson::{units, Json, Object};
use regex::{Captures, Regex};

use crate::launch_kinds::{
    extra_agent_fresh, extra_agent_resume, strip_central, strip_codex_session,
    with_opencode_standalone,
};
use crate::launch_line::{
    append_session_name, has_session_uuid, is_js_space, is_limited, js_trim, keeping_quoted,
    reconstruct_permission_flags, replace_launch_flags, shown_title, strip_session_name,
    without_marks, JS_NONSPACE, JS_SPACE,
};
use crate::session_store::{agent_kind_of_command, launch_command};
use crate::shell_words::made_of;

fn re(pattern: &str) -> Option<Regex> {
    Regex::new(&pattern.replace(r"\s", JS_SPACE).replace(r"\S", JS_NONSPACE)).ok()
}

const UUID: &str = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
static PATH_RE: LazyLock<Option<Regex>> = LazyLock::new(|| re(r"^\S*/claude"));
static POSITIONAL_RE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    re(&format!(
        r#"^([cC][lL][aA][uU][dD][eE])\s+(?:'{UUID}'|"{UUID}"|{UUID})"#
    ))
});
static RESUME_RE: LazyLock<Option<Regex>> =
    LazyLock::new(|| re(r"\s+--(?:resume\s+'[^']*'|(?:resume\s+\S+|continue)(?-u:\b))"));
static FORK_RE: LazyLock<Option<Regex>> =
    LazyLock::new(|| re(r#"\s+--fork-session(?:\s+'[^']*'|\s+[^\s"'\-&|;<>()]\S*)?"#));
static NAME_RE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    re(
        r#"(?:-n|--name)(?:\s+|=)(?:"((?:[^"\\]|\\[^\n\r\x{2028}\x{2029}])*)"|'([^']*)'|(\S+(?:\s+[^\s\-]\S*)*))"#,
    )
});

fn cut(re: &Option<Regex>, text: &str) -> String {
    match re {
        Some(re) => re.replace_all(text, "").into_owned(),
        None => text.into(),
    }
}

/// `stripClaudeSessionFlags`.
fn strip_session_flags(command: &str) -> String {
    let bare = match PATH_RE.as_ref() {
        Some(re) => re.replace(command, "claude").into_owned(),
        None => command.into(),
    };
    let positional = POSITIONAL_RE.as_ref().and_then(|re| re.captures(&bare));
    let parts = positional.and_then(|c| Some((c.get(0)?.end(), c.get(1)?.as_str().to_string())));
    let bare = match parts {
        Some((end, word)) if bare[end..].chars().next().is_none_or(is_js_space) => {
            format!("{word}{}", &bare[end..])
        }
        _ => bare,
    };
    js_trim(&cut(&FORK_RE, &cut(&RESUME_RE, &bare))).to_string()
}

/// `extractSessionName`.
fn extract_name(command: &str) -> Option<String> {
    let c: Captures = NAME_RE.as_ref()?.captures(command)?;
    let name = match (c.get(1), c.get(2).or(c.get(3))) {
        (Some(quoted), _) => {
            let mut out = String::new();
            let mut chars = quoted.as_str().chars();
            while let Some(ch) = chars.next() {
                match ch {
                    '\\' => out.extend(chars.next()),
                    ch => out.push(ch),
                }
            }
            out
        }
        (None, Some(plain)) => plain.as_str().into(),
        (None, None) => return None,
    };
    Some(js_trim(&name).to_string()).filter(|n| !n.is_empty())
}

/// `commandStartsWithCli`.
fn names_cli(command: &str, cli: &str) -> bool {
    let cmd = js_trim(command).to_lowercase();
    if cmd.is_empty() {
        return cli == "claude";
    }
    cmd.match_indices(cli).any(|(at, _)| {
        let before = cmd[..at].chars().next_back();
        let after = cmd[at + cli.len()..].chars().next();
        before.is_none_or(|c| c == '/' || is_js_space(c)) && after.is_none_or(is_js_space)
    })
}

pub fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `findTranscriptFile`: the conversation's own file under `~/.claude/projects`.
pub fn transcript_file(id: &str, project: &str, home: &Path) -> Option<std::path::PathBuf> {
    if project.is_empty() || !safe_id(id) {
        return None;
    }
    let dirs = project_dirs(project, home);
    let mut files = dirs.iter().map(|d| d.join(format!("{id}.jsonl")));
    files.find(|f| f.exists())
}

/// `projectDirCandidates`.
pub fn project_dirs(project: &str, home: &Path) -> Vec<std::path::PathBuf> {
    let rest = project.strip_prefix('/').unwrap_or(project);
    let plain = rest.replace('/', "-");
    let dots = rest.replace(['/', '.'], "-");
    let root = home.join(".claude/projects");
    let names = [format!("-{plain}"), plain, format!("-{dots}")];
    names.iter().map(|d| root.join(d)).collect()
}

/// `resolveResumableClaudeSessionId`: the id `--resume` finds on this disk.
pub fn resumable_on_disk(
    id: &str,
    project: &str,
    transcript: Option<&str>,
    home: &Path,
) -> Option<String> {
    if project.is_empty() {
        return None;
    }
    if !id.starts_with("term-") && transcript_file(id, project, home).is_some() {
        return Some(id.into());
    }
    let path = transcript.filter(|t| !t.is_empty() && Path::new(t).exists())?;
    let base = path.trim_end_matches('/').rsplit('/').next().unwrap_or("");
    let recorded = match base.strip_suffix(".jsonl") {
        Some(stem) if !stem.is_empty() => stem,
        _ => base,
    };
    (!recorded.starts_with("term-") && safe_id(recorded)).then(|| recorded.into())
}

pub(crate) fn text(o: &Object, key: &str) -> Option<String> {
    match o.get(&units(key)) {
        Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    }
}

/// Is the card's stored host another computer?
pub fn on_remote(card: &Object) -> bool {
    match card.get(&units("sshConfig")) {
        Some(Json::Obj(c)) => crate::ssh::is_remote(&text(c, "host").unwrap_or_default()),
        _ => false,
    }
}

/// The card's stored login, when it has one.
pub fn login(card: &Object) -> Option<crate::ssh::Login> {
    let Some(Json::Obj(c)) = card.get(&units("sshConfig")) else {
        return None;
    };
    let username = text(c, "username").filter(|u| !u.is_empty())?;
    Some(crate::ssh::Login {
        host: text(c, "host").unwrap_or_default(),
        port: match c.get(&units("port")) {
            Some(Json::Num(n)) => *n,
            _ => 22.0,
        },
        username,
        auth_method: text(c, "authMethod").unwrap_or_default(),
        key_path: text(c, "privateKeyPath"),
    })
}

/// Node takes any text with a UUID in it, and quotes it.
fn typable(id: &str) -> bool {
    has_session_uuid(id) && safe_id(id)
}

/// The word that starts a line's agent, for a line that can't be edited as it is.
fn own_word(line: &str) -> Option<&'static str> {
    match agent_kind_of_command(line) {
        Some("opencode") => Some("opencode"),
        Some("antigravity") => Some("agy"),
        _ if names_cli(line, "codex") => Some("codex"),
        _ if names_cli(line, "claude") => Some("claude"),
        _ => None,
    }
}

fn title_of(card: &Object) -> Option<String> {
    text(card, "title").map(|t| without_marks(&t))
}

/// The line as `edit` makes it of `given`; made of the agent's bare name, or left as it was, when an edit left
/// something else of it than its own words, the title, the id and the app's. Nothing when neither would keep what
/// holds the agent back and the line goes on with a conversation.
fn edited(given: &str, title: Option<&str>, id: &str, edit: impl Fn(&str) -> String) -> String {
    let line = keeping_quoted(given, &edit);
    let title = title.map(shown_title);
    let id = Some(id).filter(|id| safe_id(id)).unwrap_or_default();
    if made_of(&line, &[given, id], title.as_deref()) {
        return line;
    }
    let Some(word) = own_word(given) else {
        return given.into();
    };
    if starts_as_given(given) {
        return given.into();
    }
    if is_held(given) {
        return String::new();
    }
    let line = edit(word);
    match made_of(&line, &[word, id], title.as_deref()) {
        true => line,
        false => word.into(),
    }
}

/// Would the bare name of a line that cannot be edited lose what holds the agent back?
pub fn is_held(given: &str) -> bool {
    // `-c` is Claude's `--continue`; Codex sets something with it.
    let codex = own_word(given) == Some("codex");
    let flags = given.split(is_js_space).filter(|w| codex || *w != "-c");
    own_word(given).is_some() && is_limited(&flags.collect::<Vec<_>>().join(" "))
}

/// Is a line that cannot be edited typed as it is? Its bare name would lose what holds the agent back; but a line of a
/// conversation would go on with that one.
pub fn starts_as_given(given: &str) -> bool {
    let talks = [
        "resume",
        "continue",
        "fork",
        "session",
        "conversation",
        " -r",
    ];
    let goes_on = own_word(given) != Some("codex") && given.contains(" -c");
    is_limited(given) && !goes_on && !talks.iter().any(|t| given.contains(t))
}

fn or(text: String, other: &str) -> String {
    match text.is_empty() {
        true => other.into(),
        false => text,
    }
}

fn relaunch_flags(line: &str, card: &Object) -> String {
    let (model, effort) = (text(card, "model"), text(card, "effortLevel"));
    replace_launch_flags(line, model.as_deref(), effort.as_deref())
}

/// `buildResumeCommand(card, id)`.
pub fn resume_line(card: &Object, id: &str, home: &Path) -> String {
    let original = strip_central(&launch_command(card));
    let title = title_of(card).or_else(|| extract_name(&original));
    let line = edited(&original, title.as_deref(), id, |original| {
        strip_central(&resume_line_of(card, original.into(), id, home))
    });
    strip_central(&line)
}

fn resume_line_of(card: &Object, original: String, id: &str, home: &Path) -> String {
    let safe = id.replace('\'', r#"'"'"'"#);
    if let Some(kind @ ("opencode" | "antigravity")) = agent_kind_of_command(&original) {
        let fresh = with_opencode_standalone(&extra_agent_fresh(kind, &original));
        return match extra_agent_resume(kind, id, &original) {
            Some(resume) => format!("{} || {fresh}", with_opencode_standalone(&resume)),
            None => fresh,
        };
    }
    if names_cli(&original, "codex") {
        let base = or(strip_codex_session(&original), "codex");
        let base = relaunch_flags(&base, card);
        return match typable(id) {
            true => format!("{base} resume '{safe}' || {base}"),
            false => base,
        };
    }
    if !names_cli(&original, "claude") {
        return original;
    }
    let base = or(
        strip_session_flags(&or(original.clone(), "claude")),
        "claude",
    );
    let base = strip_session_name(&base);
    let base = reconstruct_permission_flags(&base, text(card, "permissionMode").as_deref());
    let base = relaunch_flags(&base, card);
    let title = title_of(card).or_else(|| extract_name(&original));
    let base = append_session_name(&base, title.as_deref());
    if !typable(id) {
        return base;
    }
    let project = text(card, "projectPath").unwrap_or_default();
    // A remote card's transcript is on the other computer: what is on this disk says nothing about it.
    if !on_remote(card)
        && resumable_on_disk(id, &project, text(card, "transcriptPath").as_deref(), home).is_some()
    {
        return format!("{base} --resume '{safe}'");
    }
    format!("{base} --resume '{safe}' || {base}")
}

/// Why a restart could not bring the conversation back: the card's agent has named none yet.
pub fn no_resumable_id(card: &Object, id: &str) -> bool {
    let launch = launch_command(card);
    match agent_kind_of_command(&launch) {
        Some(kind @ ("opencode" | "antigravity")) => extra_agent_resume(kind, id, "").is_none(),
        _ => (names_cli(&launch, "claude") || names_cli(&launch, "codex")) && !typable(id),
    }
}

/// `resumableIdOf`.
pub fn resumable_id(card: &Object) -> String {
    let id = text(card, "sessionId").unwrap_or_default();
    match text(card, "launchResumeId").filter(|r| !r.is_empty()) {
        Some(launched) if id.starts_with("term-") || id.starts_with("pty-") => launched,
        _ => id,
    }
}

/// `relaunchLineOf`.
fn renamed(command: &str, title: Option<&str>) -> String {
    let line = js_trim(command);
    if line.split(is_js_space).next() != Some("claude") {
        return command.into();
    }
    let title = title.filter(|t| !t.is_empty()).map(String::from);
    append_session_name(
        &strip_session_name(line),
        title.or_else(|| extract_name(line)).as_deref(),
    )
}

/// `openCardTerminal`'s line for a card that was not just rejoined.
pub fn reconnect_line(card: &Object, home: &Path) -> String {
    let id = resumable_id(card);
    if Some(&id) != text(card, "sessionId").as_ref() {
        return resume_line(card, &id, home);
    }
    let full = |o: &Object, k| text(o, k).filter(|t| !t.is_empty());
    let ssh = match card.get(&units("sshConfig")) {
        Some(Json::Obj(c)) if full(c, "username").is_some() => full(c, "command"),
        _ => None,
    };
    let stored = full(card, "startupCommand")
        .or(ssh)
        .unwrap_or_else(|| "claude".into());
    let title = title_of(card).filter(|t| !t.is_empty());
    let named = title.clone().or_else(|| extract_name(&stored));
    edited(&stored, named.as_deref(), "", |stored| {
        renamed(stored, title.as_deref())
    })
}

fn with_settings(line: &str, card: &Object, mode: Option<&str>, title: &str) -> String {
    let line = reconstruct_permission_flags(line, mode);
    append_session_name(&relaunch_flags(&line, card), Some(title))
}

/// `Fork of <title>` / `Clone of <title>`.
pub fn copy_title(kind: &str, card: &Object) -> String {
    let full = |k| text(card, k).filter(|t| !t.is_empty());
    let name = full("title").or_else(|| text(card, "projectName"));
    without_marks(&format!("{kind} of {}", name.unwrap_or_default()))
}

/// `appendSessionName(buildForkCommand(card, id), title)`.
pub fn fork_line(card: &Object, id: &str, title: &str) -> String {
    edited(&launch_command(card), Some(title), id, |launch| {
        fork_line_of(card, launch, id, title)
    })
}

fn fork_line_of(card: &Object, launch: &str, id: &str, title: &str) -> String {
    let known = !id.starts_with("term-") && safe_id(id);
    if names_cli(launch, "codex") {
        let base = relaunch_flags(&or(strip_codex_session(launch), "codex"), card);
        let line = match known {
            true => format!("{base} fork '{id}'"),
            false => format!("{base} fork --last"),
        };
        return append_session_name(&line, Some(title));
    }
    let line = match known {
        true => format!("claude --resume '{id}' --fork-session"),
        false => "claude --continue --fork-session".into(),
    };
    let skips = launch.contains("--dangerously-skip-permissions");
    let mode = text(card, "permissionMode")
        .filter(|m| !m.is_empty())
        .or_else(|| skips.then(|| "dangerouslySkipPermissions".into()));
    with_settings(&line, card, mode.as_deref(), title)
}

/// Can the card's agent be forked? The fork line is Claude's or Codex's.
pub fn forkable(card: &Object) -> bool {
    let kind = agent_kind_of_command(&launch_command(card));
    !matches!(kind, Some("opencode" | "antigravity"))
}

/// The clone route's line.
pub fn clone_line(card: &Object, title: &str) -> String {
    let full = |o: &Object, k| text(o, k).filter(|t| !t.is_empty());
    let stored = full(card, "startupCommand").or_else(|| match card.get(&units("sshConfig")) {
        Some(Json::Obj(c)) => full(c, "command"),
        _ => None,
    });
    let base = stored.unwrap_or_else(|| "claude".into());
    edited(&base, Some(title), "", |base| {
        clone_line_of(card, base, title)
    })
}

fn clone_line_of(card: &Object, base: &str, title: &str) -> String {
    if names_cli(base, "codex") {
        let line = relaunch_flags(&or(strip_codex_session(base), "codex"), card);
        return append_session_name(&line, Some(title));
    }
    let line = strip_session_name(&strip_session_flags(base));
    let mode = text(card, "permissionMode");
    with_settings(&line, card, mode.as_deref(), title)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell_words::{lex, Token};

    /// What a title, a prompt or an id says is never anything the shell runs, however the line was edited.
    #[test]
    fn a_line_that_is_not_its_own_starts_over() {
        let with = |id: &str| edited("/x/claude 'a b'", None, id, |l| format!("{l} {id}"));
        assert_eq!(with("11-22"), "/x/claude 'a b' 11-22");
        assert_eq!(with("11$(x)"), "claude");
        let twice = |l: &str| format!("{l} || {l}");
        let held = "claude --disallowedTools 'Bash Edit' --permission-mode plan";
        assert_eq!(edited(held, None, "", twice), format!("{held} || {held}"));
        let broken = |l: &str| l.replace("--effort", "$(x)") + " --continue";
        assert_eq!(
            edited("claude --effort low", None, "", broken),
            "claude --continue"
        );
        let broken = |l: &str| l.replace(" extra", " $(x)");
        let line = format!("{held} extra");
        assert_eq!(edited(&line, None, "", broken), line);
        let line = format!("{held} --resume x extra");
        assert_eq!(edited(&line, None, "", broken), "");
        let line = format!("{held} -c extra");
        assert_eq!(edited(&line, None, "", broken), "");
        assert_eq!(edited("claude -c extra", None, "", broken), "claude");
        assert_eq!(edited("codex -c x resume extra", None, "", broken), "");
        // A title that says a hidden piece's stand-in is only text.
        let title = "x'\u{FDD0}0\u{FDD0}'y";
        let named = |l: &str| append_session_name(l, Some(title));
        assert_eq!(
            edited(held, Some(title), "", named),
            format!("{held} -n \"x'0'y\"")
        );
        let cut = |l: &str| l.replace("'", "");
        assert_eq!(edited("claude x 'y'", None, "", cut), "claude x y");
        assert_eq!(
            edited("zsh -c 'a b'", None, "", |l| l.replace("-c", "-k")),
            "zsh -c 'a b'"
        );
        assert_eq!(
            edited("codex -c 'a b'", None, "", |l| l.replace("-c", "$x")),
            "codex -c 'a b'"
        );
    }

    #[test]
    fn nothing_a_card_says_is_run() {
        let id = "11111111-2222-4333-8444-555555555555";
        let said = [
            "x'\u{FDD0}0\u{FDD0}'y; touch P; '",
            "'; touch P; '",
            "\"; touch P; \"",
            "$(touch P)",
            "`touch P`",
            "x --model y'; touch P #",
            "dashboard-statusline' $(touch P) \" #",
            "x\ntouch P\n",
            "-n a; touch P",
            "x && touch P",
            "x\\",
            "é\u{2028}touch P",
        ];
        let quoted = |t: &str| format!("'{}'", t.replace('\'', "'\\''"));
        let home = Path::new("/nowhere");
        let mut read = 0;
        for text in said {
            for line in [
                format!("claude {}", quoted(text)),
                format!(
                    "claude --resume '{id}' --fork-session -n \"Fork of x\" {}",
                    quoted(text)
                ),
                format!("claude --settings {} -n {}", quoted(text), quoted(text)),
                format!("codex fork '{id}' {}", quoted(text)),
                format!("opencode --prompt {}", quoted(text)),
                "claude".to_string(),
            ] {
                let own = format!("{id}{text}");
                let mut card = Object::default();
                for (k, v) in [
                    ("sessionId", own.as_str()),
                    ("startupCommand", &line),
                    ("title", text),
                    ("permissionMode", text),
                    ("model", text),
                    ("effortLevel", "high"),
                ] {
                    card.set(units(k), Json::Str(units(v)));
                }
                let name = copy_title("Fork", &card);
                for typed in [
                    resume_line(&card, &own, home),
                    resume_line(&card, id, home),
                    reconnect_line(&card, home),
                    fork_line(&card, &own, &name),
                    clone_line(&card, &name),
                ] {
                    let tokens = lex(&typed);
                    let safe = |(_, t): &(_, Token)| match t {
                        Token::Word(_) => true,
                        Token::Active(_) => false,
                        Token::Op(op) => op == "||",
                    };
                    assert!(
                        tokens.is_some_and(|t| t.iter().all(safe)),
                        "{line:?} {text:?}: {typed:?}"
                    );
                    read += 1;
                }
            }
        }
        assert_eq!(read, said.len() * 6 * 5);
    }
}
