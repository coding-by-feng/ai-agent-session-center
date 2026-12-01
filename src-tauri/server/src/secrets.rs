//! `server/mobile/secretPaths.ts` and `server/chat/secretCalls.ts`: which tool calls touched a file a phone
//! never reads.
use liteplus_jsjson::{Json, Units};

use crate::project_files::{basename, resolve};
use crate::text16::{after, contains, find, items, lossy, obj, rec, string, trim};

const SEGMENTS: [&str; 17] = [
    ".ssh",
    ".gnupg",
    ".aws",
    ".azure",
    ".gcloud",
    ".kube",
    ".docker",
    ".netrc",
    ".git-credentials",
    ".npmrc",
    ".pypirc",
    ".password-store",
    "keychains",
    ".claude",
    ".codex",
    ".config",
    ".git",
];
const ENDINGS: [&str; 12] = [
    "pem",
    "key",
    "p12",
    "pfx",
    "jks",
    "keystore",
    "ppk",
    "p8",
    "kdbx",
    "keychain",
    "keychain-db",
    "mobileprovision",
];
const DATABASES: [&str; 3] = ["db", "sqlite", "sqlite3"];
const PATH_FIELDS: [&str; 3] = ["file_path", "path", "notebook_path"];
/// How deep into nested arguments the check looks.
const MAX_DEPTH: usize = 8;

/// `SECRET_FILE_RE`.
fn names_a_secret(name: &str) -> bool {
    if name.contains(['\n', '\r', '\u{2028}', '\u{2029}']) {
        return false;
    }
    let dotted = |rest: &str| rest.is_empty() || rest.starts_with('.');
    let key = |kind: &str| {
        name.strip_prefix("id_")
            .and_then(|n| n.strip_prefix(kind))
            .is_some_and(dotted)
    };
    let ends = |ext: &str| {
        name.strip_suffix(ext)
            .is_some_and(|rest| rest.ends_with('.'))
    };
    let database = |ext: &str| {
        name.match_indices(&format!(".{ext}")).any(|(at, dot)| {
            let rest = &name[at + dot.len()..];
            rest.is_empty() || rest.starts_with(['-', '.'])
        })
    };
    name.strip_prefix(".env").is_some_and(dotted)
        || ["rsa", "dsa", "ecdsa", "ed25519"].into_iter().any(key)
        || name == "credentials"
        || name == "credentials.json"
        || ENDINGS.iter().any(|e| ends(e))
        || ends("gpg")
        || DATABASES.iter().any(|d| database(d))
}

/// `segmentLooksSecret`.
pub fn segment(name: &str) -> bool {
    let name = name.to_lowercase();
    SEGMENTS.contains(&name.as_str()) || names_a_secret(&name)
}

/// `pathLooksSecret`.
pub fn path(path: &str) -> bool {
    path.split(['/', '\\'])
        .any(|part| !part.is_empty() && segment(part))
}

/// Whose files are judged: this user's home, and the session's project.
#[derive(Clone)]
pub struct Place {
    pub home: String,
    pub project: Option<String>,
}

/// `path.relative(root, full)`, for a path inside the root; both are resolved.
pub fn inside<'a>(root: &str, full: &'a str) -> Option<&'a str> {
    let rest = full.strip_prefix(root)?;
    match root.ends_with('/') || rest.is_empty() {
        true => Some(rest),
        false => rest.strip_prefix('/'),
    }
}

impl Place {
    /// `pathLooksSecretIn`.
    pub fn path(&self, named: &str) -> bool {
        let Some(root) = self.project.as_deref().filter(|p| p.starts_with('/')) else {
            return path(named);
        };
        let root = resolve("/", root);
        let root_is_secret = segment(basename(&root));
        let expanded = match named.strip_prefix('~') {
            Some("") => self.home.clone(),
            Some(rest) if rest.starts_with('/') => format!("{}{rest}", self.home),
            _ => named.to_string(),
        };
        let absolute = expanded.starts_with('/');
        if absolute && !path(&expanded) {
            return false;
        }
        if !absolute && !expanded.split(['/', '\\']).any(|p| p == "..") {
            return root_is_secret || path(&expanded);
        }
        let full = resolve(&root, &expanded);
        match inside(&root, &full).filter(|_| !root_is_secret) {
            Some(rel) => path(rel),
            None => path(&full),
        }
    }

