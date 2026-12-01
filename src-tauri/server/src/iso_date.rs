//! `Date.parse` for ISO 8601 text, as V8 reads it (`t` for `T`, `z`, any fraction digits,
//! `24:00`, 6-digit years). Other formats are not ported (rule of 2026-11-30); text without a zone
//! is read as UTC, where JS reads local time, so compare under `TZ=UTC`.

pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

struct Scan<'a>(&'a [u8], usize);

impl Scan<'_> {
    fn eat(&mut self, set: &[u8]) -> Option<u8> {
        let c = *self.0.get(self.1).filter(|c| set.contains(c))?;
        self.1 += 1;
        Some(c)
    }
    fn digits(&mut self, n: usize) -> Option<i64> {
        let part = self
            .0
            .get(self.1..self.1 + n)
            .filter(|p| p.iter().all(u8::is_ascii_digit))?;
        self.1 += n;
        Some(part.iter().fold(0, |v, d| v * 10 + i64::from(d - b'0')))
    }
}

/// Milliseconds since the epoch, or `None` where `Date.parse` gives NaN (or the text is not ISO).
pub fn parse(text: &str) -> Option<f64> {
    let mut s = Scan(text.as_bytes(), 0);
    let year = match s.eat(b"+-") {
        Some(sign) => {
            let y = s.digits(6)?;
            if sign == b'-' && y == 0 {
                return None;
            }
            if sign == b'-' {
                -y
            } else {
                y
            }
        }
        None => s.digits(4)?,
    };
    let (mut month, mut day) = (1, 1);
    if s.eat(b"-").is_some() {
        month = s.digits(2)?;
        if s.eat(b"-").is_some() {
            day = s.digits(2)?;
        }
    }
    let (mut h, mut min, mut sec, mut ms, mut zone) = (0, 0, 0, 0.0, Some(0));
    if s.eat(b"Tt").is_some() {
        h = s.digits(2)?;
        s.eat(b":")?;
        min = s.digits(2)?;
        if s.eat(b":").is_some() {
            sec = s.digits(2)?;
            if s.eat(b".").is_some() {
                let start = s.1;
                while s.eat(b"0123456789").is_some() {}
                let frac = std::str::from_utf8(&s.0[start..s.1])
                    .ok()
                    .filter(|f| !f.is_empty())?;
                ms = (format!("0.{frac}").parse::<f64>().ok()? * 1000.0).trunc();
                ms = frac
                    .get(..3)
                    .map_or(ms, |f| format!("{f:0<3}").parse().unwrap_or(ms));
            }
        }
        zone = match s.eat(b"Zz+-") {
            Some(b'Z' | b'z') => Some(0),
            Some(sign) => {
                let (zh, _) = (s.digits(2)?, s.eat(b":"));
                let zm = s.digits(2)?;
                if zh > 23 || zm > 59 {
                    return None;
                }
                Some(if sign == b'+' {
                    -(zh * 60 + zm)
                } else {
                    zh * 60 + zm
                })
            }
            _ => None,
        };
    }
    let ok = s.1 == s.0.len() && (1..=12).contains(&month) && day >= 1 && min <= 59 && sec <= 59;
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days_in_month = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    let ok = ok
        && day <= days_in_month[usize::try_from(month - 1).ok()?]
        && (h <= 23 || (h == 24 && min == 0 && sec == 0 && ms == 0.0));
    if !ok {
        return None;
    }
    let minutes = (days_from_civil(year, month, day) * 24 + h) * 60 + min + zone.unwrap_or(0);
    let t = (minutes * 60 + sec) as f64 * 1000.0 + ms;
    (t.abs() <= 8.64e15).then_some(t)
}
