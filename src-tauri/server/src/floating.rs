//! The AI popups (`floatingPrompt.ts`, `floatingSessionSpawner.ts`): the prompt, the label, the previous
//! answer and the launch line of a popup on a local `claude` card. Text stays in UTF-16 units until it is
//! typed, so a label cut inside a pair is Node's.
use std::path::Path;

use liteplus_jsjson::{parse, units, Json, Object, Units};

use crate::launch_line::{
    apply_claude_launch_flags, is_js_space, js_trim, reconstruct_permission_flags,
    sanitize_model_id,
};
use crate::relaunch::{resumable_id, resumable_on_disk, safe_id, text, transcript_file};

pub const MAX_PROMPT_BYTES: usize = 256 * 1024;

/// The accepted request's fields; `mode` is one of the schema's.
#[derive(Default)]
pub struct Args {
    pub origin: Units,
    pub spawn_terminal: Option<Units>,
    pub mode: String,
    pub selection: Option<Units>,
    pub context_line: Option<Units>,
    pub file_content: Option<Units>,
    pub file_path: Option<Units>,
    pub custom_prompt: Option<Units>,
    pub native: Units,
    pub learning: Units,
    pub inherit: bool,
    pub model: Option<String>,
    pub effort: Option<String>,
}

const MODES: [&str; 8] = [
    "explain-learning",
    "explain-native",
    "vocab-native",
    "translate-selection-learning",
    "translate-selection-native",
    "translate-answer",
    "translate-file",
    "custom",
];

/// The route's schema: `None` when Node would refuse the body.
pub fn args(body: &Object) -> Option<Args> {
    let opt = |key: &str, max: usize| match body.get(&units(key)) {
        None => Some(None),
        Some(Json::Str(t)) if t.len() <= max => Some(Some(t.clone())),
        _ => None,
    };
    let need = |key: &str, max| opt(key, max)?.filter(|t| !t.is_empty());
    let word = |t: Units| String::from_utf16_lossy(&t);
    let mode = need("mode", 64).map(word)?;
    Some(Args {
        origin: need("originSessionId", 200)?,
        spawn_terminal: opt("spawnTerminalId", 200)?,
        mode: MODES.contains(&mode.as_str()).then_some(mode)?,
        selection: opt("selection", 64 * 1024)?,
        context_line: opt("contextLine", 2 * 1024)?,
        file_content: opt("fileContent", 256 * 1024)?,
        file_path: opt("filePath", 2048)?,
        custom_prompt: opt("customPrompt", 64 * 1024)?,
        native: need("nativeLanguage", 64)?,
        learning: need("learningLanguage", 64)?,
        inherit: match body.get(&units("inheritContext")) {
            None => true,
            Some(Json::Bool(b)) => *b,
            _ => return None,
        },
        model: opt("model", 200)?.map(word),
        effort: opt("effortLevel", 32)?.map(word),
    })
}

/// A unit that JavaScript's `\s` and `trim` take (all of them are in the BMP).
fn space(u: u16) -> bool {
    char::from_u32(u32::from(u)).is_some_and(is_js_space)
}
fn trim(t: &[u16]) -> &[u16] {
    let start = t.iter().position(|u| !space(*u)).unwrap_or(t.len());
    let end = t.iter().rposition(|u| !space(*u)).map_or(start, |i| i + 1);
    &t[start..end]
}
fn full(t: &Option<Units>) -> Option<&Units> {
    t.as_ref().filter(|t| !t.is_empty())
}
fn filled(t: &Option<Units>) -> Option<&[u16]> {
    t.as_deref().map(trim).filter(|t| !t.is_empty())
}

/// A text with `{n}`, `{l}` for the two languages.
fn worded(template: &str, a: &Args) -> Units {
    let mut out = Units::new();
    let mut rest = template;
    while let Some(at) = rest.find('{') {
        out.extend(units(&rest[..at]));
        out.extend(if rest[at..].starts_with("{n}") {
            &a.native
        } else {
            &a.learning
        });
        rest = &rest[at + 3..];
    }
    out.extend(units(rest));
    out
}