    fn units(&self, named: &[u16]) -> bool {
        self.path(&lossy(named))
    }

    /// `mentionsSecret`.
    fn mentioned(&self, value: &Json, depth: usize) -> bool {
        match value {
            Json::Str(t) => t
                .split(|u| breaks_a_word(*u))
                .any(|w| !w.is_empty() && self.units(w)),
            Json::Arr(a) if depth < MAX_DEPTH => a.iter().any(|v| self.mentioned(v, depth + 1)),
            Json::Obj(o) if depth < MAX_DEPTH => {
                o.iter().any(|(_, v)| self.mentioned(v, depth + 1))
            }
            _ => false,
        }
    }

    /// `secretTouch`.
    pub fn touch(&self, input: Option<&Json>) -> Option<Touch> {
        let input = input?;
        if let Some(paths) = patch_paths(input).filter(|p| p.iter().any(|p| self.units(p))) {
            return Some(Touch::Content(paths));
        }
        let named = obj(input).and_then(|o| PATH_FIELDS.iter().find_map(|f| string(o, f)));
        match named.filter(|p| !p.is_empty() && self.units(p)) {
            Some(path) => Some(Touch::Content(vec![path.clone()])),
            None => self.mentioned(input, 0).then_some(Touch::Named),
        }
    }
}

/// How a call touched a secret file: its input carries the content of these files (one of them secret), or
/// only names one.
#[derive(Clone, Debug, PartialEq)]
pub enum Touch {
    Content(Vec<Units>),
    Named,
}

/// `WORD_BREAK_RE`.
fn breaks_a_word(u: u16) -> bool {
    crate::text16::is_space(u) || u8::try_from(u).is_ok_and(|b| b"'\"`|;&<>()=,{}[]".contains(&b))
}

/// `patchPaths`.
fn patch_paths(input: &Json) -> Option<Vec<Units>> {
    match input {
        Json::Obj(o) => Some(rec(o, "changes")?.iter().map(|(k, _)| k).collect()),
        Json::Str(t) if contains(t, "*** Begin Patch") => Some(patched(t)),
        _ => None,
    }
}

/// `PATCH_FILE_RE`.
fn patched(t: &[u16]) -> Vec<Units> {
    let ends = |u: &u16| u8::try_from(*u).is_ok_and(|b| b"\n\r\"'`\\".contains(&b));
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(at) = find(t, "*** ", from) {
        from = at + 1;
        let rest = ["Add", "Update", "Delete"]
            .iter()
            .find_map(|op| after(&t[at + 4..], op).and_then(|r| after(r, " File: ")));
        let Some(rest) = rest else { continue };
        let end = rest.iter().position(ends).unwrap_or(rest.len());
        if end > 0 {
            found.push(trim(&rest[..end]).to_vec());
            from = t.len() - rest.len() + end;
        }
    }
    found
}

/// The call's full input, as its CLI's records hold it.
pub struct Call {
    pub id: Units,
    pub name: Units,
    pub input: Option<Json>,
}

/// `claudeRecordCalls`.
pub fn claude_calls(record: &Json) -> Vec<Call> {
    let found = obj(record).filter(|r| {
        !crate::text16::is_true(r, "isSidechain") && crate::text16::says(r, "type", "assistant")
    });
    let content = found
        .and_then(|r| rec(r, "message"))
        .and_then(|m| items(m, "content"));
    let calls = content.unwrap_or_default().iter().filter_map(obj);
    calls
        .filter(|b| crate::text16::says(b, "type", "tool_use"))
        .map(|b| Call {
            id: crate::chat::cap_name(crate::text16::str(b, "id")),
            name: crate::chat::or(crate::text16::str(b, "name"), "tool"),
            input: crate::text16::field(b, "input").cloned(),
        })
        .collect()
}
