//! `startExternalDiscovery`'s parts (`server/processMonitor.ts`) and what the store does with a process
//! it found (`registerDiscoveredSession`, `reconcileDiscoveredSessions`). Plan usage is not ported.
use std::collections::HashSet;
use std::sync::LazyLock;

use liteplus_jsjson::{units, Json, Object, Units};
use regex::Regex;

use crate::launch_line::{js_trim, JS_NONSPACE, JS_SPACE};
use crate::session_store::{field, num, obj, put, s, text, truthy, Store};

/// `EXTERNAL_DISCOVERY_INTERVAL_MS`.
pub const SCAN_EVERY_MS: u64 = 20_000;

/// `DiscoveredProcess`.
#[derive(Default)]
pub struct Found {
    pub pid: i64,
    pub tty: String,
    pub cwd: String,
    pub name: Option<String>,
    pub model: Option<String>,
}

/// What to announce after a change.
pub enum Told {
    Updated(Units),
    Removed(Units),
}

fn matches(cell: &LazyLock<Option<Regex>>, t: &str) -> bool {
    cell.as_ref().is_some_and(|re| re.is_match(t))
}

/// `isInteractiveClaude`.
pub fn is_interactive_claude(args: &str) -> bool {
    static NAME: LazyLock<Option<Regex>> =
        LazyLock::new(|| Regex::new(&format!(r"^(?:{JS_NONSPACE}*/)?claude(?:{JS_SPACE}|$)")).ok());
    static INFRA: LazyLock<Option<Regex>> = LazyLock::new(|| {
        Regex::new(&format!(
            r"(?:^|{JS_SPACE})(?:daemon|bg-pty-host|bg-spare)(?:{JS_SPACE}|$)"
        ))
        .ok()
    });
    static HEADLESS: LazyLock<Option<Regex>> = LazyLock::new(|| {
        Regex::new(&format!(
            r"--print|stream-json|--output-format|mcp-server|mcp{JS_SPACE}"
        ))
        .ok()
    });
    matches(&NAME, args) && !matches(&INFRA, args) && !matches(&HEADLESS, args)
}

/// `parseNameFlag`.
pub fn name_flag(args: &str) -> Option<String> {
    static FLAG: LazyLock<Option<Regex>> =
        LazyLock::new(|| Regex::new(&format!("{JS_SPACE}--")).ok());
    let rest = &args[args.find(" -n ")? + 4..];
    let cut = FLAG.as_ref()?.find(rest).map_or(rest.len(), |m| m.start());
    let name = js_trim(&rest[..cut]);
    (!name.is_empty()).then(|| name.to_string())
}

/// `parseModelFlag`.
pub fn model_flag(args: &str) -> Option<String> {
    static MODEL: LazyLock<Option<Regex>> =
        LazyLock::new(|| Regex::new(&format!("--model{JS_SPACE}+({JS_NONSPACE}+)")).ok());
    Some(MODEL.as_ref()?.captures(args)?.get(1)?.as_str().to_string())
}

/// `parseInt(text.trim(), 10)`, when positive (a pid).
pub fn pid_of(t: &str) -> Option<i64> {
    let t = js_trim(t);
    let digits = t.strip_prefix('+').unwrap_or(t);
    let end = digits
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(digits.len());
    digits[..end].parse().ok().filter(|n| *n > 0)
}

/// Whether `root` is an ancestor of `pid`, by a `pid ppid` table.
pub fn descends(table: &str, pid: i64, root: i64) -> bool {
    let row = |l: &str| {
        let mut w = l.split_whitespace();
        Some((w.next()?.parse().ok()?, w.next()?.parse().ok()?))
    };
    let parents: std::collections::HashMap<i64, i64> = table.lines().filter_map(row).collect();
    let mut at = pid;
    // A table read while processes come and go can loop.
    for _ in 0..=parents.len() {
        match parents.get(&at) {
            Some(up) if *up == root && root > 0 => return true,
            Some(up) => at = *up,
            None => return false,
        }
    }
    false
}

fn ended(o: &Object) -> bool {
    field(o, "status") == Some(&s("ended"))
}

fn length(o: &Object, key: &str) -> usize {
    match field(o, key) {
        Some(Json::Arr(a)) => a.len(),
        _ => 0,
    }
}

