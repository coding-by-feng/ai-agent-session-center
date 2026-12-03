//! What a phone sees of an answer the Mac would show in full (`server/mobile/phoneChatFilter.ts` and the
//! known-projects filter of `phoneProfile.ts`): tool calls that touched a secret file lose their input and output,
//! a secret file's diff loses its hunks, and the new-session list keeps only folders a phone may start in.
use liteplus_jsjson::{units, Json, Object};

/// `HIDDEN_ON_PHONES`.
pub const HIDDEN_ON_PHONES: &str = "[Hidden on phones: this touched a secret file]";
/// `SECRET_COMMAND_NOTE`.
pub const SECRET_COMMAND_NOTE: &str = "Ran a command that touches a secret file";

const PATH_FIELDS: [&str; 3] = ["file_path", "path", "notebook_path"];

fn s(t: &str) -> Json {
    Json::Str(units(t))
}

fn get<'a>(o: &'a Object, key: &str) -> Option<&'a Json> {
    o.get(&units(key))
}

fn is_true(o: &Object, key: &str) -> bool {
    matches!(get(o, key), Some(Json::Bool(true)))
}

fn is_str(o: &Object, key: &str, want: &str) -> bool {
    matches!(get(o, key), Some(Json::Str(t)) if *t == units(want))
}

fn object(pairs: Vec<(&str, Json)>) -> Json {
    let mut o = Object::default();
    for (k, v) in pairs {
        o.set(units(k), v);
    }
    Json::Obj(o)
}

fn edit_paths(entry: &Object) -> Json {
    match get(entry, "editPaths") {
        Some(Json::Arr(a)) => Json::Arr(a.clone()),
        _ => Json::Arr(vec![]),
    }
}

fn redacted_input(entry: &Object) -> Json {
    if !is_true(entry, "secretInput") {
        return object(vec![
            ("redacted", Json::Bool(true)),
            ("note", s(SECRET_COMMAND_NOTE)),
        ]);
    }
    if let Some(Json::Obj(input)) = get(entry, "input") {
        let field = PATH_FIELDS
            .iter()
            .find(|f| matches!(input.get(&units(f)), Some(Json::Str(_))));
        if let Some(f) = field {
            let value = input.get(&units(f)).cloned().unwrap_or(Json::Null);
            return object(vec![(f, value), ("redacted", Json::Bool(true))]);
        }
    }
    object(vec![
        ("redacted", Json::Bool(true)),
        ("paths", edit_paths(entry)),
    ])
}

/// `{ ...body, data: { ...body.data, <key>: value } }` when `body.data` is an object.
fn with_data(body: &Object, data: &Object, key: &str, value: Json) -> Json {
    let mut data = data.clone();
    data.set(units(key), value);
    let mut body = body.clone();
    body.set(units("data"), Json::Obj(data));
    Json::Obj(body)
}

fn data_entries(body: &Json) -> Option<(&Object, &Object, &Vec<Json>)> {
    let Json::Obj(b) = body else { return None };
    let Some(Json::Obj(d)) = get(b, "data") else {
        return None;
    };
    match get(d, "entries") {
        Some(Json::Arr(e)) => Some((b, d, e)),
        _ => None,
    }
}

/// `filterPhoneChatAnswer`: the chat page with secret tool calls redacted.
pub fn chat(body: &Json) -> Json {
    let Some((b, d, entries)) = data_entries(body) else {
        return body.clone();
    };
    let entries = entries
        .iter()
        .map(|raw| {
            let Json::Obj(e) = raw else {
                return raw.clone();
            };
            if is_str(e, "kind", "tool_use") && is_true(e, "secret") {
                let mut out = e.clone();
                out.remove(&units("inputTruncated"));
                out.set(units("input"), redacted_input(e));
                return Json::Obj(out);
            }
            if is_str(e, "kind", "tool_result")
                && (is_true(e, "secret") || is_true(e, "callUnknown"))
            {
                let mut out = e.clone();
                out.set(units("output"), s(HIDDEN_ON_PHONES));
                out.set(units("truncated"), Json::Bool(false));
                return Json::Obj(out);
            }
            raw.clone()
        })
        .collect();
    with_data(b, d, "entries", Json::Arr(entries))
}

fn transcript_entry(raw: &Json) -> Json {
    let Json::Obj(e) = raw else {
        return raw.clone();
    };
    let unjudged = is_true(e, "callUnknown");
    let mut out = e.clone();
    if is_str(e, "role", "tool_use") && (is_true(e, "secret") || unjudged) {
        let seen = match is_true(e, "secretInput") {
            true => object(vec![
                ("redacted", Json::Bool(true)),
                ("paths", edit_paths(e)),
            ]),
            false => object(vec![
                ("redacted", Json::Bool(true)),
                ("note", s(SECRET_COMMAND_NOTE)),
            ]),
        };
        out.set(units("input"), Json::Str(liteplus_jsjson::stringify(&seen)));
        return Json::Obj(out);
    }
    if is_str(e, "role", "tool_result") && (is_true(e, "secret") || unjudged) {
        out.set(units("output"), s(HIDDEN_ON_PHONES));
        return Json::Obj(out);
    }
    raw.clone()
}

