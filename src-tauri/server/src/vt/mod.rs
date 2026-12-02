//! A terminal's screen as xterm draws it: the part of `@xterm/xterm` 5.5 that `headlessScreen.ts` uses
//! (no scrollback, no resize, no colours). Kept line by line, its slips included, because what the
//! screen readers see decides what is typed back.
mod charset;
mod line;
mod table;
mod utf8;
mod width;

use line::{Attr, Cell, Line};
use table::{Action, Params};
use width::Joined;

const MAX_CHUNK: usize = 131_072;
/// Characters one screen may repeat with REP. xterm has no bound (it throws, and ends Node, past what it can
/// allocate).
const MAX_REPEATED: usize = 1 << 22;
const TAB: usize = 8;

/// `IBuffer`, without scrollback: its lines are the screen's rows.
struct Buffer {
    lines: Vec<Line>,
    x: usize,
    y: usize,
    top: usize,
    bottom: usize,
    tabs: Vec<bool>,
    saved: Saved,
}

#[derive(Clone, Copy, Default)]
struct Saved {
    x: usize,
    y: usize,
    attr: Attr,
    charset: Option<u8>,
}

fn tab_stops(cols: usize) -> Vec<bool> {
    (0..cols + 2).map(|x| x < cols && x % TAB == 0).collect()
}

impl Buffer {
    fn new(cols: usize, rows: usize, filled: bool) -> Self {
        let lines = if filled { rows } else { 0 };
        Self {
            lines: vec![Line::blank(cols); lines],
            x: 0,
            y: 0,
            top: 0,
            bottom: rows - 1,
            tabs: tab_stops(cols),
            saved: Saved::default(),
        }
    }

    fn line(&mut self) -> &mut Line {
        let y = self.y;
        &mut self.lines[y]
    }

    fn next_stop(&self, cols: usize) -> usize {
        let mut x = self.x + 1;
        while x < cols && !self.tabs[x] {
            x += 1;
        }
        x.min(cols - 1)
    }

    fn prev_stop(&self) -> usize {
        let mut x = self.x.saturating_sub(1);
        while x > 0 && !self.tabs[x] {
            x -= 1;
        }
        x
    }
}

struct Modes {
    insert: bool,
    origin: bool,
    wraparound: bool,
    reverse_wraparound: bool,
}

const DEFAULT_MODES: Modes = Modes {
    insert: false,
    origin: false,
    wraparound: true,
    reverse_wraparound: false,
};

#[derive(Default)]
struct Charsets {
    current: Option<u8>,
    level: usize,
    sets: [Option<u8>; 4],
}

impl Charsets {
    fn level(&mut self, level: usize) {
        self.level = level;
        self.current = self.sets[level];
    }

    fn set(&mut self, at: usize, charset: Option<u8>) {
        self.sets[at] = charset;
        if self.level == at {
            self.current = charset;
        }
    }
}

struct Terminal {
    cols: usize,
    rows: usize,
    normal: Buffer,
    alt: Buffer,
    on_alt: bool,
    attr: Attr,
    modes: Modes,
    /// LNM: an option in xterm, so no reset clears it.
    convert_eol: bool,
    charsets: Charsets,
    state: u8,
    collect: u32,
    params: Params,
    before: Joined,
    repeated: usize,
}

impl Terminal {
    fn new(cols: usize, rows: usize) -> Self {
        let (cols, rows) = (cols.max(2), rows.max(1));
        let mut params = Params::default();
        params.clear();
        Self {
            cols,
            rows,
            normal: Buffer::new(cols, rows, true),
            alt: Buffer::new(cols, rows, false),
            on_alt: false,
            attr: Attr::default(),
            modes: DEFAULT_MODES,
            convert_eol: false,
            charsets: Charsets::default(),
            state: table::GROUND,
            collect: 0,
            params,
            before: Joined::default(),
            repeated: 0,
        }
    }

    fn buf(&mut self) -> &mut Buffer {
        match self.on_alt {
            true => &mut self.alt,
            false => &mut self.normal,
        }
    }

    fn write(&mut self, bytes: &[u8]) {
        let (mut decoder, mut codes) = (utf8::Decoder::default(), Vec::new());
        for chunk in bytes.chunks(MAX_CHUNK) {
            decoder.decode(chunk, &mut codes);
            self.parse(&codes);
        }
    }

