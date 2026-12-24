//! For the launch-line comparison: each stdin line is `[line, add, remove, model, effort, id, help]`; prints what
//! `launch_kinds.rs` and `launch_line.rs` make of it.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::launch_kinds as k;
use liteplus_server::launch_line as ll;
use liteplus_server::session_store::agent_kind_of_command;

fn main() {
    for input in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(a)) = parse(&units(&input)) else {
            continue;
        };
        let text = |i: usize| match a.get(i) {
            Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
            _ => None,
        };
        let flags = |i: usize| match a.get(i) {
            Some(Json::Arr(f)) => [f[0] == Json::Bool(true), f[1] == Json::Bool(true)],
            _ => [false; 2],
        };
        let line = text(0).unwrap_or_default();
        let (model, effort) = (text(3), text(4));
        let (model, effort) = (model.as_deref(), effort.as_deref());
        let (id, help) = (text(5).unwrap_or_default(), text(6).unwrap_or_default());
        let j = |t: String| Json::Str(units(&t));
        let opt = |t: Option<String>| t.map_or(Json::Null, j);
        let out = Json::Arr(vec![
            j(k::apply_codex_flags(&line, flags(1), flags(2))),
            j(k::strip_codex_flags(&line)),
            Json::Bool(k::has_codex_launch(&line)),
            Json::Bool(k::help_advertises(&help, k::CODEX_FLAGS[0])),
            Json::Bool(k::help_advertises(&help, k::CODEX_FLAGS[1])),
            j(k::with_opencode_standalone(&line)),
            j(k::extra_agent_fresh("opencode", &line)),
            j(k::extra_agent_fresh("antigravity", &line)),
            opt(k::extra_agent_resume("opencode", &id, &line)),
            opt(k::extra_agent_resume("antigravity", &id, &line)),
            j(k::strip_central(&line)),
            j(ll::apply_status_line_tap(&line)),
            j(ll::replace_launch_flags(&line, model, effort)),
            j(ll::apply_claude_launch_flags(&line, model, effort)),
            opt(agent_kind_of_command(&line).map(String::from)),
            j(k::api_key_env(&line).into()),
        ]);
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
