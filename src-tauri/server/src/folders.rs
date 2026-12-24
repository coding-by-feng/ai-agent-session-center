//! The phone's folder picker (`server/mobile/homeFolders.ts`, `folderRouter.ts`): which folder under the home a
//! request may browse, and its subfolders. Hidden folders and the ones that hold keys and secrets (`~/Library`,
//! `.ssh`, `*.pem`…) are never listed or entered, by their written path nor by where a link really leads.
use std::cmp::Ordering;
use std::sync::LazyLock;

use icu_collator::options::{CollatorOptions, Strength};
use icu_collator::preferences::CollationNumericOrdering;
use icu_collator::{Collator, CollatorBorrowed, CollatorPreferences};
use liteplus_jsjson::{units, Json, Object};

use crate::launch_line::js_trim;
use crate::project_files::{dirname, resolve};

/// `FOLDER_LIST_LIMIT`: at most this many subfolders in one answer.
pub const FOLDER_LIST_LIMIT: usize = 500;
/// `FOLDER_SCAN_LIMIT`: entries read from one folder before the listing is cut.
pub const FOLDER_SCAN_LIMIT: usize = 5000;
/// `MAX_PATH_LENGTH` of the route, in UTF-16 units.
pub const MAX_PATH_LENGTH: usize = 1024;

/// `realpathSync.native`.
fn real(path: &str) -> Option<String> {
    std::fs::canonicalize(path)
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

/// `inside(child, root)`: the root itself or below it.
pub fn inside(child: &str, root: &str) -> bool {
    if child == root {
        return true;
    }
    match root.ends_with('/') {
        true => child.starts_with(root),
        false => child.strip_prefix(root).is_some_and(|r| r.starts_with('/')),
    }
}

/// `path.relative(root, full)` for a full path inside the root (both resolved).
fn relative<'a>(root: &str, full: &'a str) -> &'a str {
    let rest = full.strip_prefix(root).unwrap_or(full);
    rest.strip_prefix('/').unwrap_or(rest)
}

/// `path.resolve(p)`: against the working folder when relative.
fn resolve_abs(p: &str) -> String {
    let cwd = std::env::current_dir()
        .map(|d| d.to_string_lossy().into_owned())
        .unwrap_or_else(|_| "/".into());
    resolve(&cwd, p)
}

/// `touchesSecret`: `~/Library` at the top, or a segment that looks like a secret anywhere.
pub fn touches_secret(path_in_home: &str) -> bool {
    let segments: Vec<String> = path_in_home
        .split('/')
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase)
        .collect();
    segments.first().is_some_and(|s| s == "library")
        || segments.iter().any(|s| crate::secrets::segment(s))
}

fn hidden_or_secret(path_in_home: &str) -> bool {
    path_in_home.split('/').any(|s| s.starts_with('.')) || touches_secret(path_in_home)
}

/// `writtenFolder`: the folder the request names, resolved but with its links unfollowed; none when it is not
/// absolute, not under the home, or hidden or secret on the way.
pub fn written_folder(requested: &str, home: &str) -> Option<String> {
    let real_home = real(home)?;
    let trimmed = js_trim(requested);
    let asked = if trimmed.is_empty() { "~" } else { trimmed };
    let expanded = match asked {
        "~" => home.to_string(),
        a => match a.strip_prefix("~/") {
            Some(rest) => format!("{home}/{rest}"),
            None => a.to_string(),
        },
    };
    if !expanded.starts_with('/') {
        return None;
    }
    let written = resolve("/", &expanded);
    let homes = [resolve_abs(home), real_home];
    let at = homes.iter().find(|h| inside(&written, h))?;
    (!hidden_or_secret(relative(at, &written))).then_some(written)
}

fn real_allowed(real_path: &str, real_home: &str) -> bool {
    inside(real_path, real_home) && !hidden_or_secret(relative(real_home, real_path))
}

/// Why a folder can't be browsed.
#[derive(Debug, PartialEq)]
pub enum Refusal {
    Outside,
    Missing,
}

fn missing_or_outside(written: &str, real_home: &str) -> Refusal {
    let mut at = dirname(written).to_string();
    loop {
        if let Some(r) = real(&at) {
            return match real_allowed(&r, real_home) {
                true => Refusal::Missing,
                false => Refusal::Outside,
            };
        }
        let up = dirname(&at).to_string();
        if up == at {
            return Refusal::Outside;
        }
        at = up;
    }
}

