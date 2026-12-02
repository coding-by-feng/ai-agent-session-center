//! For the screen comparison (`parity/vt-compare.mts`): `[base64, cols, rows]` per line.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::vt::{render, render_cells, Screen};

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(a)) = parse(&units(&line)) else {
            continue;
        };
        let [Json::Str(hex), Json::Num(cols), Json::Num(rows)] = &a[..] else {
            continue;
        };
        let hex = String::from_utf16_lossy(hex);
        let bytes =
            (0..hex.len() / 2).filter_map(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).ok());
        let screen = Screen {
            bytes: bytes.collect(),
            cols: *cols as u16,
            rows: *rows as u16,
        };
        let (text, cells) = (render(&screen), render_cells(&screen));
        let text = text.iter().map(|t| Json::Str(units(t))).collect();
        let cells = cells.iter().map(|row| {
            let flat: String = row
                .iter()
                .map(|c| format!("{}{}", c.ch, if c.dim { '\u{1}' } else { '\u{2}' }))
                .collect();
            Json::Str(units(&flat))
        });
        let out = Json::Arr(vec![Json::Arr(text), Json::Arr(cells.collect())]);
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