    fn parse(&mut self, data: &[u32]) {
        let mut i = 0;
        while let Some(&code) = data.get(i) {
            let (action, mut next) = table::transition(self.state, code);
            match action {
                Action::Ignore | Action::Error => {}
                Action::Print => {
                    let run = data[i + 1..]
                        .iter()
                        .position(|c| *c < 0x20 || (*c > 0x7e && *c < table::NON_ASCII));
                    let end = run.map_or(data.len(), |n| i + 1 + n);
                    self.print(&data[i..end]);
                    i = end - 1;
                }
                Action::Execute => {
                    self.execute(code);
                    self.before = Joined::default();
                }
                Action::Clear => self.clear_sequence(),
                Action::Collect => self.collect = self.collect << 8 | code,
                Action::Param => match code {
                    0x3b => self.params.add(),
                    0x3a => self.params.add_sub(),
                    digit => self.params.digit(digit as i32 - 48),
                },
                Action::CsiDispatch => {
                    self.csi(self.collect << 8 | code);
                    self.before = Joined::default();
                }
                Action::EscDispatch => {
                    self.esc(self.collect << 8 | code);
                    self.before = Joined::default();
                }
                Action::EndString => {
                    if code == 0x1b {
                        next |= table::ESCAPE;
                    }
                    self.clear_sequence();
                    self.before = Joined::default();
                }
            }
            self.state = next;
            i += 1;
        }
    }

    fn clear_sequence(&mut self) {
        self.params.clear();
        self.collect = 0;
    }

    fn print(&mut self, data: &[u32]) {
        let (cols, attr, charset) = (self.cols, self.attr, self.charsets.current);
        let (insert, wraparound) = (self.modes.insert, self.modes.wraparound);
        let mut before = self.before;
        let b = self.buf();
        if b.x > 0 && !data.is_empty() && b.lines[b.y].width(b.x - 1) == 2 {
            let x = b.x - 1;
            b.line().set(x, Cell::blank(attr));
        }
        for &code in data {
            let code = match charset {
                Some(name) if code < 127 => charset::translate(name, code).unwrap_or(code),
                _ => code,
            };
            let now = width::properties(code, before);
            let old = if now.joins { before.width } else { 0 };
            before = now;
            let b = self.buf();
            if b.x + usize::from(now.width - old) > cols {
                if wraparound {
                    self.wrap(attr);
                } else {
                    b.x = cols - 1;
                    if now.width == 2 {
                        continue;
                    }
                }
            }
            let b = self.buf();
            if now.joins && b.x > 0 {
                let back = if b.line_width(b.x - 1) > 0 { 1 } else { 2 };
                if let Some(at) = b.x.checked_sub(back) {
                    b.line().join(at, code, now.width);
                }
                continue;
            }
            let x = b.x;
            if insert {
                let line = b.line();
                line.insert(x, i64::from(now.width - old), &Cell::blank(attr));
                if line.width(cols - 1) == 2 {
                    line.set(cols - 1, Cell::blank(attr));
                }
            }
            b.line().set(x, Cell::new(code, now.width, attr));
            b.x += 1;
            for _ in 1..now.width {
                let x = b.x;
                b.line().set(x, Cell::new(0, 0, attr));
                b.x += 1;
            }
        }
        self.before = before;
        let b = self.buf();
        let x = b.x;
        let line = b.line();
        if x < cols && !data.is_empty() && line.width(x) == 0 && !line.has_content(x) {
            line.set(x, Cell::blank(attr));
        }
    }

    /// The text reached the right edge: carry on one row down.
    fn wrap(&mut self, attr: Attr) {
        let (cols, rows) = (self.cols, self.rows);
        let b = self.buf();
        let from = b.x;
        b.x = 0;
        let blank = |line: &mut Line| {
            for at in from..cols {
                line.set(at, Cell::blank(attr));
            }
        };
        blank(b.line());
        if b.y == b.bottom {
            b.scroll(cols, true);
            // A screen of one row scrolls by clearing the very row that was just left.
            if rows == 1 {
                blank(b.line());
            }
            return;
        }
        b.y = (b.y + 1).min(rows - 1);
        b.line().wrapped = true;
    }

