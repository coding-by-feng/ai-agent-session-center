//! Switched mode's hook stats: `hookStats.ts` as `processHookEvent` feeds it, `GET /api/hook-stats`,
//! `POST /api/hook-stats/reset`, and the `hook_stats` message, sent at most once a second (`broadcast`).
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Request, State};
use axum::response::Response;
use liteplus_jsjson::{Json, Object, stringify};
use liteplus_server::hook_stats::{Stats, event_name, latency};
use liteplus_server::session_store::Persist;

use crate::native::{apply_hook, json, now_ms};
use crate::original::{self, Original};

static STATS: LazyLock<Mutex<Stats>> = LazyLock::new(Default::default);

/// `HOOK_STATS_THROTTLE_MS`.
const EVERY_MS: f64 = 1000.0;

struct Throttle {
    last: f64,
    /// The latest message held back, with the stats of when it was made.
    pending: Option<String>,
    timer: bool,
}

static THROTTLE: Mutex<Throttle> = Mutex::new(Throttle {
    last: 0.0,
    pending: None,
    timer: false,
});

/// A hook that passed validation, applied to the store and counted. `received`: when it was read.
pub fn apply(hook: &Object, received: f64) -> Option<Persist> {
    let start = Instant::now();
    let persist = apply_hook(hook);
    let took = start.elapsed().as_millis() as f64;
    let told = STATS.lock().ok().and_then(|mut s| {
        s.record(&event_name(hook), latency(hook, received), took, now_ms());
        persist.as_ref().map(|_| s.snapshot(now_ms()))
    });
    if let Some(stats) = told.filter(|_| *crate::terminals::SWITCHED) {
        tell(&stats);
    }
    persist
}

fn tell(stats: &Json) {
    let body = String::from_utf16_lossy(&stringify(stats));
    let message = format!("{{\"type\":\"hook_stats\",\"stats\":{body}}}");
    let now = now_ms();
    let Ok(mut t) = THROTTLE.lock() else { return };
    if now - t.last >= EVERY_MS {
        t.last = now;
        drop(t);
        crate::hub::send_all(&message);
        return;
    }
    t.pending = Some(message);
    if t.timer {
        return;
    }
    t.timer = true;
    let wait = Duration::from_millis((EVERY_MS - (now - t.last)).max(0.0) as u64);
    drop(t);
    // A hook may arrive on the queue reader's own thread, outside any runtime.
    std::thread::spawn(move || {
        std::thread::sleep(wait);
        let held = THROTTLE.lock().ok().and_then(|mut t| {
            t.timer = false;
            let held = t.pending.take();
            if held.is_some() {
                t.last = now_ms();
            }
            held
        });
        if let Some(m) = held {
            crate::hub::send_all(&m);
        }
    });
}

fn mine(req: &Request) -> bool {
    *crate::terminals::SWITCHED && crate::local::is_plain_local(req)
}

/// `GET /api/hook-stats`.
pub async fn get_stats(State(node): State<Original>, req: Request) -> Response {
    let stats = STATS
        .lock()
        .ok()
        .filter(|_| mine(&req))
        .map(|s| s.snapshot(now_ms()));
    match stats {
        Some(s) => json(String::from_utf16_lossy(&stringify(&s))),
        None => original::proxy(State(node), req).await,
    }
}

/// `POST /api/hook-stats/reset`.
pub async fn reset(State(node): State<Original>, req: Request) -> Response {
    if !mine(&req) {
        return original::proxy(State(node), req).await;
    }
    if let Ok(mut s) = STATS.lock() {
        s.reset();
    }
    json("{\"ok\":true}".into())
}
