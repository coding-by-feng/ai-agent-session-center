//! `data/Charsets.ts`: the national and line-drawing sets a program can switch to.

/// What `code` (below 127) becomes in the set named `name`.
pub fn translate(name: u8, code: u32) -> Option<u32> {
    let (from, to) = match name {
        b'0' => (
            "`abcdefghijklmnopqrstuvwxyz{|}~",
            "◆▒␉␌␍␊°±␤␋┘┐┌└┼⎺⎻─⎼⎽├┤┴┬│≤≥π≠£·",
        ),
        b'A' => ("#", "£"),
        b'4' => ("#@[\\]{|}~", "£¾i½|¨f¼´"),
        b'C' | b'5' => ("[\\]^`{|}~", "ÄÖÅÜéäöåü"),
        b'R' => ("#@[\\]{|}~", "£à°ç§éùè¨"),
        b'Q' => ("@[\\]^`{|}~", "àâçêîôéùèû"),
        b'K' => ("@[\\]{|}~", "§ÄÖÜäöüß"),
        b'Y' => ("#@[\\]`{|}~", "£§°çéùàòèì"),
        b'E' | b'6' => ("@[\\]^`{|}~", "ÄÆØÅÜäæøåü"),
        b'Z' => ("#@[\\]{|}", "£§¡Ñ¿°ñç"),
        b'H' | b'7' => ("@[\\]^`{|}~", "ÉÄÖÅÜéäöåü"),
        b'=' => ("#@[\\]^_`{|}~", "ùàéçêîèôäöüû"),
        _ => return None,
    };
    let at = from.bytes().position(|b| u32::from(b) == code)?;
    to.chars().nth(at).map(u32::from)
}

/// The sets ESC ( and its kin accept.
pub fn known(name: u8) -> bool {
    b"0AB4C5RQKYE6ZH7=".contains(&name)
}
