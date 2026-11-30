//! Launch lines for a plain `claude` card (no stored startup line, permission mode, model or
//! effort): `buildResumeLine`'s Claude branch, where every flag helper leaves `claude` as it is.

/// `CLAUDE_SESSION_UUID_RE.test(id)`: a UUID anywhere in the id, any case (the pattern is not
/// anchored).
fn has_uuid(id: &str) -> bool {
    let b = id.as_bytes();
    let groups = [8, 4, 4, 4, 12];
    let len = 36;
    (0..b.len().saturating_sub(len - 1)).any(|start| {
        let mut i = start;
        groups.iter().enumerate().all(|(g, &n)| {
            let ok = (i..i + n).all(|k| b[k].is_ascii_hexdigit());
            i += n;
            let dash = g == groups.len() - 1 || b.get(i) == Some(&b'-');
            i += 1;
            ok && dash
        })
    })
}

/// `buildResumeCommand` for a plain `claude` card resumed by the terminal route (no title, no
/// project path, so the resume is never "certain" and keeps its fresh fallback).
pub fn plain_claude_resume(id: &str) -> String {
    if !has_uuid(id) {
        return "claude".into();
    }
    let safe = id.replace('\'', "'\"'\"'");
    format!("claude --resume '{safe}' || claude")
}

/// `STATUS_LINE_TAP_SETTINGS`, as the `--settings` flag.
pub const STATUS_LINE_TAP_FLAG: &str = " --settings '{\"statusLine\":{\"type\":\"command\",\"command\":\"~/.claude/hooks/dashboard-statusline.sh\"}}'";

/// `isStatusLineTapEnabled() && isStatusLineTapInstalled()`: not turned off, script in `home`.
pub fn status_line_tap_on(home: &std::path::Path, disabled: bool) -> bool {
    !disabled && home.join(".claude/hooks/dashboard-statusline.sh").exists()
}

/// `quoteSessionTitle`: control runs become one space, `!` the full-width one, `\ $ ` "` escaped.
pub fn quote_session_title(title: &str) -> String {
    let mut out = String::from("\"");
    let mut in_control = false;
    for c in title.chars() {
        if c <= '\u{1F}' || c == '\u{7F}' {
            if !in_control {
                out.push(' ');
            }
            in_control = true;
            continue;
        }
        in_control = false;
        match c {
            '!' => out.push('\u{FF01}'),
            '\\' | '$' | '`' | '"' => {
                out.push('\\');
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

/// JS `trim` whitespace.
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| {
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
    })
}

/// `appendSessionName` for a command with no `-n` of its own: `<command> -n "<title>"` for a
/// Claude command and a title that is not blank once control runs are spaces.
pub fn append_session_name(command: &str, title: Option<&str>) -> String {
    if !command.starts_with("claude") {
        return command.into();
    }
    let spaced: String = {
        let mut out = String::new();
        let mut in_control = false;
        for c in title.unwrap_or("").chars() {
            if c <= '\u{1F}' || c == '\u{7F}' {
                if !in_control {
                    out.push(' ');
                }
                in_control = true;
            } else {
                in_control = false;
                out.push(c);
            }
        }
        out
    };
    let t = js_trim(&spaced);
    if t.is_empty() {
        return command.into();
    }
    format!("{command} -n {}", quote_session_title(t))
}

/// `applyStatusLineTap`: after the first word of each simple command that is `claude` and has no
/// `--settings` argument. Quotes are honoured when splitting commands (`||`, `&&`, `|`, `;`, `&`)
/// and words.
pub fn apply_status_line_tap(command: &str) -> String {
    let b = command.as_bytes();
    // Each simple command: (first word span, has --settings).
    let mut cmds: Vec<(Option<(usize, usize)>, bool)> = vec![(None, false)];
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        if c == b' ' || c == b'\t' || c == b'\n' {
            i += 1;
            continue;
        }
        if matches!(c, b'|' | b'&' | b';') {
            i += if b.get(i + 1) == Some(&c) && c != b';' {
                2
            } else {
                1
            };
            cmds.push((None, false));
            continue;
        }
        let start = i;
        while i < b.len() && !matches!(b[i], b' ' | b'\t' | b'\n' | b'|' | b'&' | b';') {
            match b[i] {
                b'\'' => {
                    i += 1;
                    while i < b.len() && b[i] != b'\'' {
                        i += 1;
                    }
                    i += 1;
                }
                b'"' => {
                    i += 1;
                    while i < b.len() && b[i] != b'"' {
                        i += if b[i] == b'\\' { 2 } else { 1 };
                    }
                    i += 1;
                }
                b'\\' => i += 2,
                _ => i += 1,
            }
        }
        let end = i.min(b.len());
        let word = &command[start..end];
        if let Some(cur) = cmds.last_mut() {
            match cur.0 {
                None => cur.0 = Some((start, end)),
                Some(_) => {
                    if word == "--settings" || word.starts_with("--settings=") {
                        cur.1 = true;
                    }
                }
            }
        }
    }
    let mut out = String::new();
    let mut copied = 0;
    for (first, has) in cmds {
        let Some((s, e)) = first else { continue };
        if has || &command[s..e] != "claude" {
            continue;
        }
        out.push_str(&command[copied..e]);
        out.push_str(STATUS_LINE_TAP_FLAG);
        copied = e;
    }
    out.push_str(&command[copied..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resume_lines() {
        let id = "0b6c1f2e-1111-4222-8333-944455556666";
        assert_eq!(
            plain_claude_resume(id),
            format!("claude --resume '{id}' || claude")
        );
        assert_eq!(
            plain_claude_resume(&id.to_uppercase()),
            format!("claude --resume '{}' || claude", id.to_uppercase())
        );
        assert_eq!(plain_claude_resume("term-1-abc"), "claude");
        assert_eq!(
            plain_claude_resume(&format!("x'{id}")),
            format!("claude --resume 'x'\"'\"'{id}' || claude")
        );
        assert_eq!(
            plain_claude_resume("0b6c1f2e-1111-4222-8333-94445555666"),
            "claude"
        );
        assert_eq!(
            plain_claude_resume("0b6c1f2e_1111-4222-8333-944455556666"),
            "claude"
        );
    }

    #[test]
    fn names_and_tap() {
        assert_eq!(
            append_session_name("claude", Some("Alpha")),
            "claude -n \"Alpha\""
        );
        assert_eq!(
            append_session_name("claude", Some(" a!\u{1}\u{2}$\"b ")),
            "claude -n \"a\u{FF01} \\$\\\"b\""
        );
        assert_eq!(append_session_name("claude", Some("\u{1} ")), "claude");
        assert_eq!(append_session_name("claude", None), "claude");
        let tap = STATUS_LINE_TAP_FLAG;
        assert_eq!(
            apply_status_line_tap("claude -n \"a || b\""),
            format!("claude{tap} -n \"a || b\"")
        );
        assert_eq!(
            apply_status_line_tap("claude --resume 'x' || claude"),
            format!("claude{tap} --resume 'x' || claude{tap}")
        );
        assert_eq!(
            apply_status_line_tap("claude --settings x"),
            "claude --settings x"
        );
        assert_eq!(apply_status_line_tap("echo claude"), "echo claude");
    }
}
