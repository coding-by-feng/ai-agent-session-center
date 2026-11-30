//! JS bindings for `server/`: generated from the signatures in `port.rs` by rust-anything.
//! Regenerate with `rust-anything refresh` after changing them.

use napi_derive::napi;

pub mod js;
pub mod port;
pub mod wire;

#[allow(unused_imports)]
use serde_json::Value;

fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    payload
        .downcast_ref::<&str>()
        .map(|s| (*s).to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown panic".into())
}

#[allow(dead_code)]
fn run<T>(f: impl FnOnce() -> Result<T, String>) -> napi::Result<T> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(result) => result.map_err(napi::Error::from_reason),
        Err(payload) => Err(napi::Error::from_reason(format!(
            "Rust panic: {}",
            panic_message(&*payload)
        ))),
    }
}

/// `toEpochMs`.
#[napi(js_name = "toEpochMs")]
pub fn to_epoch_ms(value: String) -> napi::Result<Option<f64>> {
    run(move || {
        let value = crate::js::from_json(&value)?;
        let out = port::to_epoch_ms(value)?;
        Ok(out)
    })
}

/// `toPercent`.
#[napi(js_name = "toPercent")]
pub fn to_percent(value: String) -> napi::Result<Option<f64>> {
    run(move || {
        let value = crate::js::from_json(&value)?;
        let out = port::to_percent(value)?;
        Ok(out)
    })
}

/// `parseCodexLine`.
#[napi(js_name = "parseCodexLine")]
pub fn parse_codex_line(line: String, fallback_as_of: Option<f64>) -> napi::Result<String> {
    run(move || {
        let out = port::parse_codex_line(line, fallback_as_of)?;
        crate::js::to_json(&out)
    })
}

/// `latestCodexUsage`.
#[napi(js_name = "latestCodexUsage")]
pub fn latest_codex_usage(text: String, fallback_as_of: Option<f64>) -> napi::Result<String> {
    run(move || {
        let out = port::latest_codex_usage(text, fallback_as_of)?;
        crate::js::to_json(&out)
    })
}

/// `parseClaudeSnapshot`.
#[napi(js_name = "parseClaudeSnapshot")]
pub fn parse_claude_snapshot(raw: String) -> napi::Result<String> {
    run(move || {
        let out = port::parse_claude_snapshot(raw)?;
        crate::js::to_json(&out)
    })
}

/// `sameInstance`.
#[napi(js_name = "sameInstance")]
pub fn same_instance(a: String, b: String) -> napi::Result<bool> {
    run(move || {
        let a = crate::js::from_json(&a)?;
        let b = crate::js::from_json(&b)?;
        let out = port::same_instance(a, b)?;
        Ok(out)
    })
}

/// `mergeWithEarlyResets`.
#[napi(js_name = "mergeWithEarlyResets")]
pub fn merge_with_early_resets(
    observations: String,
    known: String,
    marks: String,
) -> napi::Result<String> {
    run(move || {
        let observations = crate::js::from_json(&observations)?;
        let known = crate::js::from_json(&known)?;
        let marks = crate::js::from_json(&marks)?;
        let out = port::merge_with_early_resets(observations, known, marks)?;
        crate::js::to_json(&out)
    })
}

/// `mergeObservations`.
#[napi(js_name = "mergeObservations")]
pub fn merge_observations(observations: String, known: String) -> napi::Result<String> {
    run(move || {
        let observations = crate::js::from_json(&observations)?;
        let known = crate::js::from_json(&known)?;
        let out = port::merge_observations(observations, known)?;
        crate::js::to_json(&out)
    })
}

/// `sanitizeObservation`.
#[napi(js_name = "sanitizeObservation")]
pub fn sanitize_observation(usage: String, now: f64) -> napi::Result<String> {
    run(move || {
        let usage = crate::js::from_json(&usage)?;
        let out = port::sanitize_observation(usage, now)?;
        crate::js::to_json(&out)
    })
}

