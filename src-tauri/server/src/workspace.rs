//! The saved workspace (`POST /api/workspace/save`): what is written of what a window sent.
use std::collections::HashSet;

use liteplus_jsjson::{number_to_string, stringify_pretty, units, Json, Object, Units};

/// Why a save is refused.
#[derive(Debug, PartialEq)]
pub enum Refused {
    /// `Invalid workspace snapshot`.
    Invalid,
    /// A session that is `null`: reading it throws.
    Broken,
}

fn truthy(v: &Json) -> bool {
    match v {
        Json::Null => false,
        Json::Bool(b) => *b,
        Json::Num(n) => *n != 0.0 && !n.is_nan(),
        Json::Str(s) => !s.is_empty(),
        Json::Arr(_) | Json::Obj(_) => true,
    }
}

/// An element as `Array.join` writes it.
fn joined(v: &Json) -> Units {
    match v {
        Json::Null => Units::new(),
        Json::Bool(b) => units(&b.to_string()),
        Json::Num(n) => units(&number_to_string(*n)),
        Json::Str(s) => s.clone(),
        Json::Arr(items) => items.iter().map(joined).collect::<Vec<_>>().join(&0x2C),
        Json::Obj(_) => units("[object Object]"),
    }
}

fn field<'a>(v: &'a Json, key: &str) -> Option<&'a Json> {
    match v {
        Json::Obj(o) => o.get(&units(key)),
        _ => None,
    }
}

/// What two entries of one session have in common.
fn key(session: &Json) -> Units {
    let of = |v: Option<&Json>| v.map(joined).unwrap_or_default();
    let ssh = field(session, "sshConfig");
    let login = |k| of(ssh.and_then(|s| field(s, k)));
    let own = |k| of(field(session, k));
    [
        own("title"),
        login("host"),
        login("port"),
        login("username"),
        login("workingDir"),
        login("command"),
        own("startupCommand"),
        own("originalSessionId"),
    ]
    .join(&0)
}

/// The file's text, each session in it once.
pub fn to_save(snapshot: &Json) -> Result<Units, Refused> {
    let Json::Obj(snapshot) = snapshot else {
        return Err(Refused::Invalid);
    };
    let Some(Json::Arr(sessions)) = snapshot.get(&units("sessions")) else {
        return Err(Refused::Invalid);
    };
    if !snapshot.get(&units("version")).is_some_and(truthy) {
        return Err(Refused::Invalid);
    }
    if sessions.contains(&Json::Null) {
        return Err(Refused::Broken);
    }
    let mut seen = HashSet::new();
    let first = |s: &&Json| seen.insert(key(s));
    let kept = sessions.iter().filter(first).cloned().collect();
    let mut cleaned: Object = snapshot.clone();
    cleaned.set(units("sessions"), Json::Arr(kept));
    Ok(stringify_pretty(&Json::Obj(cleaned)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use liteplus_jsjson::parse;

    fn save(text: &str) -> Result<String, Refused> {
        let text = parse(&units(text)).map(|j| to_save(&j));
        text.unwrap_or(Err(Refused::Invalid))
            .map(|u| String::from_utf16_lossy(&u))
    }

    #[test]
    fn keeps_each_session_once() {
        let twice = r#"{"version":1,"sessions":[{"title":"a","sshConfig":{"port":22}},{"title":"a","sshConfig":{"port":"22"}},{"title":["a"],"x":{}},{"title":"a"}],"rooms":[]}"#;
        assert_eq!(
            save(twice).unwrap(),
            "{\n  \"version\": 1,\n  \"sessions\": [\n    {\n      \"title\": \"a\",\n      \"sshConfig\": {\n        \"port\": 22\n      }\n    },\n    {\n      \"title\": [\n        \"a\"\n      ],\n      \"x\": {}\n    }\n  ],\n  \"rooms\": []\n}"
        );
        assert_eq!(
            save(r#"{"version":0,"sessions":[]}"#),
            Err(Refused::Invalid)
        );
        assert_eq!(
            save(r#"{"version":1,"sessions":{}}"#),
            Err(Refused::Invalid)
        );
        assert_eq!(
            save(r#"{"version":1,"sessions":[null]}"#),
            Err(Refused::Broken)
        );
    }
}
