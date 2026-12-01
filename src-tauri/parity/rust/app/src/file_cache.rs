//! The resident file indexes behind `GET /api/files/search` (`server/fileIndexCache.ts`): built off the
//! request, kept for five roots, dropped when a file under a root changes.
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use liteplus_server::file_index::{self, Entry};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};

const TTL: Duration = Duration::from_secs(30);
const QUIET: Duration = Duration::from_millis(300);
const MAX_ROOTS: usize = 5;

#[derive(Default)]
struct Cache {
    /// Least recently used first.
    indexes: Vec<(String, Arc<Vec<Entry>>, Instant)>,
    building: HashSet<String>,
    watchers: HashMap<String, RecommendedWatcher>,
    /// When a changed root's index goes, pushed back by each further change.
    due: HashMap<String, Instant>,
}

static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Mutex::default);

fn cache() -> MutexGuard<'static, Cache> {
    CACHE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// `invalidateCache`.
pub fn invalidate(root: &str) {
    cache().indexes.retain(|(r, ..)| r != root);
}

/// The root's index, or `None` while the first one is built. One past its time is still answered from,
/// as a new one is built.
pub fn ready(root: &str) -> Option<Arc<Vec<Entry>>> {
    let mut cache = cache();
    let at = cache.indexes.iter().position(|(r, ..)| r == root);
    let found = at.map(|i| cache.indexes[i].1.clone());
    let fresh = at.filter(|i| cache.indexes[*i].2.elapsed() < TTL);
    if let Some(at) = fresh {
        let used = cache.indexes.remove(at);
        cache.indexes.push(used);
    } else if cache.building.insert(root.to_string()) {
        let root = root.to_string();
        tokio::task::spawn_blocking(move || build(&root));
    }
    found
}

/// A root being built: no other build of it starts before this one is over, however it ends.
struct Building<'a>(&'a str);
impl Drop for Building<'_> {
    fn drop(&mut self) {
        cache().building.remove(self.0);
    }
}

fn build(root: &str) {
    let _building = Building(root);
    let entries = Arc::new(file_index::build(Path::new(root)));
    {
        let mut cache = cache();
        cache.indexes.retain(|(r, ..)| r != root);
        cache
            .indexes
            .push((root.to_string(), entries, Instant::now()));
    }
    watch(root);
    evict(root);
}

/// Drops the roots past the limit, least recently used first, and the watchers of roots whose index is
/// gone. A watcher is closed with the cache unlocked: closing waits for its thread, which may be in it.
fn evict(keep: &str) {
    let mut closed = Vec::new();
    {
        let mut guard = cache();
        let cache = &mut *guard;
        while cache.indexes.len() > MAX_ROOTS {
            let Some(at) = cache.indexes.iter().position(|(r, ..)| r != keep) else {
                break;
            };
            let (root, ..) = cache.indexes.remove(at);
            cache.due.remove(&root);
            closed.extend(cache.watchers.remove(&root));
        }
        let held = |cache: &Cache, root: &String| {
            root == keep
                || cache.building.contains(root)
                || cache.indexes.iter().any(|(r, ..)| r == root)
        };
        let spare: Vec<String> = cache
            .watchers
            .keys()
            .filter(|r| !held(cache, r))
            .cloned()
            .collect();
        for root in spare {
            if cache.watchers.len() <= MAX_ROOTS {
                break;
            }
            cache.due.remove(&root);
            closed.extend(cache.watchers.remove(&root));
        }
    }
    drop(closed);
}

/// Changes under these are not looked at (`filename.includes`, the name relative to the root).
fn ignored(root: &Path, path: &Path) -> bool {
    let name = path.strip_prefix(root).unwrap_or(path).to_string_lossy();
    name.contains("node_modules") || name.contains("/.git/")
}

fn watch(root: &str) {
    if cache().watchers.contains_key(root) {
        return;
    }
    let Ok(real) = std::fs::canonicalize(root) else {
        return;
    };
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    let (name, base): (String, PathBuf) = (root.to_string(), real.clone());
    let heard = move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        if event.kind.is_access() || event.paths.iter().all(|p| ignored(&base, p)) {
            return;
        }
        let at = Instant::now() + QUIET;
        if cache().due.insert(name.clone(), at).is_none() {
            runtime.spawn(settle(name.clone()));
        }
    };
    let Ok(mut watcher) = notify::recommended_watcher(heard) else {
        return;
    };
    if watcher.watch(&real, RecursiveMode::Recursive).is_ok() {
        let replaced = cache().watchers.insert(root.to_string(), watcher);
        drop(replaced);
    }
}

/// Drops a changed root's index once it has been quiet long enough.
async fn settle(root: String) {
    loop {
        let Some(at) = cache().due.get(&root).copied() else {
            return;
        };
        if at > Instant::now() {
            tokio::time::sleep_until(at.into()).await;
            continue;
        }
        cache().due.remove(&root);
        invalidate(&root);
        return;
    }
}