/// `sameNumbers`.
#[napi(js_name = "sameNumbers")]
pub fn same_numbers(a: String, b: String) -> napi::Result<bool> {
    run(move || {
        let a = crate::js::from_json(&a)?;
        let b = crate::js::from_json(&b)?;
        let out = port::same_numbers(a, b)?;
        Ok(out)
    })
}

/// `planCliOf`.
#[napi(js_name = "planCliOf")]
pub fn plan_cli_of(session: String) -> napi::Result<Option<String>> {
    run(move || {
        let session = crate::js::from_json(&session)?;
        let out = port::plan_cli_of(session)?;
        Ok(out)
    })
}

// ---- the binary wire ------------------------------------------------------------------------

type WireBuffers = (
    napi::bindgen_prelude::Uint8Array,
    napi::bindgen_prelude::Uint8Array,
    napi::bindgen_prelude::Uint32Array,
);

thread_local! {
    static WIRE: std::cell::RefCell<Option<WireBuffers>> = const { std::cell::RefCell::new(None) };
    static PENDING: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
    static SCRATCH: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Registers the argument, result and argument-length buffers `index.cjs` uses.
#[napi(js_name = "rustAnythingWireInit")]
pub fn rust_anything_wire_init(
    input: napi::bindgen_prelude::Uint8Array,
    output: napi::bindgen_prelude::Uint8Array,
    len: napi::bindgen_prelude::Uint32Array,
) {
    WIRE.with(|w| *w.borrow_mut() = Some((input, output, len)));
}

/// Copies a result that did not fit into the (now larger) result buffer.
#[napi(js_name = "rustAnythingWireFlush")]
pub fn rust_anything_wire_flush() -> f64 {
    let bytes = PENDING.with(|p| std::mem::take(&mut *p.borrow_mut()));
    WIRE.with(|w| {
        let mut w = w.borrow_mut();
        let Some((_, output, _)) = w.as_mut() else {
            return -1.0;
        };
        // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
        let out = unsafe { output.as_mut() };
        let n = bytes.len().min(out.len());
        out[..n].copy_from_slice(&bytes[..n]);
        n as f64
    })
}

/// Reads the argument bytes (`wLen[0]` of them), runs `f`, and writes its result; a negative
/// return is the size of a result that did not fit, kept for `rustAnythingWireFlush`.
fn wire_io(
    f: impl FnOnce(&mut wire::Reader, &mut wire::Writer) -> Result<(), String>,
) -> napi::Result<f64> {
    WIRE.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some((input, output, len)) = guard.as_mut() else {
            return Err(napi::Error::from_reason(
                "rust-anything: the wire buffers are not registered",
            ));
        };
        let len = (len.first().copied().unwrap_or(0) as usize).min(input.len());
        let mut w = wire::Writer(SCRATCH.with(|s| std::mem::take(&mut *s.borrow_mut())));
        w.0.clear();
        let result = run(|| f(&mut wire::Reader::new(&input[..len]), &mut w));
        let keep = |w: wire::Writer| SCRATCH.with(|s| *s.borrow_mut() = w.0);
        match result {
            // A result of another shape than the TS type: JS runs the call through JSON.
            Err(e) if e.reason.starts_with(wire::MISMATCH) => {
                keep(w);
                return Ok(f64::NAN);
            }
            Err(e) => {
                keep(w);
                let mut m = wire::Writer::default();
                m.string16(&e.reason);
                // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
                let out = unsafe { output.as_mut() };
                if m.0.len() > out.len() {
                    return Err(e);
                }
                out[..m.0.len()].copy_from_slice(&m.0);
                return Ok(f64::INFINITY);
            }
            Ok(()) => {}
        }
        // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
        let out = unsafe { output.as_mut() };
        let n = w.0.len();
        if n > out.len() {
            PENDING.with(|p| *p.borrow_mut() = w.0);
            return Ok(-(n as f64));
        }
        out[..n].copy_from_slice(&w.0);
        keep(w);
        Ok(n as f64)
    })
}

static S_TO_EPOCH_MS_0: wire::Schema = wire::Schema::Dyn;