    fn execute(&mut self, code: u32) {
        match code {
            0x0a..=0x0c => self.line_feed(),
            0x0d => self.buf().x = 0,
            0x08 => self.backspace(),
            0x09 => {
                let cols = self.cols;
                let b = self.buf();
                if b.x < cols {
                    b.x = b.next_stop(cols);
                }
            }
            0x0e => self.charsets.level(1),
            0x0f => self.charsets.level(0),
            0x84 => self.index(),
            0x85 => self.next_line(),
            0x88 => self.tab_set(),
            _ => {}
        }
    }

    fn line_feed(&mut self) {
        let (cols, rows, eol) = (self.cols, self.rows, self.convert_eol);
        let b = self.buf();
        if eol {
            b.x = 0;
        }
        if b.y == b.bottom {
            b.scroll(cols, false);
        } else if b.y + 1 < rows {
            b.y += 1;
            b.line().wrapped = false;
        }
        if b.x >= cols {
            b.x -= 1;
        }
    }

    fn backspace(&mut self) {
        if !self.modes.reverse_wraparound {
            self.restrict(self.cols - 1);
            let b = self.buf();
            b.x = b.x.saturating_sub(1);
            return;
        }
        let cols = self.cols;
        self.restrict(cols);
        let b = self.buf();
        if b.x > 0 {
            b.x -= 1;
        } else if b.y > b.top && b.y <= b.bottom && b.line().wrapped {
            b.line().wrapped = false;
            b.y -= 1;
            b.x = cols - 1;
            let x = b.x;
            let line = b.line();
            if line.width(x) != 0 && !line.has_content(x) {
                b.x -= 1;
            }
        }
        self.restrict(cols - 1);
    }

    fn next_line(&mut self) {
        self.buf().x = 0;
        self.index();
    }

    fn index(&mut self) {
        let (cols, rows) = (self.cols, self.rows);
        self.restrict(cols - 1);
        let b = self.buf();
        if b.y == b.bottom {
            b.scroll(cols, false);
        } else {
            b.y = (b.y + 1).min(rows - 1);
        }
        self.restrict(cols - 1);
    }

    fn reverse_index(&mut self) {
        let cols = self.cols;
        self.restrict(cols - 1);
        let b = self.buf();
        if b.y == b.top {
            b.lines.remove(b.bottom);
            b.lines.insert(b.top, Line::blank(cols));
        } else {
            b.y = b.y.saturating_sub(1);
            self.restrict(cols - 1);
        }
    }

    fn tab_set(&mut self) {
        let b = self.buf();
        let x = b.x;
        if let Some(stop) = b.tabs.get_mut(x) {
            *stop = true;
        }
    }

    /// `_restrictCursor`.
    fn restrict(&mut self, max: usize) {
        let (rows, origin) = (self.rows, self.modes.origin);
        let b = self.buf();
        b.x = b.x.min(max);
        b.y = match origin {
            true => b.y.max(b.top).min(b.bottom),
            false => b.y.min(rows - 1),
        };
    }

    /// `_setCursor`: past an edge is the edge.
    fn set_cursor(&mut self, x: i64, y: i64) {
        let (cols, rows, origin) = (self.cols as i64, self.rows as i64, self.modes.origin);
        let b = self.buf();
        let (top, bottom) = match origin {
            true => (b.top as i64, b.bottom as i64),
            false => (0, rows - 1),
        };
        b.x = x.clamp(0, cols - 1) as usize;
        b.y = (top + y).clamp(top, bottom) as usize;
    }

    fn move_cursor(&mut self, x: i64, y: i64) {
        self.restrict(self.cols - 1);
        let b = self.buf();
        let (x, y) = (b.x as i64 + x, b.y as i64 + y);
        self.set_cursor(x, y);
    }

    fn up(&mut self) {
        let n = self.params.count();
        let b = self.buf();
        let room = b.y as i64 - b.top as i64;
        self.move_cursor(0, -(if room >= 0 { room.min(n) } else { n }));
    }

    fn down(&mut self) {
        let n = self.params.count();
        let b = self.buf();
        let room = b.bottom as i64 - b.y as i64;
        self.move_cursor(0, if room >= 0 { room.min(n) } else { n });
    }

