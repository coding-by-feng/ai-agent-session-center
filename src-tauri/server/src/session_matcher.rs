//! `server/sessionMatcher.ts` `matchSession`: which card a hook belongs to, re-keying one when needed.
//!
//! Not ported: `reKeyResumedSession`'s merge into a card already under the new id (`matchSession` never reaches
//! it: a hook whose session id has a card is matched directly).
use std::collections::HashMap;

use liteplus_jsjson::{units, Json, Object, Units};

use crate::session_store::{arr, field, hook_source, num, obj, put, s, text, truthy, Store};
use crate::session_trim::{truncate_text, MAX_PROMPT_CHARS};

/// `CARD_IDENTITY_KEYS`.
const CARD_IDENTITY_KEYS: [&str; 28] = [
    "title",
    "remark",
    "accentColor",
    "characterModel",
    "colorIndex",
    "muted",
    "pinned",
    "pinOrder",
    "alerted",
    "alertLevel",
    "remoteVisible",
    "aiPopupEnabled",
    "central",
    "handsOff",
    "hookLevel",
    "effortLevel",
    "queueCount",
    "terminalId",
    "opsTerminalId",
    "hadOpsTerminal",
    "sshHost",
    "sshCommand",
    "sshConfig",
    "startupCommand",
    "source",
    "projectName",
    "projectPath",
    "previousSessions",
];
/// `foldSplitPair`: the card's identity over its twin's activity (`replacesId` is the caller's).
pub(crate) fn fold(card: &Object, twin: &Object, last_terminal: Json) -> Object {
    let mut merged = twin.clone();
    for key in CARD_IDENTITY_KEYS {
        match field(card, key) {
            Some(_) if key == "title" && !truthy(field(card, key)) => {}
            Some(v) => put(&mut merged, key, v.clone()),
            None => {}
        }
    }
    if let Some(line) = text(twin, "startupCommand") {
        put(&mut merged, "startupCommand", Json::Str(line.clone()));
    }
    put(&mut merged, "isExternal", Json::Bool(false));
    put(&mut merged, "isHistorical", Json::Bool(false));
    put(&mut merged, "lastTerminalId", last_terminal);
    merged
}

const HALF_HOUR_MS: f64 = 30.0 * 60.0 * 1000.0;
const ZOMBIE_AFTER_MS: f64 = 60_000.0;
/// `pendingLinks`' 60 s life.
const LINK_LIFE_MS: f64 = 60_000.0;

/// One `PendingLink`: a launched terminal waiting for its agent in a folder.
pub struct PendingLink {
    pub terminal_id: Units,
    pub cli: Option<Units>,
    pub created_at: f64,
}

/// What the matcher keeps beside the cards.
#[derive(Default)]
pub struct MatchState {
    pub pid_to_session: HashMap<i64, Units>,
    /// `pendingResume`, in insertion order: terminal id, old session id, when.
    pub pending_resume: Vec<(Units, Units, f64)>,
    /// `pendingLinks`, in insertion order of the folders.
    pub pending_links: Vec<(Units, Vec<PendingLink>)>,
    /// `getTerminalByPtyChild`.
    pub pty_parent: Option<PtyParent>,
    /// `getTerminals()` names this terminal.
    pub terminal_live: Option<TerminalLive>,
    /// `linkSession`: the card a folder match gave a terminal to.
    pub linked: HashMap<Units, Units>,
    /// `isShareNewSessionsOn()`.
    pub share_new: bool,
}

/// The terminal whose shell is the parent of this pid.
pub type PtyParent = Box<dyn Fn(i64) -> Option<Units> + Send>;

/// Whether a terminal is running.
pub type TerminalLive = Box<dyn Fn(&[u16]) -> bool + Send>;

/// `path.replace(/\/$/, '')`.
fn no_slash(p: &[u16]) -> &[u16] {
    p.strip_suffix(&[u16::from(b'/')]).unwrap_or(p)
}