/// `toEpochMs` over the binary wire.
#[napi(js_name = "toEpochMsWire")]
pub fn to_epoch_ms_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let value: serde_json::Value = wire::read_value(r, &S_TO_EPOCH_MS_0)?;
        let out = &port::to_epoch_ms(value)?;
        match out {
            Some(x0) => {
                w.tag(1);
                w.f64(*x0);
            }
            None => w.tag(2),
        }
        Ok(())
    })
}

static S_TO_PERCENT_0: wire::Schema = wire::Schema::Dyn;

/// `toPercent` over the binary wire.
#[napi(js_name = "toPercentWire")]
pub fn to_percent_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let value: serde_json::Value = wire::read_value(r, &S_TO_PERCENT_0)?;
        let out = &port::to_percent(value)?;
        match out {
            Some(x0) => {
                w.tag(1);
                w.f64(*x0);
            }
            None => w.tag(2),
        }
        Ok(())
    })
}

static S_PARSE_CODEX_LINE_OUT: wire::Schema = wire::Schema::OptJs(&wire::Schema::Obj(&[
    ("cli", wire::Schema::Str16),
    (
        "windows",
        wire::Schema::List(&wire::Schema::Obj(&[
            ("minutes", wire::Schema::Num),
            ("usedPercent", wire::Schema::Num),
            ("resetsAt", wire::Schema::OptJs(&wire::Schema::Num)),
        ])),
    ),
    ("plan", wire::Schema::OptJs(&wire::Schema::Str16)),
    ("limitReached", wire::Schema::OptJs(&wire::Schema::Bool)),
    ("asOf", wire::Schema::Num),
]));

/// `parseCodexLine` over the binary wire.
#[napi(js_name = "parseCodexLineWire")]
pub fn parse_codex_line_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let line: String = r.string16()?;
        let fallback_as_of: Option<f64> = r.opt_js(|r| r.f64())?;
        let out = &port::parse_codex_line(line, fallback_as_of)?;
        match out {
            Some(x0) => {
                w.tag(1);
                wire::write_value(w, x0, S_PARSE_CODEX_LINE_OUT.inner())?;
            }
            None => w.tag(2),
        }
        Ok(())
    })
}

static S_LATEST_CODEX_USAGE_OUT: wire::Schema = wire::Schema::OptJs(&wire::Schema::Obj(&[
    ("cli", wire::Schema::Str16),
    (
        "windows",
        wire::Schema::List(&wire::Schema::Obj(&[
            ("minutes", wire::Schema::Num),
            ("usedPercent", wire::Schema::Num),
            ("resetsAt", wire::Schema::OptJs(&wire::Schema::Num)),
        ])),
    ),
    ("plan", wire::Schema::OptJs(&wire::Schema::Str16)),
    ("limitReached", wire::Schema::OptJs(&wire::Schema::Bool)),
    ("asOf", wire::Schema::Num),
]));

/// `latestCodexUsage` over the binary wire.
#[napi(js_name = "latestCodexUsageWire")]
pub fn latest_codex_usage_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let text: String = r.string16()?;
        let fallback_as_of: Option<f64> = r.opt_js(|r| r.f64())?;
        let out = &port::latest_codex_usage(text, fallback_as_of)?;
        match out {
            Some(x0) => {
                w.tag(1);
                wire::write_value(w, x0, S_LATEST_CODEX_USAGE_OUT.inner())?;
            }
            None => w.tag(2),
        }
        Ok(())
    })
}

static S_PARSE_CLAUDE_SNAPSHOT_OUT: wire::Schema = wire::Schema::OptJs(&wire::Schema::Obj(&[
    ("cli", wire::Schema::Str16),
    (
        "windows",
        wire::Schema::List(&wire::Schema::Obj(&[
            ("minutes", wire::Schema::Num),
            ("usedPercent", wire::Schema::Num),
            ("resetsAt", wire::Schema::OptJs(&wire::Schema::Num)),
        ])),
    ),
    ("plan", wire::Schema::OptJs(&wire::Schema::Str16)),
    ("limitReached", wire::Schema::OptJs(&wire::Schema::Bool)),
    ("asOf", wire::Schema::Num),
]));

