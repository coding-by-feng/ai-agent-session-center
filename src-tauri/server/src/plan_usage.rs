//! Each AI CLI's plan limits (`server/planUsageService.ts`): what its files say is merged into one
//! reading per CLI, put on every live session that runs it. The codec is the gated port
//! (`port/plan-usage`); the files are read by the app.
use std::collections::{HashMap, HashSet};

use liteplus_jsjson::{units, Json, Object, Units};
use liteplus_plan_codec::{js, port as codec};
use serde_json::{Map, Value};

use crate::session_store::{field, put, text, Store};

const MAX_FUTURE_SKEW_MS: f64 = 5.0 * 60_000.0;
const REFRESH_AS_OF_MS: f64 = 5.0 * 60_000.0;
const NEW_SESSION_FRESH_MS: f64 = 5.0 * 60_000.0;
const SEEN_FORGET_MS: f64 = 3.0 * 24.0 * 3_600_000.0;
const STOP_KICK_DELAY_MS: u64 = 2500;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Cli {
    Claude,
    Codex,
}

impl Cli {
    pub fn name(self) -> &'static str {
        match self {
            Cli::Claude => "claude",
            Cli::Codex => "codex",
        }
    }
    pub fn named(name: &str) -> Option<Cli> {
        [Cli::Claude, Cli::Codex]
            .into_iter()
            .find(|c| c.name() == name)
    }
}

/// `kickDelayFor`: when the files are read again after this hook.
pub fn kick_delay(event: &str) -> Option<u64> {
    match event {
        "Stop" => Some(STOP_KICK_DELAY_MS),
        "UserPromptSubmit" | "SessionStart" => Some(0),
        _ => None,
    }
}

/// `SeenSession`: one session's last numbers, and since when it has had them.
#[derive(Clone)]
struct Seen {
    windows: Value,
    fresh_at: Option<Value>,
    previous: Option<Value>,
    seen_at: f64,
}

#[derive(Default)]
pub struct Plans {
    latest: HashMap<Cli, Value>,
    seen: HashMap<(Cli, String), Seen>,
    baselined: HashSet<Cli>,
    resets: HashMap<Cli, Value>,
}

/// What a read the user asked for found (`PlanUsageSyncResult`, without `checkedAt`).
#[derive(Debug, PartialEq)]
pub struct Moved {
    pub as_of: Option<f64>,
    pub changed: bool,
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// `sameWindows`: a re-render, not a new reply.
fn same_windows(a: &Value, b: &Value) -> bool {
    let (Some(a), Some(b)) = (a.as_array(), b.as_array()) else {
        return false;
    };
    a.len() == b.len()
        && a.iter().zip(b).all(|(x, y)| {
            codec::same_instance(x.clone(), y.clone()).unwrap_or(false)
                && x.get("usedPercent").and_then(Value::as_f64)
                    == y.get("usedPercent").and_then(Value::as_f64)
        })
}

fn same_numbers(a: &Value, b: &Value) -> bool {
    codec::same_numbers(Some(a.clone()), Some(b.clone())).unwrap_or(false)
}

fn as_of(usage: &Value) -> f64 {
    usage
        .get("asOf")
        .and_then(Value::as_f64)
        .unwrap_or(f64::NAN)
}

impl Plans {
    pub fn latest(&self, cli: Cli) -> Option<&Value> {
        self.latest.get(&cli)
    }

    /// `annotate`: marks a reading fresh when its session's numbers changed since the last read.
    fn annotate(&mut self, cli: Cli, observations: Vec<Value>, now: f64) -> Vec<Value> {
        let baselined = self.baselined.contains(&cli);
        let mut out = Vec::new();
        for o in observations {
            let Value::Object(mut o) = o else { continue };
            let source = o.get("source").and_then(Value::as_str).unwrap_or_default();
            if source.is_empty() {
                out.push(Value::Object(o));
                continue;
            }
            let key = (cli, source.to_string());
            let windows = o.get("windows").cloned().unwrap_or_default();
            let at = o.get("asOf").cloned().unwrap_or_default();
            let next = match self.seen.get(&key) {
                None => {
                    let written = at.as_f64().unwrap_or(f64::NAN);
                    let is_new = baselined && now - written <= NEW_SESSION_FRESH_MS;
                    Seen {
                        windows,
                        fresh_at: is_new.then_some(at),
                        previous: None,
                        seen_at: now,
                    }
                }
                Some(prev) if !same_windows(&prev.windows, &windows) => Seen {
                    windows,
                    fresh_at: Some(at),
                    previous: Some(prev.windows.clone()),
                    seen_at: now,
                },
                Some(prev) => Seen {
                    seen_at: now,
                    ..prev.clone()
                },
            };
            for (k, v) in [("freshAt", &next.fresh_at), ("previous", &next.previous)] {
                if let Some(v) = v {
                    o.insert(k.into(), v.clone());
                }
            }
            self.seen.insert(key, next);
            out.push(Value::Object(o));
        }
        self.seen.retain(|_, e| now - e.seen_at <= SEEN_FORGET_MS);
        out
    }

