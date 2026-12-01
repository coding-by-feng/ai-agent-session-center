//! The project browser's pure parts (`server/apiRouter.ts` "File Browser", `fileStreamPolicy.ts`): which
//! folders may be browsed, what a path in one names, which files are shown how, and byte ranges.
use std::cmp::Ordering;
use std::sync::LazyLock;

use icu_collator::options::{CollatorOptions, Strength};
use icu_collator::{Collator, CollatorBorrowed};
use liteplus_jsjson::{units, Units};

pub const MAX_FILE_SIZE: u64 = 10 * 1024 * 1024;
pub const MAX_STREAMABLE_SIZE: u64 = 100 * 1024 * 1024;

const TEXT_EXTENSIONS: &[&str] = &[
    ".md",
    ".txt",
    ".json",
    ".js",
    ".ts",
    ".tsx",
    ".jsx",
    ".css",
    ".scss",
    ".html",
    ".xml",
    ".yaml",
    ".yml",
    ".toml",
    ".ini",
    ".cfg",
    ".conf",
    ".sh",
    ".bash",
    ".zsh",
    ".fish",
    ".ps1",
    ".bat",
    ".cmd",
    ".py",
    ".rb",
    ".go",
    ".rs",
    ".java",
    ".kt",
    ".swift",
    ".c",
    ".cpp",
    ".h",
    ".sql",
    ".graphql",
    ".prisma",
    ".env",
    ".csv",
    ".tsv",
    ".log",
    ".diff",
    ".patch",
    ".jsonl",
    ".ndjson",
    ".svelte",
    ".vue",
    ".astro",
    ".mdx",
    ".tex",
    ".bib",
    ".cls",
    ".sty",
    ".bst",
    ".ltx",
    ".gitignore",
    ".dockerignore",
    ".editorconfig",
    ".eslintrc",
    ".prettierrc",
    ".babelrc",
    ".nvmrc",
];
const HIDDEN_DIRS: &[&str] = &[
    "node_modules",
    "__pycache__",
    "venv",
    "dist",
    "build",
    "coverage",
];

/// Extension and content type of every file sent as it is.
const STREAMED: &[(&str, &str)] = &[
    (".pdf", "application/pdf"),
    (
        ".xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ),
    (".xls", "application/vnd.ms-excel"),
    (
        ".docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ),
    (".doc", "application/msword"),
    (".png", "image/png"),
    (".jpg", "image/jpeg"),
    (".jpeg", "image/jpeg"),
    (".gif", "image/gif"),
    (".webp", "image/webp"),
    (".svg", "image/svg+xml"),
    (".bmp", "image/bmp"),
    (".ico", "image/x-icon"),
    (".avif", "image/avif"),
    (".mp4", "video/mp4"),
    (".webm", "video/webm"),
    (".ogg", "video/ogg"),
    (".mov", "video/quicktime"),
    (".mp3", "audio/mpeg"),
    (".wav", "audio/wav"),
    (".flac", "audio/flac"),
    (".aac", "audio/aac"),
    (".m4a", "audio/mp4"),
];

/// `path.resolve` of POSIX: the later path wins when absolute; `base` is absolute.
pub fn resolve(base: &str, path: &str) -> String {
    let joined = match path.starts_with('/') {
        true => path.to_string(),
        false => format!("{base}/{path}"),
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in joined.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    format!("/{}", parts.join("/"))
}

/// `isAllowedProjectRoot` for a POSIX path: at least two folders deep (Node's list of refused roots adds
/// none to that).
pub fn allowed_root(root: &str) -> bool {
    let deep = root.split('/').filter(|p| !p.is_empty()).count() >= 2;
    root.starts_with('/') && deep
}

/// `/^[A-Z]:\\/`.
pub fn is_drive_path(path: &str) -> bool {
    matches!(path.as_bytes(), [b'A'..=b'Z', b':', b'\\', ..])
}

/// `resolveProjectPath`: a path inside the root, or `None`.
pub fn project_path(root: &str, path: &str) -> Option<String> {
    let full = resolve(root, path.trim_start_matches('/'));
    let inside = match root.ends_with('/') {
        true => full.starts_with(root),
        false => full
            .strip_prefix(root)
            .is_some_and(|rest| rest.starts_with('/')),
    };
    (full == root || inside).then_some(full)
}

/// `path.basename` of POSIX.
pub fn basename(path: &str) -> &str {
    let path = path.trim_end_matches('/');
    path.rsplit('/').next().unwrap_or(path)
}

/// `path.dirname` of a resolved path.
pub fn dirname(path: &str) -> &str {
    match path.rfind('/') {
        Some(0) | None => "/",
        Some(at) => &path[..at],
    }
}

/// `path.extname(name).toLowerCase()`.
pub fn extension(name: &str) -> String {
    let name = basename(name);
    match name.rfind('.') {
        Some(0) | None => String::new(),
        Some(1) if name == ".." => String::new(),
        Some(at) => name[at..].to_lowercase(),
    }
}

/// Node's list of names that are text adds none: each has no extension, or a text one.
pub fn is_text(name: &str) -> bool {
    let ext = extension(name);
    ext.is_empty() || TEXT_EXTENSIONS.contains(&ext.as_str())
}

/// The content type of a file that is sent as it is.
pub fn streamed(ext: &str) -> Option<&'static str> {
    let found = STREAMED.iter().find(|(e, _)| *e == ext)?;
    Some(found.1)
}

fn range_streamed(ext: &str) -> bool {
    streamed(ext).is_some_and(|t| t.starts_with("video/") || t.starts_with("audio/"))
}

/// `refusesStreamSize`.
pub fn refuses_size(ext: &str, size: u64) -> bool {
    !range_streamed(ext) && size > MAX_STREAMABLE_SIZE
}

/// `(size / 1024 / 1024).toFixed(1)`.
pub fn megabytes(size: u64) -> String {
    // `toFixed` rounds a tie up; the size in tenths is exact.
    let tenths = (size as f64 / 1024.0 / 1024.0 * 10.0 + 0.5).floor();
    format!("{:.1}", tenths / 10.0)
}

/// A folder the listing leaves out.
pub fn hidden(name: &str, show_hidden: bool) -> bool {
    HIDDEN_DIRS.contains(&name) || (!show_hidden && name.starts_with('.'))
}

static BASE: LazyLock<Option<CollatorBorrowed<'static>>> = LazyLock::new(|| {
    let locale = crate::daily_review::locale();
    let mut options = CollatorOptions::default();
    options.strength = Some(Strength::Primary);
    Collator::try_new((&locale).into(), options).ok()
});