/// `Number(hook.claude_pid)`, when it is a positive integer.
pub(crate) fn hook_pid(hook: &Object) -> Option<i64> {
    let n = match field(hook, "claude_pid") {
        Some(Json::Num(n)) => *n,
        Some(Json::Str(t)) => String::from_utf16_lossy(t).trim().parse().ok()?,
        _ => return None,
    };
    (n > 0.0 && n.fract() == 0.0 && n < 9e15).then_some(n as i64)
}

/// `isOtherAgent`.
fn other_agent(hook_cli: &str, card: Option<&Units>) -> bool {
    card.is_some_and(|c| !c.is_empty() && String::from_utf16_lossy(c).to_lowercase() != hook_cli)
}

fn is(o: &Object, key: &str, value: &[u16]) -> bool {
    matches!(field(o, key), Some(Json::Str(v)) if v == value)
}
fn status_is(o: &Object, status: &str) -> bool {
    is(o, "status", &units(status))
}
fn same_path(o: &Object, cwd: &[u16]) -> bool {
    matches!(field(o, "projectPath"), Some(Json::Str(p)) if no_slash(p) == cwd)
}
fn owns_terminal(o: &Object, term: &[u16]) -> bool {
    is(o, "terminalId", term) || is(o, "lastTerminalId", term)
}
fn has_restart(o: &Object) -> bool {
    let restart = s("ServerRestart");
    matches!(field(o, "events"), Some(Json::Arr(e)) if e.iter().any(|e|
        matches!(e, Json::Obj(e) if field(e, "type") == Some(&restart))))
}
fn filled(o: &Object, key: &str) -> bool {
    matches!(field(o, key), Some(Json::Arr(a)) if !a.is_empty())
}

impl MatchState {
    /// `addPendingLink`.
    pub fn add_link(&mut self, dir: Units, link: PendingLink) {
        match self.pending_links.iter_mut().find(|(d, _)| *d == dir) {
            Some((_, links)) => links.push(link),
            None => self.pending_links.push((dir, vec![link])),
        }
    }

    /// The 30 s sweep.
    pub fn expire_links(&mut self, now: f64) {
        for (_, links) in &mut self.pending_links {
            links.retain(|l| now - l.created_at <= LINK_LIFE_MS);
        }
        self.pending_links.retain(|(_, links)| !links.is_empty());
    }

    /// A terminal that went away leaves no link.
    pub fn drop_terminal(&mut self, terminal: &[u16]) {
        for (_, links) in &mut self.pending_links {
            links.retain(|l| l.terminal_id != terminal);
        }
        self.pending_links.retain(|(_, links)| !links.is_empty());
        self.linked.remove(terminal);
    }

    /// `getTerminalForSession` finds one.
    pub fn is_linked(&self, session: &Units) -> bool {
        self.linked.values().any(|s| s == session)
    }

    /// `findPendingLinksKey`.
    fn links_at(&self, dir: &[u16]) -> Option<usize> {
        let at =
            |same: &dyn Fn(&Units) -> bool| self.pending_links.iter().position(|(d, _)| same(d));
        at(&|d| d == dir).or_else(|| at(&|d| no_slash(d) == no_slash(dir)))
    }

    fn take_link(&mut self, at: usize, index: usize) -> Units {
        let link = self.pending_links[at].1.remove(index);
        if self.pending_links[at].1.is_empty() {
            self.pending_links.remove(at);
        }
        link.terminal_id
    }

    /// `tryLinkByWorkDir`.
    pub fn try_link(&mut self, dir: &[u16], session: &Units, cli: &str) -> Option<Units> {
        let at = self.links_at(dir)?;
        let index = self.pending_links[at]
            .1
            .iter()
            .position(|l| !other_agent(cli, l.cli.as_ref()))?;
        let terminal = self.take_link(at, index);
        self.linked.insert(terminal.clone(), session.clone());
        Some(terminal)
    }

    /// `consumePendingLink`: this terminal's link in the folder, or its oldest one.
    pub fn consume(&mut self, dir: &[u16], terminal: Option<&Units>) {
        if dir.is_empty() {
            return;
        }
        let Some(at) = self.links_at(dir) else {
            return;
        };
        let index = match terminal {
            None => Some(0),
            Some(t) => self.pending_links[at]
                .1
                .iter()
                .position(|l| l.terminal_id == *t),
        };
        if let Some(index) = index {
            self.take_link(at, index);
        }
    }
}

