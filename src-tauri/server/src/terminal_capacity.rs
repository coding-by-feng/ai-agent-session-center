//! `server/terminalCapacity.ts`: agent terminals against the session limit, every shell against
//! the PTY ceiling.
pub const MAX_SESSIONS: usize = 100;
pub const MAX_TERMINALS: usize = 230;

/// `ops`: for each open terminal, whether it is an ops shell.
pub fn check(ops: &[bool], want_sessions: usize, want_ops: usize) -> Result<(), String> {
    let (sessions, total) = (ops.iter().filter(|o| !**o).count(), ops.len());
    let tail = "— kill a session to free a slot";
    if sessions + want_sessions > MAX_SESSIONS {
        return Err(format!(
            "Session limit reached ({sessions}/{MAX_SESSIONS} active) {tail}"
        ));
    }
    if total + want_sessions + want_ops > MAX_TERMINALS {
        return Err(format!(
            "Terminal limit reached ({total}/{MAX_TERMINALS} shells) {tail}"
        ));
    }
    Ok(())
}
