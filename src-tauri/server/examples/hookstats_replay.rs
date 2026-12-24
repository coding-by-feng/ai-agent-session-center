//! For the hook-stats comparison (`parity/hookstats-compare.mts`): one case per line, a list of
//! `["rec", hook, receivedAt, processingMs, now]`, `["snap", now]` and `["reset"]`; prints each snapshot.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::hook_stats::{event_name, latency, Stats};

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(ops)) = parse(&units(&line)) else {
            continue;
        };
        let n = |j: Option<&Json>| match j {
            Some(Json::Num(n)) => *n,
            _ => 0.0,
        };
        let mut s = Stats::default();
        let mut out = Vec::new();
        for op in &ops {
            let Json::Arr(a) = op else { continue };
            match a.first() {
                Some(Json::Str(k)) if *k == units("rec") => {
                    let Some(Json::Obj(hook)) = a.get(1) else {
                        continue;
                    };
                    let l = latency(hook, n(a.get(2)));
                    s.record(&event_name(hook), l, n(a.get(3)), n(a.get(4)));
                }
                Some(Json::Str(k)) if *k == units("snap") => out.push(s.snapshot(n(a.get(1)))),
                _ => s.reset(),
            }
        }
        println!("{}", String::from_utf16_lossy(&stringify(&Json::Arr(out))));
    }
}
