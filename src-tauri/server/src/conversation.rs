//! `server/chat/{transcriptLocator,chatRouter}.ts`: which file holds a session's conversation, and what its
//! routes answer from it. What a file said is kept while the file only grows.
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use liteplus_jsjson::{stringify, Json, Object, Units};

use crate::changes::{Snapshot, Tally};
use crate::chat::Cli;
use crate::chat_page::{self, Failed};
use crate::command_index::names;
use crate::plan_usage;
use crate::project_files::resolve;
use crate::relaunch::{safe_id, transcript_file};
use crate::secrets::Place;
use crate::subagent_page;
use crate::text16::{field, items, lossy, obj, object, put, str, string, text, trim};
use crate::transcript::{self, Calls};
use crate::usage::{self, Usage};

const MISS_TTL: Duration = Duration::from_millis(10_000);
const LOOKUPS_MAX: usize = 256;
const TALLIES_MAX: usize = 8;
const READS_MAX: usize = 32;

/// `transcriptCliOf`.
pub fn cli_of(card: &Object) -> Option<Cli> {
    let explicit = lossy(trim(str(card, "cliSource"))).to_lowercase();
    match explicit.as_str() {
        "claude" => Some(Cli::Claude),
        "codex" => Some(Cli::Codex),
        "" => plan_usage::cli_of(card).map(|cli| match cli {
            plan_usage::Cli::Claude => Cli::Claude,
            plan_usage::Cli::Codex => Cli::Codex,
        }),
        _ => None,
    }
}

/// A session running on this computer.
fn is_local(card: &Object) -> bool {
    let host = lossy(trim(str(card, "sshHost"))).to_lowercase();
    ["", "localhost", "127.0.0.1", "::1"].contains(&host.as_str())
}

/// A field as a path; empty when the card has none.
pub fn path_of(card: &Object, key: &str) -> String {
    lossy(str(card, key))
}

/// Values kept by key, the least recently used dropped.
struct Kept<V>(Mutex<Vec<(String, Arc<Mutex<V>>)>>, usize);

impl<V: Default> Kept<V> {
    const fn new(max: usize) -> Self {
        Kept(Mutex::new(Vec::new()), max)
    }

    fn of(&self, key: &str, make: impl FnOnce() -> V) -> Arc<Mutex<V>> {
        let mut all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let at = all.iter().position(|(k, _)| k == key);
        let kept = match at {
            Some(at) => all.remove(at),
            None => (key.to_string(), Arc::new(Mutex::new(make()))),
        };
        let value = kept.1.clone();
        all.push(kept);
        if all.len() > self.1 {
            all.remove(0);
        }
        value
    }

    /// Runs with the value of this key; one that panicked is made again.
    fn with<T>(&self, key: &str, make: impl Fn() -> V, run: impl FnOnce(&mut V) -> T) -> T {
        let kept = self.of(key, &make);
        let mut value = kept.lock().unwrap_or_else(|broken| {
            kept.clear_poison();
            let mut value = broken.into_inner();
            *value = make();
            value
        });
        run(&mut value)
    }
}

#[derive(Default)]
struct Lookup {
    path: Option<String>,
    missed: Option<Instant>,
}

fn is_file(path: &str) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
}

/// Finds a file by a session's id.
pub type FindRollout = Box<dyn Fn(&str) -> Option<String> + Send + Sync>;

/// Where the CLIs keep their files.
pub struct Homes {
    pub home: PathBuf,
    /// `$CLAUDE_CONFIG_DIR`.
    pub claude: Option<String>,
    /// Finds a Codex session's rollout.
    pub rollout: FindRollout,
}

pub struct Reader {
    homes: Homes,
    moved: Kept<Lookup>,
    rollouts: Kept<Lookup>,
    tallies: Kept<Option<Tally>>,
    calls: Kept<Calls>,
    usages: Kept<Usage>,
    windows: Kept<Option<(Stamp, Json)>>,
    subagents: Mutex<subagent_page::Found>,
    /// One whole conversation is read at a time.
    whole: Mutex<()>,
}

type Stamp = (u64, i64, i64);

