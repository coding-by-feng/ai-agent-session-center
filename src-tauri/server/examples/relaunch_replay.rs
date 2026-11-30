//! For the relaunch-line comparison: each stdin line is `{card, id}`; prints `[resume, reconnect]`.
use liteplus_jsjson::{parse, stringify, units, Json, Object};
use liteplus_server::launch_line::append_session_name;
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
        let j = |t: Option<String>| t.map_or(Json::Null, |t| Json::Str(units(&t)));
        let out = Json::Arr(vec![
            j(relaunch::resume_line(
                card,
                &String::from_utf16_lossy(id),
                &home,
            )),
            j(relaunch::reconnect_line(card, &home)),
            Json::Str(units(&relaunch::resumable_id(card))),
            j(str_of(card, "startupCommand")
                .filter(|c| !c.is_empty())
                .map(|c| append_session_name(&c, str_of(card, "title").as_deref()))),
            j(relaunch::fork_line(
                card,
                &relaunch::resumable_id(card),
                &relaunch::copy_title("Fork", card),
            )),
            j(relaunch::clone_line(
                card,
                &relaunch::copy_title("Clone", card),
            )),
        ]);
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
