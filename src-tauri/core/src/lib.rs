//! liteplus-core: what the Lite Plus shell decides before it starts anything.
//!
//! Every function here is pure (inputs in, a decision out) so it is tested without a window, a
//! socket or a process. The Tauri app (`../app`) does the side effects. See docs/plans/lite-plus.md.
pub mod lock;
pub mod paths;
pub mod port;
pub mod sidecar;
