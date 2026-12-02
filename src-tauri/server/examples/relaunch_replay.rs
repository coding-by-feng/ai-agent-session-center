//! For the relaunch-line comparison: each stdin line is `{card, id}`; prints `[resume, reconnect]`.
use liteplus_jsjson::{parse, stringify, units, Json, Object};
use liteplus_server::launch_kinds::strip_central;
use liteplus_server::launch_line::{append_session_name, edited_start};
use liteplus_server::relaunch;

fn str_of(o: &Object, k: &str) -> Option<String> {
    match o.get(&units(k)) {
        Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    }
}

fn main() {
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default());
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Obj(o)) = parse(&units(&line)) else {
            continue;
        };
        let (Some(Json::Obj(card)), Some(Json::Str(id))) =
            (o.get(&units("card")), o.get(&units("id")))
        else {
            continue;
        };
        let id = String::from_utf16_lossy(id);
        let j = |t: String| Json::Str(units(&t));
        let own = relaunch::resumable_id(card);
        let startup = str_of(card, "startupCommand").filter(|c| !c.is_empty());
        let login = match card.get(&units("sshConfig")) {
            Some(Json::Obj(o)) => str_of(o, "command"),
            _ => None,
        };
        let lines = [
            str_of(card, "startupCommand"),
            str_of(card, "sshCommand"),
            login,
        ];
        let lines: Vec<_> = (lines.iter().map(|l| l.as_deref().map(strip_central)))
            .chain(lines.iter().cloned())
            .collect();
        let out = Json::Arr(vec![
            j(relaunch::resume_line(card, &id, &home)),
            j(relaunch::reconnect_line(card, &home)),
            j(own.clone()),
            startup.map_or(Json::Null, |c| {
                let title = str_of(card, "title");
                j(edited_start(&c, title.as_deref(), |c| {
                    append_session_name(c, title.as_deref())
                }))
            }),
            j(relaunch::fork_line(
                card,
                &own,
                &relaunch::copy_title("Fork", card),
            )),
            j(relaunch::clone_line(
                card,
                &relaunch::copy_title("Clone", card),
            )),
            Json::Bool(relaunch::no_resumable_id(card, &id)),
            Json::Bool(relaunch::forkable(card)),
            Json::Arr(
                lines
                    .iter()
                    .map(|l| Json::Bool(l.as_deref().is_some_and(relaunch::starts_as_given)))
                    .chain(
                        lines
                            .iter()
                            .map(|l| Json::Bool(l.as_deref().is_some_and(relaunch::is_held))),
                    )
                    .collect(),
            ),
        ]);
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
