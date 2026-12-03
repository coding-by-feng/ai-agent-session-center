//! For the folder picker comparison (`parity/folders-compare.mts`): one `[requested, home, limit]` per line, the
//! listing (or null) back; a limit of null is the route's own answer (length cap, 500).
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::folders::{answer, list_folders};

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(c)) = parse(&units(&line)) else {
            println!("null");
            continue;
        };
        let text = |i: usize| match c.get(i) {
            Some(Json::Str(t)) => String::from_utf16_lossy(t),
            _ => String::new(),
        };
        let got = match c.get(2) {
            Some(Json::Num(n)) => list_folders(&text(0), &text(1), *n as usize),
            _ => answer(&text(0), &text(1)),
        };
        println!(
            "{}",
            String::from_utf16_lossy(&stringify(&got.unwrap_or(Json::Null)))
        );
    }
}