/// `a.localeCompare(b, undefined, { sensitivity: 'base' })`.
pub fn compare_names(a: &str, b: &str) -> Ordering {
    match BASE.as_ref() {
        Some(c) => c.compare(a, b),
        None => a.cmp(b),
    }
}

#[derive(Debug, PartialEq)]
pub enum Range {
    Whole,
    Unsatisfiable,
    /// First and last byte.
    Part(u64, u64),
}

/// `parseByteRange`.
pub fn byte_range(header: Option<&str>, size: u64) -> Range {
    let Some(value) = header.map(str::trim).and_then(|h| h.strip_prefix("bytes=")) else {
        return Range::Whole;
    };
    if value.contains(',') {
        return Range::Whole;
    }
    let digits = |t: &str| t.bytes().all(|b| b.is_ascii_digit());
    let number = |t: &str| t.parse::<f64>().unwrap_or(f64::INFINITY);
    let Some((start, end)) = value
        .split_once('-')
        .filter(|(s, e)| digits(s) && digits(e))
    else {
        return Range::Unsatisfiable;
    };
    let Some(last) = size.checked_sub(1) else {
        return Range::Unsatisfiable;
    };
    let last_f = last as f64;
    if start.is_empty() {
        let suffix = if end.is_empty() { 0.0 } else { number(end) };
        return match suffix > 0.0 {
            true => Range::Part((size as f64 - suffix).max(0.0) as u64, last),
            false => Range::Unsatisfiable,
        };
    }
    let first = number(start);
    let end = if end.is_empty() {
        last_f
    } else {
        number(end).min(last_f)
    };
    match first > last_f || first > end {
        true => Range::Unsatisfiable,
        false => Range::Part(first as u64, end as u64),
    }
}

/// The name with every character but ASCII letters, digits, `.`, `_` and `-` as `_` (one per UTF-16 unit).
pub fn plain_name(name: &str) -> String {
    let plain = |u: u16| match u8::try_from(u) {
        Ok(b) if b.is_ascii_alphanumeric() || b"._-".contains(&b) => char::from(b),
        _ => '_',
    };
    name.encode_utf16().map(plain).collect()
}

/// `attachmentDisposition`.
pub fn attachment(name: &str) -> String {
    let encoded: String = name
        .bytes()
        .map(|b| match b {
            b if b.is_ascii_alphanumeric() || b"-_.!~".contains(&b) => char::from(b).to_string(),
            b => format!("%{b:02X}"),
        })
        .collect();
    let plain = match plain_name(name) {
        none if none.is_empty() => "download".to_string(),
        plain => plain,
    };
    format!("attachment; filename=\"{plain}\"; filename*=UTF-8''{encoded}")
}

// ---- grep ------------------------------------------------------------------------

pub struct Match {
    pub file: Units,
    pub line: f64,
    pub text: Units,
}

