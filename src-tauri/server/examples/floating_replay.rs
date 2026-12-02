//! For the popup comparison: each stdin line is `{body, card, parent}`; prints what `floating.rs` makes of it.
use liteplus_jsjson::{parse, stringify, units, Json, Object};
use liteplus_server::floating;

fn main() {
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default());
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Obj(o)) = parse(&units(&line)) else {
            continue;
        };
        let obj = |k: &str| match o.get(&units(k)) {
            Some(Json::Obj(v)) => Some(v.clone()),
            _ => None,
        };
        let (body, card) = (
            obj("body").unwrap_or_default(),
            obj("card").unwrap_or_default(),
        );
        println!(
            "{}",
            String::from_utf16_lossy(&stringify(&made(&body, &card, obj("parent"), &home)))
        );
    }
}

fn made(body: &Object, card: &Object, parent: Option<Object>, home: &std::path::Path) -> Json {
    let Some(a) = floating::args(body) else {
        return Json::Arr(vec![Json::Null]);
    };
    let text = |k: &str| match card.get(&units(k)) {
        Some(Json::Str(t)) => String::from_utf16_lossy(t),
        _ => String::new(),
    };
    let answer = match floating::is_claude_origin(card) {
        true => floating::last_assistant(
            &text("sessionId"),
            &text("projectPath"),
            Some(&text("transcriptPath")),
            home,
        ),
        false if text("transcriptPath").is_empty() => None,
        false => floating::last_codex_answer(std::path::Path::new(&text("transcriptPath"))),
    };
    let prompt = floating::prompt(&a, answer.clone());
    let j = |t: Option<String>| t.map_or(Json::Null, |t| Json::Str(units(&t)));
    let line = prompt
        .as_ref()
        .map(|p| floating::launch(&a, card, parent.as_ref(), p, home));
    Json::Arr(vec![
        Json::Bool(floating::is_claude_origin(card)),
        answer.map_or(Json::Null, Json::Str),
        prompt.map_or(Json::Null, Json::Str),
        Json::Str(floating::label(&a)),
        j(line.as_ref().map(|l| l.line.clone())),
        j(line.as_ref().and_then(|l| l.model.clone())),
        j(line.and_then(|l| l.effort)),
    ])
}
