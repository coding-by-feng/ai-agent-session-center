//! `sessionStore.ts`'s restart, resume and reconnect of a card: `beginSessionRestart`, `failSessionRestart`,
//! `resumeSession`, `reconnectSessionTerminal`, the dropped hooks of a restarted-away terminal and the
//! two-minute end of a resume no hook answered (`startPendingResumeCleanup`).
use liteplus_jsjson::{units, Json, Object, Units};

use crate::session_matcher::archive;
use crate::session_store::{
    agent_kind_of_command, arr, field, launch_command, num, obj, put, runs_of, s, text, truthy,
    Store,
};

const RESTARTED_TERMINAL_TTL_MS: f64 = 2.0 * 60_000.0;
const PENDING_RESUME_TTL_MS: f64 = 120_000.0;

fn event(o: &mut Object, kind: &str, detail: &str, now: f64) -> usize {
    let events = arr(o, "events");
    events.push(obj(vec![
        ("type", s(kind)),
        ("timestamp", Json::Num(now)),
        ("detail", s(detail)),
    ]));
    events.len()
}

fn capped_event(o: &mut Object, kind: &str, detail: &str, now: f64) {
    if event(o, kind, detail, now) > 50 {
        arr(o, "events").remove(0);
    }
}

fn push_archive(o: &mut Object, id: &Units) {
    let entry = archive(o, id);
    let previous = arr(o, "previousSessions");
    previous.push(entry);
    if previous.len() > 5 {
        previous.remove(0);
    }
}

impl Store {
    /// `isRestartedAwayEvent`, with the hook's session id already resolved.
    pub fn restarted_away(&mut self, terminal: &[u16], id: &[u16], now: f64) -> bool {
        let Some((card, until)) = self.restarted_away.get(terminal) else {
            return false;
        };
        if now >= *until {
            self.restarted_away.remove(terminal);
            return false;
        }
        card == id
    }

    fn forget_pid(&mut self, id: &Units) {
        let Some(o) = self.sessions.get_mut(id) else {
            return;
        };
        let pid = num(o, "cachedPid");
        if pid != 0.0 {
            self.matching.pid_to_session.remove(&(pid as i64));
            put(o, "cachedPid", Json::Null);
        }
    }

    /// `pendingResume.set`.
    fn await_resume(&mut self, terminal: &Units, id: &Units, now: f64) {
        let pending = &mut self.matching.pending_resume;
        match pending.iter_mut().find(|(t, _, _)| t == terminal) {
            Some(entry) => (entry.1, entry.2) = (id.clone(), now),
            None => pending.push((terminal.clone(), id.clone(), now)),
        }
    }

