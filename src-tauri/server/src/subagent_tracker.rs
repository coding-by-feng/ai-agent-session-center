//! `server/subagentTracker.ts`: in-process subagent runs per session, and which agent made a
//! tool call. Runs are JS objects in `freshRun`'s key order; Node compares runs by identity, which
//! indexes stand for here. The pending spawn descriptions per session (`pendingBySession`) live in
//! [`Pending`], one per session, kept by the store.
use liteplus_jsjson::{units, Json, Object, Units};

pub const MAX_SUBAGENT_RUNS: usize = 24;
pub const SPAWN_MATCH_WINDOW_MS: f64 = 60_000.0;
pub const MAX_PENDING_SPAWNS: usize = 16;
const MAX_AGENT_FIELD_CHARS: usize = 128;
const MAX_DESCRIPTION_CHARS: usize = 160;
const DEFAULT_SPAWN_TYPE: &str = "general-purpose";
const SPAWN_TOOLS: [&str; 2] = ["Agent", "Task"];

/// `PendingSpawn`: an Agent/Task call's description waiting for its SubagentStart.
#[derive(Clone, Debug, PartialEq)]
pub struct Spawn {
    agent_type: Units,
    description: Units,
    at: f64,
}
pub type Pending = Vec<Spawn>;

/// `SubagentIdentity`.
#[derive(Clone, Debug, PartialEq)]
pub struct Identity {
    pub id: Units,
    pub kind: Option<Units>,
}

fn get<'a>(o: &'a Object, k: &str) -> Option<&'a Json> {
    o.get(&units(k))
}
fn put(o: &mut Object, k: &str, v: Json) {
    o.set(units(k), v);
}
/// `str`: a non-empty string.
fn str_of(v: Option<&Json>) -> Option<&Units> {
    match v {
        Some(Json::Str(s)) if !s.is_empty() => Some(s),
        _ => None,
    }
}
/// `field`: a non-empty string, cut to 128 units.
fn field(v: Option<&Json>) -> Option<Units> {
    str_of(v).map(|s| s.iter().take(MAX_AGENT_FIELD_CHARS).copied().collect())
}
/// `describe`: a non-empty string, clipped to 160 units with an ellipsis.
fn describe(v: Option<&Json>) -> Option<Units> {
    let s = str_of(v)?;
    if s.len() > MAX_DESCRIPTION_CHARS {
        let mut out: Units = s.iter().take(MAX_DESCRIPTION_CHARS - 1).copied().collect();
        out.push(0x2026);
        Some(out)
    } else {
        Some(s.clone())
    }
}
fn opt(v: Option<Units>) -> Json {
    v.map_or(Json::Null, Json::Str)
}
fn run_str<'a>(r: &'a Json, k: &str) -> Option<&'a Json> {
    match r {
        Json::Obj(o) => get(o, k),
        _ => None,
    }
}
fn agent_is(r: &Json, id: &Units) -> bool {
    run_str(r, "agentId") == Some(&Json::Str(id.clone()))
}
fn status_is(r: &Json, s: &str) -> bool {
    run_str(r, "status") == Some(&Json::Str(units(s)))
}
fn with(r: &Json, pairs: Vec<(&str, Json)>) -> Json {
    let mut o = match r {
        Json::Obj(o) => o.clone(),
        _ => Object::default(),
    };
    for (k, v) in pairs {
        put(&mut o, k, v);
    }
    Json::Obj(o)
}

/// `subagentIdentity`.
pub fn identity(hook: &Object) -> Option<Identity> {
    let preserved = hook.get(&units("claude_agent_id")).is_some();
    let id = field(get(
        hook,
        if preserved {
            "claude_agent_id"
        } else {
            "agent_id"
        },
    ))?;
    if preserved && field(get(hook, "agent_id")).as_ref() == Some(&id) {
        return None;
    }
    let kind = field(get(
        hook,
        if preserved {
            "claude_agent_type"
        } else {
            "agent_type"
        },
    ));
    Some(Identity { id, kind })
}

/// `freshRun`.
fn fresh(id: &Units, kind: Option<Units>, at: f64) -> Json {
    let mut o = Object::default();
    for (k, v) in [
        ("agentId", Json::Str(id.clone())),
        (
            "agentType",
            Json::Str(kind.unwrap_or_else(|| units("unknown"))),
        ),
        ("description", Json::Null),
        ("descriptionConfirmed", Json::Bool(false)),
        ("status", Json::Str(units("working"))),
        ("startedAt", Json::Num(at)),
        ("endedAt", Json::Null),
        ("lastActivityAt", Json::Num(at)),
        ("toolCount", Json::Num(0.0)),
        ("currentTool", Json::Null),
        ("currentTarget", Json::Null),
    ] {
        put(&mut o, k, v);
    }
    Json::Obj(o)
}

