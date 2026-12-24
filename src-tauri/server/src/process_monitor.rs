//! `startMonitoring`'s pass (`server/processMonitor.ts`): a card whose agent's process is gone is ended.
//! Finding agents the dashboard did not start (`startExternalDiscovery`) is not ported.
use liteplus_jsjson::{Json, Object, Units};

use crate::session_store::{arr, field, num, obj, put, runs_of, s, text, Store};

/// `PROCESS_CHECK_INTERVAL`.
pub const CHECK_EVERY_MS: u64 = 15_000;

impl Store {
    /// One pass. Returns each ended card as it is announced: before its terminal is taken off it.
    pub fn end_dead(&mut self, now: f64, alive: impl Fn(i64) -> bool) -> Vec<Object> {
        let mut ended = Vec::new();
        for id in self.ids() {
            let Some(o) = self.sessions.get(&id) else {
                continue;
            };
            let pid = num(o, "cachedPid") as i64;
            if field(o, "status") == Some(&s("ended")) || pid <= 0 {
                continue;
            }
            // A terminal a folder match linked to this card is the source of truth; the others are not.
            let has_terminal = text(o, "terminalId").is_some();
            if (has_terminal && self.matching.is_linked(&id)) || alive(pid) {
                continue;
            }
            ended.extend(self.end_one(&id, pid, now));
        }
        ended
    }

    fn end_one(&mut self, id: &Units, pid: i64, now: f64) -> Option<Object> {
        let o = self.sessions.get_mut(id)?;
        put(o, "status", s("ended"));
        put(o, "animationState", s("Death"));
        put(o, "lastActivityAt", Json::Num(now));
        put(o, "endedAt", Json::Num(now));
        let runs = crate::subagent_tracker::end_all(runs_of(o), now);
        put(o, "subagents", Json::Arr(runs));
        put(o, "pendingRequest", Json::Null);
        let events = arr(o, "events");
        events.push(obj(vec![
            ("type", s("SessionEnd")),
            ("timestamp", Json::Num(now)),
            ("detail", s("Session ended (process exited)")),
        ]));
        if events.len() > 50 {
            events.remove(0);
        }
        for key in [
            "cachedPid",
            "pendingTool",
            "pendingToolDetail",
            "waitingDetail",
        ] {
            put(o, key, Json::Null);
        }
        let told = o.clone();
        if field(o, "source") == Some(&s("ssh")) {
            let terminal = field(o, "terminalId").cloned();
            put(o, "isHistorical", Json::Bool(true));
            match terminal {
                Some(t) => put(o, "lastTerminalId", t),
                None => {
                    o.remove(&liteplus_jsjson::units("lastTerminalId"));
                }
            }
            put(o, "terminalId", Json::Null);
        }
        self.requests.remove(id);
        self.approval_due.remove(id);
        self.matching.pid_to_session.remove(&pid);
        self.leave_team(id, now);
        Some(told)
    }
}
