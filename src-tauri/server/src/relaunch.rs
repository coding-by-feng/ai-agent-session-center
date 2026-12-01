//! The line a relaunch types for a local `claude` card: `buildResumeCommand`, `reconnectResumeLine` and
//! `relaunchLineOf`. `None` when the card's line is another CLI's, a plain shell's or a central's.
use std::path::Path;
use std::sync::LazyLock;

use liteplus_jsjson::{units, Json, Object};
use regex::{Captures, Regex};

use crate::launch_line::{
    append_session_name, has_session_uuid, is_js_space, js_trim, reconstruct_permission_flags,
    replace_launch_flags, strip_session_name, JS_NONSPACE, JS_SPACE,
};
use crate::session_store::{agent_kind_of_command, launch_command};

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
    LazyLock::new(|| re(r"\s+--(?:resume\s+'[^']*'|resume\s+\S+|continue)(?-u:\b)"));
static FORK_RE: LazyLock<Option<Regex>> =
    LazyLock::new(|| re(r"\s+--fork-session(?:\s+'[^']*'|\s+\S+)?"));
static NAME_RE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    re(
        r#"(?:-n|--name)(?:\s+|=)(?:"((?:[^"\\]|\\[^\n\r\x{2028}\x{2029}])*)"|'([^']*)'|(\S+(?:\s+[^\s\-]\S*)*))"#,
    )
});

/// `stripClaudeSessionFlags`.
fn strip_session_flags(command: &str) -> Option<String> {
    let bare = PATH_RE.as_ref()?.replace(command, "claude").into_owned();
    let bare = match POSITIONAL_RE.as_ref()?.captures(&bare) {
        Some(c) => {
            let end = c.get(0)?.end();
            let word = c.get(1)?.as_str();
            match bare[end..].chars().next() {
                Some(next) if !is_js_space(next) => bare.clone(),
                _ => format!("{word}{}", &bare[end..]),
            }
        }
        None => bare,
    };
    let bare = RESUME_RE.as_ref()?.replace_all(&bare, "");
    let bare = FORK_RE.as_ref()?.replace_all(&bare, "");
    Some(js_trim(&bare).to_string())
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

/// Does the card run a Claude that is no central?
pub fn is_claude(card: &Object) -> bool {
    let command = launch_command(card);
    matches!(card.get(&units("central")), None | Some(Json::Null))
        && !command.contains("AASC_MCP_TOKEN")
        && !command.contains("mcp_servers.aasc.")
        && !matches!(
            agent_kind_of_command(&command),
            Some("opencode" | "antigravity" | "codex")
        )
        && !names_cli(&command, "codex")
        && names_cli(&command, "claude")
}

/// `buildResumeCommand(card, id)`.
pub fn resume_line(card: &Object, id: &str, home: &Path) -> Option<String> {
    if !is_claude(card) {
        return None;
    }
    let original = launch_command(card);
    let base = strip_session_flags(if original.is_empty() {
        "claude"
    } else {
        &original
    })?;
    let base = strip_session_name(if base.is_empty() { "claude" } else { &base });
    let base = reconstruct_permission_flags(&base, text(card, "permissionMode").as_deref());
    let base = replace_launch_flags(
        &base,
        text(card, "model").as_deref(),
        text(card, "effortLevel").as_deref(),
    );
    let title = text(card, "title").or_else(|| extract_name(&original));
    let base = append_session_name(&base, title.as_deref());
    // Quoting does not stop a control character: the line editor acts on it.
    if !has_session_uuid(id) || id.contains(|c: char| c.is_control()) {
        return Some(base);
    }
    let safe = id.replace('\'', r#"'"'"'"#);
    let project = text(card, "projectPath").unwrap_or_default();
    // A remote card's transcript is on the other computer: what is on this disk says nothing about it.
    if !on_remote(card)
        && resumable_on_disk(id, &project, text(card, "transcriptPath").as_deref(), home).is_some()
    {
        return Some(format!("{base} --resume '{safe}'"));
    }
    Some(format!("{base} --resume '{safe}' || {base}"))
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
pub fn reconnect_line(card: &Object, home: &Path) -> Option<String> {
    if !is_claude(card) {
        return None;
    }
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
    Some(renamed(&stored, text(card, "title").as_deref()))
}

fn with_settings(line: &str, card: &Object, mode: Option<&str>, title: &str) -> String {
    let line = reconstruct_permission_flags(line, mode);
    let (model, effort) = (text(card, "model"), text(card, "effortLevel"));
    let line = replace_launch_flags(&line, model.as_deref(), effort.as_deref());
    append_session_name(&line, Some(title))
}

/// `Fork of <title>` / `Clone of <title>`.
pub fn copy_title(kind: &str, card: &Object) -> String {
    let full = |k| text(card, k).filter(|t| !t.is_empty());
    let name = full("title").or_else(|| text(card, "projectName"));
    format!("{kind} of {}", name.unwrap_or_default())
}

/// `appendSessionName(buildForkCommand(card, id), title)`.
pub fn fork_line(card: &Object, id: &str, title: &str) -> Option<String> {
    if !is_claude(card) {
        return None;
    }
    let line = if !id.starts_with("term-") && safe_id(id) {
        format!("claude --resume '{id}' --fork-session")
    } else {
        "claude --continue --fork-session".into()
    };
    let skips = launch_command(card).contains("--dangerously-skip-permissions");
    let mode = text(card, "permissionMode")
        .filter(|m| !m.is_empty())
        .or_else(|| skips.then(|| "dangerouslySkipPermissions".into()));
    Some(with_settings(&line, card, mode.as_deref(), title))
}

/// The clone route's line.
pub fn clone_line(card: &Object, title: &str) -> Option<String> {
    let full = |o: &Object, k| text(o, k).filter(|t| !t.is_empty());
    let stored = full(card, "startupCommand").or_else(|| match card.get(&units("sshConfig")) {
        Some(Json::Obj(c)) => full(c, "command"),
        _ => None,
    });
    let base = stored.unwrap_or_else(|| "claude".into());
    if !is_claude(card) || names_cli(&base, "codex") {
        return None;
    }
    let line = strip_session_name(&strip_session_flags(&base)?);
    Some(with_settings(
        &line,
        card,
        text(card, "permissionMode").as_deref(),
        title,
    ))
}
