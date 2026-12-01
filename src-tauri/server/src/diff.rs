//! Hunks of a change (`server/chat/diffHunks.ts`): the line diff of two texts (npm `diff` 9, `structuredPatch` with
//! three lines of context), a unified diff, or a Codex `apply_patch` patch.
use std::time::{Duration, Instant};

use liteplus_jsjson::{Json, Object, Units};

use crate::text16::{after, field, find, items, obj, object, put, trim};

const CONTEXT: usize = 3;
/// Past this many edits, this long or this much memory, two texts are too different to diff.
const MAX_EDITS: usize = 5000;
const TIMEOUT: Duration = Duration::from_millis(100);
const MAX_COMPONENTS: usize = 8_000_000;

#[derive(Clone, Debug, PartialEq)]
pub struct Hunk {
    pub old_start: f64,
    pub old_lines: f64,
    pub new_start: f64,
    pub new_lines: f64,
    pub lines: Vec<Units>,
}

impl Hunk {
    pub fn json(&self) -> Json {
        let lines = self.lines.iter().map(|l| Json::Str(l.clone())).collect();
        Json::Obj(object([
            ("oldStart", Json::Num(self.old_start)),
            ("oldLines", Json::Num(self.old_lines)),
            ("newStart", Json::Num(self.new_start)),
            ("newLines", Json::Num(self.new_lines)),
            ("lines", Json::Arr(lines)),
        ]))
    }

    /// `hunkChars`.
    pub fn chars(&self) -> usize {
        self.lines.iter().map(|l| l.len() + 1).sum()
    }
}

const PLUS: u16 = 0x2B;
const MINUS: u16 = 0x2D;
const SPACE: u16 = 0x20;
const NEWLINE: u16 = 0x0A;

/// `isChangeLine`.
fn is_change(line: &[u16]) -> bool {
    matches!(line.first(), Some(&(SPACE | PLUS | MINUS)))
}

/// `countLines`: the lines added, and removed.
pub fn count_lines(hunks: &[Hunk]) -> (usize, usize) {
    let of = |sign| {
        let lines = hunks.iter().flat_map(|h| &h.lines);
        lines.filter(|l| l.first() == Some(&sign)).count()
    };
    (of(PLUS), of(MINUS))
}

/// `hunksFrom`.
pub fn hunks_from(value: Option<&Json>) -> Option<Vec<Hunk>> {
    let Some(Json::Arr(all)) = value else {
        return None;
    };
    let number = |o: &Object, key| match field(o, key) {
        Some(Json::Num(n)) if n.is_finite() => *n,
        _ => 0.0,
    };
    let hunk = |h: &Json| {
        let h = obj(h)?;
        let lines = items(h, "lines")?.iter().filter_map(|l| match l {
            Json::Str(l) if is_change(l) => Some(l.clone()),
            _ => None,
        });
        Some(Hunk {
            old_start: number(h, "oldStart"),
            old_lines: number(h, "oldLines"),
            new_start: number(h, "newStart"),
            new_lines: number(h, "newLines"),
            lines: lines.collect(),
        })
    };
    all.iter().map(hunk).collect()
}

// ---- Two texts -------------------------------------------------------------------

/// The lines, each with its newline.
fn tokens(t: &[u16]) -> Vec<&[u16]> {
    t.split_inclusive(|u| *u == NEWLINE).collect()
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Same,
    Added,
    Removed,
}

/// A run of lines, and the run before it.
#[derive(Clone, Copy)]
struct Run {
    count: u32,
    kind: Kind,
    before: Option<u32>,
}

#[derive(Clone, Copy)]
struct Path {
    old: i64,
    last: Option<u32>,
}

struct Search<'a> {
    old: Vec<&'a [u16]>,
    new: Vec<&'a [u16]>,
    runs: Vec<Run>,
}

