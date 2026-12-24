//! `buffer/BufferLine.ts`: one row of cells. Colours are left out; only what a reader of the screen can
//! tell apart is kept.

#[derive(Clone, Default, PartialEq)]
pub struct Cell {
    /// The character, 0 when blank or [`Cell::joined`] holds several.
    code: u32,
    joined: Option<Box<str>>,
    pub width: u8,
    pub dim: bool,
    protected: bool,
}

/// How text is drawn now, as far as it can be read back.
#[derive(Clone, Copy, Default, PartialEq)]
pub struct Attr {
    pub dim: bool,
    pub protected: bool,
}

impl Cell {
    pub fn new(code: u32, width: u8, attr: Attr) -> Self {
        Self {
            code,
            joined: None,
            width,
            dim: attr.dim,
            protected: attr.protected,
        }
    }

    /// The cell an erase leaves.
    pub fn blank(attr: Attr) -> Self {
        Self::new(0, 1, attr)
    }

    pub fn has_content(&self) -> bool {
        self.code != 0 || self.joined.is_some()
    }

    /// `getString`: empty when blank.
    pub fn text(&self) -> String {
        match &self.joined {
            Some(text) => text.to_string(),
            None if self.code == 0 => String::new(),
            None => char::from_u32(self.code).map_or_else(String::new, String::from),
        }
    }

    /// `addCodepointToCell`.
    fn join(&mut self, code: u32, width: u8) {
        if self.has_content() {
            let mut text = self.text();
            text.extend(char::from_u32(code));
            self.joined = Some(text.into());
            self.code = 0;
        } else {
            (self.code, self.width) = (code, 1);
        }
        if width != 0 {
            self.width = width;
        }
    }
}

#[derive(Clone, PartialEq)]
pub struct Line {
    pub cells: Vec<Cell>,
    pub wrapped: bool,
}

impl Line {
    pub fn blank(cols: usize) -> Self {
        Self {
            cells: vec![Cell::blank(Attr::default()); cols],
            wrapped: false,
        }
    }

    pub fn width(&self, at: usize) -> u8 {
        self.cells.get(at).map_or(0, |c| c.width)
    }

    pub fn has_content(&self, at: usize) -> bool {
        self.cells.get(at).is_some_and(Cell::has_content)
    }

    fn protected(&self, at: usize) -> bool {
        self.cells.get(at).is_some_and(|c| c.protected)
    }

    /// Past the row's end nothing is written, as in a typed array.
    pub fn set(&mut self, at: usize, cell: Cell) {
        if let Some(slot) = self.cells.get_mut(at) {
            *slot = cell;
        }
    }

    pub fn join(&mut self, at: usize, code: u32, width: u8) {
        if let Some(cell) = self.cells.get_mut(at) {
            cell.join(code, width);
        }
    }

    pub fn fill(&mut self, cell: &Cell, respect: bool) {
        for slot in &mut self.cells {
            if !(respect && slot.protected) {
                *slot = cell.clone();
            }
        }
    }

    /// `insertCells`.
    pub fn insert(&mut self, at: usize, n: i64, cell: &Cell) {
        let len = self.cells.len();
        let at = at % len;
        if at > 0 && self.width(at - 1) == 2 {
            self.set(at - 1, cell.clone());
        }
        let n = usize::try_from(n).unwrap_or(0).min(len - at);
        self.cells[at..].rotate_right(n);
        self.cells[at..at + n].fill(cell.clone());
        if self.width(len - 1) == 2 {
            self.set(len - 1, cell.clone());
        }
    }

    /// `deleteCells`.
    pub fn delete(&mut self, at: usize, n: i64, cell: &Cell) {
        let len = self.cells.len();
        let at = at % len;
        let n = usize::try_from(n).unwrap_or(0).min(len - at);
        self.cells[at..].rotate_left(n);
        self.cells[len - n..].fill(cell.clone());
        if at > 0 && self.width(at - 1) == 2 {
            self.set(at - 1, cell.clone());
        }
        if self.width(at) == 0 && !self.has_content(at) {
            self.set(at, cell.clone());
        }
    }

    /// `replaceCells`.
    pub fn replace(&mut self, start: usize, end: usize, cell: &Cell, respect: bool) {
        let len = self.cells.len();
        if start > 0 && self.width(start - 1) == 2 && !(respect && self.protected(start - 1)) {
            self.set(start - 1, cell.clone());
        }
        if end < len && self.width(end - 1) == 2 && !(respect && self.protected(end)) {
            self.set(end, cell.clone());
        }
        for slot in self.cells.iter_mut().take(end).skip(start) {
            if !(respect && slot.protected) {
                *slot = cell.clone();
            }
        }
    }

    /// `translateToString(true)`.
    pub fn text(&self) -> String {
        let end = match self.cells.iter().rposition(Cell::has_content) {
            Some(last) => last + self.cells[last].width as usize,
            None => 0,
        };
        let (mut out, mut at) = (String::new(), 0);
        while at < end.min(self.cells.len()) {
            let cell = &self.cells[at];
            match cell.has_content() {
                true => out += &cell.text(),
                false => out.push(' '),
            }
            at += cell.width.max(1) as usize;
        }
        out
    }
}