    fn csi(&mut self, ident: u32) {
        let n = self.params.count();
        let first = self.params.get(0);
        let cols = self.cols;
        // prefix, intermediates, final byte
        let name = ident.to_be_bytes();
        match &name {
            [0, 0, 0, b'@'] => self.on_line(|line, x| line.insert(x, n, &Cell::blank(ERASED))),
            [0, 0, b' ', b'@'] => self.on_region(|line, _| line.delete(0, n, &Cell::blank(ERASED))),
            [0, 0, b' ', b'A'] => self.on_region(|line, _| line.insert(0, n, &Cell::blank(ERASED))),
            [0, 0, b'\'', b'}'] => {
                self.on_region(|line, x| line.insert(x, n, &Cell::blank(ERASED)));
            }
            [0, 0, b'\'', b'~'] => {
                self.on_region(|line, x| line.delete(x, n, &Cell::blank(ERASED)));
            }
            [0, 0, 0, b'P'] => self.on_line(|line, x| line.delete(x, n, &Cell::blank(ERASED))),
            [0, 0, 0, b'X'] => self.on_line(|line, x| {
                let end = x.saturating_add(usize::try_from(n).unwrap_or(0));
                line.replace(x, end, &Cell::blank(ERASED), false);
            }),
            [0, 0, 0, b'A'] => self.up(),
            [0, 0, 0, b'B'] => self.down(),
            [0, 0, 0, b'C' | b'a'] => self.move_cursor(n, 0),
            [0, 0, 0, b'D'] => self.move_cursor(-n, 0),
            [0, 0, 0, b'E'] => {
                self.down();
                self.buf().x = 0;
            }
            [0, 0, 0, b'F'] => {
                self.up();
                self.buf().x = 0;
            }
            [0, 0, 0, b'e'] => self.move_cursor(0, n),
            [0, 0, 0, b'G' | b'`'] => {
                let b = self.buf();
                // `_setCursor` adds the region's top to the row it is already on.
                let y = b.y as i64;
                self.set_cursor(n - 1, y);
            }
            [0, 0, 0, b'd'] => {
                let x = self.buf().x as i64;
                self.set_cursor(x, n - 1);
            }
            [0, 0, 0, b'H' | b'f'] => {
                let x = match self.params.get(1) {
                    0 => 0,
                    x => i64::from(x) - 1,
                };
                self.set_cursor(x, n - 1);
            }
            [0, 0, 0, b'I'] => {
                let b = self.buf();
                for _ in 0..n.min(cols as i64) {
                    if b.x < cols {
                        b.x = b.next_stop(cols);
                    }
                }
            }
            [0, 0, 0, b'Z'] => {
                let b = self.buf();
                if b.x < cols {
                    for _ in 0..n.min(cols as i64) {
                        b.x = b.prev_stop();
                    }
                }
            }
            [0, 0, 0, b'J'] => self.erase_display(first, false),
            [0, 0, b'?', b'J'] => self.erase_display(first, true),
            [0, 0, 0, b'K'] => self.erase_line(first, false),
            [0, 0, b'?', b'K'] => self.erase_line(first, true),
            [0, 0, 0, b'L'] => self.lines_at_cursor(n, true),
            [0, 0, 0, b'M'] => self.lines_at_cursor(n, false),
            [0, 0, 0, b'S'] => self.buf().shift(n, cols, false),
            [0, 0, 0, b'T'] => self.buf().shift(n, cols, true),
            [0, 0, 0, b'b'] => self.repeat(),
            [0, 0, 0, b'g'] => self.tab_clear(first),
            [0, 0, 0, b'h'] => self.mode(true),
            [0, 0, 0, b'l'] => self.mode(false),
            [0, 0, b'?', b'h'] => self.private_mode(true),
            [0, 0, b'?', b'l'] => self.private_mode(false),
            [0, 0, 0, b'm'] => self.attributes(),
            [0, 0, b'!', b'p'] => self.soft_reset(),
            [0, 0, 0, b'r'] => self.scroll_region(),
            [0, 0, 0, b's'] => self.save_cursor(),
            [0, 0, 0, b'u'] => self.restore_cursor(),
            [0, 0, b'"', b'q'] => match first {
                1 => self.attr.protected = true,
                0 | 2 => self.attr.protected = false,
                _ => {}
            },
            _ => {}
        }
    }

