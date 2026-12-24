//! For the Codex-ready comparison (`parity/ready-compare.mts`): `[screen, config, program, chunks]` per line.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::codex_ready as ready;

fn main() {
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default());
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(a)) = parse(&units(&line)) else {
            continue;
        };
        let text = |j: Option<&Json>| match j {
            Some(Json::Str(t)) => String::from_utf16_lossy(t),
            _ => String::new(),
        };
        let mut seen = String::new();
        if let Some(Json::Arr(parts)) = a.get(3) {
            for part in parts {
                ready::keep(&mut seen, &text(Some(part)));
            }
        }
        let mut folders = ready::trusted_folders(&text(a.get(1)));
        folders.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        let folders = folders.iter().map(|f| Json::Str(units(f))).collect();
        let out = Json::Arr(vec![
            Json::Bool(ready::shows_input(&text(a.first()))),
            Json::Arr(folders),
            Json::Bool(ready::is_agent_process(&text(a.get(2)), &home)),
            Json::Str(units(&seen)),
        ]);
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
