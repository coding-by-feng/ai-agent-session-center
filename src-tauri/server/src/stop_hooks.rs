//! `stopHooksSettled` (`server/stopHooksState.ts`): have Claude's Stop hooks finished?
use liteplus_jsjson::{parse, units, Json, Units};

fn has(line: &[u16], what: &str) -> bool {
    let what = units(what);
    line.windows(what.len()).any(|w| w == what.as_slice())
}

/// A `stop_hook_summary` after the newest main-thread answer, with no Stop hook blocking in between.
pub fn settled(lines: &[Units]) -> bool {
    let field = |e: &Json, k: &str| match e {
        Json::Obj(o) => o.get(&units(k)).cloned(),
        _ => None,
    };
    let is = |e: &Json, k: &str, want: &str| field(e, k) == Some(Json::Str(units(want)));
    let mut summarized = false;
    for raw in lines.iter().rev() {
        let matters = has(raw, "\"assistant\"")
            || has(raw, "stop_hook_summary")
            || has(raw, "hook_blocking_error");
        let Some(e) = (if matters { parse(raw) } else { None }) else {
            continue;
        };
        if field(&e, "isSidechain") == Some(Json::Bool(true)) {
            continue;
        }
        if is(&e, "type", "assistant") {
            return summarized;
        }
        if is(&e, "type", "system") && is(&e, "subtype", "stop_hook_summary") {
            summarized = true;
        } else if is(&e, "type", "attachment") {
            let blocked = field(&e, "attachment").is_some_and(|a| {
                is(&a, "type", "hook_blocking_error") && is(&a, "hookEvent", "Stop")
            });
            if blocked {
                return false;
            }
        }
    }
    summarized
}
