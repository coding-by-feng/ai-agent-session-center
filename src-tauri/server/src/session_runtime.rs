//! `server/sessionRuntime.ts` and `src/lib/modelLabel.ts`: the model, effort and context window a session
//! runs with now, read from its transcript (Codex: its rollout) and from the status line's snapshots. A
//! reading and a runtime are objects with Node's keys, in Node's order.
use std::sync::LazyLock;

use liteplus_jsjson::{parse, units, Json, Object, Units};
use regex::Regex;

use crate::iso_date;
use crate::launch_line::is_js_space;

const MAX_LABEL_UNITS: usize = 80;
const PARTS: [&str; 4] = ["input", "cacheWrite", "cacheRead", "output"];
const LAUNCH_EFFORTS: [&str; 7] = [
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultracode",
];

type Re = LazyLock<Option<Regex>>;

static SET_EFFORT: Re =
    LazyLock::new(|| Regex::new(r"Set effort level to ([a-z]{2,16})(?-u:\b)").ok());
static COMMAND_NAME: Re =
    LazyLock::new(|| Regex::new(r"<command-name>/?(model|effort)</command-name>").ok());
static COMMAND_ARGS: Re =
    LazyLock::new(|| Regex::new(r"(?s)<command-args>(.*?)</command-args>").ok());
static STDOUT: Re =
    LazyLock::new(|| Regex::new(r"(?s)<local-command-stdout>(.*?)</local-command-stdout>").ok());
static CURRENT_ID: Re = LazyLock::new(|| {
    Regex::new(r"^claude-([a-z]+)-([0-9]+)(?:-([0-9]{1,2}))?(?:-[0-9]{8})?$").ok()
});
static LEGACY_ID: Re = LazyLock::new(|| {
    Regex::new(r"^claude-([0-9]+)(?:-([0-9]{1,2}))?-([a-z]+)(?:-[0-9]{8})?$").ok()
});
static DISPLAY_NAME: Re =
    LazyLock::new(|| Regex::new(r"^([A-Za-z]+) ([0-9]+)\.([0-9]{1,2})$").ok());

fn caught<'a>(re: &Re, text: &'a str) -> Option<regex::Captures<'a>> {
    re.as_ref()?.captures(text)
}

fn trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

fn str_of(u: &[u16]) -> String {
    String::from_utf16_lossy(u)
}

fn get<'a>(o: Option<&'a Json>, key: &str) -> Option<&'a Json> {
    match o {
        Some(Json::Obj(o)) => o.get(&units(key)),
        _ => None,
    }
}

fn text(v: Option<&Json>) -> Option<&Units> {
    match v {
        Some(Json::Str(s)) => Some(s),
        _ => None,
    }
}

fn num(o: &Object, key: &str) -> Option<f64> {
    match o.get(&units(key)) {
        Some(Json::Num(n)) => Some(*n),
        _ => None,
    }
}

fn is(v: Option<&Json>, want: &str) -> bool {
    text(v).is_some_and(|t| *t == units(want))
}

fn set(o: &mut Object, key: &str, v: Json) {
    o.set(units(key), v);
}

// ---- Model names -----------------------------------------------------------

