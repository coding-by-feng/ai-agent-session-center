//! `server/teamManager.ts`: a subagent that runs as its own session is linked to its parent's team,
//! by the parent id its environment names or by the folder of a SubagentStart in the last 10 s.
use std::collections::HashMap;

use liteplus_jsjson::{parse, units, Json, Object, Units};

use crate::session_store::{field, obj, put, s, text, truthy, Store};

struct Team {
    parent: Units,
    children: Vec<Units>,
    name: Json,
    created_at: f64,
    /// In the order they were made.
    seq: u64,
    /// When the ended team goes (Node's 15 s timer).
    due: Option<f64>,
}
struct PendingSubagent {
    parent: Units,
    cwd: Units,
    kind: Units,
    at: f64,
}
/// `~/.claude/teams/<name>/config.json` as text (the name already has no path in it).
pub type TeamConfig = Box<dyn Fn(&str) -> Option<String> + Send>;

#[derive(Default)]
pub struct Teams {
    teams: HashMap<Units, Team>,
    of_session: HashMap<Units, Units>,
    made: u64,
    pending: Vec<PendingSubagent>,
    pub config: Option<TeamConfig>,
}

/// The same folder, or one inside the other.
fn related(a: &[u16], b: &[u16]) -> bool {
    let inside =
        |x: &[u16], y: &[u16]| x.starts_with(y) && x.get(y.len()) == Some(&u16::from(b'/'));
    a == b || inside(a, b) || inside(b, a)
}

impl Teams {
    /// `addPendingSubagent`.
    pub fn add_pending(&mut self, parent: Units, cwd: Units, kind: Option<Units>, now: f64) {
        let kind = kind.unwrap_or_else(|| units("unknown"));
        self.pending.push(PendingSubagent {
            parent,
            cwd,
            kind,
            at: now,
        });
        let stale = self.pending.iter().take_while(|p| now - p.at > 30_000.0);
        self.pending.drain(..stale.count());
    }

    fn take_pending(&mut self, child: &Units, cwd: &[u16], now: f64) -> Option<PendingSubagent> {
        let stale = self.pending.iter().take_while(|p| now - p.at > 10_000.0);
        self.pending.drain(..stale.count());
        let at = self.pending.iter().rposition(|p| {
            !cwd.is_empty() && p.parent != *child && !p.cwd.is_empty() && related(cwd, &p.cwd)
        })?;
        Some(self.pending.remove(at))
    }

    fn expire(&mut self, now: f64) {
        let due: Vec<Units> = self
            .teams
            .iter()
            .filter(|(_, t)| t.due.is_some_and(|d| now >= d))
            .map(|(id, _)| id.clone())
            .collect();
        for id in due {
            if let Some(t) = self.teams.remove(&id) {
                for member in t.children.iter().chain([&t.parent]) {
                    self.of_session.remove(member);
                }
            }
        }
    }

    /// `serializeTeam` of the session's team.
    pub fn of(&self, session: &Units) -> Option<Json> {
        self.one(self.of_session.get(session)?)
    }

    /// `getAllTeams`.
    pub fn all(&mut self, now: f64) -> Object {
        self.expire(now);
        let mut ids: Vec<&Units> = self.teams.keys().collect();
        ids.sort_by_key(|id| self.teams.get(*id).map(|t| t.seq));
        let mut out = Object::default();
        for id in ids {
            if let Some(team) = self.one(id) {
                out.set(id.clone(), team);
            }
        }
        out
    }

    fn one(&self, id: &Units) -> Option<Json> {
        let t = self.teams.get(id)?;
        Some(obj(vec![
            ("teamId", Json::Str(id.clone())),
            ("parentSessionId", Json::Str(t.parent.clone())),
            (
                "childSessionIds",
                Json::Arr(t.children.iter().cloned().map(Json::Str).collect()),
            ),
            ("teamName", t.name.clone()),
            ("createdAt", Json::Num(t.created_at)),
        ]))
    }
}

