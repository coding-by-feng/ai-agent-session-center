//! The running turn as the hooks name it, and what the transcript says about it (`noteTurnId`, the checks
//! after a Stop, `endTurnStoppedByUser`, `applyRuntimeReading`). The caller reads the files and waits.
use std::collections::HashMap;

use liteplus_jsjson::{units, Json, Object, Units};

use crate::pending_requests::{self as requests, Next};
use crate::session_runtime as runtime;
use crate::session_store::{
    arr, field, is_codex_session, new_uuid, num, obj, put, s, text, truthy, Store,
};
use crate::transcript_interrupt::{self as interrupt, StoppedTurn, TYPED_PROMPT_MARKER_MS};

/// `INTERRUPT_CHECK_DELAYS_MS` and `PROCEED_CHECK_DELAYS_MS`: when a Stop's checks read the transcript.
pub const STOP_DELAYS_MS: [u64; 2] = [150, 600];
const CALL_TURNS_MAX: usize = 16;

/// What Node keeps in maps keyed by the card's object: it follows a re-key, and goes with the card.
#[derive(Default)]
struct Turn {
    /// This card's own number, under every id it takes.
    card: u64,
    generation: u64,
    id: Option<Units>,
    prompted_at: Option<f64>,
    ended: Option<Units>,
    /// `callTurns`: the turn each recent main-thread call ran under, newest last.
    calls: Vec<(Units, Units)>,
}

#[derive(Default)]
pub struct Turns {
    by_id: HashMap<Units, Turn>,
    next_card: u64,
}

/// A read of the transcript that a hook asks for.
#[derive(Debug)]
pub struct Check {
    pub path: String,
    card: u64,
    generation: u64,
    pub kind: Kind,
}

#[derive(Debug)]
pub enum Kind {
    /// Did the user cancel the turn that stopped? Its `prompt_id`.
    Interrupt(Option<Units>),
    /// Does the last answer ask for "proceed"? Right away, or when the interrupt check reads.
    Proceed(&'static [u64]),
    /// Have the Stop hooks of this mark finished?
    StopHooks(f64),
}

impl Check {
    /// When to read, in ms from the hook.
    pub fn delays(&self) -> &'static [u64] {
        match self.kind {
            Kind::Interrupt(_) => &STOP_DELAYS_MS,
            Kind::Proceed(delays) => delays,
            Kind::StopHooks(_) => &[0],
        }
    }

    /// What the transcript's last lines say to it; read outside the store.
    pub fn answer(&self, lines: &[Units]) -> bool {
        match &self.kind {
            Kind::Interrupt(prompt) => interrupt::turn_was_interrupted(lines, prompt.as_deref()),
            Kind::Proceed(_) => crate::proceed_request::last_answer_asks(lines),
            Kind::StopHooks(_) => crate::stop_hooks::settled(lines),
        }
    }
}

/// What a file's last lines say; read outside the store.
pub struct Said {
    reading: Object,
    stopped: Option<StoppedTurn>,
    settled: bool,
}

impl Said {
    pub fn read(lines: &[Units]) -> Said {
        Said {
            reading: runtime::from_transcript(lines),
            stopped: interrupt::stopped_turn(lines),
            settled: crate::stop_hooks::settled(lines),
        }
    }
}

/// What one read said.
#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// Finished; the card to announce, if it changed.
    Done(Option<Units>),
    Again,
}

impl Turns {
    fn of(&mut self, id: &Units) -> &mut Turn {
        let next = &mut self.next_card;
        self.by_id.entry(id.clone()).or_insert_with(|| {
            *next += 1;
            Turn {
                card: *next,
                ..Turn::default()
            }
        })
    }

    pub(crate) fn re_key(&mut self, from: &Units, to: &Units) {
        if let Some(t) = self.by_id.remove(from) {
            self.by_id.insert(to.clone(), t);
        }
    }

    pub(crate) fn forget(&mut self, id: &[u16]) {
        self.by_id.remove(id);
    }

