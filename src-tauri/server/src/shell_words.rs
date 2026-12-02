//! A typed line as the shell reads it. The launch lines are edited as text (as Node does), so what comes out is read
//! back before it is typed: every word of it must be one that went in, or one the app puts there itself.
use std::collections::HashSet;
use std::ops::Range;

use crate::launch_line::quote_session_title;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Token {
    /// A word the shell takes as it is, with its quotes off.
    Word(String),
    /// A word it acts on (`$x`, `*`, `~`, `!`…), as written.
    Active(String),
    /// `;`, `&&`, `|`, `(`, a redirect, a line end.
    Op(String),
}

/// The line's tokens; `None` when its quotes do not close, or it has what this does not read (a backquote, `$(`,
/// `${`, `$'`, a control character).
pub fn lex(line: &str) -> Option<Vec<(Range<usize>, Token)>> {
    let mut out = Vec::new();
    let mut word: Option<(usize, String, bool)> = None;
    let mut chars = line.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        let is_op = |c: char| ";&|<>()\n".contains(c);
        if c == ' ' || c == '\t' || is_op(c) {
            end_word(&mut out, &mut word, line, at);
            if is_op(c) {
                let mut to = at + c.len_utf8();
                while let Some((_, c)) = chars.next_if(|(_, c)| is_op(*c)) {
                    to += c.len_utf8();
                }
                out.push((at..to, Token::Op(line[at..to].into())));
            }
            continue;
        }
        let starts = word.is_none();
        let (_, text, active) = word.get_or_insert((at, String::new(), false));
        match c {
            // `$'…'` has escapes of its own.
            '\'' if line[..at].ends_with('$') && *active => return None,
            '\'' => loop {
                match chars.next()?.1 {
                    '\'' => break,
                    c => text.push(c),
                }
            },
            '"' => loop {
                match chars.next()?.1 {
                    '"' => break,
                    '\\' => match chars.next()?.1 {
                        '\n' => return None,
                        c @ ('$' | '`' | '"' | '\\') => text.push(c),
                        c => text.extend(['\\', c]),
                    },
                    '`' => return None,
                    c => {
                        if c == '$' && chars.peek().is_some_and(|(_, c)| "({".contains(*c)) {
                            return None;
                        }
                        *active |= c == '$';
                        text.push(c);
                    }
                }
            },
            '\\' => match chars.next()?.1 {
                '\n' => return None,
                c => text.push(c),
            },
            '`' => return None,
            c if c.is_control() => return None,
            '$' if chars.peek().is_some_and(|(_, c)| "({".contains(*c)) => return None,
            c => {
                *active |= "$*?[]{}!".contains(c) || (starts && "~=#^%".contains(c));
                text.push(c);
            }
        }
    }
    end_word(&mut out, &mut word, line, line.len());
    Some(out)
}

fn end_word(
    out: &mut Vec<(Range<usize>, Token)>,
    word: &mut Option<(usize, String, bool)>,
    line: &str,
    to: usize,
) {
    if let Some((from, text, active)) = word.take() {
        let token = match active {
            true => Token::Active(line[from..to].into()),
            false => Token::Word(text),
        };
        out.push((from..to, token));
    }
}

/// What the app itself puts in a line.
const OWN: &str = r#"claude codex opencode agy || --standalone --model --effort minimal low medium high xhigh max
 --dangerously-skip-permissions --permission-mode full-auto auto-edit --resume --continue --fork-session -n
 resume fork --last -s --conversation -c 'model_reasoning_effort="minimal"' 'model_reasoning_effort="low"'
 'model_reasoning_effort="medium"' 'model_reasoning_effort="high"' 'model_reasoning_effort="xhigh"'"#;

fn is_model(word: &str) -> bool {
    let safe = |b: u8| b.is_ascii_alphanumeric() || b"._-".contains(&b);
    !word.is_empty() && word.bytes().all(safe)
}