fn without_stale(pending: &[Spawn], at: f64) -> Pending {
    pending
        .iter()
        .filter(|p| at - p.at <= SPAWN_MATCH_WINDOW_MS)
        .cloned()
        .collect()
}

/// `noteSpawn`.
fn note_spawn(pending: &[Spawn], input: Option<&Json>, at: f64) -> Pending {
    let mut kept = without_stale(pending, at);
    let fields = match input {
        Some(Json::Obj(o)) => Some(o),
        Some(Json::Arr(_)) => None,
        _ => return kept,
    };
    let Some(description) = fields.and_then(|o| describe(get(o, "description"))) else {
        return kept;
    };
    let agent_type = fields
        .and_then(|o| field(get(o, "subagent_type")))
        .unwrap_or_else(|| units(DEFAULT_SPAWN_TYPE));
    kept.push(Spawn {
        agent_type,
        description,
        at,
    });
    let excess = kept.len().saturating_sub(MAX_PENDING_SPAWNS);
    kept.drain(..excess);
    kept
}

/// `confirmDescription`.
fn confirm(runs: Vec<Json>, id: &Units, description: &Units) -> Vec<Json> {
    let Some(t) = runs.iter().position(|r| agent_is(r, id)) else {
        return runs;
    };
    if run_str(&runs[t], "descriptionConfirmed") == Some(&Json::Bool(true)) {
        return runs;
    }
    let displaced = run_str(&runs[t], "description")
        .cloned()
        .unwrap_or(Json::Null);
    let wanted = Json::Str(description.clone());
    let holder = runs.iter().enumerate().position(|(i, r)| {
        i != t
            && run_str(r, "descriptionConfirmed") != Some(&Json::Bool(true))
            && run_str(r, "description") == Some(&wanted)
    });
    runs.into_iter()
        .enumerate()
        .map(|(i, r)| {
            if i == t {
                with(
                    &r,
                    vec![
                        ("description", wanted.clone()),
                        ("descriptionConfirmed", Json::Bool(true)),
                    ],
                )
            } else if Some(i) == holder {
                with(&r, vec![("description", displaced.clone())])
            } else {
                r
            }
        })
        .collect()
}

/// `capRuns`.
fn cap(runs: Vec<Json>) -> Vec<Json> {
    if runs.len() <= MAX_SUBAGENT_RUNS {
        return runs;
    }
    let mut excess = runs.len() - MAX_SUBAGENT_RUNS;
    let mut drop = vec![false; runs.len()];
    for (i, r) in runs.iter().enumerate() {
        if excess == 0 {
            break;
        }
        if !status_is(r, "working") {
            drop[i] = true;
            excess -= 1;
        }
    }
    runs.into_iter()
        .zip(drop)
        .filter(|(_, d)| !d)
        .map(|(r, _)| r)
        .collect()
}

/// `startRun`.
fn start_run(
    runs: Vec<Json>,
    pending: &[Spawn],
    id: &Units,
    kind: Option<Units>,
    at: f64,
) -> (Vec<Json>, Pending) {
    let live = without_stale(pending, at);
    let existing = runs.iter().position(|r| agent_is(r, id));
    let type_of = |r: &Json| {
        kind.clone()
            .map(Json::Str)
            .unwrap_or_else(|| run_str(r, "agentType").cloned().unwrap_or(Json::Null))
    };
    if let Some(e) = existing.filter(
        |e| matches!(run_str(&runs[*e], "description"), Some(Json::Str(d)) if !d.is_empty()),
    ) {
        let runs = runs
            .into_iter()
            .enumerate()
            .map(|(i, r)| {
                if i == e {
                    let t = type_of(&r);
                    with(&r, vec![("agentType", t)])
                } else {
                    r
                }
            })
            .collect();
        return (runs, live);
    }
    let wanted = kind.clone().unwrap_or_else(|| units(DEFAULT_SPAWN_TYPE));
    let matched = live.iter().position(|p| p.agent_type == wanted);
    let description = matched.map_or(Json::Null, |i| Json::Str(live[i].description.clone()));
    let next: Pending = live
        .iter()
        .enumerate()
        .filter(|(i, _)| Some(*i) != matched)
        .map(|(_, p)| p.clone())
        .collect();
    if let Some(e) = existing {
        let runs = runs
            .into_iter()
            .enumerate()
            .map(|(i, r)| {
                if i == e {
                    let t = type_of(&r);
                    with(
                        &r,
                        vec![("agentType", t), ("description", description.clone())],
                    )
                } else {
                    r
                }
            })
            .collect();
        return (runs, next);
    }
    let run = with(&fresh(id, kind, at), vec![("description", description)]);
    let mut runs = runs;
    runs.push(run);
    (cap(runs), next)
}

