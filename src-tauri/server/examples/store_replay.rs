//! Feeds hook lines (stdin, JSON per line) through `session_store` and prints `/api/sessions`
//! after each, one JSON line per event. Compared with the Node server by
//! `src-tauri/parity/store-compare.mjs`.
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::session_store::Store;

fn main() {
    let (mut store, mut out) = (Store::default(), std::io::stdout().lock());
    for (i, line) in std::io::stdin()
        .lock()
        .lines()
        .map_while(Result::ok)
        .enumerate()
    {
        if let Some(Json::Obj(hook)) = parse(&units(&line)) {
            store.handle(&hook, 1_796_000_000_000.0 + i as f64 * 1000.0);
        }
        let printed = String::from_utf16_lossy(&stringify(&store.all()));
        if writeln!(out, "{printed}").is_err() {
            return;
        }
    }
}
