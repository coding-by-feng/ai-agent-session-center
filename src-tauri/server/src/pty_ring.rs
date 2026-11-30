//! `server/ptyRing.ts`: a terminal's replay ring, grown lazily up to `cap`.
pub const INITIAL_RING_BYTES: usize = 64 * 1024;

pub struct Ring {
    buf: Vec<u8>,
    offset: usize,
    wrapped: bool,
    cap: usize,
}

fn next_capacity(current: usize, needed: usize, cap: usize) -> usize {
    if current >= cap || needed < current {
        return current;
    }
    let mut next = current.max(1);
    while next <= needed && next < cap {
        next = next.saturating_mul(2);
    }
    next.min(cap)
}

impl Ring {
    pub fn new(cap: usize) -> Self {
        Self {
            buf: vec![0; INITIAL_RING_BYTES.min(cap)],
            offset: 0,
            wrapped: false,
            cap,
        }
    }

    pub fn write(&mut self, chunk: &[u8]) {
        if !self.wrapped {
            let size = next_capacity(self.buf.len(), self.offset + chunk.len(), self.cap);
            self.buf.resize(size.max(self.buf.len()), 0);
        }
        let cap = self.buf.len();
        if chunk.len() >= cap {
            self.buf.copy_from_slice(&chunk[chunk.len() - cap..]);
            (self.offset, self.wrapped) = (0, true);
            return;
        }
        let (head, rest) = chunk.split_at(chunk.len().min(cap - self.offset));
        self.buf[self.offset..self.offset + head.len()].copy_from_slice(head);
        self.buf[..rest.len()].copy_from_slice(rest);
        let end = self.offset + chunk.len();
        self.wrapped |= end >= cap;
        self.offset = end % cap;
    }

    /// The kept bytes, oldest first.
    pub fn snapshot(&self) -> Vec<u8> {
        let (new, old) = self.buf.split_at(self.offset);
        if self.wrapped {
            [old, new].concat()
        } else {
            new.to_vec()
        }
    }

    pub fn len(&self) -> usize {
        if self.wrapped {
            self.buf.len()
        } else {
            self.offset
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn reset(&mut self, preload: &[u8]) {
        self.buf.fill(0);
        (self.offset, self.wrapped) = (0, false);
        if !preload.is_empty() {
            self.write(preload);
        }
    }
}
