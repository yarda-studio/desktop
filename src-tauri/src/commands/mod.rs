//! Tauri command handlers, split by domain.
//!
//! This used to be one 777-line file mixing every domain's commands together —
//! Bible reading, search, module install, bookmarks, notes, preferences, and
//! presentation relay all in one place with no boundaries between them. Split so
//! each concern lives in its own file and can be read/changed independently.
//! This file is just the aggregator: it declares the submodules and re-exports
//! their public items so `commands::get_chapter`, `commands::ChapterCache`, etc.
//! keep working exactly as before from lib.rs's perspective — the split is purely
//! internal organization, not a change to the command names or wiring.

mod audio;
#[cfg(test)]
mod audio_timing_pack;
mod bible;
mod bookmarks;
mod legacy_import;
mod lexicon;
mod media;
mod module_install;
mod moonshine;
mod ndi;
mod nemotron;
mod notes;
mod omt;
mod plan;
mod preferences;
mod presentation;
mod presentation_themes;
mod remote;
mod search;
mod search_history;
mod sermon_ml;
mod service_order;
mod slides;
mod songs;
mod stt;
mod sync;
mod transfer;

// Glob re-exports, not named ones: #[tauri::command] generates hidden sibling
// items alongside each function (__cmd__foo, __tauri_command_name_foo) that
// tauri::generate_handler![commands::foo, ...] in lib.rs also needs to resolve.
// A named `pub use module::{foo};` re-exports only `foo` itself and silently
// leaves those hidden items unreachable through `commands::`, which fails to
// compile with an opaque "could not find __cmd__foo in commands" error.
pub use audio::*;
pub use bible::*;
pub use bookmarks::*;
pub use legacy_import::*;
pub use lexicon::*;
pub use media::*;
pub use module_install::*;
pub use moonshine::*;
pub use ndi::*;
pub use notes::*;
pub use omt::*;
pub use plan::*;
pub use preferences::*;
pub use presentation::*;
pub use presentation_themes::*;
pub use remote::*;
pub use search::*;
pub use search_history::*;
pub use sermon_ml::*;
pub use service_order::*;
pub use slides::*;
pub use songs::*;
pub use stt::*;
pub use sync::*;
pub use transfer::*;

// Used by lib.rs's startup thread to rebuild any module whose FTS index is stale.
pub(crate) use search::build_fts_index;