impl Store {
    /// Moves a card to a new id, last in the order (`sessions.delete` + `sessions.set`).
    fn re_key(&mut self, from: &Units, to: &Units) {
        let Some(mut o) = self.sessions.remove(from) else {
            return;
        };
        self.order.retain(|x| x != from);
        put(&mut o, "sessionId", Json::Str(to.clone()));
        self.order.push(to.clone());
        self.sessions.insert(to.clone(), o);
        // Kept on the card's own objects in Node, so they follow it; the approval timer and the
        // waiting subagent spawns are kept by id, so they do not.
        if let Some(v) = self.requests.remove(from) {
            self.requests.insert(to.clone(), v);
        }
        if let Some(v) = self.under_dialog.remove(from) {
            self.under_dialog.insert(to.clone(), v);
        }
        self.turns.re_key(from, to);
        self.spawns.remove(from);
        self.approval_due.remove(from);
    }

    /// `reKeyResumedSession`: the card moves to the new id with a fresh conversation.
    fn re_key_resumed(&mut self, from: &Units, to: &Units, now: f64) {
        let Some(o) = self.sessions.get_mut(from) else {
            return;
        };
        let pid = num(o, "cachedPid");
        if pid != 0.0 {
            self.matching.pid_to_session.remove(&(pid as i64));
            put(o, "cachedPid", Json::Null);
        }
        let empty_discovered = truthy(field(o, "isExternal"))
            && !filled(o, "promptHistory")
            && !filled(o, "toolLog")
            && !filled(o, "responseLog");
        let has_data = !empty_discovered
            && (filled(o, "promptHistory") || filled(o, "toolLog") || filled(o, "events"));
        let archived = matches!(field(o, "previousSessions"), Some(Json::Arr(p))
            if matches!(p.last(), Some(Json::Obj(last)) if is(last, "sessionId", from)));
        if has_data && !archived {
            let entry = archive(o, from);
            let previous = arr(o, "previousSessions");
            previous.push(entry);
            if previous.len() > 5 {
                previous.remove(0);
            }
        }
        for (k, v) in [
            ("status", s("idle")),
            ("animationState", s("Idle")),
            ("emote", Json::Null),
            ("startedAt", Json::Num(now)),
            ("endedAt", Json::Null),
            ("isHistorical", Json::Bool(false)),
            ("isExternal", Json::Bool(false)),
            ("currentPrompt", s("")),
        ] {
            put(o, k, v);
        }
        if let Some(Json::Obj(runtime)) = o.get_mut(&units("runtime")) {
            runtime.remove(&units("context"));
            runtime.remove(&units("contextAt"));
        }
        let head: Units = from.iter().take(8).copied().collect();
        let event = obj(vec![
            ("type", s("SessionResumed")),
            ("timestamp", Json::Num(now)),
            ("detail", Json::Str([units("Resumed from "), head].concat())),
        ]);
        for (k, v) in [
            ("totalToolCalls", Json::Num(0.0)),
            ("toolUsage", Json::Obj(Object::default())),
            ("promptHistory", Json::Arr(Vec::new())),
            ("toolLog", Json::Arr(Vec::new())),
            ("subagents", Json::Arr(Vec::new())),
            ("responseLog", Json::Arr(Vec::new())),
            ("events", Json::Arr(vec![event])),
        ] {
            put(o, k, v);
        }
        self.re_key(from, to);
    }

    /// `isInheritedTerminalClaim`: a hook with no tty names a terminal it only inherited.
    fn inherited_claim(&self, hook: &Object) -> bool {
        let Some(term) = text(hook, "agent_terminal_id") else {
            return false;
        };
        if field(hook, "tty_path") != Some(&Json::Null) {
            return false;
        }
        let owner = hook_pid(hook)
            .and_then(|pid| self.matching.pid_to_session.get(&pid))
            .and_then(|id| self.sessions.get(id));
        !owner.is_some_and(|o| owns_terminal(o, term))
    }