impl Search<'_> {
    fn push(&mut self, run: Run) -> Option<u32> {
        self.runs.push(run);
        u32::try_from(self.runs.len() - 1).ok()
    }

    fn step(&mut self, path: Path, kind: Kind) -> Path {
        let last = path.last.map(|at| self.runs[at as usize]);
        let run = match last.filter(|l| l.kind == kind) {
            Some(last) => Run {
                count: last.count + 1,
                ..last
            },
            None => Run {
                count: 1,
                kind,
                before: path.last,
            },
        };
        Path {
            old: path.old + i64::from(kind == Kind::Removed),
            last: self.push(run),
        }
    }

    /// `extractCommon`: where the new text is then.
    fn common(&mut self, path: &mut Path, diagonal: i64) -> i64 {
        let start = path.old;
        let mut new = path.old - diagonal;
        while let (Some(a), Some(b)) = (
            self.old.get((path.old + 1) as usize),
            self.new.get((new + 1) as usize),
        ) {
            if a != b {
                break;
            }
            (path.old, new) = (path.old + 1, new + 1);
        }
        if path.old > start {
            let run = Run {
                count: (path.old - start) as u32,
                kind: Kind::Same,
                before: path.last,
            };
            path.last = self.push(run);
        }
        new
    }

    /// `diffWithOptionsObj`: the runs, oldest first, or none when the texts are too different.
    fn run(&mut self) -> Option<Vec<Run>> {
        let (old_len, new_len) = (self.old.len() as i64, self.new.len() as i64);
        let is_end = |p: &Path, new: i64| p.old + 1 >= old_len && new + 1 >= new_len;
        let max = (self.old.len() + self.new.len()).min(MAX_EDITS) as i64;
        let late = Instant::now() + TIMEOUT;
        let mut best: Vec<Option<Path>> = vec![None; 2 * max as usize + 4];
        let at = |diagonal: i64| (diagonal + max + 1) as usize;
        let mut seed = Path {
            old: -1,
            last: None,
        };
        let new = self.common(&mut seed, 0);
        if is_end(&seed, new) {
            return Some(self.back(seed));
        }
        best[at(0)] = Some(seed);
        let (mut lowest, mut highest) = (i64::MIN, i64::MAX);
        for edits in 1..=max {
            if Instant::now() > late || self.runs.len() > MAX_COMPONENTS {
                return None;
            }
            let mut diagonal = lowest.max(-edits);
            while diagonal <= highest.min(edits) {
                let remove = best[at(diagonal - 1)].take();
                let add = best[at(diagonal + 1)];
                let can_add = add.filter(|p| (0..new_len).contains(&(p.old - diagonal)));
                let can_remove = remove.filter(|p| p.old + 1 < old_len);
                let mut path = match (can_remove, can_add) {
                    (None, None) => {
                        best[at(diagonal)] = None;
                        diagonal += 2;
                        continue;
                    }
                    (Some(r), Some(a)) if r.old < a.old => self.step(a, Kind::Added),
                    (None, Some(a)) => self.step(a, Kind::Added),
                    (Some(r), _) => self.step(r, Kind::Removed),
                };
                let new = self.common(&mut path, diagonal);
                if is_end(&path, new) {
                    return Some(self.back(path));
                }
                best[at(diagonal)] = Some(path);
                if path.old + 1 >= old_len {
                    highest = highest.min(diagonal - 1);
                }
                if new + 1 >= new_len {
                    lowest = lowest.max(diagonal + 1);
                }
                diagonal += 2;
            }
        }
        None
    }

    fn back(&self, path: Path) -> Vec<Run> {
        let mut runs = Vec::new();
        let mut at = path.last;
        while let Some(run) = at.map(|at| self.runs[at as usize]) {
            runs.push(run);
            at = run.before;
        }
        runs.reverse();
        runs
    }
}

/// A run's lines, as a patch shows them.
fn signed(sign: u16, lines: &[&[u16]]) -> Vec<Units> {
    let line = |l: &&[u16]| {
        let l = l.strip_suffix(&[NEWLINE]).unwrap_or(l);
        [&[sign], l].concat()
    };
    lines.iter().map(line).collect()
}