/// `floatLabel` / `customFloatLabel`.
pub fn label(a: &Args) -> Units {
    let plain = match a.mode.as_str() {
        "explain-learning" => "Explain ({l})",
        "explain-native" => "Explain ({n})",
        "vocab-native" => "Vocab ({n})",
        "translate-selection-learning" => "Translate → {l}",
        "translate-selection-native" => "Translate → {n}",
        "translate-answer" => "Translate answer → {n}",
        "translate-file" => "Translate file → {n}",
        _ => "Custom",
    };
    let Some(asked) = filled(&a.custom_prompt).filter(|_| a.mode == "custom") else {
        return worded(plain, a);
    };
    let words: Vec<&[u16]> = asked
        .split(|u| space(*u))
        .filter(|w| !w.is_empty())
        .collect();
    let line = words.join(&u16::from(b' '));
    let mut out = units("Custom: ");
    out.extend(&line[..line.len().min(24)]);
    if line.len() > 24 {
        out.extend(units("…"));
    }
    out
}

/// `buildPrompt`; `None` when the mode's input is missing.
pub fn prompt(a: &Args, previous: Option<Units>) -> Option<Units> {
    let hint = |before: &str, t: &Option<Units>, after: &str| {
        filled(t).map_or(Units::new(), |t| {
            [&units(before), t, &units(after)].concat()
        })
    };
    let context = hint("Surrounding line: \"", &a.context_line, "\"\n");
    let fence = || units("\"\"\"");
    let selected = || full(&a.selection).cloned();
    let lines: Vec<Units> = match a.mode.as_str() {
        "explain-learning" | "explain-native" => {
            let head = if a.mode == "explain-learning" {
                "Explain the following in {l}. Cover meaning, nuance, related concepts, and short examples. Be concise."
            } else {
                "Explain the following in {n}. Use {n} for the explanation. Cover meaning, nuance, and any technical concepts. Be concise."
            };
            let hints = [hint("Source file: ", &a.file_path, "\n"), context].concat();
            vec![worded(head, a), hints, units("Selected text:"), fence(), selected()?, fence()]
        }
        "vocab-native" => vec![
            worded("Act as a bilingual dictionary. Explain the following word or phrase as a vocabulary entry, written in {n}.", a),
            worded("Include: part of speech; pronunciation (IPA) for a single word; a clear definition in {n}; 2–3 example sentences in {l}, each followed by its {n} translation; common synonyms or related words; and what it means specifically as used in the surrounding line. Be concise and well structured.", a),
            context,
            units("Word or phrase:"),
            fence(),
            selected()?,
            fence(),
        ],
        "translate-selection-learning" | "translate-selection-native" => vec![
            worded(
                match a.mode.ends_with("learning") {
                    true => "Translate the following text into {l}.",
                    false => "Translate the following text into {n}.",
                },
                a,
            ),
            units("Output ONLY the translation — no explanations, no notes, no surrounding quotes."),
            units("Preserve original formatting (line breaks, code, lists, markdown)."),
            Units::new(),
            fence(),
            selected()?,
            fence(),
        ],
        "translate-answer" => vec![
            worded("Translate the following text into {n}. Preserve markdown, code blocks, lists, and structure. Output translation only, no commentary.", a),
            fence(),
            previous.filter(|p| !p.is_empty())?,
            fence(),
        ],
        "translate-file" => {
            let mut head = worded("Translate the following markdown file into {n}. Preserve markdown syntax exactly (headings, code blocks, lists, links, images, tables). Output translation only.", a);
            if let Some(path) = full(&a.file_path) {
                head.extend(units("\nFile: "));
                head.extend(path);
            }
            vec![head, fence(), full(&a.file_content)?.clone(), fence()]
        }
        _ => {
            let mut lines = vec![filled(&a.custom_prompt)?.to_vec(), Units::new()];
            if filled(&a.context_line).is_some() {
                lines.push(hint("Surrounding line: \"", &a.context_line, "\""));
            }
            lines.extend([units("Selected text:"), fence(), selected()?, fence()]);
            lines
        }
    };
    Some(lines.join(&u16::from(b'\n')))
}

/// `extractText`; `Err` where Node throws (a null block).
fn extracted(content: Option<&Json>) -> Result<Option<Units>, ()> {
    match content {
        Some(Json::Str(t)) => Ok(Some(t.clone()).filter(|t| !t.is_empty())),
        Some(Json::Arr(blocks)) => {
            let mut texts: Vec<Units> = Vec::new();
            for b in blocks {
                match b {
                    Json::Null => return Err(()),
                    Json::Obj(b) => match b.get(&units("text")) {
                        Some(Json::Str(t)) => texts.push(t.clone()),
                        _ => continue,
                    },
                    _ => continue,
                }
            }
            Ok(Some(texts.join(&u16::from(b'\n'))).filter(|t| !t.is_empty()))
        }
        _ => Ok(None),
    }
}