    fn esc(&mut self, ident: u32) {
        match ident.to_be_bytes() {
            [0, 0, 0, b'7'] => self.save_cursor(),
            [0, 0, 0, b'8'] => self.restore_cursor(),
            [0, 0, 0, b'D'] => self.index(),
            [0, 0, 0, b'E'] => self.next_line(),
            [0, 0, 0, b'H'] => self.tab_set(),
            [0, 0, 0, b'M'] => self.reverse_index(),
            [0, 0, 0, b'c'] => self.full_reset(),
            [0, 0, 0, b'n' | b'}'] => self.charsets.level(2),
            [0, 0, 0, b'o' | b'|'] => self.charsets.level(3),
            [0, 0, 0, b'~'] => self.charsets.level(1),
            [0, 0, b'%', b'@' | b'G'] => {
                self.charsets.level(0);
                self.charsets.set(0, None);
            }
            [0, 0, b'#', b'8'] => self.alignment_pattern(),
            [0, 0, to, name] if charset::known(name) => {
                let at = match to {
                    b'(' => 0,
                    b')' | b'-' => 1,
                    b'*' | b'.' => 2,
                    b'+' => 3,
                    _ => return,
                };
                self.charsets.set(at, (name != b'B').then_some(name));
            }
            _ => {}
        }
    }

    fn full_reset(&mut self) {
        let (cols, rows) = (self.cols, self.rows);
        self.normal = Buffer::new(cols, rows, true);
        self.alt = Buffer::new(cols, rows, false);
        self.on_alt = false;
        self.attr = Attr::default();
        self.modes = DEFAULT_MODES;
        self.charsets = Charsets::default();
        self.clear_sequence();
    }

    fn soft_reset(&mut self) {
        let rows = self.rows;
        self.attr = Attr::default();
        self.modes = DEFAULT_MODES;
        self.charsets = Charsets::default();
        let b = self.buf();
        (b.top, b.bottom, b.saved) = (0, rows - 1, Saved::default());
    }

    fn alignment_pattern(&mut self) {
        let cell = Cell::new(b'E'.into(), 1, self.attr);
        self.set_cursor(0, 0);
        let b = self.buf();
        // From the cursor's row down: with an origin set, the rows above the region are passed over, and
        // what would run off the end comes round to the top.
        let (from, rows) = (b.y, b.lines.len());
        for offset in 0..rows {
            let line = &mut b.lines[(from + offset) % rows];
            line.fill(&cell, false);
            line.wrapped = false;
        }
        self.set_cursor(0, 0);
    }

    fn on_line(&mut self, change: impl FnOnce(&mut Line, usize)) {
        self.restrict(self.cols - 1);
        let b = self.buf();
        let x = b.x;
        change(b.line(), x);
    }

    /// Every row of the scroll region, when the cursor is in it.
    fn on_region(&mut self, change: impl Fn(&mut Line, usize)) {
        let b = self.buf();
        if b.y > b.bottom || b.y < b.top {
            return;
        }
        for y in b.top..=b.bottom {
            change(&mut b.lines[y], b.x);
            b.lines[y].wrapped = false;
        }
    }

    fn erase_display(&mut self, how: i32, respect: bool) {
        let cols = self.cols;
        self.restrict(cols);
        let blank = Cell::blank(ERASED);
        let b = self.buf();
        let (x, y, rows) = (b.x, b.y, b.lines.len());
        let reset = |line: &mut Line| {
            line.fill(&blank, respect);
            line.wrapped = false;
        };
        match how {
            0 => {
                b.lines[y].replace(x, cols, &blank, respect);
                if x == 0 {
                    b.lines[y].wrapped = false;
                }
                b.lines[y + 1..].iter_mut().for_each(reset);
            }
            1 => {
                b.lines[y].replace(0, x + 1, &blank, respect);
                b.lines[y].wrapped = false;
                if x + 1 >= cols {
                    b.lines[(y + 1) % rows].wrapped = false;
                }
                b.lines[..y].iter_mut().for_each(reset);
            }
            2 => b.lines.iter_mut().for_each(reset),
            _ => {}
        }
    }

