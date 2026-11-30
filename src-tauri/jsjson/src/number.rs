//! JS `Number.prototype.toString()`.

/// What `String(n)` prints: `1e+21`, `5e-324`, `0` for `-0`, `NaN`, `Infinity`.
pub fn number_to_string(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n.is_infinite() {
        return if n > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if n == 0.0 {
        return "0".into();
    }
    // Rust's `{:e}` prints the fewest digits that read back as `n`. Of the candidates with that many
    // digits V8 takes the closest (even on a tie), which is what an explicit precision rounds to.
    let shortest = format!("{:e}", n.abs());
    let count = shortest
        .split('e')
        .next()
        .map_or(0, |m| m.replace('.', "").len());
    let closest = format!("{:.*e}", count.saturating_sub(1), n.abs());
    let same = closest.parse::<f64>() == Ok(n.abs());
    let text = if same { closest } else { shortest };
    let (mantissa, exponent) = text.split_once('e').unwrap_or((&text, "0"));
    let digits = mantissa.replace('.', "");
    let (k, point) = (
        digits.len() as i64,
        exponent.parse::<i64>().unwrap_or(0) + 1,
    );
    let zeros = |count: i64| "0".repeat(usize::try_from(count).unwrap_or(0));
    let body = if k <= point && point <= 21 {
        format!("{digits}{}", zeros(point - k))
    } else if 0 < point && point <= 21 {
        let (int, frac) = digits.split_at(usize::try_from(point).unwrap_or(0));
        format!("{int}.{frac}")
    } else if -6 < point && point <= 0 {
        format!("0.{}{digits}", zeros(-point))
    } else {
        let (first, rest) = digits.split_at(1);
        let (dot, sign) = (
            if rest.is_empty() { "" } else { "." },
            if point > 0 { '+' } else { '-' },
        );
        format!("{first}{dot}{rest}e{sign}{}", (point - 1).abs())
    };
    format!("{}{body}", if n < 0.0 { "-" } else { "" })
}