/// `recordToolCall`: the runs and whether the call was attributed.
fn record_tool_call(
    runs: Vec<Json>,
    who: &Identity,
    tool: &Units,
    target: Option<&Units>,
    at: f64,
) -> (Vec<Json>, bool) {
    let target = target.cloned().map_or(Json::Null, Json::Str);
    if !runs.iter().any(|r| agent_is(r, &who.id)) {
        let Some(kind) = who.kind.clone() else {
            return (runs, false);
        };
        let run = with(
            &fresh(&who.id, Some(kind), at),
            vec![
                ("toolCount", Json::Num(1.0)),
                ("currentTool", Json::Str(tool.clone())),
                ("currentTarget", target),
            ],
        );
        let mut runs = runs;
        runs.push(run);
        return (cap(runs), true);
    }
    let runs = runs
        .into_iter()
        .map(|r| {
            if !agent_is(&r, &who.id) || status_is(&r, "done") {
                return r;
            }
            let count = match run_str(&r, "toolCount") {
                Some(Json::Num(n)) => *n,
                _ => f64::NAN,
            };
            with(
                &r,
                vec![
                    ("status", Json::Str(units("working"))),
                    ("endedAt", Json::Null),
                    ("toolCount", Json::Num(count + 1.0)),
                    ("currentTool", Json::Str(tool.clone())),
                    ("currentTarget", target.clone()),
                    ("lastActivityAt", Json::Num(at)),
                ],
            )
        })
        .collect();
    (runs, true)
}

struct Listed {
    id: Units,
    agent_type: Option<Units>,
    running: bool,
    description: Option<Units>,
}

/// `backgroundSubagents`.
fn background_subagents(background: Option<&Json>) -> Option<Vec<Listed>> {
    let Some(Json::Arr(tasks)) = background else {
        return None;
    };
    let mut out = Vec::new();
    for t in tasks {
        let Json::Obj(task) = t else { continue };
        let Some(id) = field(get(task, "id")) else {
            continue;
        };
        if get(task, "type") != Some(&Json::Str(units("subagent"))) {
            continue;
        }
        let status = str_of(get(task, "status"));
        out.push(Listed {
            id,
            agent_type: field(get(task, "agent_type")),
            running: status.is_none_or(|s| *s == units("running")),
            description: describe(get(task, "description")),
        });
    }
    Some(out)
}

fn finish(r: &Json, status: &str, at: f64) -> Json {
    with(
        r,
        vec![
            ("status", Json::Str(units(status))),
            ("endedAt", Json::Num(at)),
            ("currentTool", Json::Null),
            ("currentTarget", Json::Null),
        ],
    )
}

/// `finishRun`.
fn finish_run(
    runs: Vec<Json>,
    who: Option<Identity>,
    at: f64,
    background: Option<&Json>,
) -> Vec<Json> {
    let Some(who) = who else {
        let oldest = runs.iter().position(|r| status_is(r, "working"));
        return runs
            .into_iter()
            .enumerate()
            .map(|(i, r)| {
                if Some(i) == oldest {
                    finish(&r, "done", at)
                } else {
                    r
                }
            })
            .collect();
    };
    let listed =
        background_subagents(background).and_then(|l| l.into_iter().find(|t| t.id == who.id));
    let description = listed.as_ref().and_then(|l| l.description.clone());
    if !runs.iter().any(|r| agent_is(r, &who.id)) {
        let Some(kind) = who
            .kind
            .clone()
            .or_else(|| listed.and_then(|l| l.agent_type))
        else {
            return runs;
        };
        let run = with(
            &fresh(&who.id, Some(kind), at),
            vec![
                ("description", opt(description.clone())),
                ("descriptionConfirmed", Json::Bool(description.is_some())),
            ],
        );
        let mut runs = runs;
        runs.push(finish(&run, "done", at));
        return cap(runs);
    }
    let finished = runs
        .into_iter()
        .map(|r| {
            if agent_is(&r, &who.id) && !status_is(&r, "done") {
                finish(&r, "done", at)
            } else {
                r
            }
        })
        .collect();
    match description {
        Some(d) => confirm(finished, &who.id, &d),
        None => finished,
    }
}

