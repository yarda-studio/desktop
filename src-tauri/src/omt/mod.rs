//! Open Media Transport (OMT) LAN audio discovery and receiving for Live Listen
//! speech-to-text and low-latency local audio monitoring.
//!
//! Self-contained and optional like `ndi/`: dynamically loads `libomt` when used
//! and leaves the rest of the application unaffected if the runtime is missing.

pub mod audio;
pub mod ffi;
pub mod output;
pub mod receiver;
pub mod runtime;

pub use audio::ChannelMode;
pub use output::OmtVideoSender;
pub use receiver::{discover_sources, OmtAudioReceiver};
pub use runtime::{
    download_supported, find_runtime_path, install_runtime, runtime, set_runtime_dir,
};