/// `filterPhoneTranscriptAnswer`.
pub fn transcript(body: &Json) -> Json {
    let Json::Obj(b) = body else {
        return body.clone();
    };
    let Some(Json::Arr(data)) = get(b, "data") else {
        return body.clone();
    };
    let mut out = b.clone();
    out.set(
        units("data"),
        Json::Arr(data.iter().map(transcript_entry).collect()),
    );
    Json::Obj(out)
}

/// `filterPhoneSubagentTranscriptAnswer`.
pub fn subagent_transcript(body: &Json) -> Json {
    let Some((b, d, entries)) = data_entries(body) else {
        return body.clone();
    };
    with_data(
        b,
        d,
        "entries",
        Json::Arr(entries.iter().map(transcript_entry).collect()),
    )
}

fn looks_secret(path: &Json) -> bool {
    match path {
        Json::Str(t) => crate::secrets::path(&String::from_utf16_lossy(t)),
        _ => false,
    }
}

/// `filterPhoneChangesAnswer`: a secret file in the list is marked, a secret file's diff loses its hunks.
pub fn changes(body: &Json) -> Json {
    let Json::Obj(b) = body else {
        return body.clone();
    };
    let Some(Json::Obj(d)) = get(b, "data") else {
        return body.clone();
    };
    if let Some(Json::Arr(files)) = get(d, "files") {
        let files = files
            .iter()
            .map(|f| match f {
                Json::Obj(o) if get(o, "path").is_some_and(looks_secret) => {
                    let mut o = o.clone();
                    o.set(units("redacted"), Json::Bool(true));
                    Json::Obj(o)
                }
                other => other.clone(),
            })
            .collect();
        return with_data(b, d, "files", Json::Arr(files));
    }
    if get(d, "path").is_some_and(looks_secret) {
        let mut data = d.clone();
        data.set(units("hunks"), Json::Arr(vec![]));
        data.set(units("redacted"), Json::Bool(true));
        let mut out = b.clone();
        out.set(units("data"), Json::Obj(data));
        return Json::Obj(out);
    }
    body.clone()
}

/// `phoneProjectRoot`: the real folder a phone may start a session in (below the home, not the home itself,
/// not private), or none.
pub fn phone_project_root(project_path: &str, home: &str) -> Option<String> {
    let real = |p: &str| {
        std::fs::canonicalize(p)
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
    };
    let (r, real_home) = (real(project_path)?, real(home)?);
    if r == real_home || !crate::folders::inside(&r, &real_home) {
        return None;
    }
    let rest = r[real_home.len()..].trim_start_matches('/');
    (!crate::folders::touches_secret(rest)).then_some(r)
}

/// `filterPhoneKnownProjects`: only the paths a phone may start in.
pub fn known_projects(body: &Json, home: &str) -> Json {
    let Json::Obj(b) = body else {
        return body.clone();
    };
    let Some(Json::Arr(paths)) = get(b, "paths") else {
        return body.clone();
    };
    let kept = paths
        .iter()
        .filter(|p| match p {
            Json::Str(t) => phone_project_root(&String::from_utf16_lossy(t), home).is_some(),
            _ => false,
        })
        .cloned()
        .collect();
    let mut out = b.clone();
    out.set(units("paths"), Json::Arr(kept));
    Json::Obj(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use liteplus_jsjson::{parse, stringify};

    fn j(t: &str) -> Json {
        parse(&units(t)).expect("json")
    }

    fn text(v: &Json) -> String {
        String::from_utf16_lossy(&stringify(v))
    }

    #[test]
    fn redacts_like_node() {
        let body = j(
            r#"{"success":true,"data":{"entries":[{"kind":"tool_use","input":{"file_path":"/a/.env"},"inputTruncated":true,"secret":true,"secretInput":true},{"kind":"tool_result","output":"x","truncated":true,"callUnknown":true},{"kind":"text"}]}}"#,
        );
        assert_eq!(
            text(&chat(&body)),
            r#"{"success":true,"data":{"entries":[{"kind":"tool_use","input":{"file_path":"/a/.env","redacted":true},"secret":true,"secretInput":true},{"kind":"tool_result","output":"[Hidden on phones: this touched a secret file]","truncated":false,"callUnknown":true},{"kind":"text"}]}}"#
        );
        let t = j(r#"{"data":[{"role":"tool_use","input":"{}","callUnknown":true}]}"#);
        assert_eq!(
            text(&transcript(&t)),
            r#"{"data":[{"role":"tool_use","input":"{\"redacted\":true,\"note\":\"Ran a command that touches a secret file\"}","callUnknown":true}]}"#
        );
        let c = j(r#"{"data":{"path":"x/id_rsa","hunks":[1]}}"#);
        assert_eq!(
            text(&changes(&c)),
            r#"{"data":{"path":"x/id_rsa","hunks":[],"redacted":true}}"#
        );
    }
}
