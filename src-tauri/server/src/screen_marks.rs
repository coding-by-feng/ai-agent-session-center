//! What a terminal's screen says about its card (`sessionStore.ts`'s fault, `/btw` and suggestion callbacks).
//! Each returns the card to announce.
use liteplus_jsjson::{Json, Units};

use crate::session_store::Store;
use crate::text16::{field, put, says, string};
use crate::{btw, interruption, suggestion};

fn truthy(v: Option<&Json>) -> bool {
    matches!(v, Some(Json::Obj(_)))
}

impl Store {
    fn shown_in(&self, terminal: &[u16], ended_too: bool) -> Option<Units> {
        let shows = |id: &Units| {
            let Some(o) = self.get(id) else { return false };
            string(o, "terminalId").is_some_and(|t| t == terminal)
                && (ended_too || !says(o, "status", "ended"))
        };
        self.ids().into_iter().find(shows)
    }

    pub fn interrupted(
        &mut self,
        terminal: &[u16],
        fault: &interruption::Fault,
        now: f64,
    ) -> Option<Units> {
        let id = self.shown_in(terminal, false)?;
        put(
            self.get_mut(&id)?,
            "interruption",
            interruption::card(fault, now),
        );
        Some(id)
    }

    pub fn aside(
        &mut self,
        terminal: &[u16],
        (question, answer): (Units, Units),
        now: f64,
    ) -> Option<Units> {
        let id = self.shown_in(terminal, false)?;
        let o = self.get_mut(&id)?;
        let list = btw::with_answer(field(o, "btwAnswers"), question, answer, now);
        put(o, "btwAnswers", list);
        Some(id)
    }

    pub fn suggested(&mut self, terminal: &[u16], text: Units, now: f64) -> Option<Units> {
        let id = self.shown_in(terminal, true)?;
        let o = self.get_mut(&id)?;
        if !says(o, "status", "waiting") && !says(o, "status", "idle") {
            return None;
        }
        put(o, "promptSuggestion", suggestion::card(text, now));
        Some(id)
    }

    /// Someone typed: the suggestion no longer stands.
    pub fn unsuggested(&mut self, terminal: &[u16]) -> Option<Units> {
        let id = self.shown_in(terminal, true)?;
        let o = self.get_mut(&id)?;
        if !truthy(field(o, "promptSuggestion")) {
            return None;
        }
        put(o, "promptSuggestion", Json::Null);
        Some(id)
    }
}
