//! `hookStats.ts`: each event type's count, delivery latency and processing time, kept in memory.
use std::collections::VecDeque;

use liteplus_jsjson::{number_to_string, units, Json, Object};

use crate::notes::js_number;

/// `ROLLING_WINDOW`: the samples kept per event type.
const ROLLING_WINDOW: usize = 200;
/// `RATE_WINDOW_MS`: hooks a minute.
const RATE_WINDOW_MS: f64 = 60_000.0;

#[derive(Default)]
struct Bucket {
    count: f64,
    latencies: VecDeque<f64>,
    processing: VecDeque<f64>,
    timestamps: VecDeque<f64>,
}

#[derive(Default)]
pub struct Stats {
    total: f64,
    recent: VecDeque<f64>,
    /// In the order each type was first seen, as a JS object keeps (no event name looks like an index).
    events: Vec<(String, Bucket)>,
}

/// Drops the times more than a minute before `now`, from the front, as Node's `shift` loop does.
fn trim(times: &mut VecDeque<f64>, now: f64) {
    while times.front().is_some_and(|t| now - t > RATE_WINDOW_MS) {
        times.pop_front();
    }
}

fn keep(samples: &mut VecDeque<f64>, value: f64) {
    samples.push_back(value);
    if samples.len() > ROLLING_WINDOW {
        samples.pop_front();
    }
}

/// JS `Math.round`: ties go up.
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

fn num(n: f64) -> Json {
    Json::Num(n)
}

/// `calcStats`.
fn timing(samples: &VecDeque<f64>) -> Json {
    let mut o = Object::default();
    let mut sorted: Vec<f64> = samples.iter().copied().collect();
    sorted.sort_by(f64::total_cmp);
    let (avg, min, max, p95) = match (sorted.first(), sorted.last()) {
        (Some(&min), Some(&max)) => {
            let sum = sorted.iter().fold(0.0, |a, b| a + b);
            let p95 = sorted[(sorted.len() as f64 * 0.95).floor() as usize];
            (js_round(sum / sorted.len() as f64), min, max, p95)
        }
        _ => (0.0, 0.0, 0.0, 0.0),
    };
    for (k, v) in [("avg", avg), ("min", min), ("max", max), ("p95", p95)] {
        o.set(units(k), num(v));
    }
    Json::Obj(o)
}

impl Stats {
    /// `recordHook`.
    pub fn record(&mut self, event: &str, latency: Option<f64>, processing: f64, now: f64) {
        self.total += 1.0;
        self.recent.push_back(now);
        trim(&mut self.recent, now);
        let at = match self.events.iter().position(|(e, _)| e == event) {
            Some(at) => at,
            None => {
                self.events.push((event.to_string(), Bucket::default()));
                self.events.len() - 1
            }
        };
        let b = &mut self.events[at].1;
        b.count += 1.0;
        b.timestamps.push_back(now);
        if let Some(l) = latency.filter(|l| *l >= 0.0) {
            keep(&mut b.latencies, l);
        }
        keep(&mut b.processing, processing);
        trim(&mut b.timestamps, now);
    }

    /// `getStats`.
    pub fn snapshot(&self, now: f64) -> Json {
        let in_window =
            |times: &VecDeque<f64>| times.iter().filter(|t| now - **t < RATE_WINDOW_MS).count();
        let mut events = Object::default();
        for (name, b) in &self.events {
            let mut e = Object::default();
            e.set(units("count"), num(b.count));
            e.set(units("rate"), num(in_window(&b.timestamps) as f64));
            e.set(units("latency"), timing(&b.latencies));
            e.set(units("processing"), timing(&b.processing));
            events.set(units(name), Json::Obj(e));
        }
        let mut o = Object::default();
        o.set(units("totalHooks"), num(self.total));
        o.set(units("hooksPerMin"), num(in_window(&self.recent) as f64));
        o.set(units("events"), Json::Obj(events));
        o.set(units("sampledAt"), num(now));
        Json::Obj(o)
    }

