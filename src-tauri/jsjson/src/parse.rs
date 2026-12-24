//! `JSON.parse`.
use crate::{Json, Object, Units, MAX_DEPTH};

struct Parser<'a> {
    text: &'a [u16],
    at: usize,
    depth: usize,
}

/// `JSON.parse(text)`; `None` where JS throws (or past `MAX_DEPTH`).
pub fn parse(text: &[u16]) -> Option<Json> {
    let mut p = Parser {
        text,
        at: 0,
        depth: 0,
    };
    let value = p.value()?;
    (p.at == text.len()).then_some(value)
}

impl Parser<'_> {
    fn peek(&self) -> Option<u16> {
        self.text.get(self.at).copied()
    }

    fn space(&mut self) {
        while matches!(self.peek(), Some(0x20 | 0x09 | 0x0A | 0x0D)) {
            self.at += 1;
        }
    }

    fn eat(&mut self, c: u8) -> bool {
        let hit = self.peek() == Some(u16::from(c));
        self.at += usize::from(hit);
        hit
    }

    fn word(&mut self, word: &str, value: Json) -> Option<Json> {
        word.bytes().all(|b| self.eat(b)).then_some(value)
    }

    fn value(&mut self) -> Option<Json> {
        self.space();
        let value = match u8::try_from(self.peek()?).ok()? {
            b'n' => self.word("null", Json::Null)?,
            b't' => self.word("true", Json::Bool(true))?,
            b'f' => self.word("false", Json::Bool(false))?,
            b'"' => Json::Str(self.string()?),
            b'[' | b'{' => self.nested()?,
            _ => self.number()?,
        };
        self.space();
        Some(value)
    }

    fn nested(&mut self) -> Option<Json> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return None;
        }
        let value = if self.eat(b'[') {
            self.array()
        } else {
            self.object()
        };
        self.depth -= 1;
        value
    }

    fn array(&mut self) -> Option<Json> {
        let mut items = Vec::new();
        self.space();
        if self.eat(b']') {
            return Some(Json::Arr(items));
        }
        loop {
            items.push(self.value()?);
            if self.eat(b']') {
                return Some(Json::Arr(items));
            }
            self.eat(b',').then_some(())?;
        }
    }

    fn object(&mut self) -> Option<Json> {
        self.at += 1;
        let mut object = Object::default();
        self.space();
        if self.eat(b'}') {
            return Some(Json::Obj(object));
        }
        loop {
            self.space();
            (self.peek() == Some(0x22)).then_some(())?;
            let key = self.string()?;
            self.space();
            self.eat(b':').then_some(())?;
            object.set(key, self.value()?);
            if self.eat(b'}') {
                return Some(Json::Obj(object));
            }
            self.eat(b',').then_some(())?;
        }
    }

    fn string(&mut self) -> Option<Units> {
        self.at += 1;
        let mut out = Vec::new();
        loop {
            let c = self.peek()?;
            self.at += 1;
            match c {
                0x22 => return Some(out),
                0x00..=0x1F => return None,
                0x5C => out.push(self.escape()?),
                _ => out.push(c),
            }
        }
    }

    fn escape(&mut self) -> Option<u16> {
        let c = u8::try_from(self.peek()?).ok()?;
        self.at += 1;
        Some(match c {
            b'"' | b'\\' | b'/' => u16::from(c),
            b'b' => 0x08,
            b'f' => 0x0C,
            b'n' => 0x0A,
            b'r' => 0x0D,
            b't' => 0x09,
            b'u' => {
                let hex = self.text.get(self.at..self.at + 4)?;
                self.at += 4;
                let digit = |c: &u16| char::from_u32(u32::from(*c))?.to_digit(16);
                hex.iter()
                    .try_fold(0, |n, c| Some(n * 16 + digit(c)? as u16))?
            }
            _ => return None,
        })
    }

    fn digits(&mut self) -> bool {
        let start = self.at;
        while matches!(self.peek(), Some(0x30..=0x39)) {
            self.at += 1;
        }
        self.at > start
    }

    fn number(&mut self) -> Option<Json> {
        let start = self.at;
        self.eat(b'-');
        (self.eat(b'0') || self.digits()).then_some(())?;
        if self.eat(b'.') {
            self.digits().then_some(())?;
        }
        if self.eat(b'e') || self.eat(b'E') {
            let _sign = self.eat(b'+') || self.eat(b'-');
            self.digits().then_some(())?;
        }
        let text = String::from_utf16(&self.text[start..self.at]).ok()?;
        text.parse().ok().map(Json::Num)
    }
}