impl Reader {
    pub fn new(homes: Homes) -> Self {
        Reader {
            homes,
            moved: Kept::new(LOOKUPS_MAX),
            rollouts: Kept::new(LOOKUPS_MAX),
            tallies: Kept::new(TALLIES_MAX),
            calls: Kept::new(TALLIES_MAX),
            usages: Kept::new(READS_MAX),
            windows: Kept::new(READS_MAX),
            subagents: Mutex::default(),
            whole: Mutex::default(),
        }
    }

    /// `claudeProjectRoots`.
    fn roots(&self) -> Vec<PathBuf> {
        let mut roots = vec![self.homes.home.join(".claude/projects")];
        let set = self.homes.claude.as_deref().unwrap_or_default();
        let set = set.trim_matches(crate::notes::is_js_space);
        if !set.is_empty() {
            let dir = match set.strip_prefix('~') {
                Some("") => self.homes.home.clone(),
                Some(rest) if rest.starts_with('/') => {
                    self.homes.home.join(rest.trim_start_matches('/'))
                }
                _ => PathBuf::from(set),
            };
            roots.push(dir.join("projects"));
        }
        roots
    }

    /// `reportedTranscript`.
    fn reported(&self, path: &str) -> bool {
        let real = Some(path).filter(|p| p.ends_with(".jsonl"));
        let Some(real) = real.and_then(|p| fs::canonicalize(p).ok()) else {
            return false;
        };
        let mut roots = self
            .roots()
            .into_iter()
            .filter_map(|r| fs::canonicalize(r).ok());
        real.is_file() && roots.any(|root| real != root && real.starts_with(root))
    }

    /// `findMovedClaude`.
    fn find_moved(&self, id: &str) -> Option<String> {
        self.roots().iter().find_map(|root| {
            let folders = names(&root.to_string_lossy());
            let file = |f: &String| format!("{}/{f}/{id}.jsonl", root.display());
            folders.iter().map(file).find(|f| is_file(f))
        })
    }

    /// `remembered`.
    fn remembered(
        kept: &Kept<Lookup>,
        key: &str,
        find: impl FnOnce() -> Option<String>,
    ) -> Option<String> {
        kept.with(key, Lookup::default, |known| {
            if let Some(path) = known.path.as_ref().filter(|p| is_file(p)) {
                return Some(path.clone());
            }
            let fresh =
                known.path.is_none() && known.missed.is_some_and(|at| at.elapsed() < MISS_TTL);
            if !fresh {
                *known = Lookup {
                    path: find(),
                    missed: Some(Instant::now()),
                };
            }
            known.path.clone()
        })
    }

    fn claude(&self, card: &Object) -> Option<String> {
        let reported = path_of(card, "transcriptPath");
        if self.reported(&reported) {
            return Some(reported);
        }
        let id = path_of(card, "sessionId");
        let project = path_of(card, "projectPath");
        if let Some(path) = transcript_file(&id, &project, &self.homes.home) {
            return Some(path.to_string_lossy().into_owned());
        }
        let find = || Reader::remembered(&self.moved, &id, || self.find_moved(&id));
        safe_id(&id).then(find).flatten()
    }

    /// `locateTranscript`.
    pub fn locate(&self, card: &Object) -> Option<(Cli, String)> {
        let cli = cli_of(card).filter(|_| is_local(card))?;
        let id = path_of(card, "sessionId");
        let path = match cli {
            Cli::Claude => self.claude(card),
            Cli::Codex => Reader::remembered(&self.rollouts, &id, || (self.homes.rollout)(&id)),
        };
        Some((cli, path?))
    }

    /// Whose files are judged secret.
    fn place(&self, card: &Object) -> Place {
        let project = path_of(card, "projectPath");
        Place {
            home: self.homes.home.to_string_lossy().into_owned(),
            project: Some(project).filter(|p| !p.is_empty()),
        }
    }

