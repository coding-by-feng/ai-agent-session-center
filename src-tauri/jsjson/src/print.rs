//! `JSON.stringify`.
use crate::{number_to_string, units, Json, Units};

/// `JSON.stringify(value)`.
pub fn stringify(value: &Json) -> Units {
    let mut out = Vec::new();
    write(value, &mut out);
    out
}

fn write(value: &Json, out: &mut Units) {
    match value {
        Json::Null => out.extend(units("null")),
        Json::Bool(b) => out.extend(units(&b.to_string())),
        Json::Num(n) if n.is_finite() => out.extend(units(&number_to_string(*n))),
        Json::Num(_) => out.extend(units("null")),
        Json::Str(s) => quote(s, out),
        Json::Arr(items) => {
            out.push(0x5B);
            for (i, item) in items.iter().enumerate() {
                out.extend((i > 0).then_some(0x2C));
                write(item, out);
            }
            out.push(0x5D);
        }
        Json::Obj(object) => {
            out.push(0x7B);
            for (i, (key, item)) in object.iter().enumerate() {
                out.extend((i > 0).then_some(0x2C));
                quote(&key, out);
                out.push(0x3A);
                write(item, out);
            }
            out.push(0x7D);
        }
    }
}

fn quote(text: &[u16], out: &mut Units) {
    out.push(0x22);
    for r in char::decode_utf16(text.iter().copied()) {
        match r {
            Err(lone) => out.extend(units(&format!("\\u{:04x}", lone.unpaired_surrogate()))),
            Ok('"') => out.extend(units("\\\"")),
            Ok('\\') => out.extend(units("\\\\")),
            Ok('\u{8}') => out.extend(units("\\b")),
            Ok('\u{c}') => out.extend(units("\\f")),
            Ok('\n') => out.extend(units("\\n")),
            Ok('\r') => out.extend(units("\\r")),
            Ok('\t') => out.extend(units("\\t")),
            Ok(c) if c < ' ' => out.extend(units(&format!("\\u{:04x}", c as u32))),
            Ok(c) => out.extend(c.encode_utf16(&mut [0; 2]).iter()),
        }
    }
    out.push(0x22);
}