    fn erase_line(&mut self, how: i32, respect: bool) {
        let cols = self.cols;
        self.restrict(cols);
        let blank = Cell::blank(ERASED);
        let b = self.buf();
        let x = b.x;
        let line = b.line();
        match how {
            0 => {
                line.replace(x, cols, &blank, respect);
                line.wrapped &= x != 0;
            }
            1 => line.replace(0, x + 1, &blank, respect),
            2 => {
                line.replace(0, cols, &blank, respect);
                line.wrapped = false;
            }
            _ => {}
        }
    }

    /// `insertLines` and `deleteLines`. More than the region holds is the same as all of it.
    fn lines_at_cursor(&mut self, n: i64, insert: bool) {
        let cols = self.cols;
        self.restrict(cols - 1);
        let b = self.buf();
        if b.y > b.bottom || b.y < b.top {
            return;
        }
        for _ in 0..n.min((b.bottom - b.y + 1) as i64) {
            let (gone, new) = if insert {
                (b.bottom, b.y)
            } else {
                (b.y, b.bottom)
            };
            b.lines.remove(gone);
            b.lines.insert(new, Line::blank(cols));
        }
        b.x = 0;
    }

    /// `repeatPrecedingCharacter`.
    fn repeat(&mut self) {
        if self.before == Joined::default() {
            return;
        }
        let (width, n) = (usize::from(self.before.width), self.params.count());
        let b = self.buf();
        let text = match b.x.checked_sub(width) {
            Some(x) => b.line().cells.get(x).map_or_else(String::new, Cell::text),
            None => String::new(),
        };
        let codes: Vec<u32> = text.chars().map(u32::from).collect();
        let room = (MAX_REPEATED - self.repeated) / codes.len().max(1);
        let codes = codes.repeat(usize::try_from(n).unwrap_or(0).min(room));
        self.repeated += codes.len();
        self.print(&codes);
    }

    fn tab_clear(&mut self, how: i32) {
        let b = self.buf();
        let x = b.x;
        match (how, b.tabs.get_mut(x)) {
            (0, Some(stop)) => *stop = false,
            (3, _) => b.tabs.fill(false),
            _ => {}
        }
    }

    fn mode(&mut self, on: bool) {
        for i in 0..self.params.len() {
            match self.params.get(i) {
                4 => self.modes.insert = on,
                20 => self.convert_eol = on,
                _ => {}
            }
        }
    }

    fn private_mode(&mut self, on: bool) {
        for i in 0..self.params.len() {
            match self.params.get(i) {
                2 if on => (0..4).for_each(|at| self.charsets.set(at, None)),
                6 => {
                    self.modes.origin = on;
                    self.set_cursor(0, 0);
                }
                7 => self.modes.wraparound = on,
                45 => self.modes.reverse_wraparound = on,
                1048 if on => self.save_cursor(),
                1048 => self.restore_cursor(),
                which @ (47 | 1047 | 1049) if on => {
                    if which == 1049 {
                        self.save_cursor();
                    }
                    self.enter_alt();
                }
                which @ (47 | 1047 | 1049) => {
                    self.leave_alt();
                    if which == 1049 {
                        self.restore_cursor();
                    }
                }
                _ => {}
            }
        }
    }

    fn enter_alt(&mut self) {
        if self.on_alt {
            return;
        }
        if self.alt.lines.is_empty() {
            self.alt.lines = vec![Line::blank(self.cols); self.rows];
        }
        (self.alt.x, self.alt.y) = (self.normal.x, self.normal.y);
        self.on_alt = true;
    }

    /// The alternate screen is thrown away; only where it saved its cursor stays.
    fn leave_alt(&mut self) {
        if !self.on_alt {
            return;
        }
        (self.normal.x, self.normal.y) = (self.alt.x, self.alt.y);
        let saved = self.alt.saved;
        self.alt = Buffer::new(self.cols, self.rows, false);
        self.alt.saved = saved;
        self.on_alt = false;
    }

