//! How many prompts use each command or skill (`server/commandUsage.ts`).
use std::collections::{HashMap, HashSet};

use liteplus_jsjson::{units, Json, Object, Units};

use crate::command_index::{is_space, Entry};

pub const WINDOW_MS: f64 = 90.0 * 24.0 * 60.0 * 60.0 * 1000.0;

fn is_in(u: u16, set: &str) -> bool {
    set.encode_utf16().any(|c| c == u)
}
fn letter(u: u16) -> bool {
    u8::try_from(u).is_ok_and(|b| b.is_ascii_alphanumeric())
}
fn word(u: u16) -> bool {
    letter(u) || is_in(u, "_-")
}

/// The end of the token that begins at `at` (a `/` or `$`), when one does and stands as its own word.
fn token(text: &[u16], at: usize) -> Option<usize> {
    if !text.get(at).is_some_and(|u| is_in(*u, "/$"))
        || !text.get(at + 1).is_some_and(|u| letter(*u))
    {
        return None;
    }
    let run = |from: usize| from + text[from..].iter().take_while(|u| word(**u)).count();
    let mut end = run(at + 1);
    while text.get(end).is_some_and(|u| is_in(*u, ":.")) {
        let next = run(end + 1);
        if next == end + 1 {
            break;
        }
        end = next;
    }
    let rest = &text[end..];
    let marks = rest
        .iter()
        .take_while(|u| is_in(**u, ".,;:!?)]\"'`"))
        .count();
    let alone = rest.get(marks).is_none_or(|u| is_space(*u));
    (alone || rest.starts_with(&units("]("))).then_some(end)
}

/// `promptTokens`: the tokens one prompt uses, each once, in order.
pub fn tokens(text: &[u16]) -> Vec<&[u16]> {
    let (mut found, mut seen) = (Vec::new(), HashSet::new());
    let mut at = 0;
    while at <= text.len() {
        let opened = text
            .get(at)
            .is_some_and(|u| is_space(*u) || is_in(*u, "(\"'`["));
        let start = if at == 0 && token(text, 0).is_some() {
            Some(0)
        } else {
            opened.then_some(at + 1)
        };
        match start.and_then(|start| Some((start, token(text, start)?))) {
            Some((start, end)) => {
                if seen.insert(&text[start..end]) {
                    found.push(&text[start..end]);
                }
                at = end;
            }
            None => at += 1,
        }
    }
    found
}

/// `countCommandTokens`, in the order the tokens first appear.
pub fn count(texts: &[Units]) -> Vec<(Units, f64)> {
    let mut at: HashMap<&[u16], usize> = HashMap::new();
    let mut counts: Vec<(Units, f64)> = Vec::new();
    for token in texts.iter().flat_map(|t| tokens(t)) {
        match at.get(token) {
            Some(i) => counts[*i].1 += 1.0,
            None => {
                at.insert(token, counts.len());
                counts.push((token.to_vec(), 1.0));
            }
        }
    }
    counts
}

/// `usageForEntries`.
pub fn for_entries(counts: &[(Units, f64)], entries: &[Entry]) -> Json {
    let mut names: HashSet<Units> = HashSet::new();
    for entry in entries {
        names.insert(entry.name.clone());
        if let Some(plugin) = entry.plugin.as_ref().filter(|p| !p.is_empty()) {
            names.insert([&plugin[..], &units(":"), &entry.name].concat());
        }
    }
    let mut out = Object::default();
    for (token, n) in counts {
        if names.contains(&token[1..]) {
            out.set(token.clone(), Json::Num(*n));
        }
    }
    Json::Obj(out)
}