/// `structuredPatch`, without the "no newline" markers.
fn diff(before: &[u16], after: &[u16]) -> Option<Vec<Hunk>> {
    let mut search = Search {
        old: tokens(before),
        new: tokens(after),
        runs: Vec::new(),
    };
    let runs = search.run()?;
    let (mut old, mut new) = (0, 0);
    let mut hunks = Vec::new();
    // The hunk being put together, and where it starts.
    let mut open: Option<(usize, usize, Vec<Units>)> = None;
    let mut last: &[&[u16]] = &[];
    for (i, run) in runs.iter().enumerate() {
        let count = run.count as usize;
        let lines = match run.kind {
            Kind::Removed => &search.old[old..old + count],
            _ => &search.new[new..new + count],
        };
        if run.kind != Kind::Same {
            let hunk = open.get_or_insert_with(|| {
                let shown = &last[last.len().saturating_sub(CONTEXT)..];
                (
                    old + 1 - shown.len(),
                    new + 1 - shown.len(),
                    signed(SPACE, shown),
                )
            });
            match run.kind {
                Kind::Added => hunk.2.extend(signed(PLUS, lines)),
                _ => hunk.2.extend(signed(MINUS, lines)),
            }
        } else if let Some(hunk) = open.as_mut() {
            if count <= CONTEXT * 2 && i + 1 < runs.len() {
                hunk.2.extend(signed(SPACE, lines));
            } else {
                let shown = count.min(CONTEXT);
                hunk.2.extend(signed(SPACE, &lines[..shown]));
                hunks.extend(open.take().map(|h| close(h, old + shown, new + shown)));
            }
        }
        old += if run.kind == Kind::Added { 0 } else { count };
        new += if run.kind == Kind::Removed { 0 } else { count };
        last = lines;
    }
    hunks.extend(open.take().map(|h| close(h, old, new)));
    Some(hunks)
}

/// A hunk that ends where this many lines of each text are behind it.
fn close((old, new, lines): (usize, usize, Vec<Units>), old_end: usize, new_end: usize) -> Hunk {
    Hunk {
        old_start: old as f64,
        old_lines: (old_end + 1 - old) as f64,
        new_start: new as f64,
        new_lines: (new_end + 1 - new) as f64,
        lines,
    }
}

/// `withEol`.
fn with_eol(t: &[u16]) -> Units {
    match t.last() {
        None | Some(&NEWLINE) => t.to_vec(),
        Some(_) => [t, &[NEWLINE]].concat(),
    }
}

/// `contentHunks`: two versions of a whole file.
pub fn content_hunks(before: &[u16], after: &[u16]) -> Option<Vec<Hunk>> {
    diff(&with_eol(before), &with_eol(after))
}

fn nowhere(hunks: Vec<Hunk>) -> Vec<Hunk> {
    let without = |h| Hunk {
        old_start: 0.0,
        new_start: 0.0,
        ..h
    };
    hunks.into_iter().map(without).collect()
}

/// `snippetHunks`: two versions of a piece of a file.
pub fn snippet_hunks(before: &[u16], after: &[u16]) -> Option<Vec<Hunk>> {
    content_hunks(before, after).map(nowhere)
}

/// `rewriteHunks`: every old line removed, every new line added.
pub fn rewrite_hunks(before: &[u16], after: &[u16], where_known: bool) -> Vec<Hunk> {
    let hunks = [all_removed(before), all_added(after)].concat();
    match where_known {
        true => hunks,
        false => nowhere(hunks),
    }
}

fn content_lines(sign: u16, content: &[u16]) -> Vec<Units> {
    let lines = tokens(content);
    signed(sign, &lines)
}

/// `allAdded`.
pub fn all_added(content: &[u16]) -> Vec<Hunk> {
    let lines = content_lines(PLUS, content);
    let some = !lines.is_empty();
    let hunk = move || Hunk {
        old_start: 0.0,
        old_lines: 0.0,
        new_start: 1.0,
        new_lines: lines.len() as f64,
        lines,
    };
    some.then(hunk).into_iter().collect()
}

