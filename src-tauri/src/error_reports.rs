//! Collects the app's own warnings and errors so they can be reported.
//!
//! The `log` macros are silent until a logger is installed; this is that logger. It
//! prints to stderr and keeps a small, de-duplicated buffer in memory. The main window
//! drains the buffer (`take_error_reports`), strips personal details and, unless the
//! user has turned error reports off, sends it to the admin portal. Every window adds
//! its own frontend errors through `record_client_error`, so there is one queue.
//!
//! A message may end in `" | <where>"`. Everything before the bar identifies the
//! problem; what follows is an example of where it happened (a verse, a file), so a
//! thousand broken verses in one module become one entry with a few examples.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;

/// Distinct problems kept between drains. Repeats only raise a counter.
const MAX_ENTRIES: usize = 50;
const MAX_EXAMPLES: usize = 5;
const MAX_MESSAGE: usize = 500;
const MAX_STACK: usize = 4000;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ErrorReport {
    /// "native" for Rust code, "app" for the frontend.
    pub source: &'static str,
    pub level: &'static str,
    pub message: String,
    pub examples: Vec<String>,
    pub stack: Option<String>,
    pub count: u32,
}

#[derive(Default)]
struct Buffer {
    entries: Vec<ErrorReport>,
}

impl Buffer {
    fn add(&mut self, source: &'static str, level: &'static str, text: &str, stack: Option<&str>) {
        let (message, example) = match text.split_once(" | ") {
            Some((m, e)) => (m, Some(clip(e, MAX_MESSAGE))),
            None => (text, None),
        };
        let message = clip(message.trim(), MAX_MESSAGE);
        if message.is_empty() {
            return;
        }
        let known = self
            .entries
            .iter_mut()
            .find(|e| e.source == source && e.level == level && e.message == message);
        if let Some(entry) = known {
            entry.count = entry.count.saturating_add(1);
            if let Some(example) = example {
                if entry.examples.len() < MAX_EXAMPLES && !entry.examples.contains(&example) {
                    entry.examples.push(example);
                }
            }
            return;
        }
        if self.entries.len() >= MAX_ENTRIES {
            return;
        }
        self.entries.push(ErrorReport {
            source,
            level,
            message,
            examples: example.into_iter().collect(),
            stack: stack.map(|s| clip(s, MAX_STACK)),
            count: 1,
        });
    }
}

fn clip(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

static BUFFER: Mutex<Buffer> = Mutex::new(Buffer {
    entries: Vec::new(),
});

struct ReportLogger;

impl log::Log for ReportLogger {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        // Only our own code: libraries warn about things nobody here can act on.
        metadata.level() <= log::Level::Info
            && metadata.target().split("::").next() == Some(env!("CARGO_CRATE_NAME"))
    }

    fn log(&self, record: &log::Record) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let text = record.args().to_string();
        eprintln!("[{}] {text}", record.level());
        let level = match record.level() {
            log::Level::Error => "error",
            log::Level::Warn => "warning",
            _ => return,
        };
        crate::lock_unpoisoned(&BUFFER).add("native", level, &text, None);
    }

    fn flush(&self) {}
}

pub fn install_logger() {
    if log::set_logger(&ReportLogger).is_ok() {
        log::set_max_level(log::LevelFilter::Info);
    }
}

#[derive(Deserialize)]
pub struct ClientError {
    message: String,
    stack: Option<String>,
}

/// Adds a frontend error to the queue. Called from every window.
#[tauri::command]
pub fn record_client_error(error: ClientError) {
    crate::lock_unpoisoned(&BUFFER).add("app", "error", &error.message, error.stack.as_deref());
}

/// Hands over everything collected since the last call and empties the queue.
#[tauri::command]
pub fn take_error_reports() -> Vec<ErrorReport> {
    std::mem::take(&mut crate::lock_unpoisoned(&BUFFER).entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeats_become_one_entry_with_a_few_examples() {
        let mut b = Buffer::default();
        for v in 1..=20 {
            b.add(
                "native",
                "warning",
                &format!("[markup] KJV: bad tag | Gen 1:{v}"),
                None,
            );
        }
        assert_eq!(b.entries.len(), 1);
        assert_eq!(b.entries[0].message, "[markup] KJV: bad tag");
        assert_eq!(b.entries[0].count, 20);
        assert_eq!(b.entries[0].examples.len(), MAX_EXAMPLES);
        assert_eq!(b.entries[0].examples[0], "Gen 1:1");
    }

    #[test]
    fn the_queue_and_its_text_are_bounded() {
        let mut b = Buffer::default();
        for i in 0..200 {
            b.add(
                "app",
                "error",
                &format!("problem {i}"),
                Some(&"é".repeat(9000)),
            );
        }
        b.add("app", "error", "   ", None);
        assert_eq!(b.entries.len(), MAX_ENTRIES);
        assert_eq!(
            b.entries[0].stack.as_ref().unwrap().chars().count(),
            MAX_STACK
        );
    }

    #[test]
    fn only_our_own_code_is_collected() {
        use log::Log;
        let meta = |target| {
            log::Metadata::builder()
                .level(log::Level::Warn)
                .target(target)
                .build()
        };
        assert!(ReportLogger.enabled(&meta(module_path!())));
        assert!(!ReportLogger.enabled(&meta("tungstenite::protocol")));
    }
}
