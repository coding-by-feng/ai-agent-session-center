//! Reads cases of `parity/conversation-compare.mts` as JSON lines and prints one answer a step.
use std::fs;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::chat_page::{self, Failed};
use liteplus_server::conversation::{cli_of, Homes, Reader};
use liteplus_server::diff::{self, Hunk};
use liteplus_server::secrets::{Place, Touch};
use liteplus_server::subagent_page;
use liteplus_server::text16::{field, items, lossy, obj, object, put, rec, str, string, text};

fn number(o: &Object, key: &str) -> Option<u64> {
    match field(o, key) {
        Some(Json::Num(n)) => Some(*n as u64),
        _ => None,
    }
}

fn path(o: &Object, key: &str) -> PathBuf {
    lossy(str(o, key)).into()
}

fn rollout(home: &Path, id: &str) -> Option<String> {
    let names = |p: &Path| {
        let mut all = liteplus_server::command_index::names(&p.to_string_lossy());
        all.reverse();
        all
    };
    let is_id = id.len() == 36;
    let base = home.join(".codex/sessions");
    for year in names(&base).into_iter().filter(|_| is_id) {
        for month in names(&base.join(&year)) {
            for day in names(&base.join(&year).join(&month)) {
                let dir = base.join(&year).join(&month).join(&day);
                let found = names(&dir)
                    .into_iter()
                    .find(|n| n.ends_with(&format!("-{id}.jsonl")));
                if let Some(found) = found.map(|n| dir.join(n)) {
                    if fs::symlink_metadata(&found).is_ok_and(|m| m.is_file()) {
                        return Some(found.to_string_lossy().into_owned());
                    }
                }
            }
        }
    }
    None
}

fn io_said(e: &std::io::Error) -> Json {
    text(match e.kind() {
        std::io::ErrorKind::NotFound => "gone",
        _ => "failed",
    })
}

struct Case {
    reader: Reader,
    tags: Vec<Units>,
    /// The cursors each step answered with.
    cursors: Vec<Option<(Json, Json)>>,
}

impl Case {
    fn cursor(&mut self, v: Option<Json>) -> Json {
        let Some(Json::Str(t)) = v else {
            return v.unwrap_or(Json::Null);
        };
        let at = t.iter().rposition(|u| *u == 0x3A).unwrap_or(0);
        let k = self
            .tags
            .iter()
            .position(|tag| tag == &t[..at])
            .unwrap_or_else(|| {
                self.tags.push(t[..at].to_vec());
                self.tags.len() - 1
            });
        Json::Str([units(&format!("#{k}")), t[at..].to_vec()].concat())
    }

    fn chat(&mut self, s: &Object, card: &Object) -> Json {
        let from = |key| number(s, key).and_then(|k| self.cursors.get(k as usize)?.clone());
        let as_text = |v: Json| match v {
            Json::Str(t) => Some(lossy(&t)),
            _ => None,
        };
        let given = |key| string(s, key).map(|t| lossy(t));
        let mut opts = chat_page::Options {
            before: given("before").or_else(|| as_text(from("fromBefore")?.0)),
            after: given("after").or_else(|| as_text(from("fromAfter")?.1)),
            ..Default::default()
        };
        opts.limit = number(s, "limit").map_or(opts.limit, |n| n as usize);
        opts.scan = number(s, "scan").unwrap_or(opts.scan);
        opts.assistant_cap = number(s, "cap").map_or(opts.assistant_cap, |n| n as usize);
        let (page, read) = self.reader.chat(card, &opts);
        // The route answers an empty page for a file that went away; Node's reader throws.
        let gone = read.is_none() && self.reader.locate(card).is_some();
        let page = match page {
            Ok(Json::Obj(_)) if gone => return text("gone"),
            Ok(Json::Obj(page)) => page,
            Ok(_) => return Json::Null,
            Err(Failed::Cursor) => return text("cursor"),
            Err(Failed::Io(e)) => return io_said(&e),
        };
        let cursors = (
            field(&page, "before").cloned(),
            field(&page, "after").cloned(),
        );
        if read.is_some() {
            let last = self.cursors.last_mut().expect("a step");
            *last = cursors.0.clone().zip(cursors.1.clone());
        }
        let mut page = page;
        let before = self.cursor(cursors.0);
        let after = self.cursor(cursors.1);
        put(&mut page, "before", before);
        put(&mut page, "after", after);
        Json::Obj(page)
    }

