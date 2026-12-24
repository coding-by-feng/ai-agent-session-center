//! `server/sessionTitle.ts` on UTF-16 text (the same rules as `port/title`, which passed its gate).
use liteplus_jsjson::{number_to_string, units, Units};

const PREFIXES: [&str; 6] = [
    "please",
    "can you",
    "could you",
    "help me",
    "i want to",
    "i need to",
];

fn is_space(c: u16) -> bool {
    matches!(c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A)
        || matches!(c, 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

fn trim(u: &[u16]) -> &[u16] {
    let start = u.iter().position(|c| !is_space(*c)).unwrap_or(u.len());
    let end = u
        .iter()
        .rposition(|c| !is_space(*c))
        .map_or(start, |e| e + 1);
    &u[start..end]
}

/// `/^(please|…)\s+/i` without `u`: ASCII case folding only.
fn strip_prefix(text: &[u16]) -> &[u16] {
    for prefix in PREFIXES {
        let (head, rest) = text.split_at(prefix.len().min(text.len()));
        let spaces = rest.iter().take_while(|c| is_space(**c)).count();
        if spaces > 0 && String::from_utf16_lossy(head).eq_ignore_ascii_case(prefix) {
            return &rest[spaces..];
        }
    }
    text
}

/// `toUpperCase` of one UTF-16 unit (a lone surrogate stays).
fn upper(c: u16) -> Units {
    char::from_u32(u32::from(c)).map_or(vec![c], |ch| units(&ch.to_uppercase().collect::<String>()))
}

pub fn make_short_title(prompt: &[u16]) -> Units {
    let text = strip_prefix(trim(prompt));
    let run = text
        .iter()
        .take(60)
        .take_while(|c| !matches!(c, 0x0A | 0x2E | 0x21 | 0x3F))
        .count();
    let text = if run > 0 { trim(&text[..run]) } else { text };
    let first = text.first().map_or(Vec::new(), |c| upper(*c));
    [&first[..], text.get(1..).unwrap_or(&[])].concat()
}

pub fn build_auto_title(project: &[u16], counter: f64, prompt: &[u16]) -> Units {
    let (short, n) = (make_short_title(prompt), number_to_string(counter));
    let middle = if short.is_empty() {
        format!(" — Session #{n}")
    } else {
        format!(" #{n} — ")
    };
    [project.to_vec(), units(&middle), short].concat()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn titles_as_js() {
        let t = |p: &str| String::from_utf16_lossy(&make_short_title(&units(p)));
        assert_eq!(t("  please   fix the bug. Then more"), "Fix the bug");
        assert_eq!(t("PLEASE\tßtraße"), "SStraße");
        assert_eq!(t("...x"), "...x");
        let b = |c: f64, p: &str| {
            String::from_utf16_lossy(&build_auto_title(&units("p"), c, &units(p)))
        };
        assert_eq!(b(2.0, ""), "p — Session #2");
        assert_eq!(b(1.5, "go"), "p #1.5 — Go");
    }
}