/// `parseClaudeSnapshot` over the binary wire.
#[napi(js_name = "parseClaudeSnapshotWire")]
pub fn parse_claude_snapshot_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let raw: String = r.string16()?;
        let out = &port::parse_claude_snapshot(raw)?;
        match out {
            Some(x0) => {
                w.tag(1);
                wire::write_value(w, x0, S_PARSE_CLAUDE_SNAPSHOT_OUT.inner())?;
            }
            None => w.tag(2),
        }
        Ok(())
    })
}

static S_SAME_INSTANCE_0: wire::Schema = wire::Schema::Dyn;
static S_SAME_INSTANCE_1: wire::Schema = wire::Schema::Dyn;

/// `sameInstance` over the binary wire.
#[napi(js_name = "sameInstanceWire")]
pub fn same_instance_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let a: serde_json::Value = wire::read_value(r, &S_SAME_INSTANCE_0)?;
        let b: serde_json::Value = wire::read_value(r, &S_SAME_INSTANCE_1)?;
        let out = &port::same_instance(a, b)?;
        w.bool(*out);
        Ok(())
    })
}

static S_MERGE_WITH_EARLY_RESETS_0: wire::Schema = wire::Schema::List(&wire::Schema::Obj(&[
    ("source", wire::Schema::OptJs(&wire::Schema::Str16)),
    ("freshAt", wire::Schema::OptJs(&wire::Schema::Num)),
    (
        "previous",
        wire::Schema::OptJs(&wire::Schema::List(&wire::Schema::Obj(&[
            ("minutes", wire::Schema::Num),
            ("usedPercent", wire::Schema::Num),
            ("resetsAt", wire::Schema::OptJs(&wire::Schema::Num)),
        ]))),
    ),
]));
static S_MERGE_WITH_EARLY_RESETS_2: wire::Schema = wire::Schema::Dyn;
static S_MERGE_WITH_EARLY_RESETS_OUT: wire::Schema = wire::Schema::Obj(&[
    (
        "usage",
        wire::Schema::OptJs(&wire::Schema::Obj(&[
            ("cli", wire::Schema::Str16),
            (
                "windows",
                wire::Schema::List(&wire::Schema::Obj(&[
                    ("minutes", wire::Schema::Dyn),
                    ("usedPercent", wire::Schema::Dyn),
                    ("resetsAt", wire::Schema::Dyn),
                ])),
            ),
            ("plan", wire::Schema::OptJs(&wire::Schema::Str16)),
            ("limitReached", wire::Schema::OptJs(&wire::Schema::Bool)),
            ("asOf", wire::Schema::Num),
        ])),
    ),
    (
        "resets",
        wire::Schema::List(&wire::Schema::Obj(&[
            ("minutes", wire::Schema::Num),
            ("resetsAt", wire::Schema::OptJs(&wire::Schema::Num)),
            ("at", wire::Schema::Num),
        ])),
    ),
]);

/// `mergeWithEarlyResets` over the binary wire.
#[napi(js_name = "mergeWithEarlyResetsWire")]
pub fn merge_with_early_resets_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let observations: Vec<serde_json::Value> =
            r.list(|r| wire::read_value(r, S_MERGE_WITH_EARLY_RESETS_0.inner()))?;
        let known: Option<serde_json::Value> = wire::read_dyn_opt(r)?;
        let marks: serde_json::Value = wire::read_value(r, &S_MERGE_WITH_EARLY_RESETS_2)?;
        let out = &port::merge_with_early_resets(observations, known, marks)?;
        wire::write_value(w, out, &S_MERGE_WITH_EARLY_RESETS_OUT)?;
        Ok(())
    })
}