impl Store {
    /// `linkSessionToTeam`: the team's id.
    fn link_to_team(&mut self, parent: &Units, child: &Units, kind: &Units, now: f64) -> Units {
        let id = [units("team-"), parent.clone()].concat();
        if !self.teams.teams.contains_key(&id) {
            let mut name = Json::Null;
            if let Some(o) = self.sessions.get_mut(parent) {
                let project = text(o, "projectName").cloned().unwrap_or_default();
                name = Json::Str([project, units(" Team")].concat());
                put(o, "teamId", Json::Str(id.clone()));
                put(o, "teamRole", s("leader"));
                self.teams.of_session.insert(parent.clone(), id.clone());
            }
            self.teams.made += 1;
            let team = Team {
                seq: self.teams.made,
                parent: parent.clone(),
                children: Vec::new(),
                name,
                created_at: now,
                due: None,
            };
            self.teams.teams.insert(id.clone(), team);
        }
        if let Some(t) = self.teams.teams.get_mut(&id) {
            if !t.children.contains(child) {
                t.children.push(child.clone());
            }
            t.due = None;
        }
        if let Some(o) = self.sessions.get_mut(child) {
            put(o, "teamId", Json::Str(id.clone()));
            put(o, "teamRole", s("member"));
            put(o, "agentType", Json::Str(kind.clone()));
        }
        self.teams.of_session.insert(child.clone(), id.clone());
        id
    }

    /// `linkByParentSessionId`.
    fn link_by_parent(&mut self, child: &Units, hook: &Object, now: f64) -> Option<Units> {
        let parent = text(hook, "parent_session_id")?;
        if parent == child || !self.sessions.contains_key(parent) {
            return None;
        }
        let kind = text(hook, "agent_type").cloned();
        let kind = kind.unwrap_or_else(|| units("unknown"));
        let id = self.link_to_team(parent, child, &kind, now);
        let given = text(hook, "team_name").cloned();
        let team = self.teams.teams.get_mut(&id);
        if let (Some(t), Some(n)) = (team, &given) {
            t.name = Json::Str(n.clone());
        }
        let name = match self.teams.teams.get(&id).map(|t| &t.name) {
            Some(Json::Str(n)) => given.unwrap_or_else(|| n.clone()),
            _ => given.unwrap_or_default(),
        };
        let agent = text(hook, "agent_name").cloned();
        let o = self.sessions.get_mut(child)?;
        let Some(agent) = agent else {
            return Some(id);
        };
        put(o, "agentName", Json::Str(agent.clone()));
        let safe: String = String::from_utf16_lossy(&name)
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || "_-. ".contains(*c))
            .collect();
        let read = self.teams.config.as_ref().filter(|_| !safe.is_empty());
        let config = read.and_then(|f| f(&safe)).and_then(|t| parse(&units(&t)));
        let member = match &config {
            Some(Json::Obj(c)) => match field(c, "members") {
                Some(Json::Obj(m)) => m.get(&agent),
                _ => None,
            },
            _ => None,
        };
        if let Some(Json::Obj(member)) = member {
            for (from, to) in [
                ("tmuxPaneId", "tmuxPaneId"),
                ("backendType", "backendType"),
                ("color", "agentColor"),
            ] {
                if let Some(v) = field(member, from).filter(|v| truthy(Some(v))) {
                    put(o, to, v.clone());
                }
            }
        }
        Some(id)
    }

    /// What a hook does to the teams: SessionStart links (its return is added to the event's detail),
    /// SubagentStart leaves a pending entry, a final SessionEnd takes the member out.
    pub(crate) fn team_step(&mut self, id: &Units, event: &str, hook: &Object, now: f64) -> Units {
        self.teams.expire(now);
        let path = self.sessions.get(id).and_then(|o| text(o, "projectPath"));
        let path = path.cloned().unwrap_or_default();
        match event {
            "SessionStart" => {
                if let Some(team) = self.link_by_parent(id, hook, now) {
                    return [units(" [Team: "), team, units(" via env]")].concat();
                }
                if let Some(p) = self.teams.take_pending(id, &path, now) {
                    let team = self.link_to_team(&p.parent, id, &p.kind, now);
                    return [units(" [Team: "), team, units("]")].concat();
                }
            }
            "SubagentStart" => {
                let kind = text(hook, "agent_type").cloned();
                self.teams.add_pending(id.clone(), path, kind, now);
            }
            "SessionEnd" if field(hook, "reason") != Some(&s("clear")) => self.leave_team(id, now),
            _ => {}
        }
        Units::new()
    }

    /// `handleTeamMemberEnd`.
    pub(crate) fn leave_team(&mut self, id: &Units, now: f64) {
        let Some(team_id) = self.teams.of_session.get(id).cloned() else {
            return;
        };
        let sessions = &self.sessions;
        let Some(t) = self.teams.teams.get_mut(&team_id) else {
            return;
        };
        t.children.retain(|c| c != id);
        let ended = |c: &Units| {
            sessions
                .get(c)
                .is_none_or(|o| field(o, "status") == Some(&s("ended")))
        };
        if *id == t.parent && t.children.iter().all(ended) {
            t.due = Some(now + 15_000.0);
        }
        self.teams.of_session.remove(id);
    }
}