    /// `resetStats`.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

/// `String(v)` for a JSON value, as `Number` reads an array through it.
fn js_text(v: &Json) -> String {
    match v {
        Json::Null => "null".into(),
        Json::Bool(b) => b.to_string(),
        Json::Num(n) => number_to_string(*n),
        Json::Str(t) => String::from_utf16_lossy(t),
        Json::Arr(a) => a
            .iter()
            .map(|x| match x {
                Json::Null => String::new(),
                x => js_text(x),
            })
            .collect::<Vec<_>>()
            .join(","),
        Json::Obj(_) => "[object Object]".into(),
    }
}

/// The hook's type as the stats name it: `hook_event_name || 'unknown'`.
pub fn event_name(hook: &Object) -> String {
    match hook.get(&units("hook_event_name")) {
        Some(Json::Str(t)) if !t.is_empty() => String::from_utf16_lossy(t),
        Some(v) if truthy(v) => js_text(v),
        _ => "unknown".into(),
    }
}

fn truthy(v: &Json) -> bool {
    match v {
        Json::Null => false,
        Json::Bool(b) => *b,
        Json::Num(n) => *n != 0.0 && !n.is_nan(),
        Json::Str(t) => !t.is_empty(),
        Json::Arr(_) | Json::Obj(_) => true,
    }
}

/// The delivery latency: `receivedAt - hook_sent_at`, never below 0; none without a (truthy) send time.
/// A value that is no number gives NaN, which the stats then skip, as Node's do.
pub fn latency(hook: &Object, received: f64) -> Option<f64> {
    let sent = hook.get(&units("hook_sent_at")).filter(|v| truthy(v))?;
    let sent = match sent {
        Json::Num(n) => *n,
        Json::Bool(b) => f64::from(u8::from(*b)),
        v => js_number(&js_text(v)),
    };
    let l = received - sent;
    Some(if l < 0.0 { 0.0 } else { l })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(j: &Json) -> String {
        String::from_utf16_lossy(&liteplus_jsjson::stringify(j))
    }

    #[test]
    fn counts_rates_and_the_rolling_window() {
        let mut s = Stats::default();
        for i in 0..205 {
            s.record("Stop", Some(f64::from(i)), 1.0, 1000.0);
        }
        s.record("PreToolUse", None, 3.0, 70_000.0);
        let t = text(&s.snapshot(70_000.0));
        assert!(t.starts_with(
            "{\"totalHooks\":206,\"hooksPerMin\":1,\"events\":{\"Stop\":{\"count\":205,\"rate\":0,"
        ));
        // The last 200 latencies, 5..=204: avg 104.5 rounds up, p95 = sorted[190] = 195.
        assert!(t.contains("\"latency\":{\"avg\":105,\"min\":5,\"max\":204,\"p95\":195}"));
        assert!(t.contains("\"PreToolUse\":{\"count\":1,\"rate\":1,\"latency\":{\"avg\":0,\"min\":0,\"max\":0,\"p95\":0}"));
        s.reset();
        assert_eq!(
            text(&s.snapshot(5.0)),
            "{\"totalHooks\":0,\"hooksPerMin\":0,\"events\":{},\"sampledAt\":5}"
        );
    }

    #[test]
    fn latency_reads_the_send_time_as_js_does() {
        let hook =
            |v: &str| match liteplus_jsjson::parse(&units(&format!("{{\"hook_sent_at\":{v}}}"))) {
                Some(Json::Obj(o)) => o,
                _ => unreachable!(),
            };
        assert_eq!(latency(&hook("900"), 1000.0), Some(100.0));
        assert_eq!(latency(&hook("2000"), 1000.0), Some(0.0));
        assert_eq!(latency(&hook("0"), 1000.0), None);
        assert_eq!(latency(&hook("\"\""), 1000.0), None);
        assert_eq!(latency(&hook("\" 900 \""), 1000.0), Some(100.0));
        assert_eq!(latency(&hook("[900]"), 1000.0), Some(100.0));
        assert_eq!(
            latency(&hook("[true]"), 1000.0).map(f64::is_nan),
            Some(true)
        );
        assert_eq!(latency(&hook("true"), 1000.0), Some(999.0));
        assert_eq!(latency(&hook("{}"), 1000.0).map(f64::is_nan), Some(true));
        assert_eq!(js_round(0.499_999_999_999_999_94), 0.0);
        assert_eq!(js_round(2.5), 3.0);
    }
}
