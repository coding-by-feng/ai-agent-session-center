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

/// `encodeQueue`.
#[napi(js_name = "encodeQueue")]
pub fn encode_queue(items: String, automation: String) -> napi::Result<String> {
    run(move || {
        let items = crate::js::from_json(&items)?;
        let automation = crate::js::from_json(&automation)?;
        let out = port::encode_queue(items, automation)?;
        crate::js::to_json(&out)
    })
}

/// `decodeQueueRow`.
#[napi(js_name = "decodeQueueRow")]
pub fn decode_queue_row(row: String) -> napi::Result<String> {
    run(move || {
        let row = crate::js::from_json(&row)?;
        let out = port::decode_queue_row(row)?;
        crate::js::to_json(&out)
    })
}

/// `nextQueueVersion`.
#[napi(js_name = "nextQueueVersion")]
pub fn next_queue_version(previous: Option<f64>, now: f64) -> napi::Result<f64> {
    run(move || {
        let out = port::next_queue_version(previous, now)?;
        Ok(out)
    })
}

/// `isStaleQueueWrite`.
#[napi(js_name = "isStaleQueueWrite")]
pub fn is_stale_queue_write(stored: Option<f64>, base: Option<f64>) -> napi::Result<bool> {
    run(move || {
        let out = port::is_stale_queue_write(stored, base)?;
        Ok(out)
    })
}

/// `appendPausedItem`.
#[napi(js_name = "appendPausedItem")]
pub fn append_paused_item(
    items: String,
    session_id: String,
    text: String,
    now: f64,
    images: String,
) -> napi::Result<String> {
    run(move || {
        let items = crate::js::from_json(&items)?;
        let images = crate::js::from_json(&images)?;
        let out = port::append_paused_item(items, session_id, text, now, images)?;
        crate::js::to_json(&out)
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

static S_ENCODE_QUEUE_0: wire::Schema = wire::Schema::Dyn;
static S_ENCODE_QUEUE_1: wire::Schema = wire::Schema::Dyn;
static S_ENCODE_QUEUE_OUT: wire::Schema = wire::Schema::Obj(&[
    ("items", wire::Schema::Str16),
    ("automation", wire::Schema::OptJs(&wire::Schema::Str16)),
]);

/// `encodeQueue` over the binary wire.
#[napi(js_name = "encodeQueueWire")]
pub fn encode_queue_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let items: serde_json::Value = wire::read_value(r, &S_ENCODE_QUEUE_0)?;
        let automation: serde_json::Value = wire::read_value(r, &S_ENCODE_QUEUE_1)?;
        let out = &port::encode_queue(items, automation)?;
        wire::write_value(w, out, &S_ENCODE_QUEUE_OUT)?;
        Ok(())
    })
}

static S_DECODE_QUEUE_ROW_0: wire::Schema = wire::Schema::Dyn;
static S_DECODE_QUEUE_ROW_OUT: wire::Schema = wire::Schema::OptJs(&wire::Schema::Obj(&[
    ("sessionId", wire::Schema::Str16),
    ("items", wire::Schema::List(&wire::Schema::Dyn)),
    ("automation", wire::Schema::Dyn),
    ("updatedAt", wire::Schema::Num),
]));

/// `decodeQueueRow` over the binary wire.
#[napi(js_name = "decodeQueueRowWire")]
pub fn decode_queue_row_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let row: serde_json::Value = wire::read_value(r, &S_DECODE_QUEUE_ROW_0)?;
        let out = &port::decode_queue_row(row)?;
        match out {
            Some(x0) => {
                w.tag(1);
                wire::write_value(w, x0, S_DECODE_QUEUE_ROW_OUT.inner())?;
            }
            None => w.tag(2),
        }
        Ok(())
    })
}

/// `nextQueueVersion` over the binary wire.
#[napi(js_name = "nextQueueVersionWire")]
pub fn next_queue_version_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let previous: Option<f64> = r.opt_js(|r| r.f64())?;
        let now: f64 = r.f64()?;
        let out = &port::next_queue_version(previous, now)?;
        w.f64(*out);
        Ok(())
    })
}

/// `isStaleQueueWrite` over the binary wire.
#[napi(js_name = "isStaleQueueWriteWire")]
pub fn is_stale_queue_write_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let stored: Option<f64> = r.opt_js(|r| r.f64())?;
        let base: Option<f64> = r.opt_js(|r| r.f64())?;
        let out = &port::is_stale_queue_write(stored, base)?;
        w.bool(*out);
        Ok(())
    })
}

static S_APPEND_PAUSED_ITEM_0: wire::Schema = wire::Schema::Dyn;
static S_APPEND_PAUSED_ITEM_4: wire::Schema = wire::Schema::Dyn;
static S_APPEND_PAUSED_ITEM_OUT: wire::Schema = wire::Schema::List(&wire::Schema::Dyn);

/// `appendPausedItem` over the binary wire.
#[napi(js_name = "appendPausedItemWire")]
pub fn append_paused_item_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let items: serde_json::Value = wire::read_value(r, &S_APPEND_PAUSED_ITEM_0)?;
        let session_id: String = r.string16()?;
        let text: String = r.string16()?;
        let now: f64 = r.f64()?;
        let images: serde_json::Value = wire::read_value(r, &S_APPEND_PAUSED_ITEM_4)?;
        let out = &port::append_paused_item(items, session_id, text, now, images)?;
        w.tag(1);
        w.count(out.len());
        for x0 in out.iter() {
            wire::write_value(w, x0, S_APPEND_PAUSED_ITEM_OUT.inner())?;
        }
        Ok(())
    })
}