/// `reconcileWithBackground`.
fn reconcile(runs: Vec<Json>, background: Option<&Json>, at: f64) -> Vec<Json> {
    let Some(listed) = background_subagents(background) else {
        return runs;
    };
    // A Map keyed by id: a later duplicate replaces the earlier entry but keeps its place.
    let mut running: Vec<Listed> = Vec::new();
    for t in listed.into_iter().filter(|t| t.running) {
        match running.iter_mut().find(|r| r.id == t.id) {
            Some(slot) => *slot = t,
            None => running.push(t),
        }
    }
    let is_running = |r: &Json| running.iter().any(|t| agent_is(r, &t.id));
    let known: Vec<Units> = runs
        .iter()
        .filter_map(|r| match run_str(r, "agentId") {
            Some(Json::Str(s)) => Some(s.clone()),
            _ => None,
        })
        .collect();
    let mut updated: Vec<Json> = runs
        .into_iter()
        .map(|r| {
            if status_is(&r, "working") && !is_running(&r) {
                finish(&r, "ended", at)
            } else {
                r
            }
        })
        .collect();
    for t in &running {
        if let Some(d) = &t.description {
            updated = confirm(updated, &t.id, d);
        }
    }
    let added: Vec<Json> = running
        .iter()
        .filter(|t| !known.contains(&t.id))
        .map(|t| {
            with(
                &fresh(&t.id, t.agent_type.clone(), at),
                vec![
                    ("description", opt(t.description.clone())),
                    ("descriptionConfirmed", Json::Bool(t.description.is_some())),
                ],
            )
        })
        .collect();
    if added.is_empty() {
        updated
    } else {
        updated.extend(added);
        cap(updated)
    }
}

/// `endAllRuns`.
pub fn end_all(runs: Vec<Json>, at: f64) -> Vec<Json> {
    runs.into_iter()
        .map(|r| {
            if status_is(&r, "working") {
                finish(&r, "ended", at)
            } else {
                r
            }
        })
        .collect()
}

/// `trackSubagentEvent`: the runs and the agent a PreToolUse is attributed to.
pub fn track(
    runs: Vec<Json>,
    pending: &mut Pending,
    event: &str,
    hook: &Object,
    target: Option<&Units>,
    at: f64,
) -> (Vec<Json>, Option<Units>) {
    let tool_name = || str_of(get(hook, "tool_name")).cloned();
    let spawn_tool = |t: &Option<Units>| {
        t.as_ref()
            .is_some_and(|t| SPAWN_TOOLS.iter().any(|s| units(s) == *t))
    };
    match event {
        "SessionStart" | "SessionEnd" => {
            pending.clear();
            (end_all(runs, at), None)
        }
        "PreToolUse" => {
            let tool = tool_name().unwrap_or_else(|| units("Unknown"));
            if let Some(who) = identity(hook) {
                let (runs, matched) = record_tool_call(runs, &who, &tool, target, at);
                return (runs, matched.then_some(who.id));
            }
            if spawn_tool(&Some(tool)) {
                *pending = note_spawn(pending, get(hook, "tool_input"), at);
            }
            (runs, None)
        }
        "PostToolUse" => {
            if identity(hook).is_some() || !spawn_tool(&tool_name()) {
                return (runs, None);
            }
            let Some(Json::Obj(result)) = get(hook, "tool_response") else {
                return (runs, None);
            };
            let Some(agent_id) = field(get(result, "agentId")) else {
                return (runs, None);
            };
            let empty = Object::default();
            let input = match get(hook, "tool_input") {
                Some(Json::Obj(i)) => i,
                _ => &empty,
            };
            let description = describe(get(result, "description"))
                .or_else(|| describe(get(input, "description")));
            if runs.iter().any(|r| agent_is(r, &agent_id)) {
                return (
                    match &description {
                        Some(d) => confirm(runs, &agent_id, d),
                        None => runs,
                    },
                    None,
                );
            }
            if str_of(get(result, "status")) != Some(&units("async_launched")) {
                return (runs, None);
            }
            let agent_type =
                field(get(input, "subagent_type")).unwrap_or_else(|| units(DEFAULT_SPAWN_TYPE));
            if let Some(own) = pending.iter().position(|p| {
                p.agent_type == agent_type && Some(&p.description) == description.as_ref()
            }) {
                pending.remove(own);
            }
            let run = with(
                &fresh(&agent_id, Some(agent_type), at),
                vec![
                    ("description", opt(description.clone())),
                    ("descriptionConfirmed", Json::Bool(description.is_some())),
                ],
            );
            let mut runs = runs;
            runs.push(run);
            (cap(runs), None)
        }
        "SubagentStart" => {
            let Some(who) = identity(hook) else {
                return (runs, None);
            };
            let (runs, next) = start_run(runs, pending, &who.id, who.kind, at);
            *pending = next;
            (runs, None)
        }
        "SubagentStop" => (
            finish_run(runs, identity(hook), at, get(hook, "background_tasks")),
            None,
        ),
        "Stop" => (reconcile(runs, get(hook, "background_tasks"), at), None),
        _ => (runs, None),
    }
}