    /// The generation bump and `noteTurnId`.
    pub(crate) fn note(&mut self, id: &Units, event: &str, hook: &Object, now: f64) {
        let turn = self.of(id);
        if ["UserPromptSubmit", "SessionStart"].contains(&event) {
            turn.generation += 1;
        }
        let named = ["prompt_id", "turn_id"]
            .iter()
            .find_map(|k| text(hook, k).filter(|t| !t.is_empty()))
            .cloned();
        match event {
            "SessionStart" => {
                turn.id = None;
                turn.prompted_at = None;
                turn.ended = None;
                turn.calls.clear();
            }
            "UserPromptSubmit" => {
                turn.id = named.clone();
                turn.prompted_at = Some(now);
                turn.ended = None;
            }
            _ if turn.id.is_none() => turn.id = named.clone(),
            _ => {}
        }
        let call = text(hook, "tool_use_id").filter(|t| !t.is_empty());
        if let (Some(named), Some(call), "PreToolUse" | "PermissionRequest") = (named, call, event)
        {
            // A subagent's calls run in its own transcript, never under a main-thread marker.
            if crate::subagent_tracker::identity(hook).is_none() {
                turn.calls.retain(|(c, _)| c != call);
                turn.calls.push((call.clone(), named));
                let over = turn.calls.len().saturating_sub(CALL_TURNS_MAX);
                turn.calls.drain(..over);
            }
        }
    }

    /// The checks this hook asks for, once the card shows it. `said`: its Stop carried the answer.
    pub(crate) fn checks(
        &mut self,
        id: &Units,
        o: &Object,
        event: &str,
        hook: &Object,
        said: bool,
    ) -> Vec<Check> {
        // An empty path is a path: it asks for no read, and the card's own is not read instead.
        let named = match field(hook, "transcript_path") {
            Some(Json::Str(p)) => Some(p),
            _ => None,
        };
        let codex = is_codex_session(o);
        let (kinds, path) = match event {
            "SessionStart" if text(hook, "source") == Some(&units("resume")) => {
                (vec![Kind::Proceed(&[0])], named)
            }
            "Stop" => {
                let mut kinds = Vec::new();
                if !said && !codex {
                    kinds.push(Kind::Proceed(&STOP_DELAYS_MS));
                }
                if !codex {
                    let prompt = text(hook, "prompt_id").cloned();
                    kinds.push(Kind::Interrupt(prompt));
                }
                if let Some(Json::Num(since)) = field(o, "stopHooksSince") {
                    kinds.push(Kind::StopHooks(*since));
                }
                (kinds, named.or_else(|| text(o, "transcriptPath")))
            }
            _ => return Vec::new(),
        };
        let Some(path) = path.filter(|p| !p.is_empty()) else {
            return Vec::new();
        };
        let path = String::from_utf16_lossy(path);
        let turn = self.of(id);
        let (card, generation) = (turn.card, turn.generation);
        kinds
            .into_iter()
            .filter(|k| !(codex && matches!(k, Kind::Proceed(_))))
            .map(|kind| Check {
                path: path.clone(),
                card,
                generation,
                kind,
            })
            .collect()
    }
}

impl Store {
    fn card_of(&self, card: u64) -> Option<(Units, u64)> {
        let found = self.turns.by_id.iter().find(|(_, t)| t.card == card)?;
        Some((found.0.clone(), found.1.generation))
    }

    /// A check's read number `n`, by its answer (none: no file): what it means for the card now.
    pub fn read_for(&mut self, c: &Check, n: usize, said: Option<bool>, now: f64) -> Outcome {
        let Some((id, generation)) = self.card_of(c.card) else {
            return Outcome::Done(None);
        };
        let Some(o) = self.sessions.get_mut(&id) else {
            return Outcome::Done(None);
        };
        if let Kind::StopHooks(since) = c.kind {
            let same = field(o, "stopHooksSince") == Some(&Json::Num(since));
            let over = same && said == Some(true);
            if over {
                put(o, "stopHooksSince", Json::Null);
            }
            return Outcome::Done(over.then_some(id));
        }
        // The user already acted (a new prompt, a new session), or it ended: moot.
        if generation != c.generation || field(o, "status") == Some(&s("ended")) {
            return Outcome::Done(None);
        }
        let last = n + 1 >= c.delays().len();
        if matches!(c.kind, Kind::Interrupt(_)) {
            if said == Some(true) {
                return Outcome::Done(confirm_cancel(o, now).then_some(id));
            }
        } else {
            let pending = truthy(field(o, "pendingProceedAt"));
            if said == Some(true) {
                if !pending {
                    put(o, "pendingProceedAt", Json::Num(now));
                }
                return Outcome::Done((!pending).then_some(id));
            }
            if last && said == Some(false) && pending {
                put(o, "pendingProceedAt", Json::Null);
                return Outcome::Done(Some(id));
            }
        }
        match last {
            true => Outcome::Done(None),
            false => Outcome::Again,
        }
    }