    /// `GET /sessions/:id/chat`, and the file it was read from.
    pub fn chat(
        &self,
        card: &Object,
        opts: &chat_page::Options,
    ) -> (Result<Json, Failed>, Option<String>) {
        let cli = cli_of(card).map_or(Json::Null, |cli| text(cli.name()));
        let empty = || {
            Json::Obj(object([
                ("entries", Json::Arr(Vec::new())),
                ("before", Json::Null),
                ("after", Json::Null),
                ("cli", cli),
                ("hasMore", Json::Bool(false)),
            ]))
        };
        let Some((cli, path)) = self.locate(card) else {
            return (Ok(empty()), None);
        };
        let opts = chat_page::Options {
            place: Some(self.place(card)),
            ..opts.clone()
        };
        match chat_page::read(&path, cli, &opts) {
            Ok(mut page) => {
                put(&mut page, "cli", text(cli.name()));
                (Ok(Json::Obj(page)), Some(path))
            }
            Err(Failed::Io(e)) if is_missing(&e) => (Ok(empty()), None),
            Err(failed) => (Err(failed), None),
        }
    }

    /// `changesOf`.
    pub fn snapshot(
        &self,
        card: &Object,
        with_hunks: &dyn Fn(usize) -> bool,
    ) -> io::Result<Option<Snapshot>> {
        let Some((cli, path)) = self.locate(card) else {
            return Ok(None);
        };
        let project = str(card, "projectPath");
        let key = format!("{}\0{path}\0{}", cli.name(), lossy(project));
        let run = |kept: &mut Option<Tally>| {
            let mut tally = kept.take().unwrap_or_else(|| Tally::new(cli, project));
            let shot = tally.update(Path::new(&path), with_hunks);
            // One that failed half-way is read again from the start.
            *kept = shot.is_ok().then_some(tally);
            shot
        };
        match self.tallies.with(&key, || None, run) {
            Ok(shot) => Ok(Some(shot)),
            Err(e) if is_missing(&e) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// `GET /sessions/:id/changes`.
    pub fn changes(&self, card: &Object) -> io::Result<Json> {
        let shot = self.snapshot(card, &|_| false)?;
        let cli = cli_of(card).map_or(Json::Null, |cli| text(cli.name()));
        Ok(Snapshot::list(shot.as_ref(), cli))
    }

    /// `GET /sessions/:id/changes/:fileIndex`.
    pub fn changed_file(&self, card: &Object, index: usize) -> io::Result<Option<Json>> {
        let file = self
            .snapshot(card, &|i| i == index)?
            .and_then(|shot| shot.files.into_iter().nth(index));
        Ok(file.map(Json::Obj))
    }

    fn claude_path(&self, card: &Object) -> Option<String> {
        let found = self.locate(card).filter(|(cli, _)| *cli == Cli::Claude);
        found.map(|(_, path)| path)
    }

    /// `GET /sessions/:id/context-breakdown`.
    pub fn context(&self, card: &Object) -> io::Result<Json> {
        use std::os::unix::fs::MetadataExt;
        let path = self.claude_path(card);
        let Some(path) = path else {
            return Ok(Json::Null);
        };
        let Ok(meta) = fs::metadata(&path) else {
            return Ok(Json::Null);
        };
        let place = self.place(card);
        let stamp = (meta.len(), meta.mtime(), meta.mtime_nsec());
        let key = format!("{path}\0{}", place.project.as_deref().unwrap_or_default());
        self.windows.with(
            &key,
            || None,
            |kept| {
                if let Some((_, known)) = kept.as_ref().filter(|(at, _)| *at == stamp) {
                    return Ok(known.clone());
                }
                let window = crate::context::read(Path::new(&path), &place)?;
                *kept = Some((stamp, window.clone()));
                Ok(window)
            },
        )
    }

    /// `GET /sessions/:id/context-usage`, without the terminal's size; `cost` reads a status line's.
    pub fn usage(&self, card: &Object, cost: impl Fn(&str) -> Option<f64>) -> io::Result<Object> {
        let mut data = Object::default();
        let Some(path) = self.claude_path(card) else {
            return Ok(data);
        };
        let totals = fs::metadata(&path).ok().map(|meta| {
            self.usages.with(&path, Usage::default, |kept| {
                kept.update(Path::new(&path), &meta).map(|()| kept.totals())
            })
        });
        match totals {
            Some(Ok(Some(totals))) => put(&mut data, "totals", totals),
            Some(Err(e)) => return Err(e),
            _ => {}
        }
        let name = crate::project_files::basename(&path);
        let key = name.strip_suffix(".jsonl").filter(|k| !k.is_empty());
        let key = key.unwrap_or(name);
        if let Some(usd) = Some(key)
            .filter(|k| usage::is_snapshot_key(k))
            .and_then(cost)
        {
            put(&mut data, "costUsd", Json::Num(usd));
        }
        Ok(data)
    }

    fn marked(&self, entries: &mut [Object], path: Option<&str>, place: &Place) {
        if !transcript::has_calls(entries) {
            return;
        }
        let Some(path) = path else {
            return transcript::mark(entries, None);
        };
        let key = format!("{path}\0{}", place.project.as_deref().unwrap_or_default());
        self.calls.with(&key, Calls::default, |calls| {
            let read = calls.update(Path::new(path), place);
            if read.is_err() {
                *calls = Calls::default();
            }
            transcript::mark(entries, read.is_ok().then_some(calls));
        });
    }

    /// `GET /sessions/:id/transcript`.
    pub fn transcript(&self, card: &Object, asked: &str) -> Vec<Object> {
        let project = path_of(card, "projectPath");
        if project.is_empty() || cli_of(card) != Some(Cli::Claude) {
            return Vec::new();
        }
        let id = Some(path_of(card, "sessionId")).filter(|id| !id.is_empty());
        let id = id.unwrap_or_else(|| asked.to_string());
        let recorded = Some(path_of(card, "transcriptPath")).filter(|p| !p.is_empty());
        let recorded = recorded.map(PathBuf::from).filter(|p| p.exists());
        let file = recorded.or_else(|| transcript_file(&id, &project, &self.homes.home));
        let read = file.and_then(|f| {
            let _one = self.whole.lock().unwrap_or_else(PoisonError::into_inner);
            transcript::entries(&f).ok()
        });
        let mut entries = read.unwrap_or_default();
        self.marked(
            &mut entries,
            self.claude_path(card).as_deref(),
            &self.place(card),
        );
        entries
    }

    /// `GET /sessions/:id/subagents/:agentId/transcript`; none for a run this session does not have.
    pub fn subagent(
        &self,
        card: &Object,
        agent: &str,
        opts: &subagent_page::Options,
    ) -> Option<io::Result<Json>> {
        let wanted: Units = liteplus_jsjson::units(agent);
        let is_it = |run: &Json| obj(run).and_then(|r| string(r, "agentId")) == Some(&wanted);
        let runs = items(card, "subagents").unwrap_or_default();
        if !subagent_page::is_id(agent) || !runs.iter().any(is_it) {
            return None;
        }
        let owner = subagent_page::Owner {
            id: &path_of(card, "sessionId"),
            project: &path_of(card, "projectPath"),
            transcript: &path_of(card, "transcriptPath"),
        };
        let file = subagent_page::find(&self.subagents, &owner, agent, &self.homes.home);
        let Some(file) = file else {
            return Some(Ok(Json::Null));
        };
        Some(subagent_page::read(&file, opts).map(|mut page| {
            let path = file.to_string_lossy();
            self.marked(&mut page.entries, Some(&path), &self.place(card));
            page.json()
        }))
    }
}

/// The file went away between finding and reading it.
fn is_missing(e: &io::Error) -> bool {
    e.kind() == io::ErrorKind::NotFound
}

/// `{success: true, data}`.
pub fn answer(data: &Json) -> String {
    let data = crate::text16::lossy(&stringify(data));
    format!(r#"{{"success":true,"data":{data}}}"#)
}

/// `detectSessionSource`, of the card.
pub fn source(card: Option<&Object>) -> String {
    let source = card.and_then(|c| field(c, "source"));
    let source = match (card, source) {
        (None, _) => text("unknown"),
        (_, Some(Json::Str(t))) if !t.is_empty() => Json::Str(t.clone()),
        _ => text("ssh"),
    };
    lossy(&stringify(&Json::Obj(object([("source", source)]))))
}

/// A relative path is read from Node's own folder: a card with one is not ours.
pub fn is_ours(card: &Object) -> bool {
    ["projectPath", "transcriptPath"].iter().all(|key| {
        let path = path_of(card, key);
        path.is_empty() || (path.starts_with('/') && resolve("/", &path) != "/")
    })
}