fn last_assistant_in(file: &str) -> Result<Option<Units>, ()> {
    for line in file.rsplit('\n') {
        let obj = match parse(&units(js_trim(line))) {
            Some(Json::Obj(o)) => o,
            Some(Json::Null) => return Err(()),
            _ => continue,
        };
        let message = match obj.get(&units("message")) {
            Some(Json::Obj(m)) => Some(m),
            _ => None,
        };
        let says = |o: &Object, k: &str| o.get(&units(k)) == Some(&Json::Str(units("assistant")));
        if !says(&obj, "type") && !says(&obj, "role") && !message.is_some_and(|m| says(m, "role")) {
            continue;
        }
        let own = extracted(message.and_then(|m| m.get(&units("content"))))?;
        let found = match own {
            Some(t) => Some(t),
            None => extracted(obj.get(&units("content")))?,
        };
        if let Some(t) = found.filter(|t| !trim(t).is_empty()) {
            return Ok(Some(t));
        }
    }
    Ok(None)
}

/// `readClaudeLastAssistant`.
pub fn last_assistant(
    id: &str,
    project: &str,
    transcript: Option<&str>,
    home: &Path,
) -> Option<Units> {
    let recorded = transcript.filter(|t| !t.is_empty()).map(Path::new);
    let file = match recorded.filter(|t| t.exists()) {
        Some(t) => t.to_path_buf(),
        None => transcript_file(id, project, home)?,
    };
    let bytes = std::fs::read(file).ok()?;
    last_assistant_in(&String::from_utf8_lossy(&bytes)).ok()?
}

/// `resolveOriginCli` says Claude.
pub fn is_claude_origin(card: &Object) -> bool {
    let cli = text(card, "cliSource").unwrap_or_default().to_lowercase();
    if cli == "claude" || cli == "codex" {
        return cli == "claude";
    }
    let command = crate::session_store::launch_command(card).to_lowercase();
    let first = js_trim(&command)
        .split(is_js_space)
        .next()
        .unwrap_or("")
        .to_string();
    match first.rsplit('/').next() {
        Some("claude") => return true,
        Some("codex") => return false,
        _ => {}
    }
    let model = text(card, "model").unwrap_or_default().to_lowercase();
    let names = |list: &[&str]| list.iter().any(|n| model.contains(n));
    names(&["claude", "opus", "sonnet", "haiku"]) || !names(&["gpt", "codex", "o1", "o3", "o4"])
}

/// What a popup starts with: its line, and the model and effort its card takes.
pub struct Launch {
    pub line: String,
    pub model: Option<String>,
    pub effort: Option<String>,
}

/// `spawnFloatingSession`'s launch line on a local Claude `origin`; `parent` is the card of the terminal
/// the text was selected in.
pub fn launch(
    a: &Args,
    origin: &Object,
    parent: Option<&Object>,
    prompt: &[u16],
    home: &Path,
) -> Launch {
    let some = |t: &Option<String>| t.clone().filter(|t| !t.is_empty());
    let model = some(&a.model).or_else(|| text(origin, "model"));
    let effort = some(&a.effort).or_else(|| text(origin, "effortLevel"));
    let parent = parent.unwrap_or(origin);
    let id = resumable_id(parent);
    let remote = crate::relaunch::login(parent).is_some() && crate::relaunch::on_remote(parent);
    let resume = if remote || id.starts_with("term-") || !safe_id(&id) {
        Some(id.clone()).filter(|id| !id.is_empty())
    } else {
        let project = text(parent, "projectPath").unwrap_or_default();
        resumable_on_disk(
            &id,
            &project,
            text(parent, "transcriptPath").as_deref(),
            home,
        )
    };
    let used = matches!(parent.get(&units("promptHistory")), Some(Json::Arr(p)) if !p.is_empty());
    let quoted = String::from_utf16_lossy(prompt).replace('\'', r#"'"'"'"#);
    let line = match resume.filter(|_| a.inherit && used) {
        None => format!("claude '{quoted}'"),
        Some(id) if safe_id(&id) && !id.starts_with("term-") => {
            format!("claude --resume '{id}' --fork-session '{quoted}'")
        }
        Some(_) => format!("claude --continue --fork-session '{quoted}'"),
    };
    let line = reconstruct_permission_flags(&line, text(origin, "permissionMode").as_deref());
    let line = apply_claude_launch_flags(&line, model.as_deref(), effort.as_deref());
    Launch {
        line,
        model: Some(sanitize_model_id(model.as_deref())).filter(|m| !m.is_empty()),
        effort,
    }
}
