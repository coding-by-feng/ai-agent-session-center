//! `server/sessionAliasResolver.ts`.
use std::collections::HashSet;

/// Follows session-id aliases to a live session; `None` on a gap or a cycle.
pub fn follow(
    id: &str,
    has: impl Fn(&str) -> bool,
    alias: impl Fn(&str) -> Option<String>,
) -> Option<String> {
    let (mut current, mut visited) = (id.to_string(), HashSet::new());
    while !current.is_empty() && visited.insert(current.clone()) {
        if has(&current) {
            return Some(current);
        }
        current = alias(&current)?;
    }
    None
}
