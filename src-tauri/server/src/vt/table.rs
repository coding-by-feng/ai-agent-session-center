//! `parser/EscapeSequenceParser.ts`'s transition table and `parser/Params.ts`.
use std::sync::LazyLock;

#[derive(Clone, Copy, PartialEq)]
#[repr(u8)]
pub enum Action {
    Ignore,
    Error,
    Print,
    Execute,
    CsiDispatch,
    Param,
    Collect,
    EscDispatch,
    Clear,
    /// OSC_END and DCS_UNHOOK: the string is over, and an ESC that ended it starts a sequence.
    EndString,
}
use Action::*;

pub const GROUND: u8 = 0;
pub const ESCAPE: u8 = 1;
const ESCAPE_INTERMEDIATE: u8 = 2;
const CSI_ENTRY: u8 = 3;
const CSI_PARAM: u8 = 4;
const CSI_INTERMEDIATE: u8 = 5;
const CSI_IGNORE: u8 = 6;
const SOS_PM_APC: u8 = 7;
const OSC: u8 = 8;
const DCS_ENTRY: u8 = 9;
const DCS_PARAM: u8 = 10;
const DCS_IGNORE: u8 = 11;
const DCS_INTERMEDIATE: u8 = 12;
const DCS_PASSTHROUGH: u8 = 13;
/// Every printable character past ASCII.
pub const NON_ASCII: u32 = 0xa0;
const CODES: usize = 0xa1;

struct Builder(Vec<(Action, u8)>);

impl Builder {
    fn add(
        &mut self,
        codes: impl IntoIterator<Item = u32>,
        state: u8,
        action: Action,
        next: u8,
    ) -> &mut Self {
        for code in codes {
            self.0[state as usize * CODES + code as usize] = (action, next);
        }
        self
    }
}

fn controls() -> impl Iterator<Item = u32> {
    (0x00..0x18).chain([0x19]).chain(0x1c..0x20)
}

/// What an OSC, DCS or APC string holds never reaches the screen, so its bytes are ignored here where
/// xterm hands them to a handler.
static TABLE: LazyLock<Vec<(Action, u8)>> = LazyLock::new(|| {
    let mut t = Builder(vec![(Error, GROUND); 14 * CODES]);
    let printable = || 0x20..0x7f;
    t.add(printable(), GROUND, Print, GROUND);
    for state in GROUND..=DCS_PASSTHROUGH {
        t.add([0x18, 0x1a, 0x99, 0x9a], state, Execute, GROUND)
            .add(0x80..0x90, state, Execute, GROUND)
            .add(0x91..0x98, state, Execute, GROUND)
            .add([0x9c], state, Ignore, GROUND)
            .add([0x1b], state, Clear, ESCAPE)
            .add([0x9d], state, Ignore, OSC)
            .add([0x98, 0x9e, 0x9f], state, Ignore, SOS_PM_APC)
            .add([0x9b], state, Clear, CSI_ENTRY)
            .add([0x90], state, Clear, DCS_ENTRY);
    }
    for state in [
        GROUND,
        ESCAPE,
        CSI_ENTRY,
        CSI_PARAM,
        CSI_IGNORE,
        CSI_INTERMEDIATE,
        ESCAPE_INTERMEDIATE,
    ] {
        t.add(controls(), state, Execute, state);
    }
    for state in [
        OSC,
        SOS_PM_APC,
        DCS_ENTRY,
        DCS_IGNORE,
        DCS_PARAM,
        DCS_INTERMEDIATE,
        DCS_PASSTHROUGH,
    ] {
        t.add(controls(), state, Ignore, state);
    }
    for state in [
        ESCAPE,
        CSI_ENTRY,
        CSI_PARAM,
        CSI_INTERMEDIATE,
        CSI_IGNORE,
        OSC,
        SOS_PM_APC,
        DCS_ENTRY,
        DCS_PARAM,
        DCS_INTERMEDIATE,
        DCS_IGNORE,
        DCS_PASSTHROUGH,
    ] {
        t.add([0x7f], state, Ignore, state);
    }
    t.add([0x5d], ESCAPE, Ignore, OSC)
        .add(printable(), OSC, Ignore, OSC)
        .add([0x9c, 0x1b, 0x18, 0x1a, 0x07], OSC, EndString, GROUND)
        .add([0x58, 0x5e, 0x5f], ESCAPE, Ignore, SOS_PM_APC)
        .add(printable(), SOS_PM_APC, Ignore, SOS_PM_APC)
        .add([0x5b], ESCAPE, Clear, CSI_ENTRY)
        .add(0x40..0x7f, CSI_ENTRY, CsiDispatch, GROUND)
        .add(0x30..0x3c, CSI_ENTRY, Param, CSI_PARAM)
        .add(0x3c..0x40, CSI_ENTRY, Collect, CSI_PARAM)
        .add(0x30..0x3c, CSI_PARAM, Param, CSI_PARAM)
        .add(0x40..0x7f, CSI_PARAM, CsiDispatch, GROUND)
        .add(0x3c..0x40, CSI_PARAM, Ignore, CSI_IGNORE)
        .add(0x20..0x40, CSI_IGNORE, Ignore, CSI_IGNORE)
        .add(0x40..0x7f, CSI_IGNORE, Ignore, GROUND)
        .add(0x20..0x30, CSI_ENTRY, Collect, CSI_INTERMEDIATE)
        .add(0x20..0x30, CSI_INTERMEDIATE, Collect, CSI_INTERMEDIATE)
        .add(0x30..0x40, CSI_INTERMEDIATE, Ignore, CSI_IGNORE)
        .add(0x40..0x7f, CSI_INTERMEDIATE, CsiDispatch, GROUND)
        .add(0x20..0x30, CSI_PARAM, Collect, CSI_INTERMEDIATE)
        .add(0x20..0x30, ESCAPE, Collect, ESCAPE_INTERMEDIATE)
        .add(
            0x20..0x30,
            ESCAPE_INTERMEDIATE,
            Collect,
            ESCAPE_INTERMEDIATE,
        )
        .add(0x30..0x7f, ESCAPE_INTERMEDIATE, EscDispatch, GROUND)
        .add(0x30..0x50, ESCAPE, EscDispatch, GROUND)
        .add(0x51..0x58, ESCAPE, EscDispatch, GROUND)
        .add([0x59, 0x5a, 0x5c], ESCAPE, EscDispatch, GROUND)
        .add(0x60..0x7f, ESCAPE, EscDispatch, GROUND)
        .add([0x50], ESCAPE, Clear, DCS_ENTRY)
        .add(0x20..0x30, DCS_ENTRY, Collect, DCS_INTERMEDIATE)
        .add(0x30..0x3c, DCS_ENTRY, Param, DCS_PARAM)
        .add(0x3c..0x40, DCS_ENTRY, Collect, DCS_PARAM)
        .add(0x20..0x80, DCS_IGNORE, Ignore, DCS_IGNORE)
        .add(0x30..0x3c, DCS_PARAM, Param, DCS_PARAM)
        .add(0x3c..0x40, DCS_PARAM, Ignore, DCS_IGNORE)
        .add(0x20..0x30, DCS_PARAM, Collect, DCS_INTERMEDIATE)
        .add(0x20..0x30, DCS_INTERMEDIATE, Collect, DCS_INTERMEDIATE)
        .add(0x30..0x40, DCS_INTERMEDIATE, Ignore, DCS_IGNORE);
    for state in [DCS_INTERMEDIATE, DCS_PARAM, DCS_ENTRY] {
        t.add(0x40..0x7f, state, Ignore, DCS_PASSTHROUGH);
    }
    t.add(printable(), DCS_PASSTHROUGH, Ignore, DCS_PASSTHROUGH)
        .add([0x1b, 0x9c, 0x18, 0x1a], DCS_PASSTHROUGH, EndString, GROUND)
        .add([NON_ASCII], GROUND, Print, GROUND);
    for state in [OSC, CSI_IGNORE, DCS_IGNORE, DCS_PASSTHROUGH] {
        t.add([NON_ASCII], state, Ignore, state);
    }
    t.0
});

