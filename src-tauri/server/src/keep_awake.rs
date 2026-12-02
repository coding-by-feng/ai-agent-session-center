//! `keepAwake.ts` and `keepAwakeHolder.ts`'s command: keep this computer from sleeping, off, while a session is busy,
//! or always. The process that holds it lives in the app.
use liteplus_jsjson::{units, Json, Object};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Mode {
    #[default]
    Off,
    Busy,
    Always,
}

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Mode::Off => "off",
            Mode::Busy => "busy",
            Mode::Always => "always",
        }
    }
}

/// `parseKeepAwakeMode`.
pub fn parse_mode(v: Option<&Json>) -> Option<Mode> {
    match v {
        Some(Json::Str(t)) if *t == units("off") => Some(Mode::Off),
        Some(Json::Str(t)) if *t == units("busy") => Some(Mode::Busy),
        Some(Json::Str(t)) if *t == units("always") => Some(Mode::Always),
        _ => None,
    }
}

/// `BUSY_STATUSES`: a sleeping computer would strand the session.
pub fn is_busy(status: Option<&Json>) -> bool {
    matches!(status, Some(Json::Str(s)) if ["working", "prompting", "approval", "input"].iter().any(|b| *s == units(b)))
}

/// Should the computer be held awake.
pub fn wants(mode: Mode, any_busy: bool) -> bool {
    mode == Mode::Always || (mode == Mode::Busy && any_busy)
}

/// The mode `POST /api/config/keep-awake` asks for: `{mode}` or the older `{enabled}` (whose on never lowers
/// Always to busy). `Err` is `validateBody`'s message for anything else.
pub fn asked(body: &Json, current: Mode) -> Result<Mode, String> {
    let bad = || Err(": Invalid input".to_string());
    let Json::Obj(o) = body else { return bad() };
    if o.iter().count() != 1 {
        return bad();
    }
    if let Some(mode) = o.get(&units("mode")) {
        return parse_mode(Some(mode)).map_or_else(bad, Ok);
    }
    match o.get(&units("enabled")) {
        Some(Json::Bool(false)) => Ok(Mode::Off),
        Some(Json::Bool(true)) if current == Mode::Always => Ok(Mode::Always),
        Some(Json::Bool(true)) => Ok(Mode::Busy),
        _ => bad(),
    }
}

/// `keepAwakeState()`.
pub fn state(mode: Mode, awake: bool, holding: bool, saved: bool) -> Json {
    let mut o = Object::default();
    o.set(units("mode"), Json::Str(units(mode.name())));
    o.set(units("enabled"), Json::Bool(mode != Mode::Off));
    o.set(units("awake"), Json::Bool(awake));
    o.set(units("holding"), Json::Bool(awake && holding));
    o.set(units("saved"), Json::Bool(saved));
    Json::Obj(o)
}

/// `holderCommand`: the platform's own hold-awake tool, watching `pid`, so it ends with this server.
pub fn holder_command(os: &str, pid: u32) -> Option<(String, Vec<String>)> {
    let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    match os {
        "macos" => Some((
            "caffeinate".into(),
            v(&["-i", "-s", "-w", &pid.to_string()]),
        )),
        "linux" => Some((
            "systemd-inhibit".into(),
            v(&[
                "--what=idle:sleep",
                "--who=AI Agent Session Center",
                "--why=Keep this computer awake (AASC setting)",
                "--mode=block",
                "tail",
                &format!("--pid={pid}"),
                "-f",
                "/dev/null",
            ]),
        )),
        "windows" => {
            let script = [
                "$sig = '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);'".to_string(),
                "Add-Type -MemberDefinition $sig -Name Power -Namespace Aasc | Out-Null".into(),
                "[Aasc.Power]::SetThreadExecutionState(0x80000001) | Out-Null".into(),
                format!("Wait-Process -Id {pid}"),
            ]
            .join("; ");
            Some((
                "powershell.exe".into(),
                v(&["-NoProfile", "-NonInteractive", "-Command", &script]),
            ))
        }
        _ => None,
    }
}

/// `saveServerConfigKeys`' new text: the file's object with `key` set (in place, or last), or `Err` when what is
/// there is not a JSON object (Node refuses to change it).
pub fn with_key(existing: Option<&str>, key: &str, value: Json) -> Result<String, String> {
    let mut o = match existing {
        None => Object::default(),
        Some(text) => match liteplus_jsjson::parse(&units(text)) {
            Some(Json::Obj(o)) => o,
            Some(_) => {
                return Err("server-config.json is not a JSON object; not changing it".into())
            }
            None => return Err("server-config.json is not valid JSON".into()),
        },
    };
    o.set(units(key), value);
    let text = liteplus_jsjson::stringify_pretty(&Json::Obj(o));
    Ok(format!("{}\n", String::from_utf16_lossy(&text)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn j(t: &str) -> Json {
        liteplus_jsjson::parse(&units(t)).unwrap_or(Json::Null)
    }

    #[test]
    fn the_body_picks_a_mode_as_node_does() {
        assert_eq!(
            asked(&j("{\"mode\":\"always\"}"), Mode::Off),
            Ok(Mode::Always)
        );
        assert_eq!(
            asked(&j("{\"enabled\":true}"), Mode::Always),
            Ok(Mode::Always)
        );
        assert_eq!(asked(&j("{\"enabled\":true}"), Mode::Off), Ok(Mode::Busy));
        assert_eq!(
            asked(&j("{\"enabled\":false}"), Mode::Always),
            Ok(Mode::Off)
        );
        for bad in [
            "{}",
            "[]",
            "{\"mode\":\"x\"}",
            "{\"mode\":\"off\",\"x\":1}",
            "{\"enabled\":1}",
            "{\"mode\":null}",
        ] {
            assert_eq!(
                asked(&j(bad), Mode::Busy),
                Err(": Invalid input".into()),
                "{bad}"
            );
        }
    }

    #[test]
    fn busy_means_a_session_that_would_be_stranded() {
        assert!(
            wants(Mode::Always, false)
                && wants(Mode::Busy, true)
                && !wants(Mode::Busy, false)
                && !wants(Mode::Off, true)
        );
        assert!(
            is_busy(Some(&j("\"approval\"")))
                && !is_busy(Some(&j("\"waiting\"")))
                && !is_busy(None)
        );
    }

    #[test]
    fn a_saved_key_keeps_the_rest_of_the_file() {
        assert_eq!(
            with_key(
                Some("{\"a\":1,\"keepAwake\":\"off\",\"b\":2}"),
                "keepAwake",
                j("\"busy\"")
            )
            .unwrap(),
            "{\n  \"a\": 1,\n  \"keepAwake\": \"busy\",\n  \"b\": 2\n}\n"
        );
        assert_eq!(
            with_key(None, "keepAwake", j("\"always\"")).unwrap(),
            "{\n  \"keepAwake\": \"always\"\n}\n"
        );
        assert!(with_key(Some("[1]"), "keepAwake", j("\"off\"")).is_err());
    }
}
