//! The Lite Plus server's pure parts, ported from `server/*.ts`. No I/O here.
#![forbid(unsafe_code)]

pub mod queue_codec;
pub mod session_trim;