    /// `rejoinSplitCard` + `foldSplitPair`; whether the pair became one card.
    fn rejoin(&mut self, hook: &Object, twin_id: &Units, event: &str) -> Option<Units> {
        let term = text(hook, "agent_terminal_id")?.clone();
        if event == "SessionEnd" || is_subagent(hook) || *twin_id == term {
            return None;
        }
        let card = self.sessions.get(&term)?;
        let twin = self.sessions.get(twin_id)?;
        if !is(card, "sessionId", &term)
            || !is(card, "terminalId", &term)
            || truthy(field(card, "isFork"))
            || !is(twin, "terminalId", &term)
        {
            return None;
        }
        let merged = fold(card, twin, Json::Str(term.clone()));
        self.fold_into(&term, twin_id, merged);
        Some(term)
    }

    /// The two cards are one, under the twin's id and in its place.
    pub(crate) fn fold_into(&mut self, card: &Units, twin: &Units, merged: Object) {
        self.sessions.insert(twin.clone(), merged);
        self.sessions.remove(card);
        self.order.retain(|x| x != card);
        self.requests.remove(card);
        self.under_dialog.remove(card);
        self.under_dialog.remove(twin);
        self.turns.forget(card);
        self.turns.forget(twin);
    }

    /// `createDefaultSession`.
    fn new_card(
        &mut self,
        hook: &Object,
        id: &Units,
        source: Json,
        terminal: Option<&Units>,
        now: f64,
    ) {
        let cwd = text(hook, "cwd").cloned().unwrap_or_default();
        let last = cwd
            .split(|c| *c == u16::from(b'/'))
            .rfind(|p| !p.is_empty());
        let name = last.map_or_else(|| units("Unknown"), <[u16]>::to_vec);
        let mut o = Object::default();
        if self.matching.share_new {
            put(&mut o, "remoteVisible", Json::Bool(true));
        }
        for (k, v) in [
            ("sessionId", Json::Str(id.clone())),
            ("projectPath", Json::Str(cwd)),
            ("projectName", Json::Str(name)),
            ("title", s("")),
            ("status", s("idle")),
            ("animationState", s("Idle")),
            ("emote", Json::Null),
            ("startedAt", Json::Num(now)),
            ("lastActivityAt", Json::Num(now)),
            ("endedAt", Json::Null),
            ("currentPrompt", s("")),
            ("promptHistory", Json::Arr(Vec::new())),
            ("toolUsage", Json::Obj(Object::default())),
            ("totalToolCalls", Json::Num(0.0)),
            (
                "model",
                Json::Str(text(hook, "model").cloned().unwrap_or_default()),
            ),
        ] {
            put(&mut o, k, v);
        }
        if let Some(cli) = field(hook, "cli_source") {
            put(&mut o, "cliSource", cli.clone());
        }
        for (k, v) in [
            ("subagentCount", Json::Num(0.0)),
            ("toolLog", Json::Arr(Vec::new())),
            ("responseLog", Json::Arr(Vec::new())),
            ("events", Json::Arr(Vec::new())),
            ("archived", Json::Num(0.0)),
            ("source", source),
            ("pendingTool", Json::Null),
            ("waitingDetail", Json::Null),
            ("cachedPid", Json::Null),
            ("queueCount", Json::Num(0.0)),
            (
                "terminalId",
                terminal.map_or(Json::Null, |t| Json::Str(t.clone())),
            ),
        ] {
            put(&mut o, k, v);
        }
        self.order.push(id.clone());
        self.sessions.insert(id.clone(), o);
    }

