//! The Rust port of `server/sessionTitle.ts`.
//!
//! Lengths and slices are UTF-16 units, as in JS. The prefix regex is `/i` without `u`: only
//! ASCII letters fold, and its `\s` is JS whitespace.

#![forbid(unsafe_code)]

use serde_json::Value;

use crate::js;

const PREFIXES: &str = "please|can you|could you|help me|i want to|i need to";

fn is_space(c: u16) -> bool {
    matches!(c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A)
        || matches!(c, 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

/// `String.prototype.trim`.
fn trim(u: &[u16]) -> &[u16] {
    let keep = |c: &u16| !is_space(*c);
    let start = u.iter().position(keep).unwrap_or(u.len());
    let end = u.iter().rposition(keep).map_or(start, |e| e + 1);
    &u[start..end]
}

/// `text.replace(/^(please|…)\s+/i, '')`.
fn strip_prefix(text: &[u16]) -> &[u16] {
    for prefix in PREFIXES.split('|') {
        let (head, rest) = text.split_at(prefix.len().min(text.len()));
        let spaces = rest.iter().take_while(|c| is_space(**c)).count();
        if spaces > 0 && String::from_utf16_lossy(head).eq_ignore_ascii_case(prefix) {
            return &rest[spaces..];
        }
    }
    text
}

/// JS `String.prototype.toUpperCase` of one UTF-16 unit (a lone surrogate stays as it is).
fn upper(c: u16) -> Vec<u16> {
    match char::from_u32(u32::from(c)) {
        Some(ch) => ch
            .to_uppercase()
            .collect::<String>()
            .encode_utf16()
            .collect(),
        None => vec![c],
    }
}

/// `makeShortTitle`, as UTF-16 units.
fn short_title(prompt: &Value) -> Vec<u16> {
    let units = js::string_units(prompt).unwrap_or_default();
    let text = strip_prefix(trim(&units));
    let stop = |c: &u16| matches!(c, 0x0A | 0x2E | 0x21 | 0x3F);
    let run = text.iter().take(60).take_while(|c| !stop(c)).count();
    let text = if run > 0 { trim(&text[..run]) } else { text };
    let first = text.first().map_or(Vec::new(), |c| upper(*c));
    [&first, text.get(1..).unwrap_or(&[])].concat()
}

/// Port of `makeShortTitle` (`server/sessionTitle.ts:16`).
pub fn make_short_title(prompt: Value) -> Result<Value, String> {
    Ok(js::utf16_string(&short_title(&prompt)))
}

/// Port of `isCloneForkTemplateTitle` (`server/sessionTitle.ts:40`).
pub fn is_clone_fork_template_title(title: Option<String>) -> Result<bool, String> {
    let title = title.unwrap_or_default();
    Ok(title.starts_with("Clone of ") || title.starts_with("Fork of "))
}

/// Port of `buildAutoTitle` (`server/sessionTitle.ts:50`).
pub fn build_auto_title(project_name: Value, counter: f64, prompt: Value) -> Result<Value, String> {
    let (short, n) = (short_title(&prompt), js::number_to_string(counter));
    let middle = match short.is_empty() {
        true => format!(" — Session #{n}"),
        false => format!(" #{n} — "),
    };
    let name = js::string_units(&project_name).unwrap_or_default();
    let title = [name, middle.encode_utf16().collect(), short].concat();
    Ok(js::utf16_string(&title))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_as_js() {
        let t = |p: &str| {
            make_short_title(p.into())
                .unwrap()
                .as_str()
                .unwrap_or("?")
                .to_string()
        };
        assert_eq!(t("  please   fix the bug. Then more"), "Fix the bug");
        assert_eq!(t("PLEASE\tßtraße"), "SStraße");
        assert_eq!(t("please"), "Please");
        assert_eq!(t("...x"), "...x");
        assert_eq!(t(&"a".repeat(70)).len(), 60);
        assert_eq!(
            build_auto_title("p".into(), 2.0, "".into()),
            Ok("p — Session #2".into())
        );
        assert_eq!(
            build_auto_title("p".into(), 1.5, "go".into()),
            Ok("p #1.5 — Go".into())
        );
        assert_eq!(
            is_clone_fork_template_title(Some("Fork of x".into())),
            Ok(true)
        );
        assert_eq!(is_clone_fork_template_title(None), Ok(false));
    }
}
