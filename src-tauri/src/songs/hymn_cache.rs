//! The downloaded global hymn catalog, kept as one JSON file so hymns work offline.
//!
//! It lived in the webview's localStorage, whose ~5 MB limit the full catalog
//! outgrew. It is only a copy of the server's data, so losing it costs a download.

use crate::types::Result;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static WRITE_LOCK: Mutex<()> = Mutex::new(());

pub fn cache_path(data_dir: &Path) -> PathBuf {
    data_dir.join("global_hymns_cache.json")
}

pub fn read(path: &Path) -> Result<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Write beside the file, then swap it in, so a crash never leaves half a catalog.
pub fn write(path: &Path, json: &str) -> Result<()> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_catalog_bigger_than_browser_storage_round_trips() {
        let dir = std::env::temp_dir().join(format!("yarda-hymn-cache-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = cache_path(&dir);
        assert_eq!(read(&path).unwrap(), None);
        write(&path, "old").unwrap();
        let big = "é".repeat(6 * 1024 * 1024);
        write(&path, &big).unwrap();
        assert!(read(&path).unwrap().as_deref() == Some(big.as_str()));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no temp file");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