    /// `findSshConfig`: of a card on this terminal, else of an ssh card in this folder.
    fn ssh_config_for(&self, terminal: &[u16], cwd: &[u16]) -> Option<Object> {
        let config = |id: &Units, fits: &dyn Fn(&Object) -> bool| {
            let o = self.sessions.get(id)?;
            match field(o, "sshConfig") {
                Some(Json::Obj(c)) if fits(o) => Some(c.clone()),
                _ => None,
            }
        };
        let by_terminal = |o: &Object| owns_terminal(o, terminal);
        let by_folder = |o: &Object| {
            !cwd.is_empty() && is(o, "source", &units("ssh")) && same_path(o, no_slash(cwd))
        };
        let first =
            |fits: &dyn Fn(&Object) -> bool| self.order.iter().find_map(|id| config(id, fits));
        first(&by_terminal).or_else(|| first(&by_folder))
    }

    /// The one card Priority 0.5 may take: restored after a server restart, in this folder.
    fn restored_card(&self, cwd: &[u16], now: f64) -> Option<Units> {
        let mut ended = Vec::new();
        let mut others = Vec::new();
        for id in &self.order {
            let Some(o) = self.sessions.get(id).filter(|o| same_path(o, cwd)) else {
                continue;
            };
            let restarted = has_restart(o);
            let no_terminal = !truthy(field(o, "terminalId"));
            let active = num(o, "lastActivityAt");
            if status_is(o, "ended") {
                if restarted && now - num(o, "endedAt") < HALF_HOUR_MS {
                    ended.push(id.clone());
                }
            } else if no_terminal
                && (restarted && status_is(o, "idle")
                    || !restarted
                        && is(o, "source", &units("ssh"))
                        && active != 0.0
                        && now - active > ZOMBIE_AFTER_MS)
            {
                others.push(id.clone());
            }
        }
        match (ended.len(), others.len()) {
            (1, _) => ended.pop(),
            (0, 1) => others.pop(),
            _ => None,
        }
    }

    /// Priority 0: a resume that was asked for, by its terminal or (when only one fits) its folder.
    fn pending_resume_card(&mut self, hook: &Object, cwd: &[u16], by_path: bool) -> Option<Units> {
        let pending = &mut self.matching.pending_resume;
        if let Some(term) = text(hook, "agent_terminal_id") {
            if let Some(at) = pending.iter().position(|(t, _, _)| t == term) {
                let (_, old, _) = pending.remove(at);
                if self.sessions.contains_key(&old) {
                    return Some(old);
                }
            }
        }
        if !by_path {
            return None;
        }
        let fits: Vec<usize> = (0..self.matching.pending_resume.len())
            .filter(|i| {
                let o = self.sessions.get(&self.matching.pending_resume[*i].1);
                o.is_some_and(|o| text(o, "projectPath").is_some() && same_path(o, cwd))
            })
            .collect();
        match fits[..] {
            [at] => Some(self.matching.pending_resume.remove(at).1),
            _ => None,
        }
    }

    /// Priority 3: the connecting card in this folder, the newest of several, never another agent's.
    fn connecting_card(&self, cwd: &[u16], cli: &str) -> Option<Units> {
        let mut best: Option<(&Units, f64)> = None;
        for id in &self.order {
            let Some(o) = self.sessions.get(id) else {
                continue;
            };
            let fits = truthy(field(o, "terminalId"))
                && status_is(o, "connecting")
                && text(o, "projectPath").is_some()
                && !other_agent(cli, text(o, "cliSource"))
                && same_path(o, cwd);
            let at = num(o, "startedAt");
            if fits && best.is_none_or(|(_, t)| at > t) {
                best = Some((id, at));
            }
        }
        best.map(|(id, _)| id.clone())
    }

    /// Priority 4.5: the sole owner of the hook's terminal.
    fn terminal_owner(&self, term: &Units) -> Option<Units> {
        let mut owners = self.order.iter().filter(|id| {
            self.sessions.get(*id).is_some_and(|o| {
                if *id == term {
                    truthy(field(o, "terminalId"))
                } else {
                    !status_is(o, "connecting") && owns_terminal(o, term)
                }
            })
        });
        let first = owners.next()?;
        owners.next().is_none().then(|| first.clone())
    }

    fn project_path(&self, id: &Units) -> Units {
        self.sessions
            .get(id)
            .and_then(|o| text(o, "projectPath").cloned())
            .unwrap_or_default()
    }

