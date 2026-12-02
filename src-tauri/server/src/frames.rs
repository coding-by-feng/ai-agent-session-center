//! What a client sends on its WebSocket (`wsManager.ts`'s message handler): which frames mean something, and how
//! they are checked.
use liteplus_jsjson::{parse, Json, Units};

use crate::text16::{obj, string};

/// `MAX_INPUT`: the longest `terminal_input`, in UTF-16 units.
const MAX_INPUT: usize = 262_144;
/// A longer message is not read, in UTF-16 units.
const MAX_TEXT: usize = 524_288;
const MAX_QUEUE: f64 = 10_000.0;

#[derive(Debug, PartialEq)]
pub enum Frame {
    Input {
        terminal: Units,
        data: Units,
        probe: Option<f64>,
    },
    Resize {
        terminal: Units,
        cols: u16,
        rows: u16,
    },
    Clear(Units),
    Disconnect(Units),
    Subscribe(Units),
    QueueCount {
        session: Units,
        count: f64,
    },
    /// `replay`, from this sequence number on.
    Replay(f64),
    Other,
}

impl Frame {
    /// The terminal it is about.
    pub fn terminal(&self) -> Option<&Units> {
        match self {
            Frame::Input { terminal, .. } | Frame::Resize { terminal, .. } => Some(terminal),
            Frame::Clear(t) | Frame::Disconnect(t) | Frame::Subscribe(t) => Some(t),
            _ => None,
        }
    }
}

/// A whole number from 1 to `max`.
fn side(v: Option<&Json>, max: f64) -> Option<u16> {
    match v {
        Some(Json::Num(n)) if *n > 0.0 && *n <= max && n.fract() == 0.0 => Some(*n as u16),
        _ => None,
    }
}

pub fn frame(text: &[u16]) -> Frame {
    if text.len() > MAX_TEXT {
        return Frame::Other;
    }
    read(text).unwrap_or(Frame::Other)
}

fn read(text: &[u16]) -> Option<Frame> {
    let msg = parse(text)?;
    let m = obj(&msg)?;
    let get = |k: &str| crate::text16::field(m, k);
    let terminal = || string(m, "terminalId").cloned();
    let frame = match String::from_utf16_lossy(string(m, "type")?).as_str() {
        "terminal_input" => {
            let data = string(m, "data")?.clone();
            let whole = |n: &f64| n.fract() == 0.0 && *n > 0.0;
            let probe = match get("probe") {
                Some(Json::Num(n)) => Some(*n).filter(whole),
                _ => None,
            };
            if data.len() > MAX_INPUT {
                return None;
            }
            Frame::Input {
                terminal: terminal()?,
                data,
                probe,
            }
        }
        "terminal_resize" => Frame::Resize {
            terminal: terminal()?,
            cols: side(get("cols"), 500.0)?,
            rows: side(get("rows"), 200.0)?,
        },
        "terminal_clear" => Frame::Clear(terminal()?),
        "terminal_disconnect" => Frame::Disconnect(terminal()?),
        "terminal_subscribe" => Frame::Subscribe(terminal()?),
        "update_queue_count" => {
            let session = string(m, "sessionId")?.clone();
            match get("count") {
                Some(Json::Num(n)) if n.fract() == 0.0 && (0.0..=MAX_QUEUE).contains(n) => {
                    // `count || 0`
                    let count = if *n == 0.0 { 0.0 } else { *n };
                    Frame::QueueCount { session, count }
                }
                _ => return None,
            }
        }
        "replay" => match get("sinceSeq") {
            Some(Json::Num(n)) if *n >= 0.0 => Frame::Replay(*n),
            _ => return None,
        },
        _ => return None,
    };
    Some(frame)
}

#[cfg(test)]
mod tests {
    use super::*;
    use liteplus_jsjson::units;

    #[test]
    fn frames() {
        let of = |t: &str| frame(&units(t));
        let ask = r#"{"type":"terminal_subscribe","terminalId":"t"}"#;
        assert_eq!(of(ask), Frame::Subscribe(units("t")));
        let wide = r#"{"type":"terminal_resize","terminalId":"t","cols":501,"rows":2}"#;
        assert_eq!(of(wide), Frame::Other);
        let typed = r#"{"type":"terminal_input","terminalId":"t","data":"a","probe":1.5}"#;
        let expected = Frame::Input {
            terminal: units("t"),
            data: units("a"),
            probe: None,
        };
        assert_eq!(of(typed), expected);
        assert_eq!(of("null"), Frame::Other);
    }
}