const MAX_RESULTS: usize = 500;
const MAX_LINE: usize = 300;

/// `/^(.+?):(\d+):(.*)$/` on one line of output; `.` takes no line end.
fn one_match(line: &[u16]) -> Option<Match> {
    let ends = |u: &u16| matches!(*u, 0x0A | 0x0D | 0x2028 | 0x2029);
    if line.iter().any(ends) {
        return None;
    }
    let colon = u16::from(b':');
    let digit = |u: &u16| (u16::from(b'0')..=u16::from(b'9')).contains(u);
    let at = (1..line.len()).find(|at| {
        let digits = line[at + 1..].iter().take_while(|u| digit(u)).count();
        line[*at] == colon && digits > 0 && line.get(at + 1 + digits) == Some(&colon)
    })?;
    let digits = line[at + 1..].iter().take_while(|u| digit(u)).count();
    let (file, rest) = (&line[..at], &line[at + digits + 2..]);
    let file = file.strip_prefix(&units("./")[..]).unwrap_or(file);
    let number = String::from_utf16_lossy(&line[at + 1..at + 1 + digits]);
    Some(Match {
        file: [&units("/")[..], file].concat(),
        line: number.parse().ok()?,
        text: rest[..rest.len().min(MAX_LINE)].to_vec(),
    })
}

/// The matches in what `rg` or `grep` printed, and whether there were too many.
pub fn matches(output: &[u16]) -> (Vec<Match>, bool) {
    let lines: Vec<&[u16]> = output
        .split(|u| *u == 0x0A)
        .filter(|l| !l.is_empty())
        .collect();
    let found = lines.iter().take(MAX_RESULTS).filter_map(|l| one_match(l));
    (found.collect(), lines.len() >= MAX_RESULTS)
}

/// The arguments for `rg`.
pub fn rg_args(query: &str, glob: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = [
        "--no-heading",
        "--line-number",
        "--color",
        "never",
        "--max-count",
        "5",
        "--max-filesize",
        "1M",
    ]
    .map(String::from)
    .to_vec();
    let skipped = [
        "node_modules",
        ".git",
        "__pycache__",
        "dist",
        "build",
        "coverage",
        ".next",
        "*.min.js",
        "*.min.css",
        "package-lock.json",
        "yarn.lock",
        "pnpm-lock.yaml",
    ];
    let globs = skipped.iter().map(|g| format!("!{g}"));
    for glob in globs.chain(glob.map(String::from)) {
        args.extend(["-g".into(), glob]);
    }
    args.extend(["--".into(), query.into(), ".".into()]);
    args
}

/// The arguments for `grep`, where there is no `rg`.
pub fn grep_args(query: &str) -> Vec<String> {
    let shown = [
        "ts", "tsx", "js", "jsx", "py", "go", "rs", "java", "json", "yaml", "yml", "md", "css",
        "scss", "html", "sql", "sh", "toml", "xml", "rb", "c", "cpp", "h",
    ];
    let skipped = [
        "node_modules",
        ".git",
        "dist",
        "build",
        "coverage",
        "__pycache__",
    ];
    let mut args = vec!["-rn".to_string()];
    args.extend(shown.iter().map(|e| format!("--include=*.{e}")));
    args.extend(skipped.iter().map(|d| format!("--exclude-dir={d}")));
    args.extend(["--".into(), query.into(), ".".into()]);
    args
}

/// `Buffer.from(text, 'base64')`: what is no base64 character is skipped, both alphabets
/// are read, `=` ends it, and (as Node) only a unit's low byte counts.
pub fn from_base64(text: &[u16]) -> Vec<u8> {
    let value = |u: u16| match u as u8 {
        b @ b'A'..=b'Z' => Some(b - b'A'),
        b @ b'a'..=b'z' => Some(b - b'a' + 26),
        b @ b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    };
    let (mut out, mut held, mut bits) = (Vec::new(), 0u32, 0);
    for v in text
        .iter()
        .take_while(|u| **u as u8 != b'=')
        .filter_map(|u| value(*u))
    {
        (held, bits) = (held << 6 | u32::from(v), bits + 6);
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
            held &= (1 << bits) - 1;
        }
    }
    out
}

/// `text.trim()`.
pub fn trim(text: &str) -> &str {
    let space = |c: char| {
        matches!(c, '\u{9}'..='\u{D}' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}')
            || matches!(
                c,
                '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
            )
    };
    text.trim_matches(space)
}

/// `new Date(ms).toISOString()`, for a date it has.
pub fn iso(ms: f64) -> Option<String> {
    let at = jiff::Timestamp::from_millisecond(ms as i64).ok()?;
    Some(format!("{at:.3}"))
}