fn capitalise(word: &str) -> String {
    let mut chars = word.chars();
    match chars.next() {
        Some(c) => c.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// `formatModelLabel`.
pub fn format_model_label(model: &str) -> String {
    let raw = trim(model);
    let cut = raw
        .len()
        .checked_sub(4)
        .filter(|at| raw.is_char_boundary(*at));
    let (base, suffix) = match cut.map(|at| raw.split_at(at)) {
        Some((base, end)) if end.eq_ignore_ascii_case("[1m]") => (base, " 1M"),
        _ => (raw, ""),
    };
    let named = |family: &str, major: &str, minor: Option<&str>| match minor {
        Some(minor) => format!("{} {major}.{minor}{suffix}", capitalise(family)),
        None => format!("{} {major}{suffix}", capitalise(family)),
    };
    let part = |c: &regex::Captures, i: usize| c.get(i).map(|m| m.as_str().to_string());
    if let Some(c) = caught(&CURRENT_ID, base) {
        return named(&c[1], &c[2], part(&c, 3).as_deref());
    }
    if let Some(c) = caught(&LEGACY_ID, base) {
        return named(&c[3], &c[1], part(&c, 2).as_deref());
    }
    let alias = !base.is_empty() && base.bytes().all(|b| b.is_ascii_lowercase());
    match alias {
        true => format!("{}{suffix}", capitalise(base)),
        false => format!("{base}{suffix}"),
    }
}

/// `modelLabelKey`.
pub fn model_label_key(model: &str) -> String {
    format_model_label(model).to_lowercase()
}

/// `modelFlagFromLabel`.
pub fn model_flag(model: &str) -> Option<String> {
    let raw = trim(model);
    let plain = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-');
    if (1..=128).contains(&raw.len()) && raw.bytes().all(plain) {
        return Some(raw.into());
    }
    let c = caught(&DISPLAY_NAME, raw)?;
    let (family, major, minor) = (&c[1], &c[2], &c[3]);
    if major.parse::<f64>().ok()? < 4.0 {
        return None;
    }
    let id = format!("claude-{}-{major}-{minor}", family.to_lowercase());
    (model_label_key(&id) == model_label_key(raw)).then_some(id)
}

fn same_model(a: &[u16], b: &[u16]) -> bool {
    model_label_key(&str_of(a)) == model_label_key(&str_of(b))
}

fn clip(text: &[u16]) -> Units {
    text.iter().take(MAX_LABEL_UNITS).copied().collect()
}

// ---- The transcript ----------------------------------------------------------

fn is_effort(level: &[u16]) -> bool {
    (2..=16).contains(&level.len()) && level.iter().all(|c| (0x61..=0x7a).contains(c))
}

fn effort_level(v: Option<&Json>) -> Json {
    match text(v) {
        Some(level) if is_effort(level) => Json::Str(level.clone()),
        _ => Json::Null,
    }
}

/// ``Set model to `…` ``: 1 to 200 units between the backticks.
fn set_model_name(out: &str) -> Option<String> {
    const LEAD: &str = "Set model to `";
    out.match_indices(LEAD).find_map(|(at, _)| {
        let name = out[at + LEAD.len()..].split_once('`')?.0;
        (1..=200)
            .contains(&name.encode_utf16().count())
            .then(|| name.to_string())
    })
}

fn kept_model(out: &str) -> bool {
    [
        "Kept model as ",
        "Kept the model",
        "Couldn't switch model",
        "Model switch cancelled",
    ]
    .iter()
    .any(|lead| out.starts_with(lead))
}

fn kept_effort(out: &str) -> bool {
    [
        "Kept effort level as ",
        "Not applied: CLAUDE_CODE_EFFORT_LEVEL",
        "Couldn't set effort level",
    ]
    .iter()
    .any(|lead| out.starts_with(lead))
}

#[derive(Default)]
struct Fold {
    model: Option<(Units, f64)>,
    launch_model: Option<(String, f64)>,
    effort: Option<(Json, f64, bool)>,
    context: Option<(Object, f64)>,
    model_kept: Option<f64>,
    effort_kept: Option<f64>,
    /// A `/model` menu pick prints a display name; the next reply names the model.
    awaiting_pick: bool,
    /// The user-line form's command and arguments, waiting for its output line.
    pending: Option<(bool, String)>,
}

impl Fold {
    fn set_launch(&mut self, next: Option<String>, when: f64) {
        if let Some(next) = next {
            self.launch_model = Some((next, when));
        }
    }

    fn set_model(&mut self, next: &[u16], when: f64) {
        let switched = self
            .model
            .as_ref()
            .is_some_and(|(m, _)| !same_model(m, next));
        if switched && self.effort.as_ref().map_or(0.0, |e| e.1) <= when {
            self.effort = Some((Json::Null, when, false));
        }
        self.model = Some((clip(next), when));
    }

    /// A `/model` (else `/effort`) result, in either transcript form.
    fn command_result(&mut self, model: bool, args: &str, content: &str, when: f64) {
        let inner = caught(&STDOUT, content).and_then(|c| c.get(1));
        let out = trim(inner.map_or(content, |m| m.as_str()));
        if !model {
            if kept_effort(out) {
                self.effort_kept = Some(when);
            } else if let Some(c) = caught(&SET_EFFORT, out) {
                self.effort = Some((Json::Str(units(&c[1])), when, true));
            }
            return;
        }
        if kept_model(out) {
            self.model_kept = Some(when);
            return;
        }
        let Some(name) = set_model_name(out) else {
            return;
        };
        if self.model.is_none() {
            self.effort = Some((Json::Null, when, false));
        }
        self.set_model(&units(&name), when);
        let asked = model_flag(args);
        self.awaiting_pick = asked.is_none();
        self.set_launch(asked.or_else(|| model_flag(&name)), when);
    }

    fn user_text(&mut self, text: &str, when: f64) {
        let output = STDOUT.as_ref().is_some_and(|re| re.is_match(text));
        let pending = self.pending.take();
        if let Some(named) = caught(&COMMAND_NAME, text) {
            let model = &named[1] == "model";
            let args = caught(&COMMAND_ARGS, text).map_or_else(String::new, |c| trim(&c[1]).into());
            match output {
                true => self.command_result(model, &args, text, when),
                false => self.pending = Some((model, args)),
            }
        } else if let (true, Some((model, args))) = (output, pending) {
            self.command_result(model, &args, text, when);
        }
    }

    fn line(&mut self, e: &Json) {
        let when = text(get(Some(e), "timestamp"))
            .and_then(|t| iso_date::parse(&str_of(t)))
            .filter(|t| t.is_finite());
        let Some(when) = when else { return };
        let field = |k: &str| get(Some(e), k);
        let kind = field("type");
        if is(kind, "system") && is(field("subtype"), "local_command") {
            if let Some(content) = text(field("content")) {
                let run = field("commandRun");
                let command = get(run, "command");
                if is(command, "model") || is(command, "effort") {
                    let args = text(get(run, "args")).map_or_else(String::new, |a| str_of(a));
                    self.command_result(is(command, "model"), &args, &str_of(content), when);
                }
                return;
            }
        }
        if is(kind, "user") {
            if let Some(content) = text(get(field("message"), "content")) {
                self.user_text(&str_of(content), when);
                return;
            }
        }
        let payload = field("payload");
        if is(kind, "event_msg") && is(get(payload, "type"), "token_count") {
            if let Some(usage) = codex_context(get(payload, "info")) {
                self.context = Some((usage, when));
            }
        } else if is(kind, "turn_context") {
            if let Some(id) = text(get(payload, "model")) {
                let id = str_of(id);
                let id = trim(&id);
                if !id.is_empty() {
                    self.set_model(&units(id), when);
                    self.set_launch(model_flag(id), when);
                }
            }
            self.effort = Some((effort_level(get(payload, "effort")), when, false));
        } else if is(kind, "assistant") {
            self.pending = None;
            let id = text(get(field("message"), "model"));
            if let Some(id) = id.filter(|i| !i.is_empty() && i[0] != u16::from(b'<')) {
                self.set_model(id, when);
                if self.awaiting_pick {
                    self.set_launch(model_flag(&str_of(id)), when);
                    self.awaiting_pick = false;
                }
            }
        }
    }

    fn reading(self) -> Object {
        let mut out = Object::default();
        if let Some((model, at)) = self.model {
            set(&mut out, "model", Json::Str(model));
            set(&mut out, "modelAt", Json::Num(at));
        }
        if let Some((model, at)) = self.launch_model {
            set(&mut out, "launchModel", Json::Str(units(&model)));
            set(&mut out, "launchModelAt", Json::Num(at));
        }
        if let Some((effort, at, explicit)) = self.effort {
            set(&mut out, "effort", effort);
            set(&mut out, "effortAt", Json::Num(at));
            set(&mut out, "effortSet", Json::Bool(explicit));
        }
        if let Some((context, at)) = self.context {
            set(&mut out, "context", Json::Obj(context));
            set(&mut out, "contextAt", Json::Num(at));
        }
        for (key, at) in [
            ("modelKeptAt", self.model_kept),
            ("effortKeptAt", self.effort_kept),
        ] {
            if let Some(at) = at {
                set(&mut out, key, Json::Num(at));
            }
        }
        out
    }
}

/// `readingFromTranscript`: a transcript's last lines, oldest first.
pub fn from_transcript(lines: &[Units]) -> Object {
    let mut fold = Fold::default();
    for line in lines {
        if line.first() != Some(&u16::from(b'{')) {
            continue;
        }
        match parse(line) {
            Some(e) if get(Some(&e), "isSidechain") != Some(&Json::Bool(true)) => fold.line(&e),
            _ => {}
        }
    }
    fold.reading()
}

// ---- The context window ------------------------------------------------------

/// `Math.round`.
pub fn round(n: f64) -> f64 {
    let low = n.floor();
    if n - low >= 0.5 {
        low + 1.0
    } else {
        low
    }
}

fn count(v: Option<&Json>) -> Option<f64> {
    match v {
        Some(Json::Num(n)) if n.is_finite() && *n >= 0.0 => Some(round(*n)),
        _ => None,
    }
}

fn usage(
    pct: f64,
    size: Option<f64>,
    tokens: Option<f64>,
    estimated: bool,
    parts: [Option<f64>; 4],
) -> Object {
    let mut out = Object::default();
    set(&mut out, "pct", Json::Num(pct.min(100.0)));
    if let Some(size) = size.filter(|s| *s != 0.0) {
        set(&mut out, "size", Json::Num(size));
    }
    if let Some(tokens) = tokens {
        set(&mut out, "tokens", Json::Num(tokens));
    }
    if estimated {
        set(&mut out, "estimated", Json::Bool(true));
    }
    let mut kinds = Object::default();
    for (key, n) in PARTS.iter().zip(parts) {
        if let Some(n) = n {
            set(&mut kinds, key, Json::Num(n));
        }
    }
    if kinds.iter().next().is_some() {
        set(&mut out, "parts", Json::Obj(kinds));
    }
    out
}

/// A Codex `token_count` event's `info`.
fn codex_context(info: Option<&Json>) -> Option<Object> {
    let size = count(get(info, "model_context_window")).filter(|s| *s != 0.0)?;
    let last = get(info, "last_token_usage");
    let n = |k: &str| count(get(last, k));
    let total = n("total_tokens")?;
    let tokens = (total - n("reasoning_output_tokens").unwrap_or(0.0)).max(0.0);
    let (input, read) = (n("input_tokens"), n("cached_input_tokens"));
    let fresh = match (input, read) {
        (Some(input), Some(read)) => Some((input - read).max(0.0)),
        _ => input,
    };
    let parts = [
        fresh,
        n("cache_write_input_tokens"),
        read,
        n("output_tokens"),
    ];
    let pct = round((tokens / size) * 100.0);
    Some(usage(pct, Some(size), Some(tokens), true, parts))
}

fn snapshot_context(c: Option<&Json>) -> Json {
    let n = |k: &str| count(get(c, k));
    let (size, tokens, reported) = (n("size"), n("tokens"), n("used_percentage"));
    let derived = match (tokens, size) {
        (Some(tokens), Some(size)) if size != 0.0 => Some(round((tokens / size) * 100.0)),
        _ => None,
    };
    let Some(pct) = reported.or(derived) else {
        return Json::Null;
    };
    let parts = PARTS.map(|k| count(get(get(c, "parts"), k)));
    Json::Obj(usage(pct, size, tokens, reported.is_none(), parts))
}

/// `readingFromStatusLine`: what `hooks/dashboard-statusline.sh` writes.
pub fn from_status_line(snapshot: &Json) -> Option<Object> {
    let s = Some(snapshot);
    let ts = match get(s, "ts") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n,
        _ => return None,
    };
    let model = get(s, "model");
    let name = ["display_name", "id"].iter().find_map(|k| {
        let name = str_of(text(get(model, k))?);
        Some(trim(&name).to_string()).filter(|n| !n.is_empty())
    })?;
    let mut out = Object::default();
    set(&mut out, "model", Json::Str(clip(&units(&name))));
    set(&mut out, "modelAt", Json::Num(ts));
    set(
        &mut out,
        "effort",
        effort_level(get(get(s, "effort"), "level")),
    );
    set(&mut out, "effortAt", Json::Num(ts));
    set(&mut out, "effortSet", Json::Bool(false));
    if let Some(context) = get(s, "context") {
        set(&mut out, "context", snapshot_context(Some(context)));
        set(&mut out, "contextAt", Json::Num(ts));
    }
    Some(out)
}

// ---- The card's runtime --------------------------------------------------------

const FIELDS: [&str; 11] = [
    "model",
    "modelAt",
    "launchModel",
    "launchModelAt",
    "effort",
    "effortAt",
    "effortSet",
    "context",
    "contextAt",
    "modelKeptAt",
    "effortKeptAt",
];

/// `mergeRuntime`: the new value, or `None` when the reading changed nothing at all.
pub fn merge(prev: Option<&Object>, r: &Object) -> Option<Object> {
    let mut next = prev.cloned().unwrap_or_default();
    let at = |o: &Object, k: &str| num(o, k).unwrap_or(0.0);
    let was = |k: &str| prev.and_then(|p| p.get(&units(k)));
    let copy = |next: &mut Object, key: &str| {
        if let Some(v) = r.get(&units(key)) {
            set(next, key, v.clone());
        }
    };
    if let (Some(model), Some(model_at)) = (text(r.get(&units("model"))), num(r, "modelAt")) {
        if model_at >= prev.map_or(0.0, |p| at(p, "modelAt")) {
            let switched = text(was("model")).is_some_and(|m| !same_model(m, model));
            copy(&mut next, "model");
            copy(&mut next, "modelAt");
            let stale = prev.map_or(0.0, |p| at(p, "effortAt")) < model_at;
            if switched && num(r, "effortAt").is_none() && stale {
                next.remove(&units("effort"));
                next.remove(&units("effortSet"));
                set(&mut next, "effortAt", Json::Num(model_at));
            }
        }
    }
    if num(r, "launchModelAt").is_some_and(|t| t >= at(&next, "launchModelAt")) {
        copy(&mut next, "launchModel");
        copy(&mut next, "launchModelAt");
    }
    if num(r, "effortAt").is_some_and(|t| t >= at(&next, "effortAt")) {
        next.remove(&units("effort"));
        next.remove(&units("effortSet"));
        if text(r.get(&units("effort"))).is_some_and(|e| !e.is_empty()) {
            copy(&mut next, "effort");
            copy(&mut next, "effortAt");
            if r.get(&units("effortSet")) == Some(&Json::Bool(true)) {
                copy(&mut next, "effortSet");
            }
        } else {
            copy(&mut next, "effortAt");
        }
    }
    for key in ["modelKeptAt", "effortKeptAt"] {
        if num(r, key).is_some_and(|t| t > at(&next, key)) {
            copy(&mut next, key);
        }
    }
    if num(r, "contextAt").is_some_and(|t| t >= at(&next, "contextAt")) {
        next.remove(&units("context"));
        if matches!(r.get(&units("context")), Some(Json::Obj(_))) {
            copy(&mut next, "context");
        }
        copy(&mut next, "contextAt");
    }
    let same = prev.is_some_and(|p| {
        FIELDS.iter().all(|k| match *k {
            "context" => same_context(p, &next),
            k => p.get(&units(k)) == next.get(&units(k)),
        })
    });
    (!same).then_some(next)
}

fn same_context(a: &Object, b: &Object) -> bool {
    let (a, b) = (a.get(&units("context")), b.get(&units("context")));
    ["pct", "size", "tokens", "estimated"]
        .iter()
        .all(|k| get(a, k) == get(b, k))
        && PARTS
            .iter()
            .all(|k| get(get(a, "parts"), k) == get(get(b, "parts"), k))
}

/// `runtimeVisiblyChanged`: would the chip or its tooltip look different?
pub fn visibly_changed(prev: Option<&Object>, next: &Object) -> bool {
    let Some(prev) = prev else {
        return ["model", "effort", "context"]
            .iter()
            .any(|k| next.get(&units(k)).is_some());
    };
    let key = |o: &Object| text(o.get(&units("model"))).map(|m| model_label_key(&str_of(m)));
    key(prev) != key(next)
        || prev.get(&units("effort")) != next.get(&units("effort"))
        || !same_context(prev, next)
}

/// `launchFlagsFromRuntime`: the model and effort a resume launches with.
pub fn launch_flags(
    runtime: Option<&Object>,
    model: Option<Json>,
    effort: Option<Json>,
) -> (Option<Json>, Option<Json>) {
    let of = |k: &str| runtime.and_then(|r| r.get(&units(k)));
    let chosen = text(of("launchModel")).and_then(|m| model_flag(&str_of(m)));
    let model = chosen.map(|m| Json::Str(units(&m))).or(model);
    if of("effortAt").is_none() {
        return (model, effort);
    }
    let level = text(of("effort")).filter(|e| LAUNCH_EFFORTS.contains(&str_of(e).as_str()));
    let Some(level) = level else {
        return (model, None);
    };
    let keeps_ultracode = effort == Some(Json::Str(units("ultracode")))
        && *level == units("xhigh")
        && of("effortSet") != Some(&Json::Bool(true));
    let effort = match keeps_ultracode {
        true => effort,
        false => Some(Json::Str(level.clone())),
    };
    (model, effort)
}