impl Store {
    /// The pids a pass skips: all bound ones, except those only a discovered card holds.
    pub fn tracked_pids(&self) -> HashSet<i64> {
        let found = |id: &Units| {
            let o = self.sessions.get(id);
            id.starts_with(&units("external-")) && o.is_some_and(|o| num(o, "cachedPid") != 0.0)
        };
        let bound = self.matching.pid_to_session.iter();
        let bound = bound.filter(|(_, id)| !found(id)).map(|(pid, _)| *pid);
        let held = self.sessions.iter().filter(|(id, _)| !found(id));
        let held = held.map(|(_, o)| num(o, "cachedPid") as i64);
        bound.chain(held).filter(|pid| *pid != 0).collect()
    }

    /// The processes a pass looks at: what `pgrep` listed, less `mine` and the tracked ones.
    pub fn untracked(&self, listed: &str, mine: i64) -> Vec<i64> {
        let tracked = self.tracked_pids();
        let pids = listed.lines().filter_map(pid_of);
        pids.filter(|p| *p != mine && !tracked.contains(p))
            .collect()
    }

    fn drop_duplicate(&mut self, id: &Units) -> Option<Told> {
        let pid = num(self.sessions.get(id)?, "cachedPid") as i64;
        if self.matching.pid_to_session.get(&pid) == Some(id) {
            self.matching.pid_to_session.remove(&pid);
        }
        self.remove(id).then(|| Told::Removed(id.clone()))
    }

    /// `reconcileOwnedPid`: the process runs in this dashboard terminal.
    fn bind_owned(&mut self, pid: i64, terminal: &Units) -> Vec<Told> {
        let stale = units(&format!("external-{pid}"));
        let mut told: Vec<Told> = self.drop_duplicate(&stale).into_iter().collect();
        let owner = if self.sessions.contains_key(terminal) {
            Some(terminal.clone())
        } else {
            let on = |id: &Units| {
                let o = self.sessions.get(id)?;
                (text(o, "terminalId") == Some(terminal)).then(|| id.clone())
            };
            self.ids().iter().find_map(on)
        };
        let Some((id, o)) = owner.and_then(|id| Some((id.clone(), self.sessions.get_mut(&id)?)))
        else {
            return told;
        };
        let held = num(o, "cachedPid");
        if ended(o) || held == pid as f64 {
            return told;
        }
        put(o, "cachedPid", Json::Num(pid as f64));
        let session = text(o, "sessionId").cloned().unwrap_or_default();
        if held != 0.0 {
            self.matching.pid_to_session.remove(&(held as i64));
        }
        self.matching.pid_to_session.insert(pid, session);
        told.push(Told::Updated(id));
        told
    }

    /// `registerDiscoveredSession`; `owner` is the terminal whose shell started the process.
    pub fn register_found(&mut self, found: &Found, owner: Option<&Units>, now: f64) -> Vec<Told> {
        if let Some(terminal) = owner {
            return self.bind_owned(found.pid, terminal);
        }
        let pid = found.pid;
        let holds = |o: &Object| field(o, "cachedPid") == Some(&Json::Num(pid as f64));
        if self.matching.pid_to_session.contains_key(&pid) || self.sessions.values().any(holds) {
            return Vec::new();
        }
        let cwd = found.cwd.strip_suffix('/').unwrap_or(&found.cwd);
        if cwd.is_empty() {
            return Vec::new();
        }
        let path = units(cwd);
        let launching = |o: &Object| {
            let at = text(o, "projectPath");
            let at = at.map(|p| p.strip_suffix(&[u16::from(b'/')]).unwrap_or(p));
            field(o, "status") == Some(&s("connecting")) && at == Some(&path)
        };
        if self.sessions.values().any(launching) {
            return Vec::new();
        }
        let id = units(&format!("external-{pid}"));
        if let Some(existing) = self.sessions.get(&id) {
            if !ended(existing) {
                return Vec::new();
            }
            self.remove(&id);
        }
        let card = found_card(found, cwd, &id, self.matching.share_new, now);
        self.order.push(id.clone());
        self.sessions.insert(id.clone(), card);
        self.attach_plan(&id, now);
        self.matching.pid_to_session.insert(pid, id.clone());
        vec![Told::Updated(id)]
    }

