//! `input/TextDecoder.ts`'s `Utf8ToUtf32`: its treatment of broken UTF-8 decides which characters show.

#[derive(Default)]
pub struct Decoder {
    /// The start of a character the last piece ended inside.
    interim: [u8; 3],
}

fn char_of(size: usize, code: u32) -> Option<u32> {
    let valid = match size {
        2 => code >= 0x80,
        3 => code >= 0x800 && !(0xd800..=0xdfff).contains(&code) && code != 0xfeff,
        _ => (0x10000..=0x10ffff).contains(&code),
    };
    valid.then_some(code)
}

fn size_of(lead: u8) -> usize {
    match lead {
        _ if lead & 0xe0 == 0xc0 => 2,
        _ if lead & 0xf0 == 0xe0 => 3,
        _ => 4,
    }
}

impl Decoder {
    pub fn decode(&mut self, input: &[u8], out: &mut Vec<u32>) {
        out.clear();
        let Some(mut i) = self.resume(input, out) else {
            return;
        };
        while let Some(&lead) = input.get(i) {
            i += 1;
            if lead < 0x80 {
                out.push(lead.into());
                continue;
            }
            if !(0xc0..0xf8).contains(&lead) {
                continue;
            }
            let size = size_of(lead);
            let mut code = u32::from(lead) & (0x7f >> size);
            let mut taken = 1;
            while taken < size {
                let Some(&next) = input.get(i) else {
                    self.interim[..taken].copy_from_slice(&input[i - taken..i]);
                    return;
                };
                if next & 0xc0 != 0x80 {
                    break;
                }
                code = code << 6 | u32::from(next & 0x3f);
                (i, taken) = (i + 1, taken + 1);
            }
            if taken < size {
                continue;
            }
            match char_of(size, code) {
                Some(code) => out.push(code),
                None if size == 2 => i -= 1,
                None => {}
            }
        }
    }

    /// Finish the last piece's character. A zero six-bit group already taken counts as missing, so the
    /// character takes one byte too many: xterm's own slip, kept. `None` when the input ran out.
    fn resume(&mut self, input: &[u8], out: &mut Vec<u32>) -> Option<usize> {
        let lead = self.interim[0];
        if lead == 0 || input.is_empty() {
            return (!input.is_empty()).then_some(0);
        }
        let size = size_of(lead);
        let mut code = u32::from(lead) & (0x7f >> size);
        let mut pos = 1;
        while pos < 4 {
            match self.interim.get(pos).map_or(0, |b| b & 0x3f) {
                0 => break,
                bits => code = code << 6 | u32::from(bits),
            }
            pos += 1;
        }
        let missing = size.saturating_sub(pos);
        let mut start = 0;
        while start < missing {
            let next = *input.get(start)?;
            if next & 0xc0 != 0x80 {
                self.interim = [0; 3];
                return Some(start);
            }
            if let Some(slot) = self.interim.get_mut(pos) {
                *slot = next;
            }
            (pos, start) = (pos + 1, start + 1);
            code = code << 6 | u32::from(next & 0x3f);
        }
        match char_of(size, code) {
            Some(code) => out.push(code),
            None if size == 2 => start = start.saturating_sub(1),
            None => {}
        }
        self.interim = [0; 3];
        Some(start)
    }
}
