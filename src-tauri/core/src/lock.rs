//! The machine lock (`<hook queue folder>/server.lock`, server/instanceLock.ts).
//!
//! Every AASC server on a machine reads one hook queue, and a desktop server doesn't refuse on this
//! lock. Lite Plus has its own data folder, so its server can't see Full's or Lite's folder lock: the
//! shell reads the machine lock first and refuses beside a live AASC server of any edition.
use serde::Deserialize;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockRecord {
    pub pid: u32,
    pub port: u16,
    pub edition: String,
    pub data_dir: String,
}

/// The machine lock's path: `/tmp/claude-session-center/server.lock`, or `%TEMP%\claude-session-center\server.lock`.
pub fn machine_lock_path(os: &str, temp: Option<&str>, test_queue_dir: Option<&str>) -> String {
    let sep = if os == "windows" { "\\" } else { "/" };
    let dir = match (test_queue_dir.filter(|d| !d.is_empty()), os) {
        (Some(dir), _) => dir.to_string(),
        (None, "windows") => format!(
            "{}{sep}claude-session-center",
            temp.filter(|t| !t.is_empty()).unwrap_or(r"C:\Temp")
        ),
        (None, _) => "/tmp/claude-session-center".to_string(),
    };
    format!("{dir}{sep}server.lock")
}

/// A lock file's record, or None for anything unreadable (which the server treats as stale too).
pub fn parse_lock(text: &str) -> Option<LockRecord> {
    serde_json::from_str::<LockRecord>(text)
        .ok()
        .filter(|r| r.pid > 0)
}

#[derive(Debug, PartialEq, Eq)]
pub enum LockVerdict {
    /// No live AASC server holds the machine: go on.
    Free,
    /// Another AASC server is running: stop with this message.
    Held(String),
}

/// `pid_alive` and `answers_as_aasc` are the live checks, done by the caller.
pub fn judge_lock(
    record: Option<&LockRecord>,
    my_data_dir: &str,
    pid_alive: bool,
    answers_as_aasc: bool,
) -> LockVerdict {
    match record {
        Some(r) if r.data_dir != my_data_dir && pid_alive && answers_as_aasc => {
            LockVerdict::Held(held_message(r))
        }
        _ => LockVerdict::Free,
    }
}

pub fn held_message(record: &LockRecord) -> String {
    format!(
        "Another copy of AI Agent Session Center is running (port {}). Only one can read this Mac's agent hooks: quit it, then open Lite Plus again.",
        record.port
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(port: u16, dir: &str) -> LockRecord {
        LockRecord {
            pid: 42,
            port,
            edition: "desktop".into(),
            data_dir: dir.into(),
        }
    }

    #[test]
    fn lock_path_matches_the_hook_scripts() {
        assert_eq!(
            machine_lock_path("macos", None, None),
            "/tmp/claude-session-center/server.lock"
        );
        assert_eq!(
            machine_lock_path("linux", Some("/var/x"), None),
            "/tmp/claude-session-center/server.lock"
        );
        assert_eq!(
            machine_lock_path("windows", Some(r"C:\T"), None),
            r"C:\T\claude-session-center\server.lock"
        );
        assert_eq!(
            machine_lock_path("macos", None, Some("/s/q")),
            "/s/q/server.lock"
        );
    }

    #[test]
    fn parses_the_servers_record_and_ignores_extra_fields() {
        let text = r#"{"pid":7,"port":3333,"edition":"desktop","startedAt":1,"dataDir":"/d","listening":true}"#;
        assert_eq!(
            parse_lock(text),
            Some(LockRecord {
                pid: 7,
                port: 3333,
                edition: "desktop".into(),
                data_dir: "/d".into()
            })
        );
        assert_eq!(parse_lock("{"), None);
        assert_eq!(
            parse_lock(r#"{"pid":0,"port":1,"edition":"x","dataDir":"/d"}"#),
            None
        );
    }

    #[test]
    fn free_with_no_lock_or_a_stale_one() {
        assert_eq!(judge_lock(None, "/mine", false, false), LockVerdict::Free);
        assert_eq!(
            judge_lock(Some(&rec(3333, "/full")), "/mine", false, false),
            LockVerdict::Free
        );
        assert_eq!(
            judge_lock(Some(&rec(3333, "/full")), "/mine", true, false),
            LockVerdict::Free
        );
    }

    #[test]
    fn held_by_a_live_server_of_another_edition() {
        let r = rec(3333, "/full");
        assert_eq!(
            judge_lock(Some(&r), "/mine", true, true),
            LockVerdict::Held(held_message(&r))
        );
    }

    #[test]
    fn its_own_folder_is_left_to_the_servers_folder_lock() {
        assert_eq!(
            judge_lock(Some(&rec(3333, "/mine")), "/mine", true, true),
            LockVerdict::Free
        );
    }
}
