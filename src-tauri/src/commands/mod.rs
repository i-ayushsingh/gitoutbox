//! Tauri IPC command layer split by domain (Phase 5B + 5F + 5G + 5H + 5I).

pub mod delivery;
pub mod diagnostics;
pub mod diff;
pub mod drafts;
pub mod execution;
pub mod recurrence;
pub mod repo;
pub mod scheduling;
pub mod system;

use std::sync::atomic::AtomicBool;

/// Global paused flag controlling background scheduler execution.
pub static SCHEDULER_PAUSED: AtomicBool = AtomicBool::new(false);

pub use delivery::*;
pub use diagnostics::*;
pub use diff::*;
pub use drafts::*;
pub use execution::*;
pub use recurrence::*;
pub use repo::*;
pub use scheduling::*;
pub use system::*;
