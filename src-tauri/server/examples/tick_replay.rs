//! For the auto-idle comparison: each stdin line is `{"now": ms, "ticks": [ms…], "sessions": {…}}`;
//! prints the sessions after one `Store::tick` per entry of `ticks`, and the announced ids.
use std::io::{BufRead, Write};

use liteplus_jsjson::{parse, stringify, units, Json, Object};
use liteplus_server::session_store::Store;

fn main() {
    let stdin = std::io::stdin();
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for line in stdin.lock().lines().map_while(Result::ok) {
        let Some(Json::Obj(input)) = parse(&units(&line)) else {
            continue;
        };
        let mut store = Store::default();
        if let Some(Json::Obj(sessions)) = input.get(&units("sessions")) {
            store.load(sessions);
        }
        let mut announced = Vec::new();
        if let Some(Json::Arr(ticks)) = input.get(&units("ticks")) {
            for t in ticks {
                if let Json::Num(now) = t {
                    let ids = store.tick(*now);
                    announced.push(Json::Arr(ids.into_iter().map(Json::Str).collect()));
                }
            }
        }
        let mut o = Object::default();
        o.set(units("sessions"), store.all());
        o.set(units("announced"), Json::Arr(announced));
        let _ = writeln!(
            out,
            "{}",
            String::from_utf16_lossy(&stringify(&Json::Obj(o)))
        );
    }
}
