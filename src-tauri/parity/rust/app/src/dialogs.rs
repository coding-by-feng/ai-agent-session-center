//! `createDialogCloseWatch`: the checks after a keystroke in a waiting card's terminal.
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use liteplus_jsjson::units;
use liteplus_server::dialog_close::{CHECKS_MS, TAIL_BYTES, strip_replies};
use liteplus_server::screen::dialog_closed_and_busy;

use crate::native::STORE;

/// The latest keystroke of each watched terminal; an older one's checks stop.
static LATEST: LazyLock<Mutex<HashMap<String, u64>>> = LazyLock::new(Default::default);
static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn awaiting(terminal: &str) -> bool {
    STORE
        .lock()
        .is_ok_and(|store| store.awaiting_answer(&units(terminal)))
}

/// Drops the watch, if this keystroke is still its latest.
fn forget(terminal: &str, mine: u64) {
    if let Ok(mut latest) = LATEST.lock()
        && latest.get(terminal) == Some(&mine)
    {
        latest.remove(terminal);
    }
}

/// `noteInput`, for what a client sent: a terminal's own replies are not typing.
pub fn note_input(terminal: &str, data: &str) {
    if strip_replies(data).is_empty() || !awaiting(terminal) {
        return;
    }
    let mine = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    if let Ok(mut latest) = LATEST.lock() {
        latest.insert(terminal.into(), mine);
    }
    tokio::spawn(watch(terminal.to_string(), mine));
}

async fn watch(terminal: String, mine: u64) {
    let mut waited = 0;
    for at in CHECKS_MS {
        tokio::time::sleep(Duration::from_millis(at - waited)).await;
        waited = at;
        let current = LATEST
            .lock()
            .is_ok_and(|latest| latest.get(&terminal) == Some(&mine));
        if !current {
            return;
        }
        if !awaiting(&terminal) {
            break;
        }
        let shown = crate::terminals::output_end(&terminal, TAIL_BYTES);
        if shown.is_some_and(|t| dialog_closed_and_busy(&t)) {
            let released = STORE
                .lock()
                .ok()
                .and_then(|mut store| store.release_answered(&units(&terminal)));
            if let Some(id) = released {
                crate::broadcast::now(&id);
            }
            break;
        }
    }
    forget(&terminal, mine);
}