    /// `readAndPublish`, without the files: what they said (`failed` when one could not be read). The
    /// reading to put on the sessions, if there is one.
    pub fn read(&mut self, cli: Cli, said: Vec<Value>, failed: bool, now: f64) -> Option<&Value> {
        let usable = said
            .into_iter()
            .filter_map(|o| codec::sanitize_observation(o, now).ok()?)
            .collect();
        let annotated = self.annotate(cli, usable, now);
        if !failed {
            self.baselined.insert(cli);
        }
        if !annotated.is_empty() {
            let known = self.latest.get(&cli).cloned();
            let marks = self.resets.get(&cli).cloned();
            let marks = marks.unwrap_or_else(|| Value::Array(Vec::new()));
            if let Ok(merged) = codec::merge_with_early_resets(annotated, known, marks) {
                let resets = list(&merged, "resets").to_vec();
                self.resets.insert(cli, Value::Array(resets));
                let usage = merged.get("usage").filter(|u| !u.is_null())?;
                self.latest.insert(cli, usage.clone());
            }
        }
        self.latest.get(&cli)
    }
}

fn to_json(v: &Value) -> Json {
    match v {
        Value::Null => Json::Null,
        Value::Bool(b) => Json::Bool(*b),
        Value::Number(n) => Json::Num(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(t) => Json::Str(units(t)),
        Value::Array(a) => Json::Arr(a.iter().map(to_json).collect()),
        Value::Object(o) => {
            let mut out = Object::default();
            for (k, v) in o {
                out.set(units(k), to_json(v));
            }
            Json::Obj(out)
        }
    }
}

fn from_json(v: &Json) -> Value {
    match v {
        Json::Null => Value::Null,
        Json::Bool(b) => Value::Bool(*b),
        Json::Num(n) => js::number(*n),
        Json::Str(t) => js::utf16_string(t),
        Json::Arr(a) => Value::Array(a.iter().map(from_json).collect()),
        Json::Obj(o) => Value::Object(
            o.iter()
                .map(|(k, v)| (String::from_utf16_lossy(&k), from_json(v)))
                .collect(),
        ),
    }
}

/// `planCliOf`, given only what it reads.
pub fn cli_of(card: &Object) -> Option<Cli> {
    let mut hints = Map::new();
    for key in ["cliSource", "startupCommand", "sshCommand", "model"] {
        if let Some(v) = field(card, key).filter(|v| matches!(v, Json::Str(_))) {
            hints.insert(key.into(), from_json(v));
        }
    }
    if let Some(Json::Obj(ssh)) = field(card, "sshConfig") {
        let command = text(ssh, "command").map(|c| js::utf16_string(c));
        let command = command.unwrap_or_default();
        hints.insert(
            "sshConfig".into(),
            serde_json::json!({ "command": command }),
        );
    }
    if let Some(Json::Arr(events)) = field(card, "events") {
        let kind = |e: &Json| match e {
            Json::Obj(e) => field(e, "type").map(|t| serde_json::json!({ "type": from_json(t) })),
            _ => None,
        };
        let events = events.iter().filter_map(kind).collect();
        hints.insert("events".into(), Value::Array(events));
    }
    Cli::named(&codec::plan_cli_of(Value::Object(hints)).ok()??)
}

/// `applyUsageToSessions` for one card; true when it changed.
fn apply(card: &mut Object, cli: Cli, usage: &Value, now: f64) -> bool {
    if text(card, "status") == Some(&units("ended")) || cli_of(card) != Some(cli) {
        return false;
    }
    let have = field(card, "planUsage").filter(|v| matches!(v, Json::Obj(_)));
    let have = have.map(from_json);
    if let Some(have) = have.filter(|h| as_of(h) <= now + MAX_FUTURE_SKEW_MS) {
        if as_of(usage) < as_of(&have) {
            return false;
        }
        if same_numbers(&have, usage) && as_of(usage) - as_of(&have) < REFRESH_AS_OF_MS {
            return false;
        }
    }
    put(card, "planUsage", to_json(usage));
    true
}

impl Store {
    /// `liveClis`: nothing is read for a CLI nobody is using.
    pub fn live_clis(&self) -> Vec<Cli> {
        let used: HashSet<Cli> = self
            .sessions
            .values()
            .filter(|o| text(o, "status") != Some(&units("ended")))
            .filter_map(cli_of)
            .collect();
        used.into_iter().collect()
    }

    /// What a CLI's files said goes on its live sessions; the ones that changed, to announce.
    pub fn read_plan(&mut self, cli: Cli, said: Vec<Value>, failed: bool, now: f64) -> Vec<Units> {
        let Some(usage) = self.plans.read(cli, said, failed, now).cloned() else {
            return Vec::new();
        };
        let Store {
            order, sessions, ..
        } = self;
        let changed = order.iter().filter(|id| {
            let card = sessions.get_mut(*id);
            card.is_some_and(|o| apply(o, cli, &usage, now))
        });
        changed.cloned().collect()
    }

    /// `attachPlanUsage`: the newest reading, on one card as it is made or reports in. Its CLI.
    pub fn attach_plan(&mut self, id: &Units, now: f64) -> Option<Cli> {
        let card = self.sessions.get_mut(id)?;
        let cli = cli_of(card)?;
        if let Some(usage) = self.plans.latest.get(&cli) {
            apply(card, cli, usage, now);
        }
        Some(cli)
    }

    /// `sync`'s answer, given what was known before it.
    pub fn plan_moved(&self, cli: Cli, before: Option<&Value>) -> Moved {
        let after = self.plans.latest(cli);
        Moved {
            as_of: after.map(as_of),
            changed: match (before, after) {
                (Some(b), Some(a)) => !same_numbers(b, a),
                (Some(_), None) => true,
                (None, a) => a.is_some(),
            },
        }
    }
}
