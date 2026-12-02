//! For the model-catalog comparison (`parity/models-compare.mts`): one case per line, `["claude", answer]`,
//! `["codex", result]` or `["line", text]` (a line from the Claude probe); prints the rows, or for a line
//! `{"ok": rows}` or `{"err": true}` (an error, or no answer before the probe ends).
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::model_catalog::{
    claude_line, normalize_claude, normalize_codex, readline_parts, Step,
};

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(case)) = parse(&units(&line)) else {
            continue;
        };
        let kind = match case.first() {
            Some(Json::Str(k)) => String::from_utf16_lossy(k),
            _ => continue,
        };
        let arg = case.get(1).cloned().unwrap_or(Json::Null);
        let out = match kind.as_str() {
            "claude" => Json::Arr(normalize_claude(&arg)),
            "codex" => Json::Arr(normalize_codex(&arg)),
            _ => {
                let text = match &arg {
                    Json::Str(t) => String::from_utf16_lossy(t),
                    _ => String::new(),
                };
                let step = text
                    .split('\n')
                    .flat_map(readline_parts)
                    .map(claude_line)
                    .find(|s| !matches!(s, Step::Ignore))
                    .unwrap_or(Step::Ignore);
                match step {
                    Step::Done(Ok(rows)) => parse(&units(&format!(
                        "{{\"ok\":{}}}",
                        String::from_utf16_lossy(&stringify(&Json::Arr(rows)))
                    )))
                    .unwrap_or(Json::Null),
                    _ => parse(&units("{\"err\":true}")).unwrap_or(Json::Null),
                }
            }
        };
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