/// `allRemoved`.
pub fn all_removed(content: &[u16]) -> Vec<Hunk> {
    let lines = content_lines(MINUS, content);
    let some = !lines.is_empty();
    let hunk = move || Hunk {
        old_start: 1.0,
        old_lines: lines.len() as f64,
        new_start: 0.0,
        new_lines: 0.0,
        lines,
    };
    some.then(hunk).into_iter().collect()
}

// ---- A unified diff --------------------------------------------------------------

/// `parsePatch`, of which only the hunks are read.
struct Unified<'a> {
    lines: Vec<&'a [u16]>,
    at: usize,
    hunks: Vec<Hunk>,
}

/// It does not parse.
struct Bad;

fn is_digit(u: &u16) -> bool {
    (0x30..=0x39).contains(u)
}

fn begins(line: &[u16], word: &str) -> bool {
    after(line, word).is_some_and(|rest| rest.first().is_some_and(|u| crate::text16::is_space(*u)))
}

fn is_git(line: &[u16]) -> bool {
    after(line, "diff --git ").is_some()
}

/// `/^diff(?: -r \w+)+\s/`.
fn is_revision(line: &[u16]) -> bool {
    let rest = after(line, "diff -r ");
    rest.is_some_and(|rest| {
        let word = rest.iter().position(|u| !crate::text16::is_word(*u));
        word.is_some_and(|end| end > 0 && crate::text16::is_space(rest[end]))
    })
}

fn is_header(line: &[u16]) -> bool {
    is_git(line) || begins(line, "Index:") || is_revision(line)
}

fn is_file(line: &[u16]) -> bool {
    begins(line, "---") || begins(line, "+++")
}

fn is_hunk(line: &[u16]) -> bool {
    begins(line, "@@")
}

/// `parseQuotedFileName`: how long the quoted name is.
fn quoted(t: &[u16]) -> Option<usize> {
    let byte = |at: usize| t.get(at).and_then(|u| u8::try_from(*u).ok());
    let octal = |at: usize| matches!(byte(at), Some(b'0'..=b'7'));
    if byte(0) != Some(b'"') {
        return None;
    }
    let mut at = 1;
    while at < t.len() {
        if byte(at) == Some(b'"') {
            return Some(at + 1);
        }
        if byte(at) == Some(b'\\') && at + 1 < t.len() {
            at += 1;
            match byte(at)? {
                b'0'..=b'7' => {
                    if !octal(at + 1) || !octal(at + 2) {
                        return None;
                    }
                    at += 3;
                    while byte(at) == Some(b'\\') && octal(at + 1) {
                        if !octal(at + 2) || !octal(at + 3) {
                            return None;
                        }
                        at += 4;
                    }
                    continue;
                }
                b'a' | b'b' | b'f' | b'n' | b'r' | b't' | b'v' | b'\\' | b'"' => {}
                _ => return None,
            }
        }
        at += 1;
    }
    None
}

/// `parseGitDiffHeader`: does it name both files?
fn names_files(line: &[u16]) -> bool {
    let Some(rest) = after(line, "diff --git ") else {
        return false;
    };
    let quote = rest.iter().position(|u| *u == 0x22);
    match quote {
        Some(0) => quoted(rest).is_some_and(|end| {
            let new = rest.get(end + 1..).unwrap_or_default();
            new.first() != Some(&0x22) || quoted(new).is_some()
        }),
        Some(at) => quoted(&rest[at..]).is_some(),
        None => after(rest, "a/").is_some() && find(rest, " b/", 1).is_some(),
    }
}

