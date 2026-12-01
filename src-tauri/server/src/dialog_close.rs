//! `dialogCloseWatch.ts` and the store calls behind it: after someone types into a waiting card's
//! terminal, the wait ends once the agent's spinner is back.
use std::sync::LazyLock;

use liteplus_jsjson::{Json, Object, Units};
use regex::Regex;

use crate::session_store::{field, put, s, text, Store};

/// `DIALOG_CLOSE_CHECKS_MS`.
pub const CHECKS_MS: [u64; 3] = [400, 1200, 2500];
/// How much of the terminal's output each check reads.
pub const TAIL_BYTES: usize = 8192;

/// `stripTerminalReplies`: what a person typed.
pub fn strip_replies(data: &str) -> String {
    static REPLY: LazyLock<Option<Regex>> = LazyLock::new(|| {
        Regex::new(
            &[
                r"\x1b\[[IO]",
                r"\x1b\[[?>][0-9;]*c",
                r"\x1b\[[0-9]+;[0-9]+R",
                r"\x1b\[\??[0-9;]*\$y",
                r"\x1b\[\?[0-9]*u",
                r"\x1b\[[0-9]+(?:;[0-9]+)*t",
                r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)",
                r"\x1bP[^\x1b]*\x1b\\",
            ]
            .join("|"),
        )
        .ok()
    });
    match REPLY.as_ref() {
        Some(re) => re.replace_all(data, "").into_owned(),
        None => data.into(),
    }
}

fn waits(o: &Object) -> bool {
    [Some(&s("approval")), Some(&s("input"))].contains(&field(o, "status"))
}

impl Store {
    /// The first card on this terminal, when it waits for the user.
    fn waiting_on(&self, terminal: &[u16]) -> Option<Units> {
        let on = |id: &Units| {
            let o = self.sessions.get(id)?;
            (text(o, "terminalId")? == terminal).then(|| (id.clone(), waits(o)))
        };
        let (id, waiting) = self.ids().iter().find_map(on)?;
        waiting.then_some(id)
    }

    /// `isAwaitingAnswerOnTerminal`.
    pub fn awaiting_answer(&self, terminal: &[u16]) -> bool {
        self.waiting_on(terminal).is_some()
    }

    /// `releaseAnsweredDialog`: the card to announce. `pendingTool` stays.
    pub fn release_answered(&mut self, terminal: &[u16]) -> Option<Units> {
        let id = self.waiting_on(terminal)?;
        let o = self.sessions.get_mut(&id)?;
        put(o, "status", s("working"));
        put(o, "animationState", s("Running"));
        for k in ["pendingRequest", "waitingDetail", "approvalSource"] {
            put(o, k, Json::Null);
        }
        self.requests.remove(&id);
        self.under_dialog.remove(&id);
        Some(id)
    }
}
