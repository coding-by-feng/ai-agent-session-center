//! Switched mode's model lists (`claudeModelCatalog.ts`, `codexModelCatalog.ts`): `GET /api/claude/models` asks the
//! installed `claude` for its `/model` rows (cached 30 min), `GET /api/codex/models` asks `codex app-server` (5 min).
//! One probe at a time per CLI: callers that arrive meanwhile get its answer. A failed probe gives the last list,
//! marked stale, or a 503.
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Request, State};
use axum::http::{HeaderValue, header};
use axum::response::Response;
use liteplus_jsjson::{Json, stringify};
use liteplus_server::model_catalog::{self as rules, Step};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::OnceCell;

use crate::native::{json, now_ms};
use crate::original::{self, Original};

#[derive(Clone, Copy, PartialEq)]
enum Cli {
    Claude,
    Codex,
}

impl Cli {
    fn ttl(self) -> f64 {
        match self {
            Cli::Claude => rules::CLAUDE_TTL_MS,
            Cli::Codex => rules::CODEX_TTL_MS,
        }
    }

    fn timeout(self) -> Duration {
        Duration::from_millis(match self {
            Cli::Claude => rules::CLAUDE_TIMEOUT_MS,
            Cli::Codex => rules::CODEX_TIMEOUT_MS,
        })
    }

    /// The `source` of a fresh answer.
    fn source(self) -> &'static str {
        match self {
            Cli::Claude => "claude-cli",
            Cli::Codex => "codex-app-server",
        }
    }

    fn unavailable(self) -> &'static str {
        match self {
            Cli::Claude => "{\"error\":\"Claude model catalog unavailable\"}",
            Cli::Codex => "{\"error\":\"Codex model catalog unavailable\"}",
        }
    }
}

type Answer = Result<Json, String>;

#[derive(Default)]
struct Catalog {
    /// The last list and when it was read.
    cached: Option<(Vec<Json>, f64)>,
    /// The probe running now, shared by every caller that arrives before it ends.
    in_flight: Option<Arc<OnceCell<Answer>>>,
}

static CLAUDE: Mutex<Catalog> = Mutex::new(Catalog {
    cached: None,
    in_flight: None,
});
static CODEX: Mutex<Catalog> = Mutex::new(Catalog {
    cached: None,
    in_flight: None,
});

fn of(cli: Cli) -> &'static Mutex<Catalog> {
    match cli {
        Cli::Claude => &CLAUDE,
        Cli::Codex => &CODEX,
    }
}

/// `getClaudeModelCatalog` / `getCodexModelCatalog`.
async fn catalog(cli: Cli) -> Answer {
    let cell = {
        let Ok(mut c) = of(cli).lock() else {
            return Err("catalog lock".into());
        };
        if let Some((models, at)) = &c.cached
            && now_ms() - at < cli.ttl()
        {
            return Ok(rules::catalog(models, *at, "memory-cache", false));
        }
        c.in_flight
            .get_or_insert_with(|| Arc::new(OnceCell::new()))
            .clone()
    };
    cell.get_or_init(|| refresh(cli)).await.clone()
}

async fn refresh(cli: Cli) -> Answer {
    let asked = probe(cli).await;
    let Ok(mut c) = of(cli).lock() else {
        return Err("catalog lock".into());
    };
    c.in_flight = None;
    match asked {
        Ok(models) => {
            let at = now_ms();
            let answer = rules::catalog(&models, at, cli.source(), false);
            c.cached = Some((models, at));
            Ok(answer)
        }
        Err(why) => match &c.cached {
            Some((models, at)) => Ok(rules::catalog(models, *at, "stale-memory-cache", true)),
            None => Err(why),
        },
    }
}

/// A login shell starts the CLI, as a terminal would find it (packaged apps inherit a minimal PATH).
fn command(cli: Cli) -> Command {
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/bin/sh".into());
    let mut c = Command::new(shell);
    match cli {
        Cli::Claude => {
            c.args(["-lc", &rules::claude_probe_line()]);
            // `os.tmpdir()`, and no Claude session markers: the probe must never become a dashboard card.
            let tmp = std::env::var("TMPDIR")
                .ok()
                .filter(|t| !t.is_empty())
                .map(|t| t.trim_end_matches('/').to_string())
                .unwrap_or_else(|| "/tmp".into());
            c.current_dir(tmp);
            for key in liteplus_server::pty::STRIPPED_ENV {
                c.env_remove(key);
            }
        }
        Cli::Codex => {
            c.args(["-lc", "exec codex app-server"]);
        }
    }
    c.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    c
}

/// `queryClaudeCli` / `queryCodexAppServer`: the list, or why there is none (logged).
async fn probe(cli: Cli) -> Result<Vec<Json>, String> {
    let mut child = command(cli).spawn().map_err(|e| e.to_string())?;
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err("no pipes".into());
    };
    let talk = async {
        let first = match cli {
            Cli::Claude => rules::claude_request(),
            Cli::Codex => rules::codex_request(),
        };
        stdin
            .write_all(format!("{first}\n").as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        let mut lines = BufReader::new(stdout).split(b'\n');
        while let Ok(Some(bytes)) = lines.next_segment().await {
            let text = String::from_utf8_lossy(&bytes).into_owned();
            for part in rules::readline_parts(&text) {
                let step = match cli {
                    Cli::Claude => rules::claude_line(part),
                    Cli::Codex => rules::codex_line(part),
                };
                match step {
                    Step::Ignore => {}
                    Step::Send(out) => {
                        for line in out {
                            stdin
                                .write_all(format!("{line}\n").as_bytes())
                                .await
                                .map_err(|e| e.to_string())?;
                        }
                    }
                    Step::Done(answer) => return answer,
                }
            }
        }
        Err(match cli {
            Cli::Claude => "claude exited before initialize answered".to_string(),
            Cli::Codex => "Codex app-server exited before model/list completed".to_string(),
        })
    };
    let answer = match tokio::time::timeout(cli.timeout(), talk).await {
        Ok(answer) => answer,
        Err(_) => Err(format!(
            "model catalog timed out after {}ms",
            cli.timeout().as_millis()
        )),
    };
    let _ = child.start_kill();
    let _ = child.wait().await;
    answer
}

fn mine(req: &Request) -> bool {
    *crate::terminals::SWITCHED && crate::local::is_plain_local(req)
}

async fn answer(cli: Cli, node: Original, req: Request) -> Response {
    if !mine(&req) {
        return original::proxy(State(node), req).await;
    }
    let mut res = match catalog(cli).await {
        Ok(c) => json(String::from_utf16_lossy(&stringify(&c))),
        Err(why) => {
            let what = match cli {
                Cli::Claude => "Claude",
                Cli::Codex => "Codex",
            };
            eprintln!("[api] {what} model catalog failed: {why}");
            crate::closing::error(503, cli.unavailable())
        }
    };
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

/// `GET /api/claude/models`.
pub async fn claude(State(node): State<Original>, req: Request) -> Response {
    answer(Cli::Claude, node, req).await
}

/// `GET /api/codex/models`.
pub async fn codex(State(node): State<Original>, req: Request) -> Response {
    answer(Cli::Codex, node, req).await
}
