//! For the remote-launch comparison: each stdin line is `{config, chunks, id, now}`; prints what is
//! spawned and what is typed, when, on a clock that starts at the launch.
use liteplus_jsjson::{parse, stringify, units, Json, Object};
use liteplus_server::launch_kinds as kinds;
use liteplus_server::launch_line::{append_session_name, apply_claude_launch_flags};
use liteplus_server::pty::launch_env;
use liteplus_server::ssh::{self, Login, PasswordWatch, ReadyWatch};

fn text(o: &Object, k: &str) -> Option<String> {
    match o.get(&units(k)) {
        Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    }
}
fn num(o: &Object, k: &str) -> f64 {
    match o.get(&units(k)) {
        Some(Json::Num(n)) => *n,
        _ => 0.0,
    }
}
fn js(t: &str) -> Json {
    Json::Str(units(t))
}

fn main() {
    let home = std::env::var("HOME").unwrap_or_default();
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Obj(case)) = parse(&units(&line)) else {
            continue;
        };
        let (Some(Json::Obj(c)), Some(Json::Arr(chunks))) =
            (case.get(&units("config")), case.get(&units("chunks")))
        else {
            continue;
        };
        let id = text(&case, "id").unwrap_or_default();
        let login = Login {
            host: text(c, "host").unwrap_or_default(),
            port: num(c, "port"),
            username: text(c, "username").unwrap_or_default(),
            auth_method: text(c, "authMethod").unwrap_or_default(),
            key_path: text(c, "privateKeyPath"),
        };
        let dir = text(c, "workingDir").unwrap_or_else(|| "~".into());
        let work_dir = match dir.strip_prefix('~') {
            Some(rest) => format!("{home}{rest}"),
            None => dir,
        };
        let command = apply_claude_launch_flags(
            &append_session_name(
                text(c, "command").as_deref().unwrap_or("claude"),
                text(c, "sessionTitle").as_deref(),
            ),
            text(c, "model").as_deref(),
            text(c, "effortLevel").as_deref(),
        );
        let command = kinds::strip_central(&command);
        let key = text(c, "apiKey").filter(|k| !k.is_empty());
        let key = key.as_deref().map(|k| (kinds::api_key_env(&command), k));
        let line = (text(c, "command").as_deref() != Some("")).then(|| {
            ssh::launch_line(
                &command,
                &id,
                &work_dir,
                text(c, "tmuxSession").as_deref(),
                matches!(c.get(&units("useTmux")), Some(Json::Bool(true))),
                key,
                num(&case, "now") as u64,
            )
        });
        let password = text(c, "password").filter(|p| !p.is_empty());
        let mut watch = password.is_some().then(PasswordWatch::default);
        let mut ready = Some(ReadyWatch::default());
        let (mut clock, mut typed, mut due) = (0u64, Vec::new(), None::<u64>);
        // Everything due up to `to`: the quiet check, the fallback.
        let settle = |to: u64,
                      ready: &mut Option<ReadyWatch>,
                      due: &mut Option<u64>,
                      typed: &mut Vec<(u64, u8, String)>| {
            let at_prompt = due.filter(|d| *d <= to.min(ssh::READY_TIMEOUT_MS));
            if let (Some(d), Some(r)) = (at_prompt, ready.as_ref()) {
                *due = None;
                if r.at_prompt() {
                    *ready = None;
                    typed.extend(line.iter().map(|l| (d, 1, format!("{l}\r"))));
                }
            }
            if ready.is_some() && to >= ssh::READY_TIMEOUT_MS {
                *ready = None;
                typed.extend(
                    line.iter()
                        .map(|l| (ssh::READY_TIMEOUT_MS, 1, format!("{l}\r"))),
                );
            }
        };
        for chunk in chunks {
            let Json::Obj(chunk) = chunk else { continue };
            clock += num(chunk, "after") as u64;
            settle(clock, &mut ready, &mut due, &mut typed);
            let data = text(chunk, "data").unwrap_or_default();
            if let (Some(w), Some(p)) = (watch.as_mut(), &password) {
                if clock < ssh::PASSWORD_WATCH_MS && w.feed(&data) {
                    typed.push((clock + ssh::PASSWORD_DELAY_MS, 0, format!("{p}\r")));
                }
            }
            if let Some(r) = ready.as_mut() {
                r.feed(&data);
                due = Some(clock + ssh::READY_QUIET_MS);
            }
        }
        settle(clock + 11_000, &mut ready, &mut due, &mut typed);
        typed.sort_by_key(|(at, _, _)| *at);
        let env = launch_env(std::env::vars(), &id, None, false);
        let var = |k: &str| {
            env.iter()
                .find(|(n, _)| n == k)
                .map_or(Json::Null, |(_, v)| js(v))
        };
        let mut out = Object::default();
        for (k, v) in [
            ("shell", js("ssh")),
            (
                "args",
                Json::Arr(ssh::args(&login, &home).iter().map(|a| js(a)).collect()),
            ),
            ("cwd", js(&home)),
            ("level", var("AASC_HOOK_LEVEL")),
            ("token", var("AASC_MCP_TOKEN")),
            (
                "typed",
                Json::Arr(
                    typed
                        .iter()
                        .map(|(at, _, t)| Json::Arr(vec![Json::Num(*at as f64), js(t)]))
                        .collect(),
                ),
            ),
        ] {
            out.set(units(k), v);
        }
        println!("{}", String::from_utf16_lossy(&stringify(&Json::Obj(out))));
    }
}
