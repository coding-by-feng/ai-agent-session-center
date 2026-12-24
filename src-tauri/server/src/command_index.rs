//! What a CLI's `/` list offers (`server/commandIndex.ts`): its built-in commands, then the commands and
//! skills of the project, the user and the loaded plugins, read from disk.
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::LazyLock;

use liteplus_jsjson::{parse, units, Json, Object, Units};

use crate::project_files::{basename, resolve};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cli {
    Claude,
    Codex,
}

impl Cli {
    pub fn named(text: &str) -> Option<Cli> {
        match text {
            "claude" => Some(Cli::Claude),
            "codex" => Some(Cli::Codex),
            _ => None,
        }
    }
    fn name(self) -> &'static str {
        match self {
            Cli::Claude => "claude",
            Cli::Codex => "codex",
        }
    }
}

/// Where the user's own commands and skills are.
pub struct Homes {
    pub home: String,
    /// `CODEX_HOME`, when set.
    pub codex: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Entry {
    pub name: Units,
    pub plugin: Option<Units>,
    pub json: Json,
}

/// What one walk of the folders is for.
#[derive(Clone, Copy)]
struct Found<'a> {
    cli: Cli,
    source: &'a str,
    plugin: Option<&'a Units>,
}

fn text(s: &str) -> Json {
    Json::Str(units(s))
}

impl Found<'_> {
    fn entry(&self, name: Units, about: Units, kind: &str, path: Option<&str>) -> Entry {
        let mut o = Object::default();
        let pairs = [
            ("name", Some(Json::Str(name.clone()))),
            ("description", Some(Json::Str(about))),
            ("cli", Some(text(self.cli.name()))),
            ("kind", Some(text(kind))),
            ("source", Some(text(self.source))),
            ("sourcePath", path.map(text)),
            ("pluginName", self.plugin.cloned().map(Json::Str)),
        ];
        for (key, value) in pairs {
            if let Some(value) = value {
                o.set(units(key), value);
            }
        }
        let plugin = self.plugin.cloned();
        Entry {
            name,
            plugin,
            json: Json::Obj(o),
        }
    }
}

// ---- frontmatter -----------------------------------------------------------------

/// JS `\s`, which is also what `trim` takes off.
pub fn is_space(u: u16) -> bool {
    matches!(u, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}
fn trim(text: &[u16]) -> &[u16] {
    let start = text.iter().position(|u| !is_space(*u));
    let end = text.iter().rposition(|u| !is_space(*u));
    match (start, end) {
        (Some(start), Some(end)) => &text[start..=end],
        _ => &[],
    }
}
fn find(text: &[u16], part: &str, from: usize) -> Option<usize> {
    let part = units(part);
    let at = text
        .get(from..)?
        .windows(part.len())
        .position(|w| w == part);
    at.map(|at| at + from)
}
fn ch(c: char) -> u16 {
    c as u16
}
fn is_in(u: u16, set: &str) -> bool {
    set.encode_utf16().any(|c| c == u)
}
fn word(u: u16) -> bool {
    u8::try_from(u).is_ok_and(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// A `>` or `|` block header: an indent and a chomping mark in either order, then maybe a comment.
fn block_header(value: &[u16]) -> bool {
    let (mark, comment) = match value.iter().position(|u| is_space(*u)) {
        Some(at) => (&value[..at], Some(trim(&value[at..]))),
        None => (value, None),
    };
    if comment.is_some_and(|c| c.first() != Some(&ch('#'))) {
        return false;
    }
    let chomp = |u: u16| is_in(u, "+-");
    let indent = |u: u16| is_in(u, "123456789");
    match mark {
        [first, rest @ ..] if is_in(*first, ">|") => match rest {
            [] => true,
            [one] => chomp(*one) || indent(*one),
            [a, b] => (chomp(*a) && indent(*b)) || (indent(*a) && chomp(*b)),
            _ => false,
        },
        _ => false,
    }
}

/// `key: value` on one line: `/^([A-Za-z_][\w-]*):\s*(.*)$/`.
fn pair(line: &[u16]) -> Option<(&[u16], &[u16])> {
    let end = line.iter().position(|u| !word(*u) && *u != ch('-'))?;
    let first = *line.first()?;
    if line[end] != ch(':') || !word(first) || is_in(first, "0123456789") {
        return None;
    }
    let rest = &line[end + 1..];
    let value = &rest[rest.iter().take_while(|u| is_space(**u)).count()..];
    let broken = value
        .iter()
        .any(|u| matches!(u, 0x0A | 0x0D | 0x2028 | 0x2029));
    (!broken).then(|| (&line[..end], trim(value)))
}

fn unquoted(value: &[u16]) -> &[u16] {
    let quote = |u: &u16| is_in(*u, "\"'");
    let value = match value.split_first() {
        Some((first, rest)) if quote(first) => rest,
        _ => value,
    };
    match value.split_last() {
        Some((last, rest)) if quote(last) => rest,
        _ => value,
    }
}

/// `parseFrontmatter`: the named fields and what comes after them.
fn frontmatter(raw: &[u16]) -> (HashMap<Units, Units>, &[u16]) {
    let mut fields = HashMap::new();
    let end = match raw.starts_with(&units("---")) {
        true => find(raw, "\n---", 3),
        false => None,
    };
    let Some(end) = end else {
        return (fields, raw);
    };
    let body = &raw[end + 4..];
    let after = [units("\r\n"), units("\n")];
    let mut after = after.iter().filter_map(|e| body.strip_prefix(&e[..]));
    let body = after.next().unwrap_or(body);
    let mut open: Option<Units> = None;
    for line in raw.get(4..end).unwrap_or(&[]).split(|u| *u == ch('\n')) {
        let line = line.strip_suffix(&[ch('\r')]).unwrap_or(line);
        if let Some((key, value)) = pair(line) {
            let block = block_header(value);
            let value = if block { &[][..] } else { unquoted(value) };
            fields.insert(key.to_vec(), value.to_vec());
            open = block.then(|| key.to_vec());
        } else if let Some(key) = open.as_ref().filter(|_| line.first() == Some(&ch(' '))) {
            let held = fields.entry(key.clone()).or_default();
            if !held.is_empty() {
                held.push(ch(' '));
            }
            held.extend_from_slice(trim(line));
        }
    }
    (fields, body)
}

fn cut(text: &[u16], max: usize) -> Units {
    text[..text.len().min(max)].to_vec()
}

fn first_line(body: &[u16]) -> Units {
    let lines = body.split(|u| *u == ch('\n')).map(trim);
    let mut lines = lines.filter(|l| !l.is_empty() && l[0] != ch('#'));
    let line: Units = lines.next().unwrap_or(&[]).to_vec();
    let plain: Units = line.into_iter().filter(|u| !is_in(*u, "*_`")).collect();
    cut(&plain, 200)
}

fn read(path: &str) -> Option<Units> {
    let bytes = fs::read(path).ok()?;
    Some(units(&String::from_utf8_lossy(&bytes)))
}

// ---- folders ---------------------------------------------------------------------

/// `path.join`.
pub fn join(base: &str, more: &str) -> String {
    let joined = match base {
        "" => more.to_string(),
        base => format!("{base}/{more}"),
    };
    let absolute = joined.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in joined.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|p| *p != "..") => {
                parts.pop();
            }
            ".." if absolute => {}
            part => parts.push(part),
        }
    }
    match (absolute, parts.is_empty()) {
        (true, _) => format!("/{}", parts.join("/")),
        (false, true) => ".".into(),
        (false, false) => parts.join("/"),
    }
}

