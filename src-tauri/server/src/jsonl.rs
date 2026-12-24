//! `server/chat/jsonlFile.ts`: whole lines of a JSONL file, read by byte ranges.
use std::fs::{File, Metadata};
use std::io::Result;
use std::os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt};
use std::path::Path;

use liteplus_jsjson::{parse, units, Json, Units};

const TAIL_BYTES: u64 = 64;
/// A longer line is none of a conversation's: it is passed over.
const MAX_LINE: usize = 64 * 1024 * 1024;

/// A regular file: a fifo or a device put in its place holds up no reader.
pub fn open(path: &Path) -> Result<File> {
    let file = File::options()
        .read(true)
        .custom_flags(nix::libc::O_NONBLOCK)
        .open(path)?;
    match file.metadata()?.is_file() {
        true => Ok(file),
        false => Err(std::io::ErrorKind::InvalidInput.into()),
    }
}

/// Bytes `from`..`to` of the file (fewer only at its end).
pub fn range(file: &File, from: u64, to: u64) -> Result<Vec<u8>> {
    let mut buf = vec![0; usize::try_from(to.saturating_sub(from)).unwrap_or(0)];
    let mut done = 0;
    while done < buf.len() {
        match file.read_at(&mut buf[done..], from + done as u64)? {
            0 => break,
            n => done += n,
        }
    }
    buf.truncate(done);
    Ok(buf)
}

/// `buf.toString('utf8')`.
pub fn decode(bytes: &[u8]) -> Units {
    units(&String::from_utf8_lossy(bytes))
}

/// `parseRecord`: null for a line that is not JSON.
pub fn record(text: &[u16]) -> Json {
    parse(text).unwrap_or(Json::Null)
}

pub struct Line {
    pub offset: u64,
    /// Just past the line, and past its newline when it has one.
    pub next: u64,
    pub text: Units,
    pub complete: bool,
}

pub fn newline(buf: &[u8], from: usize) -> Option<usize> {
    buf.get(from..)?
        .iter()
        .position(|b| *b == b'\n')
        .map(|at| from + at)
}

/// `splitLines`: the lines of `buf`, which starts at byte `base`.
pub fn lines(buf: &[u8], base: u64, starts_at_line: bool) -> Vec<Line> {
    let mut at = match starts_at_line {
        true => 0,
        false => newline(buf, 0).map_or(buf.len(), |at| at + 1),
    };
    let mut lines = Vec::new();
    while at < buf.len() {
        let end = newline(buf, at);
        let stop = end.unwrap_or(buf.len());
        let next = end.map_or(buf.len(), |end| end + 1);
        lines.push(Line {
            offset: base + at as u64,
            next: base + next as u64,
            text: decode(&buf[at..stop]),
            complete: end.is_some(),
        });
        at = next;
    }
    lines
}

/// How far into a file that grows a reader has come, in whole lines, and which file it was.
#[derive(Clone, Default)]
pub struct Read {
    file: Option<(u64, u64)>,
    offset: u64,
    /// The bytes just before `offset`, to notice a file rewritten in place.
    tail: Vec<u8>,
}

impl Read {
    /// A reader that starts at this byte.
    pub fn from(offset: u64) -> Read {
        Read {
            offset,
            ..Read::default()
        }
    }

    fn tail(file: &File, offset: u64) -> Result<Vec<u8>> {
        range(file, offset.saturating_sub(TAIL_BYTES), offset)
    }

    /// Has this file been read to its end?
    pub fn is_all_of(&self, meta: &Metadata) -> bool {
        self.file == Some((meta.dev(), meta.ino())) && self.offset == meta.len()
    }

    /// Is this still the file that was read, only longer?
    pub fn still(&self, file: &File) -> Result<bool> {
        let meta = file.metadata()?;
        Ok(self.file == Some((meta.dev(), meta.ino()))
            && self.offset <= meta.len()
            && Read::tail(file, self.offset)? == self.tail)
    }

    /// Takes every whole line from here to the end, and where it starts.
    pub fn on(&mut self, file: &File, chunk: u64, mut line: impl FnMut(&[u8], u64)) -> Result<()> {
        let meta = file.metadata()?;
        let (mut at, mut buf, mut long) = (self.offset, Vec::new(), false);
        while at < meta.len() {
            let more = range(file, at, meta.len().min(at + chunk))?;
            if more.is_empty() {
                break;
            }
            at += more.len() as u64;
            let mut from = buf.len();
            buf.extend_from_slice(&more);
            let mut start = 0;
            while let Some(end) = newline(&buf, from) {
                if !long {
                    line(&buf[start..end], self.offset + start as u64);
                }
                long = false;
                (start, from) = (end + 1, end + 1);
            }
            buf.drain(..start);
            self.offset += start as u64;
            if buf.len() > MAX_LINE {
                self.offset += buf.len() as u64;
                buf.clear();
                long = true;
            }
        }
        self.file = Some((meta.dev(), meta.ino()));
        self.tail = Read::tail(file, self.offset)?;
        Ok(())
    }

    pub fn offset(&self) -> u64 {
        self.offset
    }
}