impl Unified<'_> {
    fn line(&self) -> Option<&[u16]> {
        self.lines.get(self.at).copied()
    }

    /// `parseIndex`: one file.
    fn file(&mut self) -> Result<(), Bad> {
        let (mut old, mut new, mut seen) = (false, false, false);
        while let Some(line) = self.lines.get(self.at).copied() {
            if is_file(line) || is_hunk(line) {
                break;
            }
            if is_header(line) {
                if seen {
                    return Ok(());
                }
                seen = true;
            }
            self.at += 1;
            if !is_git(line) {
                continue;
            }
            if names_files(line) {
                (old, new) = (true, true);
            }
            while let Some(line) = self.lines.get(self.at).copied() {
                if is_file(line) || is_hunk(line) || is_header(line) {
                    break;
                }
                let says = |a, b| after(line, a).is_some() || after(line, b).is_some();
                old |= says("rename from ", "copy from ");
                new |= says("rename to ", "copy to ");
                self.at += 1;
            }
        }
        for _ in 0..2 {
            match self.line() {
                Some(line) if begins(line, "---") => old = true,
                Some(line) if begins(line, "+++") => new = true,
                _ => continue,
            }
            self.at += 1;
        }
        if old != new {
            return Err(Bad);
        }
        let rule = "===================================================================";
        while let Some(line) = self.line() {
            if is_header(line) || is_file(line) || after(line, rule).is_some() {
                break;
            }
            match is_hunk(line) {
                true => self.hunk()?,
                false => self.at += 1,
            }
        }
        Ok(())
    }

    /// `parseHunk`.
    fn hunk(&mut self) -> Result<(), Bad> {
        let [old_start, old_lines, new_start, new_lines] =
            (0..self.lines[self.at].len().saturating_sub(3))
                .find_map(|at| numbers(&self.lines[self.at][at..]))
                .unwrap_or([f64::NAN, 1.0, f64::NAN, 1.0]);
        let mut hunk = Hunk {
            old_start: old_start + f64::from(old_lines == 0.0),
            old_lines,
            new_start: new_start + f64::from(new_lines == 0.0),
            new_lines,
            lines: Vec::new(),
        };
        self.at += 1;
        let (mut added, mut removed) = (0.0, 0.0);
        while let Some(line) = self.lines.get(self.at).copied() {
            let marker = line.first() == Some(&0x5C);
            if removed >= hunk.old_lines && added >= hunk.new_lines && !marker {
                break;
            }
            let sign = match line.first() {
                None if self.at + 1 < self.lines.len() => SPACE,
                None => return Err(Bad),
                Some(sign) => *sign,
            };
            match sign {
                PLUS => added += 1.0,
                MINUS => removed += 1.0,
                SPACE => (added, removed) = (added + 1.0, removed + 1.0),
                0x5C => {}
                _ => return Err(Bad),
            }
            hunk.lines.push(line.to_vec());
            self.at += 1;
        }
        if added == 0.0 && hunk.new_lines == 1.0 {
            hunk.new_lines = 0.0;
        }
        if removed == 0.0 && hunk.old_lines == 1.0 {
            hunk.old_lines = 0.0;
        }
        let more = self.line().is_some_and(|l| is_change(l) && !is_file(l));
        if added != hunk.new_lines || removed != hunk.old_lines || more {
            return Err(Bad);
        }
        hunk.lines.retain(|l| is_change(l));
        self.hunks.push(hunk);
        Ok(())
    }
}

/// `@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`, at the start.
fn numbers(t: &[u16]) -> Option<[f64; 4]> {
    let number = |t: &[u16]| -> Option<(f64, usize)> {
        let end = t.iter().position(|u| !is_digit(u)).unwrap_or(t.len());
        let text = crate::text16::lossy(&t[..end]);
        Some((text.parse().ok()?, end))
    };
    let pair = |t: &[u16]| -> Option<(f64, f64, usize)> {
        let (start, end) = number(t)?;
        let lines = after(&t[end..], ",").and_then(number);
        Some(match lines {
            Some((lines, more)) => (start, lines, end + 1 + more),
            None => (start, 1.0, end),
        })
    };
    let rest = after(t, "@@ -")?;
    let (old_start, old_lines, end) = pair(rest)?;
    let rest = after(&rest[end..], " +")?;
    let (new_start, new_lines, end) = pair(rest)?;
    after(&rest[end..], " @@")?;
    Some([old_start, old_lines, new_start, new_lines])
}

