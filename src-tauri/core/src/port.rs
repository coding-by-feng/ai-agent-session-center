//! The port Lite Plus starts on: electron/portPreflight.ts, ported.
//!
//! Lite Plus never kills what holds a port. Another program keeps it and Lite Plus takes the next
//! free one for this launch. The one holder it will not move away from is another AASC server: both
//! would read the same hook queue.

/// How many ports past the wanted one are tried.
pub const PORT_TRIES: u16 = 20;
pub const DEFAULT_PORT: u16 = 3333;

/// The port to try first: `--port <n>`, then `PORT`, then server-config.json's `port`, then 3333.
pub fn resolve_server_port(
    args: &[String],
    env_port: Option<&str>,
    config_json: Option<&str>,
) -> u16 {
    let flag = args
        .iter()
        .position(|a| a == "--port")
        .and_then(|i| args.get(i + 1))
        .map(String::as_str);
    for candidate in [flag, env_port].into_iter().flatten() {
        if let Some(port) = positive_port(candidate) {
            return port;
        }
    }
    let from_config = config_json
        .and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok())
        .and_then(|v| v.get("port").and_then(serde_json::Value::as_u64))
        .and_then(|n| u16::try_from(n).ok())
        .filter(|&n| n > 0);
    from_config.unwrap_or(DEFAULT_PORT)
}

fn positive_port(text: &str) -> Option<u16> {
    text.trim().parse::<u16>().ok().filter(|&n| n > 0)
}

#[derive(Debug, PartialEq, Eq)]
pub enum PortChoice {
    Use(u16),
    Stop(String),
}

/// Checks on the real machine, injected so the decision is testable.
pub trait PortChecks {
    fn is_port_free(&self, port: u16) -> bool;
    fn is_aasc_server(&self, port: u16) -> bool;
}

pub fn choose_port(wanted: u16, checks: &dyn PortChecks) -> PortChoice {
    if checks.is_port_free(wanted) {
        return PortChoice::Use(wanted);
    }
    if checks.is_aasc_server(wanted) {
        return PortChoice::Stop(port_busy_message(wanted));
    }
    let last = wanted.saturating_add(PORT_TRIES);
    match (wanted.saturating_add(1)..=last).find(|&p| p > wanted && checks.is_port_free(p)) {
        Some(port) => PortChoice::Use(port),
        None => PortChoice::Stop(no_free_port_message(wanted, last)),
    }
}

pub fn port_busy_message(port: u16) -> String {
    format!("Port {port} is in use by another copy of AI Agent Session Center. Quit it, then open Lite Plus again.")
}

pub fn no_free_port_message(first: u16, last: u16) -> String {
    format!("Ports {first}–{last} are all in use. Quit a program using one of them, then open Lite Plus again.")
}

/// True when a GET /api/auth/status body is an AASC server's answer, in every released version.
pub fn looks_like_aasc_auth_status(body: &str) -> bool {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else {
        return false;
    };
    v.get("passwordRequired")
        .is_some_and(serde_json::Value::is_boolean)
        && v.get("authenticated")
            .is_some_and(serde_json::Value::is_boolean)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    struct Fake {
        busy: HashSet<u16>,
        aasc: HashSet<u16>,
    }
    impl PortChecks for Fake {
        fn is_port_free(&self, port: u16) -> bool {
            !self.busy.contains(&port)
        }
        fn is_aasc_server(&self, port: u16) -> bool {
            self.aasc.contains(&port)
        }
    }
    fn fake(busy: &[u16], aasc: &[u16]) -> Fake {
        Fake {
            busy: busy.iter().copied().collect(),
            aasc: aasc.iter().copied().collect(),
        }
    }
    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn port_flag_beats_env_beats_config_beats_default() {
        assert_eq!(
            resolve_server_port(
                &s(&["--port", "4000"]),
                Some("5000"),
                Some(r#"{"port":6000}"#)
            ),
            4000
        );
        assert_eq!(
            resolve_server_port(&s(&[]), Some("5000"), Some(r#"{"port":6000}"#)),
            5000
        );
        assert_eq!(
            resolve_server_port(&s(&[]), None, Some(r#"{"port":6000}"#)),
            6000
        );
        assert_eq!(resolve_server_port(&s(&[]), None, None), 3333);
    }

    #[test]
    fn unusable_values_fall_through_like_the_server() {
        assert_eq!(
            resolve_server_port(&s(&["--port"]), Some("0"), Some("not json")),
            3333
        );
        assert_eq!(
            resolve_server_port(
                &s(&["--port", "abc"]),
                Some("-1"),
                Some(r#"{"port":"7000"}"#)
            ),
            3333
        );
        assert_eq!(resolve_server_port(&s(&[]), Some("99999"), None), 3333);
    }

    #[test]
    fn takes_the_wanted_port_when_free() {
        assert_eq!(choose_port(3333, &fake(&[], &[])), PortChoice::Use(3333));
    }

    #[test]
    fn never_moves_away_from_another_aasc_server() {
        assert_eq!(
            choose_port(3333, &fake(&[3333], &[3333])),
            PortChoice::Stop(port_busy_message(3333))
        );
    }

    #[test]
    fn moves_past_another_program_to_the_next_free_port() {
        assert_eq!(
            choose_port(3333, &fake(&[3333, 3334], &[])),
            PortChoice::Use(3335)
        );
    }

    #[test]
    fn stops_when_every_try_is_busy() {
        let busy: Vec<u16> = (3333..=3353).collect();
        assert_eq!(
            choose_port(3333, &fake(&busy, &[])),
            PortChoice::Stop(no_free_port_message(3333, 3353))
        );
    }

    #[test]
    fn stops_at_the_top_of_the_port_range() {
        assert_eq!(
            choose_port(65535, &fake(&[65535], &[])),
            PortChoice::Stop(no_free_port_message(65535, 65535))
        );
    }

    #[test]
    fn recognises_only_an_aasc_auth_status() {
        assert!(looks_like_aasc_auth_status(
            r#"{"passwordRequired":false,"authenticated":true}"#
        ));
        assert!(!looks_like_aasc_auth_status(
            r#"{"passwordRequired":"no","authenticated":true}"#
        ));
        assert!(!looks_like_aasc_auth_status(r#"{"ok":true}"#));
        assert!(!looks_like_aasc_auth_status("<html>"));
    }
}