/// Is every token of `line` one of `from`'s lines', of the app's own, the title, or the value of a `--model`?
pub fn made_of(line: &str, from: &[&str], title: Option<&str>) -> bool {
    let Some(tokens) = lex(line) else {
        return false;
    };
    let titled = title.map(quote_session_title).unwrap_or_default();
    let mut known: HashSet<Token> = HashSet::new();
    for given in from.iter().copied().chain([OWN, &titled]) {
        let given = lex(given).unwrap_or_default();
        known.extend(given.into_iter().map(|(_, token)| token));
    }
    let mut last: Option<&Token> = None;
    tokens.iter().all(|(_, token)| {
        let after_model = last == Some(&Token::Word("--model".into()));
        last = Some(token);
        let model = |t: &Token| matches!(t, Token::Word(w) if is_model(w));
        known.contains(token) || (after_model && model(token))
    })
}

/// The line as it may be typed: a shell's line editor acts on control characters, in quotes too.
pub fn typed(line: &str) -> String {
    line.chars()
        .map(|c| if c == '\t' { ' ' } else { c })
        .filter(|c| *c == '\n' || !c.is_control())
        .collect()
}

/// The same line in ASCII, without line ends inside its words and without `!`: a line editor may take the bytes of a
/// letter for its keys, lose what is typed ahead while it goes from one line to the next, and expand a `!` on the later
/// lines of a quoted text (oh-my-zsh's space key does), with quotes of its own.
pub fn plain(line: &str) -> String {
    let Some(tokens) = lex(line) else {
        return line.into();
    };
    let mut out = String::new();
    let mut copied = 0;
    for (range, token) in tokens {
        let Token::Word(text) = token else { continue };
        if text
            .chars()
            .all(|c| c.is_ascii() && !c.is_control() && c != '!')
        {
            continue;
        }
        out.push_str(&line[copied..range.start]);
        // A setting's name, or a flag's, stays outside: the shell would not know `NAME=` from within quotes.
        let name = text.find('=').map_or("", |n| &text[..=n]);
        let name_like = |c: char| c.is_ascii_alphanumeric() || "_-=".contains(c);
        let kept = match line[range.start..].starts_with(name) && name.chars().all(name_like) {
            true => name.len(),
            false => 0,
        };
        out.push_str(&text[..kept]);
        out.push_str(&printf(&text[kept..]));
        copied = range.end;
    }
    out + &line[copied..]
}

/// A line as it may be typed into a shell: in ASCII, on one line, with nothing a line editor acts on. `None` when that
/// cannot be told of it: it cannot be read, or a word the shell acts on holds such a character.
pub fn enterable(line: &str) -> Option<String> {
    let line = plain(&typed(line));
    let safe = |c: char| c.is_ascii() && c != '\n' && c != '!';
    line.chars().all(safe).then_some(line)
}