/// `unifiedHunks`: none when it does not parse.
pub fn unified_hunks(t: &[u16]) -> Vec<Hunk> {
    let mut patch = Unified {
        lines: t.split(|u| *u == NEWLINE).collect(),
        at: 0,
        hunks: Vec::new(),
    };
    while patch.at < patch.lines.len() {
        if patch.file().is_err() {
            return Vec::new();
        }
    }
    patch.hunks
}

// ---- Codex's apply_patch ---------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Op {
    Add,
    Update,
    Delete,
}

#[derive(Debug)]
pub struct PatchOp {
    pub op: Op,
    pub path: Units,
    pub moved: Units,
    pub hunks: Vec<Hunk>,
}

impl PatchOp {
    pub fn json(&self) -> Json {
        let op = match self.op {
            Op::Add => "add",
            Op::Update => "update",
            Op::Delete => "delete",
        };
        let mut o = object([
            ("kind", crate::text16::text(op)),
            ("path", Json::Str(self.path.clone())),
        ]);
        if !self.moved.is_empty() {
            put(&mut o, "movePath", Json::Str(self.moved.clone()));
        }
        let hunks = self.hunks.iter().map(Hunk::json).collect();
        put(&mut o, "hunks", Json::Arr(hunks));
        Json::Obj(o)
    }
}

/// `sized`.
fn sized(lines: Vec<Units>, whole: bool) -> Hunk {
    let of = |sign: u16| {
        let is = |l: &&Units| matches!(l.first(), Some(u) if *u == SPACE || *u == sign);
        lines.iter().filter(is).count() as f64
    };
    let (old_lines, new_lines) = (of(MINUS), of(PLUS));
    Hunk {
        old_start: 0.0,
        old_lines,
        new_start: f64::from(whole && new_lines > 0.0),
        new_lines,
        lines,
    }
}

struct Open {
    op: PatchOp,
    hunks: Vec<Vec<Units>>,
}

fn close_op(open: Option<Open>) -> Option<PatchOp> {
    let Open { op, hunks } = open.filter(|o| !o.op.path.is_empty())?;
    let hunks = hunks.into_iter().filter(|h| !h.is_empty());
    let hunks = hunks.map(|h| sized(h, op.op == Op::Add)).collect();
    Some(PatchOp { hunks, ..op })
}

/// `parseApplyPatch`.
pub fn apply_patch(t: &[u16]) -> Vec<PatchOp> {
    let mut ops = Vec::new();
    let mut open: Option<Open> = None;
    for line in t.split(|u| *u == NEWLINE) {
        let line = line.strip_suffix(&[0x0D]).unwrap_or(line);
        let begun = [
            (Op::Add, "*** Add File: "),
            (Op::Update, "*** Update File: "),
            (Op::Delete, "*** Delete File: "),
        ]
        .into_iter()
        .find_map(|(op, prefix)| after(line, prefix).map(|path| (op, path)));
        if let Some((op, path)) = begun {
            ops.extend(close_op(open.take()));
            open = Some(Open {
                op: PatchOp {
                    op,
                    path: trim(path).to_vec(),
                    moved: Units::new(),
                    hunks: Vec::new(),
                },
                hunks: vec![Vec::new()],
            });
        } else if after(line, "*** End Patch").is_some() {
            ops.extend(close_op(open.take()));
        } else if let Some(o) = open.as_mut() {
            if let Some(moved) = after(line, "*** Move to: ") {
                o.op.moved = trim(moved).to_vec();
            } else if o.op.op != Op::Delete && after(line, "*** ").is_none() {
                let blank = line.is_empty() && o.op.op == Op::Update;
                match o.hunks.last_mut() {
                    _ if after(line, "@@").is_some() => o.hunks.push(Vec::new()),
                    Some(hunk) if is_change(line) => hunk.push(line.to_vec()),
                    Some(hunk) if blank => hunk.push(vec![SPACE]),
                    _ => {}
                }
            }
        }
    }
    ops.extend(close_op(open));
    ops
}