    /// `matchSession`: the card's id (a fork's hooks name its origin) and the id it replaced, or none
    /// when the hook belongs to no card.
    pub(crate) fn matched(
        &mut self,
        hook: &Object,
        id: &Units,
        event: &str,
        now: f64,
    ) -> Option<(Units, Option<Units>)> {
        if self.inherited_claim(hook) {
            return None;
        }
        if self.sessions.contains_key(id) {
            return Some(self.matched_by_id(hook, id, event));
        }
        let replaced = self.find_card(hook, id, event, now)?;
        let o = self.sessions.get_mut(id)?;
        if let Some(pid) = hook_pid(hook) {
            put(o, "cachedPid", Json::Num(pid as f64));
            self.matching.pid_to_session.insert(pid, id.clone());
        }
        for (from, to) in [
            ("agent_name", "agentName"),
            ("agent_type", "agentType"),
            ("team_name", "teamName"),
            ("agent_color", "agentColor"),
        ] {
            if let (Some(v), false) = (text(hook, from), truthy(field(o, to))) {
                put(o, to, Json::Str(v.clone()));
            }
        }
        let project = text(o, "projectName").cloned().unwrap_or_default();
        *self.counters.entry(project).or_default() += 1.0;
        Some((id.clone(), replaced))
    }

    /// `handleEvent`'s absorb: a re-keyed card whose own terminal is not running takes the connecting
    /// card its folder's restore launched. Returns the card that went.
    pub(crate) fn absorb_orphan(&mut self, id: &Units, cwd: &[u16]) -> Option<Units> {
        let own = self.sessions.get(id).and_then(|o| text(o, "terminalId"));
        let live = self.matching.terminal_live.as_ref();
        if own.is_some_and(|t| live.is_some_and(|f| f(t))) {
            return None;
        }
        let dir = no_slash(cwd);
        let orphan_id = self.order.iter().find(|k| {
            *k != id
                && self.sessions.get(*k).is_some_and(|o| {
                    truthy(field(o, "terminalId"))
                        && status_is(o, "connecting")
                        && same_path(o, dir)
                })
        });
        let orphan_id = orphan_id.cloned()?;
        let orphan = self.sessions.remove(&orphan_id)?;
        self.order.retain(|x| *x != orphan_id);
        self.turns.forget(&orphan_id);
        let o = self.sessions.get_mut(id)?;
        for key in [
            "terminalId",
            "opsTerminalId",
            "central",
            "handsOff",
            "sshConfig",
            "sshHost",
            "sshCommand",
        ] {
            match field(&orphan, key) {
                Some(v) if truthy(Some(v)) => put(o, key, v.clone()),
                // A central's marker goes with its terminal, and so does its absence.
                v if key == "central" => match v {
                    Some(v) => put(o, key, v.clone()),
                    None => {
                        o.remove(&units(key));
                    }
                },
                _ => {}
            }
        }
        Some(orphan_id)
    }

    /// `handleEvent`'s auto-revive: a card a server restart ended, whose agent still sends hooks.
    pub(crate) fn auto_revive(o: &mut Object, event: &str, now: f64) {
        let revivable = matches!(
            event,
            "SessionStart"
                | "UserPromptSubmit"
                | "PreToolUse"
                | "PostToolUse"
                | "PermissionRequest"
                | "Stop"
        );
        if !revivable || !status_is(o, "ended") || !has_restart(o) {
            return;
        }
        put(o, "endedAt", Json::Null);
        put(o, "isHistorical", Json::Bool(false));
        let detail = format!("Session auto-revived on {event} — process survived server restart");
        arr(o, "events").push(obj(vec![
            ("type", s("AutoRevived")),
            ("detail", s(&detail)),
            ("timestamp", Json::Num(now)),
        ]));
    }