/// A folder's names, in byte order.
pub fn names(dir: &str) -> Vec<String> {
    let Ok(read) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut all: Vec<_> = read.flatten().map(|e| e.file_name()).collect();
    all.sort();
    all.iter()
        .map(|n| n.to_string_lossy().into_owned())
        .collect()
}

fn commands(out: &mut Vec<Entry>, dir: &str, found: Found) {
    for file in names(dir).into_iter().filter(|n| n.ends_with(".md")) {
        let path = join(dir, &file);
        let about = read(&path).map(|raw| {
            let (fields, body) = frontmatter(&raw);
            let given = fields.get(&units("description")).filter(|d| !d.is_empty());
            cut(&given.cloned().unwrap_or_else(|| first_line(body)), 240)
        });
        let name = match basename(&path) {
            ".md" => ".md",
            name => &name[..name.len() - 3],
        };
        out.push(found.entry(
            units(name),
            about.unwrap_or_default(),
            "command",
            Some(&path),
        ));
    }
}

fn skills(out: &mut Vec<Entry>, dir: &str, found: Found) {
    let shown = |n: &String| !n.starts_with('_') && !n.starts_with('.');
    for name in names(dir).into_iter().filter(shown) {
        let file = join(&join(dir, &name), "SKILL.md");
        if !Path::new(&file).exists() {
            continue;
        }
        let raw = read(&file).unwrap_or_default();
        let (fields, _) = frontmatter(&raw);
        let field = |key: &str| fields.get(&units(key)).filter(|f| !f.is_empty());
        let name = field("name").cloned().unwrap_or_else(|| units(&name));
        let about = field("description").map_or(Units::new(), |d| cut(d, 240));
        out.push(found.entry(name, about, "skill", Some(&file)));
    }
}

// ---- plugins ---------------------------------------------------------------------

fn parsed(path: &str) -> Option<Json> {
    parse(&read(path)?)
}
fn entries(value: &Json) -> Vec<(Units, &Json)> {
    match value {
        Json::Obj(o) => o.iter().collect(),
        Json::Arr(a) => {
            let key = |i: usize| units(&i.to_string());
            a.iter().enumerate().map(|(i, v)| (key(i), v)).collect()
        }
        _ => Vec::new(),
    }
}

/// `readEnabledPlugins`.
fn enabled(path: &str, into: &mut HashMap<Units, bool>) {
    let Some(Json::Obj(settings)) = parsed(path) else {
        return;
    };
    let Some(plugins) = settings.get(&units("enabledPlugins")) else {
        return;
    };
    for (key, value) in entries(plugins) {
        if let Json::Bool(on) = value {
            into.insert(key, *on);
        }
    }
}

