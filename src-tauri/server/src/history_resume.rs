//! How to reopen a session that is only in the history (`server/historyResume.ts`): what its saved Claude or Codex
//! conversation says about where and how it ran.
use std::path::{Path, PathBuf};

use liteplus_jsjson::{parse, Json, Object, Units};

use crate::launch_line::has_session_uuid;
use crate::text16::{contains, field, lossy, object, rec, says, string, text};
use crate::{jsonl, relaunch, session_runtime};

const CHUNK: u64 = 1024 * 1024;

#[derive(Default)]
pub struct Plan {
    /// `claude`, `codex`, or `codex` with its bypass flag.
    pub command: String,
    pub working_dir: Option<String>,
    pub permission_mode: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
}

#[derive(Default)]
struct Scan {
    launch_dir: Option<String>,
    mode: Option<String>,
    codex_bypass: bool,
    /// The lines the runtime reading uses, cut down to what it reads.
    runtime: Vec<Units>,
}

fn kept(o: &Object, keys: &[&str]) -> Object {
    let mut out = Object::default();
    for key in keys {
        if let Some(v) = field(o, key) {
            crate::text16::put(&mut out, key, v.clone());
        }
    }
    out
}

fn is_mode(t: &[u16]) -> bool {
    let letter = |u: &u16| u8::try_from(*u).is_ok_and(|b| b.is_ascii_alphabetic() || b == b'-');
    (1..=40).contains(&t.len()) && t.iter().all(letter)
}

impl Scan {
    fn line(&mut self, line: &[u16]) {
        let wants_cwd = self.launch_dir.is_none() && contains(line, "\"cwd\":\"");
        let wants_mode = contains(line, "\"permissionMode\":\"");
        let runtime = [
            "\"turn_context\"",
            "\"local_command\"",
            "\"type\":\"assistant\"",
        ];
        let runtime = || runtime.iter().any(|w| contains(line, w));
        if line.first() != Some(&u16::from(b'{')) || !(wants_cwd || wants_mode || runtime()) {
            return;
        }
        let Some(Json::Obj(entry)) = parse(line) else {
            return;
        };
        if wants_cwd {
            let started =
                || rec(&entry, "payload").filter(|_| says(&entry, "type", "session_meta"));
            let cwd = string(&entry, "cwd").or_else(|| string(started()?, "cwd"));
            let cwd = cwd.filter(|c| c.first() == Some(&u16::from(b'/')));
            self.launch_dir = cwd.map(|c| lossy(c));
        }
        if let Some(mode) = string(&entry, "permissionMode").filter(|m| wants_mode && is_mode(m)) {
            self.mode = Some(lossy(mode));
        }
        let mut row = kept(&entry, &["type", "subtype", "timestamp", "isSidechain"]);
        if says(&entry, "type", "turn_context") {
            let turn = rec(&entry, "payload");
            let free = |p| says(p, "type", "danger-full-access");
            self.codex_bypass = turn.is_some_and(|p| {
                says(p, "approval_policy", "never") && rec(p, "sandbox_policy").is_some_and(free)
            });
            let said = turn.map(|p| kept(p, &["model", "effort"]));
            row = kept(&entry, &["type", "timestamp"]);
            crate::text16::put(&mut row, "payload", Json::Obj(said.unwrap_or_default()));
        } else if says(&entry, "type", "assistant") {
            let said = rec(&entry, "message").map(|m| kept(m, &["model"]));
            crate::text16::put(&mut row, "message", Json::Obj(said.unwrap_or_default()));
        } else if says(&entry, "type", "system") && says(&entry, "subtype", "local_command") {
            for (key, value) in kept(&entry, &["content", "commandRun"]).iter() {
                row.set(key.clone(), value.clone());
            }
        } else {
            return;
        }
        self.runtime
            .push(liteplus_jsjson::stringify(&Json::Obj(row)));
    }