/// `browsableFolder`: the real folder to list, or why not.
pub fn browsable_folder(requested: &str, home: &str) -> Result<String, Refusal> {
    let (Some(real_home), Some(written)) = (real(home), written_folder(requested, home)) else {
        return Err(Refusal::Outside);
    };
    let Some(r) = real(&written) else {
        return Err(missing_or_outside(&written, &real_home));
    };
    if !real_allowed(&r, &real_home) {
        return Err(Refusal::Outside);
    }
    match std::fs::metadata(&r).is_ok_and(|m| m.is_dir()) {
        true => Ok(r),
        false => Err(missing_or_outside(&written, &real_home)),
    }
}

static BY_NAME: LazyLock<Option<CollatorBorrowed<'static>>> = LazyLock::new(|| {
    let locale = crate::daily_review::locale();
    let mut prefs: CollatorPreferences = (&locale).into();
    prefs.numeric_ordering = Some(CollationNumericOrdering::True);
    let mut options = CollatorOptions::default();
    options.strength = Some(Strength::Primary);
    Collator::try_new(prefs, options).ok()
});

/// `new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare`.
pub fn compare_names(a: &str, b: &str) -> Ordering {
    match BY_NAME.as_ref() {
        Some(c) => c.compare(a, b),
        None => a.cmp(b),
    }
}

fn entry_allowed(path: &str, real_home: &str) -> bool {
    match real(path) {
        Some(r) => real_allowed(&r, real_home) && std::fs::metadata(&r).is_ok_and(|m| m.is_dir()),
        None => false,
    }
}

/// `path.join(folder, name)` for a real folder and one entry's name.
fn join(folder: &str, name: &str) -> String {
    match folder {
        "/" => format!("/{name}"),
        f => format!("{f}/{name}"),
    }
}

/// `listFolders`: the folder, the home, its parent (none at the home), up to `limit` subfolders by name, and
/// whether more were left out. None when the folder can't be browsed.
pub fn list_folders(requested: &str, home: &str, limit: usize) -> Option<Json> {
    let path = browsable_folder(requested, home).ok()?;
    let real_home = real(home)?;
    let mut names: Vec<String> = Vec::new();
    let mut scanned = 0;
    let mut cut = false;
    if let Ok(dir) = std::fs::read_dir(&path) {
        for entry in dir {
            let Ok(entry) = entry else { break };
            scanned += 1;
            if scanned > FOLDER_SCAN_LIMIT {
                cut = true;
                break;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let kind = entry.file_type().ok();
            if !name.starts_with('.') && kind.is_some_and(|k| k.is_dir() || k.is_symlink()) {
                names.push(name);
            }
        }
    }
    names.sort_by(|a, b| compare_names(a, b));
    let mut folders: Vec<(String, String)> = Vec::new();
    for name in names {
        if folders.len() > limit {
            break;
        }
        let full = join(&path, &name);
        if entry_allowed(&full, &real_home) {
            folders.push((name, full));
        }
    }
    let truncated = cut || folders.len() > limit;
    folders.truncate(limit);
    let s = |t: &str| Json::Str(units(t));
    let parent = match path == real_home {
        true => Json::Null,
        false => s(dirname(&path)),
    };
    let list = folders
        .iter()
        .map(|(name, full)| object(vec![("name", s(name)), ("path", s(full))]))
        .collect();
    Some(object(vec![
        ("path", s(&path)),
        ("home", s(&real_home)),
        ("parent", parent),
        ("folders", Json::Arr(list)),
        ("truncated", Json::Bool(truncated)),
    ]))
}

fn object(pairs: Vec<(&str, Json)>) -> Json {
    let mut o = Object::default();
    for (k, v) in pairs {
        o.set(units(k), v);
    }
    Json::Obj(o)
}

/// `GET /api/folders?path=`: the listing, or none for a path too long or that can't be browsed (the route's 404).
pub fn answer(requested: &str, home: &str) -> Option<Json> {
    if requested.encode_utf16().count() > MAX_PATH_LENGTH {
        return None;
    }
    list_folders(requested, home, FOLDER_LIST_LIMIT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules() {
        assert!(
            inside("/a/b", "/a") && inside("/a", "/a") && !inside("/ab", "/a") && inside("/x", "/")
        );
        assert!(
            touches_secret("Library/x") && touches_secret("a/.ssh") && touches_secret("a/id_rsa")
        );
        assert!(!touches_secret("code/library") && hidden_or_secret("a/.cache"));
        assert_eq!(compare_names("a2", "a10"), Ordering::Less);
        assert_eq!(compare_names("B", "a"), Ordering::Greater);
        assert_eq!(compare_names("a", "A"), Ordering::Equal);
    }
}