static S_MERGE_OBSERVATIONS_0: wire::Schema = wire::Schema::List(&wire::Schema::Obj(&[
    ("source", wire::Schema::OptJs(&wire::Schema::Str16)),
    ("freshAt", wire::Schema::OptJs(&wire::Schema::Num)),
    (
        "previous",
        wire::Schema::OptJs(&wire::Schema::List(&wire::Schema::Obj(&[
            ("minutes", wire::Schema::Num),
            ("usedPercent", wire::Schema::Num),
            ("resetsAt", wire::Schema::OptJs(&wire::Schema::Num)),
        ]))),
    ),
]));
static S_MERGE_OBSERVATIONS_OUT: wire::Schema = wire::Schema::OptJs(&wire::Schema::Obj(&[
    ("cli", wire::Schema::Str16),
    (
        "windows",
        wire::Schema::List(&wire::Schema::Obj(&[
            ("minutes", wire::Schema::Num),
            ("usedPercent", wire::Schema::Num),
            ("resetsAt", wire::Schema::OptJs(&wire::Schema::Num)),
        ])),
    ),
    ("plan", wire::Schema::OptJs(&wire::Schema::Str16)),
    ("limitReached", wire::Schema::OptJs(&wire::Schema::Bool)),
    ("asOf", wire::Schema::Num),
]));

/// `mergeObservations` over the binary wire.
#[napi(js_name = "mergeObservationsWire")]
pub fn merge_observations_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let observations: Vec<serde_json::Value> =
            r.list(|r| wire::read_value(r, S_MERGE_OBSERVATIONS_0.inner()))?;
        let known: Option<serde_json::Value> = wire::read_dyn_opt(r)?;
        let out = &port::merge_observations(observations, known)?;
        match out {
            Some(x0) => {
                w.tag(1);
                wire::write_value(w, x0, S_MERGE_OBSERVATIONS_OUT.inner())?;
            }
            None => w.tag(2),
        }
        Ok(())
    })
}

static S_SANITIZE_OBSERVATION_0: wire::Schema = wire::Schema::Dyn;
static S_SANITIZE_OBSERVATION_OUT: wire::Schema = wire::Schema::OptJs(&wire::Schema::Obj(&[
    ("cli", wire::Schema::Str16),
    (
        "windows",
        wire::Schema::List(&wire::Schema::Obj(&[
            ("minutes", wire::Schema::Num),
            ("usedPercent", wire::Schema::Num),
            ("resetsAt", wire::Schema::OptJs(&wire::Schema::Num)),
        ])),
    ),
    ("plan", wire::Schema::OptJs(&wire::Schema::Str16)),
    ("limitReached", wire::Schema::OptJs(&wire::Schema::Bool)),
    ("asOf", wire::Schema::Num),
]));

/// `sanitizeObservation` over the binary wire.
#[napi(js_name = "sanitizeObservationWire")]
pub fn sanitize_observation_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let usage: serde_json::Value = wire::read_value(r, &S_SANITIZE_OBSERVATION_0)?;
        let now: f64 = r.f64()?;
        let out = &port::sanitize_observation(usage, now)?;
        match out {
            Some(x0) => {
                w.tag(1);
                wire::write_value(w, x0, S_SANITIZE_OBSERVATION_OUT.inner())?;
            }
            None => w.tag(2),
        }
        Ok(())
    })
}

/// `sameNumbers` over the binary wire.
#[napi(js_name = "sameNumbersWire")]
pub fn same_numbers_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let a: Option<serde_json::Value> = wire::read_dyn_opt(r)?;
        let b: Option<serde_json::Value> = wire::read_dyn_opt(r)?;
        let out = &port::same_numbers(a, b)?;
        w.bool(*out);
        Ok(())
    })
}

static S_PLAN_CLI_OF_0: wire::Schema = wire::Schema::Dyn;

/// `planCliOf` over the binary wire.
#[napi(js_name = "planCliOfWire")]
pub fn plan_cli_of_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let session: serde_json::Value = wire::read_value(r, &S_PLAN_CLI_OF_0)?;
        let out = &port::plan_cli_of(session)?;
        match out {
            Some(x0) => {
                w.tag(1);
                w.string16(x0);
            }
            None => w.tag(2),
        }
        Ok(())
    })
}