    fn matched_by_id(&mut self, hook: &Object, id: &Units, event: &str) -> (Units, Option<Units>) {
        let fork = text(hook, "agent_terminal_id").filter(|t| {
            self.sessions
                .get(*t)
                .is_some_and(|o| truthy(field(o, "isFork")) && owns_terminal(o, t))
        });
        let id = fork.unwrap_or(id).clone();
        if let (Some(pid), Some(o)) = (hook_pid(hook), self.sessions.get_mut(&id)) {
            let cached = num(o, "cachedPid");
            if cached != pid as f64 {
                if cached != 0.0 {
                    self.matching.pid_to_session.remove(&(cached as i64));
                }
                put(o, "cachedPid", Json::Num(pid as f64));
                self.matching.pid_to_session.insert(pid, id.clone());
            }
        }
        let replaced = self.rejoin(hook, &id, event);
        if event == "SessionStart" {
            let terminal = self.sessions.get(&id).and_then(|o| text(o, "terminalId"));
            if let Some(term) = terminal {
                self.matching.pending_resume.retain(|(t, _, _)| t != term);
                let path = self.project_path(&id);
                self.matching.consume(&path, None);
            }
        }
        (id, replaced)
    }

    /// The priorities, for a session id with no card. The outer option: matched at all; the inner: the
    /// id the card was re-keyed from.
    fn find_card(
        &mut self,
        hook: &Object,
        id: &Units,
        event: &str,
        now: f64,
    ) -> Option<Option<Units>> {
        let cwd = text(hook, "cwd").cloned().unwrap_or_default();
        let dir = no_slash(&cwd).to_vec();
        let by_path = field(hook, "tty_path") != Some(&Json::Null);
        let start = event == "SessionStart";
        let term = text(hook, "agent_terminal_id").cloned();
        // Priority 0.
        if start {
            if let Some(old) = self.pending_resume_card(hook, &dir, by_path) {
                self.re_key_resumed(&old, id, now);
                let path = self.project_path(id);
                self.matching.consume(&path, None);
                return Some(Some(old));
            }
        }
        // Priority 0.5.
        if start && by_path && !cwd.is_empty() {
            if let Some(old) = self.restored_card(&dir, now) {
                self.re_key_resumed(&old, id, now);
                return Some(Some(old));
            }
        }
        let cli_field = text(hook, "cli_source").map(|c| String::from_utf16_lossy(c));
        let prompt = event == "UserPromptSubmit";
        if let Some(term) = &term {
            // Priority 1: the card this terminal's launch made.
            let late_start =
                prompt && matches!(cli_field.as_deref(), Some("codex" | "antigravity"));
            let has_terminal = |o: &Object| truthy(field(o, "terminalId"));
            if (start || late_start) && self.sessions.get(term).is_some_and(has_terminal) {
                self.re_key(term, id);
                let path = self.project_path(id);
                self.matching.consume(&path, Some(term));
                return Some(Some(term.clone()));
            }
            // Priority 1b: a later start in a terminal whose card was already re-keyed.
            let pid = hook_pid(hook).filter(|_| prompt && cli_field.as_deref() == Some("codex"));
            let old = self.order.iter().find(|key| {
                *key != term
                    && self.sessions.get(*key).is_some_and(|o| {
                        let same_codex = pid
                            .is_some_and(|p| field(o, "cachedPid") == Some(&Json::Num(p as f64)));
                        !status_is(o, "connecting")
                            && (start || same_codex)
                            && owns_terminal(o, term)
                    })
            });
            if let Some(old) = old.cloned() {
                self.re_key_resumed(&old, id, now);
                let path = self.project_path(id);
                self.matching.consume(&path, Some(term));
                return Some(Some(old));
            }
        }
        // Priority 1.5: the same process under a new session id.
        let known = hook_pid(hook).and_then(|pid| self.matching.pid_to_session.get(&pid).cloned());
        if let Some(old) = known.filter(|old| old != id && self.sessions.contains_key(old)) {
            if start || old.starts_with(&units("external-")) {
                self.re_key_resumed(&old, id, now);
                let path = self.project_path(id);
                let terminal = self
                    .sessions
                    .get(id)
                    .and_then(|o| text(o, "terminalId").cloned());
                self.matching.consume(&path, terminal.as_ref());
                return Some(Some(old));
            }
        }
        let cli = cli_field
            .filter(|c| !c.is_empty())
            .map_or_else(|| "claude".into(), |c| c.to_lowercase());
        // Priority 2: a launch waiting for its agent in this folder.
        if start && by_path {
            if let Some(linked) = self.matching.try_link(&cwd, id, &cli) {
                let by_terminal = || {
                    self.order
                        .iter()
                        .find(|k| {
                            self.sessions
                                .get(*k)
                                .is_some_and(|o| is(o, "terminalId", &linked))
                        })
                        .cloned()
                };
                let old = if self.sessions.contains_key(&linked) {
                    Some(linked.clone())
                } else {
                    by_terminal()
                };
                if let Some(old) = old {
                    self.re_key(&old, id);
                    return Some(Some(old));
                }
                let config = self.ssh_config_for(&linked, &cwd);
                self.new_card(hook, id, s("ssh"), Some(&linked), now);
                if let (Some(config), Some(o)) = (config, self.sessions.get_mut(id)) {
                    put(o, "sshConfig", Json::Obj(config));
                }
                return Some(None);
            }
            // Priority 3.
            if let Some(old) = self.connecting_card(&dir, &cli) {
                self.re_key(&old, id);
                return Some(Some(old));
            }
        }
        // Priority 4: the agent's parent is a known terminal's shell.
        let parent = hook_pid(hook)
            .and_then(|pid| self.matching.pty_parent.as_ref().and_then(|find| find(pid)))
            .filter(|t| {
                self.sessions
                    .get(t)
                    .is_some_and(|o| truthy(field(o, "terminalId")))
            });
        if let Some(old) = parent {
            self.re_key(&old, id);
            return Some(Some(old));
        }
        let teardown = event == "SessionEnd" || event == "Stop";
        if teardown || is_subagent(hook) {
            return None;
        }
        // Priority 4.5: adoption. The terminal's own placeholder moves as it is, like Priority 1.
        if let Some(term) = &term {
            if let Some(old) = self.terminal_owner(term) {
                if old == *term {
                    self.re_key(&old, id);
                } else {
                    self.re_key_resumed(&old, id, now);
                }
                let path = self.project_path(id);
                self.matching.consume(&path, None);
                return Some(Some(old));
            }
        }
        // Priority 5: a session the dashboard did not launch; interactive ones only.
        if !truthy(field(hook, "tty_path")) {
            return None;
        }
        let source = if term.is_some() {
            s("ssh")
        } else {
            hook_source(hook)
        };
        self.new_card(hook, id, source, term.as_ref(), now);
        let o = self.sessions.get_mut(id)?;
        put(o, "isExternal", Json::Bool(term.is_none()));
        for (from, to) in [
            ("transcript_path", "transcriptPath"),
            ("permission_mode", "permissionMode"),
        ] {
            if let Some(v) = text(hook, from) {
                put(o, to, Json::Str(v.clone()));
            }
        }
        Some(None)
    }
}

fn is_subagent(hook: &Object) -> bool {
    truthy(field(hook, "parent_session_id")) || truthy(field(hook, "agent_name"))
}

/// `toArchivedSession`, under the given id.
pub(crate) fn archive(o: &Object, id: &Units) -> Json {
    let prompts = match field(o, "promptHistory") {
        Some(Json::Arr(p)) => p.as_slice(),
        _ => &[],
    };
    let prompts = prompts.iter().map(|p| {
        let mut p = p.clone();
        if let Json::Obj(p) = &mut p {
            if let Some(Json::Str(t)) = field(p, "text") {
                let t = truncate_text(t, MAX_PROMPT_CHARS);
                put(p, "text", Json::Str(t));
            }
        }
        p
    });
    let value = |k: &str| field(o, k).cloned().unwrap_or(Json::Null);
    obj(vec![
        ("sessionId", Json::Str(id.clone())),
        ("startedAt", value("startedAt")),
        ("endedAt", value("endedAt")),
        ("promptHistory", Json::Arr(prompts.collect())),
    ])
}