    /// `charAttributes`: the numbers a colour takes are skipped as xterm skips them.
    fn attributes(&mut self) {
        let mut i = 0;
        while i < self.params.len() {
            match self.params.get(i) {
                0 => self.attr = Attr::default(),
                2 => self.attr.dim = true,
                22 => self.attr.dim = false,
                38 | 48 | 58 => i += self.color_length(i),
                _ => {}
            }
            i += 1;
        }
    }

    /// `_extractColor`'s `advance`.
    fn color_length(&self, pos: usize) -> usize {
        const SLOTS: usize = 6;
        let (mut kind, mut space, mut advance) = (0, 0, 0);
        loop {
            if advance + space == 1 {
                kind = self.params.get(pos + advance);
            }
            let subs = self.params.subs(pos + advance);
            if !subs.is_empty() {
                return advance;
            }
            if (kind == 5 && advance + space >= 2) || (kind == 2 && advance + space >= 5) {
                return advance;
            }
            if kind != 0 {
                space = 1;
            }
            advance += 1;
            if advance + pos >= self.params.len() || advance + space >= SLOTS {
                return advance;
            }
        }
    }

    fn scroll_region(&mut self) {
        let top = self.params.count();
        let rows = self.rows as i64;
        let bottom = match i64::from(self.params.get(1)) {
            0 => rows,
            b => b.min(rows),
        };
        if bottom > top {
            let b = self.buf();
            (b.top, b.bottom) = (top as usize - 1, bottom as usize - 1);
            self.set_cursor(0, 0);
        }
    }

    fn save_cursor(&mut self) {
        let (attr, charset) = (self.attr, self.charsets.current);
        let b = self.buf();
        b.saved = Saved {
            x: b.x,
            y: b.y,
            attr,
            charset,
        };
    }

    fn restore_cursor(&mut self) {
        let cols = self.cols;
        let b = self.buf();
        let saved = b.saved;
        (b.x, b.y) = (saved.x, saved.y);
        self.attr = saved.attr;
        self.charsets.current = saved.charset;
        self.restrict(cols - 1);
    }
}

/// What an erase leaves carries only the background, which is not kept here.
const ERASED: Attr = Attr {
    dim: false,
    protected: false,
};

impl Buffer {
    fn line_width(&self, at: usize) -> u8 {
        self.lines[self.y].width(at)
    }

    /// `BufferService.scroll`: the region moves up a row.
    fn scroll(&mut self, cols: usize, wrapped: bool) {
        let mut line = Line::blank(cols);
        line.wrapped = wrapped;
        self.lines.remove(self.top);
        self.lines.insert(self.bottom, line);
    }

    /// `scrollUp` and `scrollDown`.
    fn shift(&mut self, n: i64, cols: usize, down: bool) {
        for _ in 0..n.min((self.bottom - self.top + 1) as i64) {
            let (gone, new) = match down {
                true => (self.bottom, self.top),
                false => (self.top, self.bottom),
            };
            self.lines.remove(gone);
            self.lines.insert(new, Line::blank(cols));
        }
    }
}

/// `TerminalScreen`.
pub struct Screen {
    pub bytes: Vec<u8>,
    pub cols: u16,
    pub rows: u16,
}

/// One drawn cell: its character (a space when blank) and whether it is drawn dim (SGR 2).
#[derive(Clone, Debug, PartialEq)]
pub struct Drawn {
    pub ch: String,
    pub dim: bool,
}

fn replay(screen: &Screen) -> Vec<Line> {
    let mut terminal = Terminal::new(screen.cols.into(), screen.rows.into());
    terminal.write(&screen.bytes);
    std::mem::take(&mut terminal.buf().lines)
}

/// `renderScreen`: one trimmed string per row.
pub fn render(screen: &Screen) -> Vec<String> {
    replay(screen).iter().map(Line::text).collect()
}

/// `renderScreenCells`. The second half of a wide character has no text of its own.
pub fn render_cells(screen: &Screen) -> Vec<Vec<Drawn>> {
    let drawn = |cell: &Cell| Drawn {
        ch: match cell.has_content() {
            true => cell.text(),
            false => " ".into(),
        },
        dim: cell.dim,
    };
    let row = |line: &Line| {
        let seen = line.cells.iter().filter(|c| c.width != 0);
        seen.map(drawn).collect()
    };
    replay(screen).iter().map(row).collect()
}
