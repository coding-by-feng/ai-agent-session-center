//! When a just-launched Codex card is at its input (`codexReadyWatch.ts`, `codexTrust.ts`), and which programs are
//! agents (`isAgentProcessName`).
use crate::shell_words::Token;
use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;

use crate::launch_line::is_js_space;

pub const POLL_MS: u64 = 250;
pub const QUIET_MS: u64 = 1_500;
/// Enough of a full-screen redraw to still hold its input row.
pub const KEEP: usize = 8_192;

static ANSI_RE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]").ok()
});

/// `showsCodexInput`: the output ends on Codex's input row.
pub fn shows_input(output: &str) -> bool {
    let Some(re) = ANSI_RE.as_ref() else {
        return false;
    };
    let text = re.replace_all(output, "");
    let Some((_, after)) = text.rsplit_once('\u{203a}') else {
        return false;
    };
    let row = after.trim_start_matches(is_js_space);
    let digits = row.len() - row.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let menu = digits > 0 && row[digits..].starts_with('.');
    !menu && !after.to_ascii_lowercase().contains("press enter")
}

/// The last `KEEP` UTF-16 units of `seen` and `chunk`.
pub fn keep(seen: &mut String, chunk: &str) {
    seen.push_str(chunk);
    let mut extra = seen.encode_utf16().count().saturating_sub(KEEP);
    let mut cut = 0;
    for c in seen.chars() {
        if extra == 0 {
            break;
        }
        extra = extra.saturating_sub(c.len_utf16());
        cut += c.len_utf8();
    }
    seen.drain(..cut);
}

/// Does the line start Codex in another folder, or with other settings about folders, than its card's? Then the
/// card's folder being trusted says nothing about the question on the screen.
pub fn moves_folder(command: &str) -> bool {
    let Some(tokens) = crate::shell_words::lex(command) else {
        return true;
    };
    let words: Vec<&str> = tokens
        .iter()
        .map(|(_, token)| match token {
            Token::Word(text) => Some(text.as_str()),
            Token::Op(op) if op == "||" => Some("||"),
            // What it stands for is not known, nor what another command does to the folder.
            _ => None,
        })
        .collect::<Option<_>>()
        .unwrap_or_else(|| vec!["--cd"]);
    let other = |run: &[&str]| {
        run.first()
            .is_none_or(|w| w.rsplit('/').next() != Some("codex"))
    };
    if words.split(|w| *w == "||").any(other) {
        return true;
    }
    words.iter().enumerate().any(|(i, word)| {
        let value = words.get(i + 1).copied().unwrap_or("");
        let is = |flag: &str| word.starts_with(flag);
        is("--cd")
            || is("--profile")
            || is("-C")
            || is("-p")
            || ((is("-c") || is("--config")) && format!("{word} {value}").contains("projects"))
    })
}

/// `trustedFolders`: the folders a Codex config lists as trusted; none for text that does not parse.
pub fn trusted_folders(text: &str) -> Vec<String> {
    let Ok(doc) = text.parse::<toml::Table>() else {
        return Vec::new();
    };
    let Some(toml::Value::Table(projects)) = doc.get("projects") else {
        return Vec::new();
    };
    let trusted =
        |v: &toml::Value| v.get("trust_level").and_then(toml::Value::as_str) == Some("trusted");
    let folders = projects.iter().filter(|(_, v)| v.is_table() && trusted(v));
    folders.map(|(path, _)| path.clone()).collect()
}

const AGENTS: [&str; 6] = ["claude", "codex", "gemini", "node", "opencode", "agy"];

/// `NATIVE_CLAUDE_VERSION`.
fn version_shaped(name: &str) -> bool {
    let (numbers, tail) = match name.split_once('-') {
        Some((numbers, tail)) => (numbers, Some(tail)),
        None => (name, None),
    };
    let parts: Vec<&str> = numbers.split('.').collect();
    let number = |p: &&str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit());
    parts.len() == 3
        && parts.iter().all(number)
        && tail.is_none_or(|t| {
            !t.is_empty() && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.')
        })
}

/// `isAgentProcessName`: a terminal's foreground program is an agent.
pub fn is_agent_process(name: &str, home: &Path) -> bool {
    if name.contains(|c| is_js_space(c) || c == '\0') {
        return false;
    }
    let absolute = name.starts_with('/');
    let program = match absolute {
        true => name.trim_end_matches('/').rsplit('/').next().unwrap_or(""),
        false => name,
    };
    if AGENTS.contains(&program.to_lowercase().as_str()) {
        return true;
    }
    let binary = home.join(".local/share/claude/versions").join(program);
    version_shaped(program)
        && binary.exists()
        && (!absolute || Path::new(&crate::project_files::resolve("/", name)) == binary)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_that_moves_its_folder() {
        for line in [
            "codex",
            "codex -m x 'C'",
            "codex resume x -a never",
            "codex -c model=x",
        ] {
            assert!(!moves_folder(line), "{line}");
        }
        for line in [
            "codex -C /x",
            "codex -C/x",
            "codex '-C' /x",
            "codex --cd /x",
            "codex --cd=/x",
            "codex '--cd' /x",
            "codex -p x",
            "codex -px",
            "codex --profile x",
            "codex --profile=x",
            "codex -c projects.x=1",
            "codex -cprojects.x=1",
            "codex -{C,x} /etc",
            "codex ${V}/etc",
            "codex || cd /x",
            "cd /x && codex",
            "codex --config projects.x=1",
            "codex --config=projects.x=1",
            "codex 'x",
        ] {
            assert!(moves_folder(line), "{line}");
        }
    }
}