    /// `endTurnStoppedByUser`: whether the card changed (it is saved and announced).
    pub fn end_stopped_turn(&mut self, id: &Units, stopped: &StoppedTurn, now: f64) -> bool {
        let Some(o) = self.sessions.get(id) else {
            return false;
        };
        let status_before = field(o, "status").cloned().unwrap_or(Json::Null);
        if !["prompting", "working", "approval", "input"]
            .iter()
            .any(|w| status_before == s(w))
        {
            return false;
        }
        let dialog_call = match field(o, "pendingRequest") {
            Some(Json::Obj(r)) => text(r, "toolUseId").cloned(),
            _ => None,
        };
        let cli = requests::cli_of(field(o, "cliSource"));
        let turn = self.turns.of(id);
        // `declinedOpenDialog`.
        let declined = dialog_call.is_some_and(|call| {
            stopped.rejected_tool_use_ids.contains(&call)
                && turn.calls.iter().find(|(c, _)| *c == call).map(|(_, t)| t)
                    == stopped.turn_id.as_ref()
        });
        if let (Some(running), Some(named)) = (&turn.id, &stopped.turn_id) {
            if running != named && !declined {
                return false;
            }
        }
        // The marker Claude writes for a prompt typed into a busy turn.
        if let (Some(at), Some(prompted)) = (stopped.at, turn.prompted_at) {
            if (at - prompted).abs() <= TYPED_PROMPT_MARKER_MS {
                return false;
            }
        }
        let named = stopped.turn_id.clone().or_else(|| turn.id.clone());
        let named = named.unwrap_or_default();
        if turn.ended.as_ref() == Some(&named) {
            return false;
        }
        turn.ended = Some(named);
        self.approval_due.remove(id);
        let before = self.requests.get(id).cloned();
        let none = Object::default();
        let next = requests::next(before.as_ref(), "Stop", &none, cli, now, &mut new_uuid);
        let Some(o) = self.sessions.get_mut(id) else {
            return false;
        };
        // `clearApprovalTimer`.
        for key in ["pendingTool", "pendingToolDetail", "waitingDetail"] {
            put(o, key, Json::Null);
        }
        put(o, "status", s("waiting"));
        put(o, "animationState", s("Waiting"));
        put(o, "emote", Json::Null);
        put(o, "totalToolCalls", Json::Num(0.0));
        put(o, "lastActivityAt", Json::Num(now));
        let left = match next {
            Next::Set(r) => r,
            Next::Keep => before.clone(),
        };
        let value = left.as_ref().map(|r| Json::Obj(r.value.clone()));
        put(o, "pendingRequest", value.unwrap_or(Json::Null));
        match left {
            Some(r) => self.requests.insert(id.clone(), r),
            None => self.requests.remove(id),
        };
        put(o, "compacting", Json::Null);
        put(o, "stopHooksSince", Json::Null);
        self.hold_for_subagent_dialog(id, "Stop", before.as_ref(), status_before);
        let Some(o) = self.sessions.get_mut(id) else {
            return false;
        };
        let events = arr(o, "events");
        events.push(obj(vec![
            ("type", s("Stop")),
            ("timestamp", Json::Num(now)),
            ("detail", s("Stopped by you")),
        ]));
        if events.len() > 50 {
            events.remove(0);
        }
        confirm_cancel(o, now);
        true
    }

    /// `resumeQueueAfterCancel`; false when the card was not held.
    pub fn resume_after_cancel(&mut self, id: &Units) -> bool {
        let held = |o: &&mut Object| truthy(field(o, "userCancelledAt"));
        let Some(o) = self.sessions.get_mut(id).filter(held) else {
            return false;
        };
        put(o, "userCancelledAt", Json::Null);
        true
    }

    // ---- Live model and effort ---------------------------------------------------

    /// The file each live card's runtime is read from: Claude's transcript, or Codex's rollout (by its id).
    pub fn runtime_sources(&self) -> Vec<Result<String, Units>> {
        self.order
            .iter()
            .filter_map(|id| {
                let o = self.sessions.get(id)?;
                live(o).then(|| source_of(o))?
            })
            .collect()
    }

