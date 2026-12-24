//! `server/sessionTrim.ts`: per-session in-memory text caps. Lengths are UTF-16 units.
use liteplus_jsjson::{stringify, units, Json, Units};

pub const MAX_PROMPT_CHARS: usize = 16_000;
pub const MAX_PROMPT_HISTORY_CHARS: usize = 200_000;
pub const MAX_PROMPT_HISTORY_ENTRIES: usize = 50;
pub const MAX_CURRENT_PROMPT_CHARS: usize = 2_000;
pub const MAX_TOOL_DETAIL_CHARS: usize = 1_000;
pub const TOOL_DETAIL_KEEP: usize = 60;
pub const TRUNCATION_MARKER: &str =
    "\n\n[… truncated — full prompt kept in the session transcript]";

const SUMMARY_IS_COMPLETE: [&str; 7] =
    ["Read", "Write", "Edit", "Grep", "Glob", "WebFetch", "Task"];

pub fn truncate_text(text: &[u16], max: usize) -> Units {
    match text.get(..max) {
        Some(head) if text.len() > max => [head, &units(TRUNCATION_MARKER)].concat(),
        _ => text.to_vec(),
    }
}

pub fn trim_current_prompt(text: &[u16]) -> Units {
    truncate_text(text, MAX_CURRENT_PROMPT_CHARS)
}

/// A tool call's full input, when its one-line summary leaves something out.
pub fn tool_input_detail(tool: &str, input: &Json, summary: &[u16]) -> Option<Units> {
    if SUMMARY_IS_COMPLETE.contains(&tool) {
        return None;
    }
    let full = match (tool, input) {
        ("Bash", Json::Obj(o)) => match o.get(&units("command")) {
            Some(Json::Str(command)) => command.clone(),
            _ => return None,
        },
        (_, Json::Obj(_)) => stringify(input),
        _ => return None,
    };
    if full.len() <= summary.len() {
        return None;
    }
    Some(match full.get(..MAX_TOOL_DETAIL_CHARS) {
        Some(head) if full.len() > MAX_TOOL_DETAIL_CHARS => [head, &units("…")].concat(),
        _ => full,
    })
}

/// The index in a tool log whose detail a push just made stale, if any.
pub fn stale_detail_index(log_len: usize, keep: usize) -> Option<usize> {
    log_len.checked_sub(keep + 1)
}

/// How many of the oldest prompts to drop, given every (already truncated) prompt's length.
pub fn prompts_to_drop(lengths: &[usize]) -> usize {
    let mut drop = lengths.len().saturating_sub(MAX_PROMPT_HISTORY_ENTRIES);
    let mut total: usize = lengths[drop..].iter().sum();
    while lengths.len() - drop > 1 && total > MAX_PROMPT_HISTORY_CHARS {
        total -= lengths[drop];
        drop += 1;
    }
    drop
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_detail() {
        assert_eq!(stale_detail_index(60, TOOL_DETAIL_KEEP), None);
        assert_eq!(stale_detail_index(61, TOOL_DETAIL_KEEP), Some(0));
    }
}
