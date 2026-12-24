//! Starting and stopping the Node server (the P1 sidecar) for the shell's window.
use crate::probe;
use liteplus_core::lock::{self, LockVerdict};
use liteplus_core::paths;
use liteplus_core::port::{self, PortChoice};
use liteplus_core::sidecar::{self, ServerInputs, REMOVED_ENV};
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// How long the server may take to listen: a first start migrates an empty sessions.db.
const READY_TIMEOUT: Duration = Duration::from_secs(90);
/// How long a SIGTERM'd server gets to save before it is killed.
const STOP_GRACE: Duration = Duration::from_secs(5);

const MANIFEST_DIR: &str = env!("CARGO_MANIFEST_DIR");

fn env_var(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.is_empty())
}

/// Where the P1 server lives. Overridable, so a scratch launch or a packaged layout can move it.
struct Layout {
    node: String,
    stage: String,
    entry_script: String,
    node_path: String,
}

fn layout() -> Layout {
    Layout {
        node: env_var("AASC_LITEPLUS_NODE").unwrap_or_else(|| "node".into()),
        stage: env_var("AASC_LITEPLUS_STAGE")
            .unwrap_or_else(|| format!("{MANIFEST_DIR}/../../dist/liteplus-stage")),
        entry_script: format!("{MANIFEST_DIR}/../sidecar/start-server.cjs"),
        node_path: env_var("AASC_LITEPLUS_NODE_PATH")
            .unwrap_or_else(|| format!("{MANIFEST_DIR}/../../node_modules")),
    }
}

/// Start the server and return its child process and port, or a message for the person.
pub fn start(version: &str) -> Result<(Child, u16), String> {
    let os = std::env::consts::OS;
    let home = env_var("HOME")
        .or_else(|| env_var("USERPROFILE"))
        .ok_or("No home folder is set.")?;
    let data_dir = paths::data_dir(
        os,
        &home,
        env_var("APPDATA").as_deref(),
        env_var("XDG_CONFIG_HOME").as_deref(),
        env_var("AASC_LITEPLUS_DATA_DIR").as_deref(),
    );
    std::fs::create_dir_all(&data_dir)
        .map_err(|e| format!("Can't create the data folder {data_dir}: {e}"))?;
    let test_queue = env_var("AASC_LITEPLUS_TEST_QUEUE_DIR");

    let lock_path = lock::machine_lock_path(os, env_var("TEMP").as_deref(), test_queue.as_deref());
    if let Some(record) = std::fs::read_to_string(&lock_path)
        .ok()
        .and_then(|t| lock::parse_lock(&t))
    {
        let verdict = lock::judge_lock(
            Some(&record),
            &data_dir,
            probe::pid_alive(record.pid),
            probe::is_aasc_server(record.port),
        );
        if let LockVerdict::Held(message) = verdict {
            return Err(message);
        }
    }

    let config = std::fs::read_to_string(format!("{data_dir}/server-config.json")).ok();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let wanted = port::resolve_server_port(&args, env_var("PORT").as_deref(), config.as_deref());
    let chosen = match port::choose_port(wanted, &probe::RealChecks) {
        PortChoice::Use(p) => p,
        PortChoice::Stop(message) => return Err(message),
    };
    if chosen != wanted {
        eprintln!("[liteplus] Port {wanted} is in use, so Lite Plus is using port {chosen}");
    }

    let paths = layout();
    let command = sidecar::server_command(&ServerInputs {
        node: &paths.node,
        stage: &paths.stage,
        entry_script: &paths.entry_script,
        data_dir: &data_dir,
        port: chosen,
        version,
        node_path: &paths.node_path,
        test_queue_dir: test_queue.as_deref(),
    });
    let mut cmd = Command::new(&command.program);
    cmd.args(&command.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    for key in REMOVED_ENV {
        cmd.env_remove(key);
    }
    cmd.envs(command.env);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Can't start the server with {}: {e}", command.program))?;

    let stdout = child
        .stdout
        .take()
        .ok_or("The server has no output to read.")?;
    let (ready_tx, ready_rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut ready_tx = Some(ready_tx);
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let (Some(port), Some(tx)) = (sidecar::parse_ready_line(&line), ready_tx.as_ref()) {
                let _ = tx.send(port);
                ready_tx = None;
            }
            println!("{line}");
        }
    });
    match ready_rx.recv_timeout(READY_TIMEOUT) {
        Ok(port) => Ok((child, port)),
        Err(_) => {
            stop(child);
            Err("The server didn't start. Its log is in the terminal that opened Lite Plus.".into())
        }
    }
}

/// SIGTERM, a grace period to save, then kill.
pub fn stop(mut child: Child) {
    #[cfg(unix)]
    if let Ok(pid) = libc::pid_t::try_from(child.id()) {
        // SAFETY: signals only the server child this shell started.
        unsafe { libc::kill(pid, libc::SIGTERM) };
    }
    let deadline = Instant::now() + STOP_GRACE;
    while Instant::now() < deadline {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}
