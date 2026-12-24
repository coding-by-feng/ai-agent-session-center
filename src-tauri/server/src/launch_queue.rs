//! `server/launchQueue.ts`: paces the agent launches a workspace restore types.
//!
//! At most `max` restored launches run at once, in the order they were asked for. A card a device
//! opens while it waits starts at once, even past `max` (`promote`). A slot frees when the
//! terminal's CLI sends its first hook, when the terminal goes away (`release`), or when its time
//! runs out (`expire`, which the caller schedules for each started launch).
//!
//! The queue holds no clock: every call returns the launches to start now, each with the
//! generation its `expire` must name, so a stale timer never frees a later slot of the same terminal.

use std::collections::HashMap;

/// `MAX_CONCURRENT_LAUNCHES`.
pub const MAX_CONCURRENT_LAUNCHES: usize = 4;
/// `LAUNCH_SLOT_TIMEOUT_MS`.
pub const LAUNCH_SLOT_TIMEOUT_MS: u64 = 20_000;

/// A launch to start now: its terminal, the generation for its `expire`, and what starts it.
pub type Started<S> = (String, u64, S);

pub struct LaunchQueue<S> {
    max: usize,
    next_gen: u64,
    running: HashMap<String, u64>,
    waiting: Vec<(String, S)>,
}

impl<S> LaunchQueue<S> {
    pub fn new(max: usize) -> Self {
        Self {
            max,
            next_gen: 0,
            running: HashMap::new(),
            waiting: Vec::new(),
        }
    }

    fn start_one(&mut self, id: String, start: S) -> Started<S> {
        self.next_gen += 1;
        self.running.insert(id.clone(), self.next_gen);
        (id, self.next_gen, start)
    }

    fn pump(&mut self) -> Vec<Started<S>> {
        let mut out = Vec::new();
        while self.running.len() < self.max && !self.waiting.is_empty() {
            let (id, start) = self.waiting.remove(0);
            out.push(self.start_one(id, start));
        }
        out
    }

    /// Start now if a slot is free, else once one frees. A second enqueue for one terminal is ignored.
    pub fn enqueue(&mut self, id: &str, start: S) -> Vec<Started<S>> {
        if self.running.contains_key(id) || self.waiting.iter().any(|(w, _)| w == id) {
            return Vec::new();
        }
        self.waiting.push((id.to_string(), start));
        self.pump()
    }

    /// The terminal's CLI reported, or the terminal is gone: free its slot, or drop it from the line
    /// (its start is dropped with it).
    pub fn release(&mut self, id: &str) -> Vec<Started<S>> {
        if self.running.remove(id).is_some() {
            return self.pump();
        }
        self.waiting.retain(|(w, _)| w != id);
        Vec::new()
    }

    /// The slot's time ran out: free it, if it is still that launch's.
    pub fn expire(&mut self, id: &str, generation: u64) -> Vec<Started<S>> {
        match self.running.get(id) {
            Some(g) if *g == generation => self.release(id),
            _ => Vec::new(),
        }
    }

    /// Someone opened this card: if it is still waiting, start it now.
    pub fn promote(&mut self, id: &str) -> Option<Started<S>> {
        let at = self.waiting.iter().position(|(w, _)| w == id)?;
        let (id, start) = self.waiting.remove(at);
        Some(self.start_one(id, start))
    }

    /// `(running, waiting)`.
    pub fn stats(&self) -> (usize, usize) {
        (self.running.len(), self.waiting.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(started: Vec<Started<()>>) -> Vec<String> {
        started.into_iter().map(|(id, _, _)| id).collect()
    }

    fn add_all(q: &mut LaunchQueue<()>, list: &[&str]) -> Vec<String> {
        list.iter().flat_map(|id| ids(q.enqueue(id, ()))).collect()
    }

    #[test]
    fn starts_at_most_max_in_order_and_the_next_when_one_reports() {
        let mut q = LaunchQueue::new(2);
        assert_eq!(add_all(&mut q, &["a", "b", "c", "d"]), ["a", "b"]);
        assert_eq!(q.stats(), (2, 2));
        assert_eq!(ids(q.release("b")), ["c"]);
        assert_eq!(ids(q.release("a")), ["d"]);
    }

    #[test]
    fn frees_a_slot_when_its_time_runs_out_and_ignores_a_stale_timer() {
        let mut q = LaunchQueue::new(1);
        let first = q.enqueue("a", ());
        assert_eq!(q.enqueue("b", ()).len(), 0);
        let generation = first[0].1;
        assert!(q.expire("a", generation + 1).is_empty());
        assert_eq!(ids(q.expire("a", generation)), ["b"]);
        // `a` again, after its first slot: the old timer no longer frees it.
        assert!(q.release("b").is_empty());
        let again = q.enqueue("a", ());
        assert_eq!(again.len(), 1);
        assert!(q.expire("a", generation).is_empty());
        assert_eq!(q.stats(), (1, 0));
    }

    #[test]
    fn drops_a_waiting_launch_whose_terminal_went_away() {
        let mut q = LaunchQueue::new(1);
        assert_eq!(add_all(&mut q, &["a", "b", "c"]), ["a"]);
        assert!(q.release("b").is_empty());
        assert_eq!(ids(q.release("a")), ["c"]);
    }

    #[test]
    fn starts_an_opened_card_at_once_even_past_max() {
        let mut q = LaunchQueue::new(1);
        add_all(&mut q, &["a", "b", "c"]);
        assert_eq!(q.promote("c").map(|(id, _, _)| id).as_deref(), Some("c"));
        assert_eq!(q.stats(), (2, 1));
        assert!(q.promote("a").is_none());
    }

    #[test]
    fn ignores_a_second_enqueue_and_a_release_for_an_unknown_terminal() {
        let mut q = LaunchQueue::new(2);
        assert_eq!(add_all(&mut q, &["a", "a"]), ["a"]);
        assert!(q.release("zzz").is_empty());
        assert_eq!(q.stats(), (1, 0));
    }
}