    /// One pass over the file. Node's reader also ends a line at a lone `\r`, U+2028 and U+2029.
    fn of(file: &Path) -> std::io::Result<Scan> {
        let file = jsonl::open(file)?;
        let mut scan = Scan::default();
        let mut each = |bytes: &[u8]| {
            let ends = |u: &u16| matches!(*u, 0x0d | 0x2028 | 0x2029);
            jsonl::decode(bytes).split(ends).for_each(|l| scan.line(l));
        };
        let mut read = jsonl::Read::default();
        read.on(&file, CHUNK, |line, _| each(line))?;
        let end = file.metadata()?.len().min(read.offset() + CHUNK * 64);
        each(&jsonl::range(&file, read.offset(), end)?);
        Ok(scan)
    }
}

/// `claudeTranscript`: the conversation's file, in the row's folder or in whichever it was filed under.
fn transcript(id: &str, project: &str, home: &Path) -> Option<PathBuf> {
    if let Some(found) = relaunch::transcript_file(id, project, home) {
        return Some(found);
    }
    let root = home.join(".claude/projects");
    let dirs = std::fs::read_dir(root).ok()?.flatten();
    let mut dirs: Vec<PathBuf> = dirs.map(|d| d.path()).collect();
    dirs.sort();
    let mut files = dirs.iter().map(|d| d.join(format!("{id}.jsonl")));
    files.find(|f| f.exists())
}

/// `claudeWorkingDir`.
fn working_dir(file: &Path, launch: Option<String>, project: &str, home: &Path) -> Option<String> {
    let filed = |dir: &str| {
        let dirs = relaunch::project_dirs(dir, home);
        dirs.iter().any(|d| Some(d.as_path()) == file.parent())
    };
    let project = Some(project).filter(|p| !p.is_empty());
    let launched = launch.as_deref().filter(|d| filed(d));
    let found = launched.or(project.filter(|p| filed(p)));
    found.or(launch.as_deref()).or(project).map(String::from)
}

/// `planHistoryResume`: `None` when this disk has no conversation of that id. `rollout` finds a Codex one's file.
pub fn plan(
    id: &str,
    project: &str,
    home: &Path,
    rollout: impl FnOnce() -> Option<PathBuf>,
) -> Option<Plan> {
    if id.len() != 36 || !has_session_uuid(id) {
        return None;
    }
    let claude = transcript(id, project, home);
    let codex = claude.is_none();
    let file = claude.or_else(rollout)?;
    let scan = Scan::of(&file).ok()?;
    let reading = session_runtime::from_transcript(&scan.runtime);
    let said = |key| string(&reading, key).map(|t| lossy(t));
    if codex {
        let project = Some(project).filter(|p| !p.is_empty());
        let bypass = match scan.codex_bypass {
            true => " --dangerously-bypass-approvals-and-sandbox",
            false => "",
        };
        return Some(Plan {
            command: format!("codex{bypass}"),
            working_dir: scan.launch_dir.or(project.map(String::from)),
            permission_mode: None,
            model: said("launchModel"),
            effort: said("effort"),
        });
    }
    let set = field(&reading, "effortSet") == Some(&Json::Bool(true));
    Some(Plan {
        command: "claude".into(),
        working_dir: working_dir(&file, scan.launch_dir, project, home),
        permission_mode: scan.mode,
        model: said("launchModel"),
        effort: said("effort").filter(|e| set && !e.is_empty()),
    })
}

/// The card `buildResumeCommand` is given.
pub fn card(plan: &Plan, title: Option<&str>) -> Object {
    let mut card = object([
        ("sshCommand", text(&plan.command)),
        (
            "sshConfig",
            Json::Obj(object([("command", text(&plan.command))])),
        ),
    ]);
    for (key, value) in [
        ("permissionMode", plan.permission_mode.as_deref()),
        ("title", title),
        ("model", plan.model.as_deref()),
        ("effortLevel", plan.effort.as_deref()),
    ] {
        if let Some(v) = value {
            crate::text16::put(&mut card, key, text(v));
        }
    }
    card
}
