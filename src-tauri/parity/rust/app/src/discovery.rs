//! `startExternalDiscovery` (switched mode): every 20 s, `claude` processes nobody tracks become cards.
use std::time::Duration;

use liteplus_server::discovery::{self, Found, Told};
use tokio::process::Command;

use crate::native::{STORE, now_ms};

/// The Node server behind this one.
pub static NODE_PID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// A probe's output; none when it fails, or takes longer than `ms`.
async fn probe(ms: u64, tool: &str, args: &[&str]) -> Option<String> {
    let run = Command::new(tool)
        .args(args)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let out = tokio::time::timeout(Duration::from_millis(ms), run).await;
    let out = out.ok()?.ok()?;
    let text = || String::from_utf8_lossy(&out.stdout).into_owned();
    out.status.success().then(text)
}

async fn cwd_of(pid: &str) -> String {
    let found = if cfg!(target_os = "macos") {
        let out = probe(3000, "lsof", &["-a", "-d", "cwd", "-Fn", "-p", pid]).await;
        out.and_then(|o| Some(o.lines().find_map(|l| l.strip_prefix('n'))?.to_string()))
    } else {
        probe(3000, "readlink", &[&format!("/proc/{pid}/cwd")]).await
    };
    liteplus_server::launch_line::js_trim(&found.unwrap_or_default()).to_string()
}

fn announce(told: Vec<Told>) {
    for t in told {
        match t {
            Told::Updated(id) => crate::broadcast::now(&id),
            Told::Removed(id) => crate::broadcast::removed(&id),
        }
    }
}

/// Whether the process runs in a terminal Node still owns (its launches are not all Rust's yet).
async fn runs_under_node(pid: i64) -> bool {
    let root = NODE_PID.load(std::sync::atomic::Ordering::Relaxed);
    let table = probe(3000, "ps", &["-axo", "pid=,ppid="]).await;
    discovery::descends(&table.unwrap_or_default(), pid, i64::from(root))
}

async fn look_at(pid: i64) {
    let p = pid.to_string();
    let asked = ["args=", "tty=", "ppid="].map(|what| ["-o", what, "-p", p.as_str()]);
    let [a, t, pp] = &asked;
    let (args, tty, ppid) = tokio::join!(
        probe(3000, "ps", a),
        probe(3000, "ps", t),
        probe(3000, "ps", pp)
    );
    let (Some(args), Some(tty), Some(ppid)) = (args, tty, ppid) else {
        return;
    };
    let args = liteplus_server::launch_line::js_trim(&args);
    let tty = liteplus_server::launch_line::js_trim(&tty);
    if !discovery::is_interactive_claude(args) || ["", "??", "?"].contains(&tty) {
        return;
    }
    let owner = || discovery::pid_of(&ppid).and_then(crate::terminals::terminal_of_shell);
    let bound = STORE
        .lock()
        .is_ok_and(|s| s.matching.pid_to_session.contains_key(&pid));
    if bound && owner().is_none() {
        return;
    }
    if owner().is_none() && runs_under_node(pid).await {
        return;
    }
    let found = Found {
        pid,
        tty: tty.into(),
        cwd: cwd_of(&p).await,
        name: discovery::name_flag(args),
        model: discovery::model_flag(args),
    };
    let owner = owner();
    let told = STORE
        .lock()
        .map(|mut s| s.register_found(&found, owner.as_ref(), now_ms()));
    announce(told.unwrap_or_default());
}

async fn pass() {
    let Some(out) = probe(5000, "pgrep", &["-f", "claude"]).await else {
        return;
    };
    let mine = i64::from(std::process::id());
    let pids = STORE.lock().map(|s| s.untracked(&out, mine));
    for pid in pids.unwrap_or_default() {
        look_at(pid).await;
    }
}

pub fn start() {
    if !*crate::terminals::SWITCHED {
        return;
    }
    tokio::spawn(async {
        let mut every = tokio::time::interval(Duration::from_millis(discovery::SCAN_EVERY_MS));
        // A tick that falls due during a pass is skipped, as Node's guard does.
        every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        every.tick().await;
        loop {
            every.tick().await;
            pass().await;
            let told = STORE.lock().map(|mut s| s.reconcile_found());
            announce(told.unwrap_or_default());
        }
    });
}