    /// `readTranscript`: what a file's last lines say about the cards read from it. The cards to announce, in
    /// order, and whether each is saved too. `rollout` names a Codex card's file.
    pub fn read_transcript(
        &mut self,
        path: &str,
        rollout: impl Fn(&[u16]) -> Option<String>,
        said: &Said,
        now: f64,
    ) -> Vec<(Units, bool)> {
        let on = |o: &Object| match source_of(o) {
            Some(Ok(own)) => own == path,
            Some(Err(id)) => rollout(&id).is_some_and(|own| own == path),
            None => false,
        };
        let cards: Vec<(Units, bool)> = self
            .order
            .iter()
            .filter_map(|id| Some((id, self.sessions.get(id)?)))
            .filter(|(_, o)| on(o))
            .map(|(id, o)| (id.clone(), live(o)))
            .collect();
        let alive = || cards.iter().filter(|c| c.1).map(|c| &c.0);
        let mut told = Vec::new();
        if ["modelAt", "effortAt"]
            .iter()
            .any(|k| field(&said.reading, k).is_some())
        {
            for id in alive() {
                if self.apply_runtime(id, &said.reading) {
                    told.push((id.clone(), false));
                }
            }
        }
        if let Some(stopped) = &said.stopped {
            for id in alive() {
                if self.end_stopped_turn(id, stopped, now) {
                    told.push((id.clone(), true));
                }
            }
        }
        for (id, _) in &cards {
            let Some(o) = self.sessions.get_mut(id) else {
                continue;
            };
            let waits = num(o, "stopHooksSince") != 0.0;
            if waits && said.settled {
                put(o, "stopHooksSince", Json::Null);
                told.push((id.clone(), false));
            }
        }
        told
    }

    /// `applyToSession`: a status-line snapshot of this card (Claude's tap only).
    pub fn apply_status_line(&mut self, id: &Units, reading: &Object) -> bool {
        let takes = self
            .sessions
            .get(id)
            .is_some_and(|o| field(o, "status") != Some(&s("ended")) && !is_codex_session(o));
        takes && self.apply_runtime(id, reading)
    }

    /// `applyRuntimeReading`; whether the card is announced.
    pub fn apply_runtime(&mut self, id: &Units, reading: &Object) -> bool {
        let Some(o) = self.sessions.get_mut(id) else {
            return false;
        };
        let prev = match field(o, "runtime") {
            Some(Json::Obj(r)) => Some(r.clone()),
            _ => None,
        };
        let Some(next) = runtime::merge(prev.as_ref(), reading) else {
            return false;
        };
        let visible = runtime::visibly_changed(prev.as_ref(), &next);
        let (model, effort) = (field(o, "model").cloned(), field(o, "effortLevel").cloned());
        let flags = runtime::launch_flags(Some(&next), model.clone(), effort.clone());
        let changed = flags.0 != model || flags.1 != effort;
        put(o, "runtime", Json::Obj(next));
        if let Some(model) = flags.0 {
            put(o, "model", model);
        }
        match flags.1 {
            Some(effort) => put(o, "effortLevel", effort),
            None => {
                o.remove(&units("effortLevel"));
            }
        }
        visible || changed
    }
}

fn live(o: &Object) -> bool {
    field(o, "status") != Some(&s("ended"))
}

/// `runtimeSourcePath`: a path, or the Codex session whose rollout it is.
fn source_of(o: &Object) -> Option<Result<String, Units>> {
    if is_codex_session(o) {
        return text(o, "sessionId").cloned().map(Err);
    }
    let path = text(o, "transcriptPath").filter(|p| !p.is_empty())?;
    Some(Ok(String::from_utf16_lossy(path)))
}

/// `confirmUserCancel`: hold the queue for a turn the user stopped.
fn confirm_cancel(o: &mut Object, now: f64) -> bool {
    if truthy(field(o, "userCancelledAt")) {
        return false;
    }
    put(o, "userCancelledAt", Json::Num(now));
    put(o, "interruption", Json::Null);
    put(o, "pendingProceedAt", Json::Null);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Stop's read that lands after the next Stop set a new mark leaves that mark alone.
    #[test]
    fn a_stop_hooks_read_clears_only_its_own_mark() {
        let mut store = Store::default();
        let (id, mut card) = (units("a"), Object::default());
        put(&mut card, "stopHooksSince", Json::Num(7.0));
        store.sessions.insert(id.clone(), card);
        let check = |store: &mut Store, since| Check {
            path: "/t.jsonl".into(),
            card: store.turns.of(&id).card,
            generation: 0,
            kind: Kind::StopHooks(since),
        };
        let lines = [
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"x"}]}}"#,
            r#"{"type":"system","subtype":"stop_hook_summary"}"#,
        ]
        .map(units);
        let old = check(&mut store, 5.0);
        assert_eq!(
            store.read_for(&old, 0, Some(old.answer(&lines)), 9.0),
            Outcome::Done(None)
        );
        let own = check(&mut store, 7.0);
        let told = store.read_for(&own, 0, Some(own.answer(&lines)), 9.0);
        assert_eq!(told, Outcome::Done(Some(id.clone())));
        assert_eq!(
            field(&store.sessions[&id], "stopHooksSince"),
            Some(&Json::Null)
        );
    }
}