    /// `beginSessionRestart`: the terminal whose agent is about to be stopped.
    pub fn begin_restart(&mut self, id: &Units, now: f64) -> Result<Units, &'static str> {
        let o = self.sessions.get(id).ok_or("Session not found")?;
        let old = text(o, "terminalId")
            .cloned()
            .ok_or("No terminal associated with this session")?;
        self.restarted_away.retain(|_, (_, until)| now < *until);
        self.restarted_away
            .insert(old.clone(), (id.clone(), now + RESTARTED_TERMINAL_TTL_MS));
        self.forget_pid(id);
        self.approval_due.remove(id);
        self.requests.remove(id);
        let o = self.sessions.get_mut(id).ok_or("Session not found")?;
        for key in [
            "pendingTool",
            "pendingToolDetail",
            "waitingDetail",
            "pendingRequest",
            "interruption",
            "userCancelledAt",
        ] {
            put(o, key, Json::Null);
        }
        put(o, "subagentCount", Json::Num(0.0));
        put(o, "backgroundTaskCount", Json::Num(0.0));
        put(o, "backgroundTasks", Json::Null);
        let runs = runs_of(o);
        if !runs.is_empty() {
            let runs = crate::subagent_tracker::end_all(runs, now);
            put(o, "subagents", Json::Arr(runs));
        }
        put(o, "status", s("connecting"));
        put(o, "animationState", s("Walking"));
        put(o, "emote", s("Wave"));
        put(o, "lastActivityAt", Json::Num(now));
        capped_event(o, "RestartRequested", "Restart requested by user", now);
        Ok(old)
    }

    /// `failSessionRestart`; whether there is a card to tell of.
    pub fn fail_restart(&mut self, id: &Units, old: &Units, now: f64) -> bool {
        self.restarted_away.remove(old);
        self.requests.remove(id);
        let Some(o) = self.sessions.get_mut(id) else {
            return false;
        };
        for (k, v) in [
            ("status", s("ended")),
            ("animationState", s("Death")),
            ("emote", Json::Null),
            ("endedAt", Json::Num(now)),
            ("lastActivityAt", Json::Num(now)),
            ("lastTerminalId", Json::Str(old.clone())),
            ("terminalId", Json::Null),
            ("pendingRequest", Json::Null),
        ] {
            put(o, k, v);
        }
        if field(o, "source") == Some(&s("ssh")) {
            put(o, "isHistorical", Json::Bool(true));
        }
        let detail = "Restart failed \u{2014} the session is ended; resume it from the card";
        capped_event(o, "RestartFailed", detail, now);
        true
    }

    /// `resumeSession`: the card's still-open terminal to type into.
    pub fn resume_in_place(&mut self, id: &Units, now: f64) -> Result<Units, &'static str> {
        let o = self.sessions.get_mut(id).ok_or("Session not found")?;
        let terminal = text(o, "lastTerminalId")
            .cloned()
            .ok_or("No terminal associated with this session")?;
        push_archive(o, id);
        self.forget_pid(id);
        self.await_resume(&terminal, id, now);
        let o = self.sessions.get_mut(id).ok_or("Session not found")?;
        for (k, v) in [
            ("terminalId", Json::Str(terminal.clone())),
            ("status", s("connecting")),
            ("animationState", s("Walking")),
            ("emote", s("Wave")),
            ("isHistorical", Json::Bool(false)),
            ("lastActivityAt", Json::Num(now)),
        ] {
            put(o, k, v);
        }
        event(o, "ResumeRequested", "Resume requested by user", now);
        Ok(terminal)
    }

    /// `reconnectSessionTerminal` for a card that runs an agent (it awaits hooks).
    pub fn reconnect(&mut self, id: &Units, terminal: &Units, archived: bool, now: f64) -> bool {
        let Some(o) = self.sessions.get_mut(id) else {
            return false;
        };
        if archived {
            push_archive(o, id);
        }
        // A plain shell sends no hooks: it waits for none.
        let command = match launch_command(o) {
            c if c.is_empty() => "claude".into(),
            c => c,
        };
        let known = text(o, "cliSource").is_some_and(|c| !c.is_empty());
        let awaits = known || agent_kind_of_command(&command).is_some();
        if awaits {
            self.await_resume(terminal, id, now);
        }
        let Some(o) = self.sessions.get_mut(id) else {
            return false;
        };
        let pick = |agent, shell| if awaits { agent } else { shell };
        for (k, v) in [
            ("terminalId", Json::Str(terminal.clone())),
            ("lastTerminalId", Json::Str(terminal.clone())),
            ("status", s(pick("connecting", "idle"))),
            ("animationState", s(pick("Walking", "Idle"))),
            ("emote", if awaits { s("Wave") } else { Json::Null }),
            ("isHistorical", Json::Bool(false)),
            ("endedAt", Json::Null),
        ] {
            put(o, k, v);
        }
        o.remove(&units("asleepAt"));
        put(o, "lastActivityAt", Json::Num(now));
        let head = String::from_utf16_lossy(&terminal[..terminal.len().min(8)]);
        let detail = format!(
            "New terminal {head} for {} reconnect",
            pick("agent", "shell")
        );
        event(o, "ResumeNewTerminal", &detail, now);
        true
    }

    /// The 15 s sweep: the cards a resume left `connecting` for two minutes, now idle and unheard.
    pub fn expire_resumes(&mut self, now: f64) -> Vec<Units> {
        let (gone, kept) = std::mem::take(&mut self.matching.pending_resume)
            .into_iter()
            .partition::<Vec<_>, _>(|(_, _, at)| now - at > PENDING_RESUME_TTL_MS);
        self.matching.pending_resume = kept;
        let mut changed = Vec::new();
        for (terminal, id, _) in gone {
            let Some(o) = self.sessions.get_mut(&id) else {
                continue;
            };
            if field(o, "status") == Some(&s("connecting"))
                && field(o, "terminalId") == Some(&Json::Str(terminal))
            {
                put(o, "status", s("idle"));
                put(o, "animationState", s("Idle"));
                put(o, "startHeard", Json::Bool(false));
                changed.push(id);
            }
        }
        changed
    }

    /// `findSplitTwin`: the one card under a real id on the terminal this card is still keyed by.
    fn split_twin(&self, id: &Units) -> Option<Units> {
        let synthetic = |id: &Units| {
            let id = String::from_utf16_lossy(id);
            id.starts_with("term-") || id.starts_with("pty-")
        };
        let card = self.sessions.get(id)?;
        if !synthetic(id) || truthy(field(card, "isFork")) {
            return None;
        }
        let terminals = [
            Some(id),
            text(card, "terminalId"),
            text(card, "lastTerminalId"),
        ];
        let mut twins = self.sessions.iter().filter(|(k, o)| {
            *k != id
                && !synthetic(k)
                && !truthy(field(o, "isFork"))
                && !truthy(field(o, "parentSessionId"))
                && text(o, "terminalId").is_some_and(|t| terminals.contains(&Some(t)))
        });
        let twin = twins.next()?.0.clone();
        twins.next().is_none().then_some(twin)
    }

    /// `healSplitCard`: a split pair becomes one card, under the id this answers.
    pub fn heal_split(&mut self, id: &Units) -> Option<Units> {
        let twin_id = self.split_twin(id)?;
        let (card, twin) = (self.sessions.get(id)?, self.sessions.get(&twin_id)?);
        let last = [
            (card, "lastTerminalId"),
            (card, "terminalId"),
            (twin, "terminalId"),
        ]
        .into_iter()
        .find_map(|(o, k)| field(o, k).filter(|v| **v != Json::Null));
        let last = last.cloned().unwrap_or(Json::Null);
        let merged = crate::session_matcher::fold(card, twin, last);
        self.fold_into(id, &twin_id, merged);
        Some(twin_id)
    }

    /// The sweep's `prepare`: the card a session is judged by, which a split pair first becomes. With the id it
    /// was kept under until now, when it was one.
    pub fn prepare_for_sleep(&mut self, id: &Units) -> (Units, Option<Units>) {
        let terminal = self.sessions.get(id).and_then(|o| text(o, "terminalId"));
        let keyed = |t: &&Units| {
            *t != id
                && self
                    .sessions
                    .get(*t)
                    .is_some_and(|c| text(c, "sessionId") == Some(t))
        };
        let card = terminal.filter(keyed).unwrap_or(id).clone();
        match self.heal_split(&card) {
            Some(real) => (real, Some(card)),
            None => (card, None),
        }
    }

    /// `setSessionAsleep`.
    pub fn set_asleep(&mut self, id: &Units, now: f64) {
        let Some(o) = self.sessions.get_mut(id) else {
            return;
        };
        for (k, v) in [
            ("asleepAt", Json::Num(now)),
            ("status", s("ended")),
            ("animationState", s("Idle")),
            ("endedAt", Json::Num(now)),
            ("pendingRequest", Json::Null),
        ] {
            put(o, k, v);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (Store, Units) {
        let id = units("11111111-2222-4333-8444-555555555555");
        let mut store = Store::default();
        let mut o = Object::default();
        put(&mut o, "sessionId", Json::Str(id.clone()));
        put(&mut o, "terminalId", s("term-old"));
        put(&mut o, "status", s("waiting"));
        store.sessions.insert(id.clone(), o);
        store.order.push(id.clone());
        (store, id)
    }

    fn get<'a>(store: &'a Store, id: &Units, key: &str) -> Option<&'a Json> {
        store.get(id).and_then(|o| field(o, key))
    }

    #[test]
    fn drops_only_the_old_terminals_hooks_of_that_card_for_two_minutes() {
        let (mut store, id) = store();
        let old = units("term-old");
        assert_eq!(store.begin_restart(&id, 0.0), Ok(old.clone()));
        assert!(store.restarted_away(&old, &id, 119_999.0));
        assert!(!store.restarted_away(&old, &units("a-teammate"), 1.0));
        assert!(!store.restarted_away(&units("term-new"), &id, 1.0));
        assert!(!store.restarted_away(&old, &id, 120_000.0));
    }

    #[test]
    fn a_failed_restart_lets_the_old_hooks_through_and_ends_the_card() {
        let (mut store, id) = store();
        let old = units("term-old");
        let _ = store.begin_restart(&id, 0.0);
        assert!(store.fail_restart(&id, &old, 5.0));
        assert!(!store.restarted_away(&old, &id, 6.0));
        assert_eq!(get(&store, &id, "status"), Some(&s("ended")));
        assert_eq!(get(&store, &id, "lastTerminalId"), Some(&s("term-old")));
        assert_eq!(get(&store, &id, "terminalId"), Some(&Json::Null));
    }

    #[test]
    fn an_unanswered_resume_turns_idle_after_two_minutes_and_keeps_its_terminal() {
        let (mut store, id) = store();
        assert!(store.reconnect(&id, &units("term-new"), false, 0.0));
        assert!(store.expire_resumes(120_000.0).is_empty());
        assert_eq!(store.expire_resumes(120_001.0), vec![id.clone()]);
        assert_eq!(get(&store, &id, "status"), Some(&s("idle")));
        assert_eq!(get(&store, &id, "startHeard"), Some(&Json::Bool(false)));
        assert_eq!(get(&store, &id, "terminalId"), Some(&s("term-new")));
        assert!(store.matching.pending_resume.is_empty());
    }

    #[test]
    fn an_answered_resume_is_only_forgotten() {
        let (mut store, id) = store();
        store.reconnect(&id, &units("term-new"), false, 0.0);
        put(store.get_mut(&id).unwrap(), "status", s("working"));
        assert!(store.expire_resumes(120_001.0).is_empty());
        assert_eq!(get(&store, &id, "status"), Some(&s("working")));
        assert!(store.matching.pending_resume.is_empty());
    }
}
