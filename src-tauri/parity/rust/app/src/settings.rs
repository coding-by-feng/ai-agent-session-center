//! The settings this computer keeps in its data folder.
use std::io::Write;
use std::path::Path;

/// A private file, replaced in one step.
pub fn write_private(file: &Path, text: &str) -> std::io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    let dir = file.parent().ok_or(std::io::ErrorKind::NotFound)?;
    std::fs::create_dir_all(dir)?;
    static SAVES: std::sync::Mutex<u64> = std::sync::Mutex::new(0);
    let mut saves = SAVES.lock().map_err(|_| std::io::ErrorKind::Other)?;
    *saves += 1;
    let mut name = file.as_os_str().to_owned();
    let now = crate::native::now_ms() as u64;
    name.push(format!(".{}.{now}.{saves}.tmp", std::process::id()));
    let mut to = std::fs::OpenOptions::new();
    let mut open = to.write(true).create_new(true).mode(0o600).open(&name)?;
    let written = open.write_all(text.as_bytes());
    let done = written.and_then(|()| std::fs::rename(&name, file));
    if done.is_err() {
        let _ = std::fs::remove_file(&name);
    }
    done
}
