//! For `port/bench/json-fuzz.mjs`: each stdin line is a JSON text as hex UTF-16 units; prints
//! `stringify(parse(text))` the same way, or `!` where it is refused.
use std::io::{BufRead, Write};

fn main() -> std::io::Result<()> {
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        let text: Vec<u16> = (0..line.len() / 4)
            .filter_map(|i| u16::from_str_radix(&line[i * 4..i * 4 + 4], 16).ok())
            .collect();
        match liteplus_jsjson::parse(&text) {
            Some(v) => {
                let hex: String = liteplus_jsjson::stringify(&v)
                    .iter()
                    .map(|u| format!("{u:04x}"))
                    .collect();
                writeln!(out, "{hex}")?;
            }
            None => writeln!(out, "!")?,
        }
    }
    out.flush()
}