pub fn transition(state: u8, code: u32) -> (Action, u8) {
    TABLE[state as usize * CODES + code.min(NON_ASCII) as usize]
}

const MAX_PARAMS: usize = 32;

/// A sequence's numbers, each with its `:` numbers.
#[derive(Default)]
pub struct Params {
    all: Vec<(i32, Vec<i32>)>,
    subs: usize,
    reject_digits: bool,
    reject_sub_digits: bool,
    digit_is_sub: bool,
}

impl Params {
    /// `reset()` then `addParam(0)`: the first number is 0 until it is written.
    pub fn clear(&mut self) {
        *self = Self::default();
        self.add();
    }

    pub fn add(&mut self) {
        self.digit_is_sub = false;
        if self.all.len() >= MAX_PARAMS {
            self.reject_digits = true;
        } else {
            self.all.push((0, Vec::new()));
        }
    }

    pub fn add_sub(&mut self) {
        self.digit_is_sub = true;
        if self.reject_digits || self.subs >= MAX_PARAMS {
            self.reject_sub_digits = true;
        } else if let Some((_, subs)) = self.all.last_mut() {
            subs.push(-1);
            self.subs += 1;
        }
    }

    pub fn digit(&mut self, value: i32) {
        if self.reject_digits || (self.digit_is_sub && self.reject_sub_digits) {
            return;
        }
        // The last sub number anywhere: `:` writes one before its digits, unless it was refused.
        let Some(last) = (if self.digit_is_sub {
            self.all.iter_mut().rev().find_map(|(_, s)| s.last_mut())
        } else {
            self.all.last_mut().map(|(v, _)| v)
        }) else {
            return;
        };
        *last = match *last {
            -1 => value,
            n => n.saturating_mul(10).saturating_add(value),
        };
    }

    pub fn len(&self) -> usize {
        self.all.len()
    }

    /// The number at `at`, 0 when there is none.
    pub fn get(&self, at: usize) -> i32 {
        self.all.get(at).map_or(0, |(v, _)| *v)
    }

    pub fn subs(&self, at: usize) -> &[i32] {
        self.all.get(at).map_or(&[], |(_, s)| s)
    }

    /// `params[0] || 1`.
    pub fn count(&self) -> i64 {
        match self.get(0) {
            0 => 1,
            n => i64::from(n),
        }
    }
}
