//! The command that starts the Node server beside the window (plan P1: a sidecar, before the Rust server).

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerCommand {
    pub program: String,
    pub args: Vec<String>,
    /// Set on the child, on top of the shell's own environment minus `REMOVED_ENV`.
    pub env: Vec<(String, String)>,
}

/// Inherited variables the server must not see: a launching Claude Code session's markers
/// (CLAUDE_CODE_CHILD_SESSION kills every transcript) and another server's own identity.
pub const REMOVED_ENV: &[&str] = &[
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_SSE_PORT",
    "AASC_HEADLESS",
    "AASC_TEST_QUEUE_DIR",
    "APP_USER_DATA",
    "ELECTRON_RUN_AS_NODE",
];

pub struct ServerInputs<'a> {
    pub node: &'a str,
    /// The staged server folder: `<stage>/dist/server-bundle.cjs` beside `<stage>/dist/client`.
    pub stage: &'a str,
    pub entry_script: &'a str,
    pub data_dir: &'a str,
    pub port: u16,
    pub version: &'a str,
    /// node_modules for the server's packages (`NODE_PATH`), until the app bundles its own.
    pub node_path: &'a str,
    /// A test hook queue: only for a scratch launch, which must not read this Mac's real hooks.
    pub test_queue_dir: Option<&'a str>,
}

pub fn server_command(i: &ServerInputs) -> ServerCommand {
    let mut env = vec![
        ("APP_USER_DATA".to_string(), i.data_dir.to_string()),
        ("AASC_NO_PORT_KILL".to_string(), "1".to_string()),
        ("AASC_LITEPLUS_PORT".to_string(), i.port.to_string()),
        (
            "AASC_LITEPLUS_BUNDLE".to_string(),
            format!("{}/dist/server-bundle.cjs", i.stage),
        ),
        ("AASC_LITEPLUS_VERSION".to_string(), i.version.to_string()),
        ("NODE_PATH".to_string(), i.node_path.to_string()),
    ];
    if let Some(q) = i.test_queue_dir {
        env.push(("AASC_TEST_QUEUE_DIR".to_string(), q.to_string()));
    }
    ServerCommand {
        program: i.node.to_string(),
        args: vec![i.entry_script.to_string()],
        env,
    }
}

/// The ready line the entry script prints once the server listens: `AASC_LITEPLUS_READY <port>`.
pub fn parse_ready_line(line: &str) -> Option<u16> {
    line.trim_end()
        .strip_prefix("AASC_LITEPLUS_READY ")?
        .parse()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inputs<'a>(q: Option<&'a str>) -> ServerInputs<'a> {
        ServerInputs {
            node: "/usr/local/bin/node",
            stage: "/s",
            entry_script: "/app/start-server.cjs",
            data_dir: "/data",
            port: 3334,
            version: "0.1.0",
            node_path: "/repo/node_modules",
            test_queue_dir: q,
        }
    }

    fn env(c: &ServerCommand, key: &str) -> Option<String> {
        c.env.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
    }

    #[test]
    fn runs_the_entry_script_with_node() {
        let c = server_command(&inputs(None));
        assert_eq!(c.program, "/usr/local/bin/node");
        assert_eq!(c.args, vec!["/app/start-server.cjs".to_string()]);
    }

    #[test]
    fn gives_the_server_its_own_folder_port_and_no_port_kill() {
        let c = server_command(&inputs(None));
        assert_eq!(env(&c, "APP_USER_DATA").as_deref(), Some("/data"));
        assert_eq!(env(&c, "AASC_LITEPLUS_PORT").as_deref(), Some("3334"));
        assert_eq!(env(&c, "AASC_NO_PORT_KILL").as_deref(), Some("1"));
        assert_eq!(
            env(&c, "AASC_LITEPLUS_BUNDLE").as_deref(),
            Some("/s/dist/server-bundle.cjs")
        );
        assert_eq!(env(&c, "AASC_LITEPLUS_VERSION").as_deref(), Some("0.1.0"));
        assert_eq!(env(&c, "NODE_PATH").as_deref(), Some("/repo/node_modules"));
    }

    #[test]
    fn a_test_queue_only_when_asked() {
        assert_eq!(
            env(&server_command(&inputs(None)), "AASC_TEST_QUEUE_DIR"),
            None
        );
        assert_eq!(
            env(&server_command(&inputs(Some("/q"))), "AASC_TEST_QUEUE_DIR").as_deref(),
            Some("/q")
        );
    }

    #[test]
    fn strips_the_claude_session_markers() {
        assert!(REMOVED_ENV.contains(&"CLAUDE_CODE_CHILD_SESSION"));
        assert!(REMOVED_ENV.contains(&"CLAUDECODE"));
    }

    #[test]
    fn reads_only_its_ready_line() {
        assert_eq!(parse_ready_line("AASC_LITEPLUS_READY 3334"), Some(3334));
        assert_eq!(parse_ready_line("AASC_LITEPLUS_READY 3334\r"), Some(3334));
        assert_eq!(parse_ready_line("[server] AASC_LITEPLUS_READY 1"), None);
        assert_eq!(parse_ready_line("AASC_LITEPLUS_READY x"), None);
    }
}