fn truthy(value: Option<&Json>) -> bool {
    match value {
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(Json::Num(n)) => *n != 0.0,
        Some(Json::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn inside(path: &str, parent: &str) -> bool {
    let (path, parent) = (resolve("/", path), resolve("/", parent));
    path == parent
        || path.starts_with(&format!("{}/", parent.trim_end_matches('/'))) && parent != "/"
}

/// `readInstalledPlugins`: each loaded plugin's name and folder, or `None` for a list Node can't read.
fn plugins(home: &str, project: Option<&str>) -> Option<Vec<(Units, String)>> {
    let installed = parsed(&join(home, ".claude/plugins/installed_plugins.json"))?;
    let mut on = HashMap::new();
    enabled(&join(home, ".claude/settings.json"), &mut on);
    if let Some(project) = project {
        enabled(&join(project, ".claude/settings.json"), &mut on);
        enabled(&join(project, ".claude/settings.local.json"), &mut on);
    }
    if installed == Json::Null {
        return None;
    }
    let none = Json::Obj(Object::default());
    let listed = match &installed {
        Json::Obj(o) => o.get(&units("plugins")).unwrap_or(&none),
        _ => &none,
    };
    let mut out = Vec::new();
    let string = match listed {
        // `Object.entries` of a string: one entry a letter, none of them a list of installs.
        Json::Str(s) => s.len(),
        _ => 0,
    };
    if string > 0 {
        return Some(out);
    }
    for (key, installs) in entries(listed) {
        if on.get(&key) == Some(&false) {
            continue;
        }
        let name = key.split(|u| *u == ch('@')).next().unwrap_or(&[]).to_vec();
        let installs = match installs {
            Json::Arr(all) => &all[..],
            Json::Str(_) => &[],
            other if !truthy(Some(other)) => &[],
            _ => return None,
        };
        for install in installs {
            let install = match install {
                Json::Null => return None,
                Json::Obj(o) => o,
                _ => continue,
            };
            let get = |key: &str| install.get(&units(key));
            let one = [units("project"), units("local")];
            let one = matches!(get("scope"), Some(Json::Str(s)) if one.contains(s));
            if one {
                let given = get("projectPath").filter(|p| truthy(Some(p)));
                let here = match (project, given) {
                    (Some(project), Some(Json::Str(p))) => {
                        inside(project, &String::from_utf16_lossy(p))
                    }
                    (Some(_), Some(_)) => return None,
                    _ => false,
                };
                if !here {
                    continue;
                }
            }
            if let Some(Json::Str(path)) = get("installPath") {
                let path = String::from_utf16_lossy(path);
                if !path.is_empty() && Path::new(&path).exists() {
                    out.push((name.clone(), path));
                }
            }
        }
    }
    Some(out)
}

// ---- the list --------------------------------------------------------------------

static BUILTINS: LazyLock<Json> = LazyLock::new(|| {
    let all = include_str!("../data/builtin_commands.json");
    parse(&units(all)).unwrap_or(Json::Null)
});

fn builtins(out: &mut Vec<Entry>, cli: Cli) {
    let found = Found {
        cli,
        source: "builtin",
        plugin: None,
    };
    let Json::Obj(all) = &*BUILTINS else { return };
    let Some(Json::Arr(list)) = all.get(&units(cli.name())) else {
        return;
    };
    for row in list {
        let Json::Arr(row) = row else { continue };
        if let [Json::Str(name), Json::Str(about)] = &row[..] {
            out.push(found.entry(name.clone(), about.clone(), "command", None));
        }
    }
}

/// `isSafeProjectPath`.
fn safe(project: &str) -> bool {
    !project.is_empty() && project.encode_utf16().count() <= 1024 && Path::new(project).is_dir()
}

/// `getCommandIndex`, read afresh.
pub fn list(cli: Cli, project: Option<&str>, homes: &Homes) -> Vec<Entry> {
    let mut out = Vec::new();
    builtins(&mut out, cli);
    let project = project.filter(|p| safe(p));
    let found = |source| Found {
        cli,
        source,
        plugin: None,
    };
    let (dir, md) = match cli {
        Cli::Claude => (".claude", "commands"),
        Cli::Codex => (".codex", "prompts"),
    };
    let home = match (cli, &homes.codex) {
        (Cli::Codex, Some(codex)) => codex.clone(),
        _ => join(&homes.home, dir),
    };
    let project_dir = project.map(|p| (join(p, dir), "project"));
    for (root, source) in project_dir.into_iter().chain([(home.clone(), "global")]) {
        commands(&mut out, &join(&root, md), found(source));
        skills(&mut out, &join(&root, "skills"), found(source));
    }
    match cli {
        Cli::Codex => skills(&mut out, &join(&home, "skills/.system"), found("builtin")),
        Cli::Claude => {
            for (name, path) in plugins(&homes.home, project).unwrap_or_default() {
                let found = Found {
                    cli,
                    source: "plugin",
                    plugin: Some(&name),
                };
                commands(&mut out, &join(&path, "commands"), found);
                skills(&mut out, &join(&path, "skills"), found);
            }
        }
    }
    out
}