    /// `reconcileDiscoveredSessions`: empty cards shadowing another card on the same process.
    pub fn reconcile_found(&mut self) -> Vec<Told> {
        let mut told = Vec::new();
        for id in self.ids() {
            let Some(o) = self.sessions.get(&id) else {
                continue;
            };
            let empty = text(o, "terminalId").is_none()
                && length(o, "promptHistory") == 0
                && num(o, "totalToolCalls") == 0.0
                && length(o, "toolLog") == 0;
            if ended(o) || !empty || !truthy(field(o, "cachedPid")) {
                continue;
            }
            let pid = num(o, "cachedPid") as i64;
            let other = self.matching.pid_to_session.get(&pid);
            if other.is_some_and(|other| *other != id && self.sessions.contains_key(other)) {
                told.extend(self.drop_duplicate(&id));
            }
        }
        told
    }
}

fn found_card(found: &Found, cwd: &str, id: &Units, shared: bool, now: f64) -> Object {
    let project = cwd.split('/').rfind(|p| !p.is_empty()).unwrap_or("Unknown");
    let title = found.name.as_deref().unwrap_or(project);
    let tty = Some(&found.tty).filter(|t| !t.is_empty());
    let tty = tty.map(|t| format!(", {t}")).unwrap_or_default();
    let detail = format!("External session detected (pid {}{tty})", found.pid);
    let event = obj(vec![
        ("type", s("SessionDiscovered")),
        ("timestamp", Json::Num(now)),
        ("detail", s(&detail)),
    ]);
    let none = || Json::Arr(Vec::new());
    let mut o = Object::default();
    if shared {
        put(&mut o, "remoteVisible", Json::Bool(true));
    }
    for (key, value) in [
        ("sessionId", Json::Str(id.clone())),
        ("status", s("idle")),
        ("animationState", s("Idle")),
        ("emote", Json::Null),
        ("projectName", s(project)),
        ("projectPath", s(&found.cwd)),
        ("title", s(title)),
        ("source", s("terminal")),
        ("isExternal", Json::Bool(true)),
        ("model", s(found.model.as_deref().unwrap_or(""))),
        ("startedAt", Json::Num(now)),
        ("lastActivityAt", Json::Num(now)),
        ("endedAt", Json::Null),
        ("currentPrompt", s("")),
        ("promptHistory", none()),
        ("toolUsage", Json::Obj(Object::default())),
        ("totalToolCalls", Json::Num(0.0)),
        ("toolLog", none()),
        ("responseLog", none()),
        ("events", Json::Arr(vec![event])),
        ("pendingTool", Json::Null),
        ("waitingDetail", Json::Null),
        ("subagentCount", Json::Num(0.0)),
        ("archived", Json::Num(0.0)),
        ("queueCount", Json::Num(0.0)),
        ("terminalId", Json::Null),
        ("cachedPid", Json::Num(found.pid as f64)),
        ("cliSource", s("claude")),
    ] {
        put(&mut o, key, value);
    }
    o
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn descends_walks_the_parents() {
        let t = "  PID PPID\n 10 1\n 20 10\n 30 20\n 40 1\n 50 51\n 51 50\n";
        assert!(descends(t, 30, 10));
        assert!(descends(t, 20, 10));
        assert!(!descends(t, 40, 10));
        assert!(!descends(t, 50, 10));
        assert!(!descends(t, 10, 10));
        assert!(!descends("", 30, 10));
        assert!(!descends("30 0", 30, 0));
    }

    #[test]
    fn a_pass_skips_itself_and_the_processes_bound_to_cards() {
        let mut store = Store::default();
        let found = Found {
            pid: 500,
            cwd: "/w".into(),
            ..Found::default()
        };
        store.register_found(&found, None, 1.0);
        store.matching.pid_to_session.insert(600, units("real"));
        // A discovered card's process is looked at again: its terminal may be known by now.
        assert_eq!(store.untracked("500\n600\n700\nx\n9\n", 9), [500, 700]);
    }

    #[test]
    fn a_cleared_or_deleted_agent_is_found_again() {
        let mut store = Store::default();
        let found = Found {
            pid: 500,
            cwd: "/w".into(),
            ..Found::default()
        };
        let id = units("external-500");
        assert_eq!(store.register_found(&found, None, 1.0).len(), 1);
        store.clear();
        assert!(store.tracked_pids().is_empty());
        assert_eq!(store.register_found(&found, None, 2.0).len(), 1);
        store.delete_session(&id, 3.0);
        assert_eq!(store.register_found(&found, None, 4.0).len(), 1);
    }
}