/// The word, spelt by `printf`.
fn printf(text: &str) -> String {
    let mut out = String::from("\"$(printf '");
    for (i, b) in text.bytes().enumerate() {
        match b {
            b'-' if i == 0 => out.push_str("\\055"),
            b if b.is_ascii_alphanumeric() || b" ._,:/@=+-".contains(&b) => out.push(b.into()),
            b => out.push_str(&format!("\\{b:03o}")),
        }
    }
    out + "')\""
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(line: &str) -> Option<Vec<Token>> {
        Some(lex(line)?.into_iter().map(|(_, t)| t).collect())
    }

    #[test]
    fn a_line_as_the_shell_reads_it() {
        let word = |t: &str| Token::Word(t.into());
        let active = |t: &str| Token::Active(t.into());
        assert_eq!(
            words(r#"claude 'a b'"c\"d"\e || x;y"#),
            Some(vec![
                word("claude"),
                word("a bc\"de"),
                Token::Op("||".into()),
                word("x"),
                Token::Op(";".into()),
                word("y")
            ])
        );
        assert_eq!(words("\\$'b'"), Some(vec![word("$b")]));
        for t in ["$x", "*", "~", "\"$x\"", "a[1]", "#x", "=x", "!x"] {
            assert_eq!(words(t), Some(vec![active(t)]), "{t}");
        }
        for t in [
            "'x",
            "\"x",
            "x\\",
            "`x`",
            "\"`x`\"",
            "\"$(x)\"",
            "\"a${x}\"",
            "$(x)",
            "a${x}",
            "$'x'",
            "a$'x\\''",
            "a\u{3}",
            "'a\\'b'",
        ] {
            assert_eq!(words(t), None, "{t}");
        }
        assert_eq!(
            words("a~b a=b a#b"),
            Some(vec![word("a~b"), word("a=b"), word("a#b")])
        );
    }

    #[test]
    fn only_what_went_in_comes_out() {
        let from = ["claude --x 'p ; rm'"];
        let ok = |line: &str| made_of(line, &from, Some("a $(b)"));
        assert!(ok(
            "claude --model opus-5 --x 'p ; rm' -n \"a \\$(b)\" --resume || claude"
        ));
        assert!(ok("claude \"p ; rm\""));
        for line in [
            "claude --x p ; rm",
            "claude --y",
            "claude -n \"a $(b)\"",
            "claude 'x",
            "claude p",
        ] {
            assert!(!ok(line), "{line}");
        }
    }

    #[test]
    fn nothing_the_line_editor_acts_on() {
        assert_eq!(typed("a\u{3}b\tc\nd\u{7f}\u{9b}"), "ab c\nd");
        assert_eq!(plain("claude -n \"a b\" $x"), "claude -n \"a b\" $x");
        assert_eq!(
            plain("claude 'é%!\n' && x"),
            "claude \"$(printf '\\303\\251\\045\\041\\012')\" && x"
        );
        assert_eq!(plain("claude 'é"), "claude 'é");
        assert_eq!(plain("claude é=1"), "claude \"$(printf '\\303\\251=1')\"");
        assert_eq!(plain("claude 'a!b'"), "claude \"$(printf 'a\\041b')\"");
        assert_eq!(
            plain("claude '-é'"),
            "claude \"$(printf '\\055\\303\\251')\""
        );
        assert_eq!(plain("A='é' claude"), "A=\"$(printf '\\303\\251')\" claude");
        assert_eq!(
            plain("claude --x='é=1'"),
            "claude --x=\"$(printf '\\303\\251=1')\""
        );
        assert_eq!(plain("claude 'A=é'"), "claude \"$(printf 'A=\\303\\251')\"");
        assert_eq!(plain("claude 'a\nb'"), "claude \"$(printf 'a\\012b')\"");
        assert_eq!(plain("claude é"), "claude \"$(printf '\\303\\251')\"");
        assert_eq!(plain("cd 'a\u{15}b'"), "cd \"$(printf 'a\\025b')\"");
    }

    #[test]
    fn what_cannot_be_read_is_not_typed_unless_it_is_harmless() {
        let same = |l: &str| assert_eq!(enterable(l).as_deref(), Some(l));
        same("claude \"${x:-1}\" `y`");
        same("claude \"hi\" $x");
        for line in [
            "claude \"$(x)\" é",
            "claude \"$(x)\" !y",
            "claude \"$(x)\"\ny",
            "claude \"$x é\"",
            "claude \"$x!\"",
            "claude !x",
            "claude \"$x\ny\"",
            "claude\nls",
        ] {
            assert_eq!(enterable(line), None, "{line}");
        }
        assert_eq!(
            enterable("claude \"hi! \\!\"").as_deref(),
            Some("claude \"$(printf 'hi\\041 \\134\\041')\"")
        );
        assert_eq!(
            enterable("claude 'é\u{15}'").as_deref(),
            Some("claude \"$(printf '\\303\\251')\"")
        );
    }
}