    fn step(&mut self, s: &Object) -> Json {
        self.cursors.push(None);
        let at = path(s, "path");
        let data = || str(s, "data").iter().map(|u| *u as u8).collect::<Vec<u8>>();
        let parent = || {
            let _ = fs::create_dir_all(at.parent().expect("parent"));
            let _ = fs::remove_file(&at);
        };
        let empty = Object::default();
        let card = rec(s, "card").unwrap_or(&empty);
        let said = |r: std::io::Result<Json>| r.unwrap_or_else(|e| io_said(&e));
        match lossy(str(s, "do")).as_str() {
            "w" => {
                parent();
                let _ = fs::write(&at, data());
                Json::Null
            }
            "a" => {
                let file = fs::OpenOptions::new().append(true).create(true).open(&at);
                let _ = file.and_then(|mut f| f.write_all(&data()));
                Json::Null
            }
            "rename" => {
                let _ = fs::rename(&at, path(s, "to"));
                Json::Null
            }
            "rm" => {
                let _ = fs::remove_file(&at);
                Json::Null
            }
            "link" => {
                parent();
                let _ = std::os::unix::fs::symlink(path(s, "to"), &at);
                Json::Null
            }
            "locate" => {
                let cli = cli_of(card).map_or(Json::Null, |c| text(c.name()));
                let found = self.reader.locate(card).map_or(Json::Null, |(cli, path)| {
                    Json::Obj(object([("cli", text(cli.name())), ("path", text(&path))]))
                });
                Json::Arr(vec![cli, found])
            }
            "chat" => self.chat(s, card),
            "changes" => said(self.reader.snapshot(card, &|_| true).map(|shot| {
                shot.map_or(Json::Null, |shot| {
                    let total = object([
                        ("added", Json::Num(shot.added)),
                        ("removed", Json::Num(shot.removed)),
                    ]);
                    Json::Obj(object([
                        (
                            "files",
                            Json::Arr(shot.files.into_iter().map(Json::Obj).collect()),
                        ),
                        ("total", Json::Obj(total)),
                        ("truncated", Json::Bool(shot.truncated)),
                    ]))
                })
            })),
            "context" => said(self.reader.context(card)),
            "usage" => said(self.reader.usage(card, |_| None).map(Json::Obj)),
            "transcript" => {
                let entries = self.reader.transcript(card, "asked");
                liteplus_server::transcript::as_json(entries)
            }
            "subagent" => {
                let mut opts = subagent_page::Options {
                    before: number(s, "before"),
                    from: number(s, "from"),
                    ..Default::default()
                };
                opts.limit = number(s, "limit").map_or(opts.limit, |n| n as usize);
                opts.scan = number(s, "scan").unwrap_or(opts.scan);
                match self.reader.subagent(card, &lossy(str(s, "agent")), &opts) {
                    None => text("none"),
                    Some(page) => said(page),
                }
            }
            other => panic!("no such step {other}"),
        }
    }
}

fn hunks(h: &[Hunk]) -> Json {
    Json::Arr(h.iter().map(Hunk::json).collect())
}

fn small(name: &str, args: &[Json]) -> Json {
    let arg = |i: usize| match args.get(i) {
        Some(Json::Str(t)) => t.as_slice(),
        _ => &[],
    };
    let (a, b) = (arg(0), arg(1));
    let or_null = |h: Option<Vec<Hunk>>| h.map_or(Json::Null, |h| hunks(&h));
    match name {
        "content" => or_null(diff::content_hunks(a, b)),
        "snippet" => or_null(diff::snippet_hunks(a, b)),
        "rewrite" => Json::Arr(
            [true, false]
                .map(|w| hunks(&diff::rewrite_hunks(a, b, w)))
                .to_vec(),
        ),
        "unified" => hunks(&diff::unified_hunks(a)),
        "touch" => {
            let place = Place {
                home: lossy(arg(2)),
                project: Some(lossy(arg(1))).filter(|p| !p.is_empty()),
            };
            let said = match place.touch(args.first()) {
                Some(Touch::Content(paths)) => {
                    Json::Arr(paths.into_iter().map(Json::Str).collect())
                }
                Some(Touch::Named) => text("named"),
                None => Json::Null,
            };
            let looks = match args.first() {
                Some(Json::Str(t)) => Json::Bool(place.path(&lossy(t))),
                _ => Json::Null,
            };
            Json::Arr(vec![said, looks])
        }
        "patch" => Json::Arr(diff::apply_patch(a).iter().map(|o| o.json()).collect()),
        _ => Json::Arr(vec![
            hunks(&diff::all_added(a)),
            hunks(&diff::all_removed(a)),
        ]),
    }
}

fn main() {
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for line in std::io::stdin().lock().lines() {
        let case = parse(&units(&line.expect("line"))).expect("json");
        let case = obj(&case).expect("a case");
        let mut answers = Vec::new();
        if let Some(name) = string(case, "fn") {
            answers.push(small(&lossy(name), items(case, "args").unwrap_or_default()));
        } else {
            let home = path(case, "home");
            let codex = home.clone();
            let homes = Homes {
                home,
                claude: string(case, "config").map(|c| lossy(c)),
                rollout: Box::new(move |id| rollout(&codex, id)),
            };
            let mut run = Case {
                reader: Reader::new(homes),
                tags: Vec::new(),
                cursors: Vec::new(),
            };
            let steps = items(case, "steps").unwrap_or_default();
            answers.extend(steps.iter().filter_map(obj).map(|s| run.step(s)));
        }
        for answer in answers {
            let _ = writeln!(out, "{}", lossy(&stringify(&answer)));
        }
    }
}
