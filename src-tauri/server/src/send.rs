//! What a conditional or partial request gets (npm `send`, `fresh` and `range-parser`, as Express uses them).

/// The request's headers an answer depends on.
#[derive(Default, Clone)]
pub struct Asked {
    pub if_match: String,
    pub if_none_match: String,
    pub if_modified_since: String,
    pub if_unmodified_since: String,
    pub if_range: String,
    pub cache_control: String,
    pub range: String,
}

/// An HTTP date in milliseconds; another spelling than HTTP's own is none.
fn date(text: &str) -> Option<i64> {
    const MONTHS: &str = "JanFebMarAprMayJunJulAugSepOctNovDec";
    let words: Vec<&str> = text.split(' ').collect();
    let [weekday, day, month, year, time, "GMT"] = words[..] else {
        return None;
    };
    let number = |t: &str, size| {
        let whole = t.len() == size && t.bytes().all(|b| b.is_ascii_digit());
        whole.then(|| t.parse::<i64>().ok()).flatten()
    };
    let weekday = weekday.strip_suffix(',')?;
    let letters = |t: &str| t.len() == 3 && t.bytes().all(|b| b.is_ascii_alphabetic());
    let at = Some(month).filter(|m| letters(m) && letters(weekday));
    let month = MONTHS.find(at?).filter(|at| at % 3 == 0)? as i64 / 3 + 1;
    let (day, year) = (number(day, 2)?, number(year, 4)?);
    let parts: Vec<i64> = time
        .split(':')
        .map(|t| number(t, 2))
        .collect::<Option<_>>()?;
    let [hour, minute, second] = parts[..] else {
        return None;
    };
    let real = (1..=31).contains(&day) && hour <= 23 && minute <= 59 && second <= 59 && year > 99;
    let seconds = ((crate::iso_date::days_from_civil(year, month, day) * 24 + hour) * 60 + minute)
        * 60
        + second;
    real.then_some(seconds * 1000)
}

/// `mtime.toUTCString()`.
pub fn utc(ms: f64) -> Option<String> {
    let seconds = (ms / 1000.0).floor() as i64;
    let at = jiff::Timestamp::from_second(seconds).ok()?;
    Some(at.strftime("%a, %d %b %Y %H:%M:%S GMT").to_string())
}

/// `parseTokenList`.
fn tokens(list: &str) -> impl Iterator<Item = &str> {
    list.split(',').map(|t| t.trim_matches(' '))
}
fn matches(token: &str, tag: &str) -> bool {
    token == tag || token.strip_prefix("W/") == Some(tag) || tag.strip_prefix("W/") == Some(token)
}

/// `/(?:^|,)\s*?no-cache\s*?(?:,|$)/`.
fn no_cache(value: &str) -> bool {
    value
        .split(',')
        .any(|part| part.trim_matches(['\t', ' ', '\u{a0}']) == "no-cache")
}

impl Asked {
    /// `fresh`: what the asker holds is this already.
    pub fn fresh(&self, tag: Option<&str>, modified: Option<&str>) -> bool {
        if self.if_modified_since.is_empty() && self.if_none_match.is_empty() {
            return false;
        }
        if no_cache(&self.cache_control) {
            return false;
        }
        if !self.if_none_match.is_empty() {
            return self.if_none_match == "*"
                || tag.is_some_and(|tag| tokens(&self.if_none_match).any(|t| matches(t, tag)));
        }
        let since = date(&self.if_modified_since);
        let modified = modified.and_then(date);
        modified.zip(since).is_some_and(|(m, s)| m <= s)
    }

    /// `isPreconditionFailure`.
    pub fn refused(&self, tag: &str, modified: &str) -> bool {
        if !self.if_match.is_empty() {
            return self.if_match != "*" && !tokens(&self.if_match).any(|t| matches(t, tag));
        }
        date(&self.if_unmodified_since)
            .is_some_and(|since| date(modified).is_none_or(|modified| modified > since))
    }

    /// `isRangeFresh`.
    fn range_fresh(&self, tag: &str, modified: &str) -> bool {
        if self.if_range.is_empty() {
            return true;
        }
        if self.if_range.contains('"') {
            return self.if_range.contains(tag);
        }
        date(modified)
            .zip(date(&self.if_range))
            .is_some_and(|(m, s)| m <= s)
    }

    /// The part of `size` bytes asked for: first and last byte; `None` is all of it, `Err` none of it.
    #[allow(clippy::result_unit_err, reason = "there is nothing more to say")]
    pub fn part(&self, size: u64, tag: &str, modified: &str) -> Result<Option<(u64, u64)>, ()> {
        if !self.range.trim_start_matches(' ').starts_with("bytes=") {
            return Ok(None);
        }
        let parts = ranges(size, &self.range);
        match parts.as_slice() {
            _ if !self.range_fresh(tag, modified) => Ok(None),
            [] => Err(()),
            [(first, last)] => Ok(Some((*first, *last))),
            _ => Ok(None),
        }
    }
}

/// `parseInt(text, 10)`.
fn int(text: &str) -> Option<f64> {
    let text = text.trim_start_matches([' ', '\t', '\u{a0}']);
    let (minus, digits) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text.strip_prefix('+').unwrap_or(text)),
    };
    let end = digits.bytes().take_while(u8::is_ascii_digit).count();
    let n: f64 = digits[..end].parse().ok()?;
    Some(if minus { -n } else { n })
}

/// `parseRange(size, header, { combine: true })`.
pub fn ranges(size: u64, header: &str) -> Vec<(u64, u64)> {
    let Some((_, list)) = header.split_once('=') else {
        return Vec::new();
    };
    let last = size as f64 - 1.0;
    let mut found: Vec<(usize, f64, f64)> = Vec::new();
    for range in list.split(',') {
        let mut ends = range.split('-');
        let start = ends.next().and_then(int);
        let end = ends.next().and_then(int);
        let (start, end) = match (start, end) {
            (None, Some(n)) => (size as f64 - n, last),
            (Some(start), None) => (start, last),
            (Some(start), Some(end)) => (start, end),
            (None, None) => continue,
        };
        let end = end.min(last);
        if start <= end && start >= 0.0 {
            found.push((found.len(), start, end));
        }
    }
    found.sort_by(|a, b| a.1.total_cmp(&b.1));
    let mut combined: Vec<(usize, f64, f64)> = Vec::new();
    for (index, start, end) in found {
        match combined.last_mut() {
            Some(open) if start <= open.2 + 1.0 => {
                if end > open.2 {
                    *open = (open.0.min(index), open.1, end);
                }
            }
            _ => combined.push((index, start, end)),
        }
    }
    combined.sort_by_key(|c| c.0);
    combined.iter().map(|c| (c.1 as u64, c.2 as u64)).collect()
}
