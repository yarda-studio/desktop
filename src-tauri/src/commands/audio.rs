//! KJV chapter audio streaming, download caching, and preferences.
//!
//! Supports two Faith Comes By Hearing (FCBH) KJV audio editions used by Life Bible:
//! - `normal`: Non-dramatized single-voice KJV (`ENGKJVO1DA` / `ENGKJVN1DA`),
//!   with WordProject KJV (`audio.bible.helloao.org`) as an automatic fallback.
//! - `theatrical`: Dramatized multi-voice KJV with score & sound effects
//!   (`ENGKJVO2DA` / `ENGKJVN2DA`, Life Bible's KJV Dramatic Audio).
//!
//! Two delivery modes are supported:
//! - `stream`: Returns direct remote MP3 URLs for instant playback without writing
//!   to disk (still uses a local file if that chapter was already downloaded).
//! - `download`: Downloads and stores chapter MP3s atomically under
//!   `<app data>/audio/<style>/` for offline playback via `asset:`.

use crate::commands::moonshine::{
    find_installed_moonshine_model, transcribe_timed_lines_with_moonshine, MoonshineTimedLine,
};
use crate::db::Database;
use crate::types::AppError;
use crate::versification::{book_name_to_ordinal, BOOK_NAMES, CHAPTER_COUNTS};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use tauri::{AppHandle, Emitter, Manager, State};

pub(super) const ENVELOPE_STEP_SEC: f64 = 0.05;
const ENVELOPE_CACHE_CAP: usize = 64;
static ENVELOPE_CACHE: OnceLock<Mutex<HashMap<String, KjvAudioEnvelope>>> = OnceLock::new();

const NORMAL_ARCHIVE_BASE: &str = "https://archive.org/download/a-19-119-psalms-engkjvo-1-da";
const THEATRICAL_ARCHIVE_BASE: &str = "https://archive.org/download/kjvaudiodramatized1";
const HELLOAO_KJV_BASE: &str = "https://audio.bible.helloao.org/api/eng_kjv";
const AUDIO_PREFS_META_KEY: &str = "kjv_audio_preferences";
/// Raise when alignment changes, so timings saved by older versions are redone.
const TIMINGS_VERSION: u32 = 2;
static NEXT_TMP_SEQ: AtomicU64 = AtomicU64::new(0);
static AUDIO_PACK_CANCEL: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Deserialize)]
pub struct VerseTextInput {
    pub verse: u32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlignedVerseTiming {
    pub verse: u32,
    #[serde(rename = "startSec")]
    pub start_sec: f64,
    #[serde(rename = "endSec")]
    pub end_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KjvChapterTimings {
    pub style: AudioStyle,
    pub book: String,
    pub chapter: u32,
    pub duration_sec: f64,
    pub source: String,
    /// Aligner version that produced this; older saved results are redone.
    #[serde(default)]
    pub version: u32,
    /// Size of the MP3 that was aligned, so timings never outlive their audio.
    #[serde(default)]
    pub audio_bytes: u64,
    pub timings: Vec<AlignedVerseTiming>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AudioStyle {
    Normal,
    Theatrical,
}

impl AudioStyle {
    pub fn parse(raw: &str) -> std::result::Result<Self, AppError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "normal" | "standard" | "pure" => Ok(Self::Normal),
            "theatrical" | "dramatic" | "dramatized" => Ok(Self::Theatrical),
            other => Err(AppError::Other(format!("Unknown KJV audio style: {other}"))),
        }
    }

    pub fn dir_name(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::Theatrical => "theatrical",
        }
    }

    fn fileset_suffix(self, is_nt: bool) -> &'static str {
        match (self, is_nt) {
            (Self::Normal, false) => "ENGKJVO1DA",
            (Self::Normal, true) => "ENGKJVN1DA",
            (Self::Theatrical, false) => "ENGKJVO2DA",
            (Self::Theatrical, true) => "ENGKJVN2DA",
        }
    }

    fn archive_base(self) -> &'static str {
        match self {
            Self::Normal => NORMAL_ARCHIVE_BASE,
            Self::Theatrical => THEATRICAL_ARCHIVE_BASE,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AudioDeliveryMode {
    #[default]
    Stream,
    Download,
}

impl AudioDeliveryMode {
    pub fn parse(raw: &str) -> std::result::Result<Self, AppError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "stream" | "streaming" => Ok(Self::Stream),
            "download" | "offline" => Ok(Self::Download),
            other => Err(AppError::Other(format!(
                "Unknown KJV audio delivery mode: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KjvAudioChapter {
    pub file_path: Option<String>,
    pub stream_urls: Vec<String>,
    pub style: AudioStyle,
    pub mode: AudioDeliveryMode,
    pub book: String,
    pub chapter: u32,
    pub cached: bool,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioPreferences {
    pub style: AudioStyle,
    #[serde(default)]
    pub delivery_mode: AudioDeliveryMode,
    pub playback_rate: f64,
    pub auto_advance: bool,
    pub follow_verse: bool,
}

impl Default for AudioPreferences {
    fn default() -> Self {
        Self {
            style: AudioStyle::Normal,
            delivery_mode: AudioDeliveryMode::Stream,
            playback_rate: 1.0,
            auto_advance: true,
            follow_verse: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioCacheStats {
    pub file_count: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioBookDownloadProgress {
    pub style: AudioStyle,
    pub book: String,
    pub completed: u32,
    pub total: u32,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KjvAudioEnvelope {
    pub style: AudioStyle,
    pub book: String,
    pub chapter: u32,
    pub duration_sec: f64,
    pub step_sec: f64,
    pub rms: Vec<f32>,
}

/// Canonical FCBH audio book metadata ordered identically to `versification::BOOK_NAMES`.
/// Each entry is `(fcbh_prefix, padded_slug_13_chars, usfm_code)`.
const FCBH_BOOKS: &[(&str, &str, &str)] = &[
    // OT (0..39)
    ("A01", "_Genesis_____", "GEN"),
    ("A02", "_Exodus______", "EXO"),
    ("A03", "_Leviticus___", "LEV"),
    ("A04", "_Numbers_____", "NUM"),
    ("A05", "_Deuteronomy_", "DEU"),
    ("A06", "_Joshua______", "JOS"),
    ("A07", "_Judges______", "JDG"),
    ("A08", "_Ruth________", "RUT"),
    ("A09", "_1Samuel_____", "1SA"),
    ("A10", "_2Samuel_____", "2SA"),
    ("A11", "_1Kings______", "1KI"),
    ("A12", "_2Kings______", "2KI"),
    ("A13", "_1Chronicles_", "1CH"),
    ("A14", "_2Chronicles_", "2CH"),
    ("A15", "_Ezra________", "EZR"),
    ("A16", "_Nehemiah____", "NEH"),
    ("A17", "_Esther______", "EST"),
    ("A18", "_Job_________", "JOB"),
    ("A19", "_Psalms______", "PSA"),
    ("A20", "_Proverbs____", "PRO"),
    ("A21", "_Ecclesiastes", "ECC"),
    ("A22", "_SongofSongs_", "SNG"),
    ("A23", "_Isaiah______", "ISA"),
    ("A24", "_Jeremiah____", "JER"),
    ("A25", "_Lamentations", "LAM"),
    ("A26", "_Ezekiel_____", "EZK"),
    ("A27", "_Daniel______", "DAN"),
    ("A28", "_Hosea_______", "HOS"),
    ("A29", "_Joel________", "JOL"),
    ("A30", "_Amos________", "AMO"),
    ("A31", "_Obadiah_____", "OBA"),
    ("A32", "_Jonah_______", "JON"),
    ("A33", "_Micah_______", "MIC"),
    ("A34", "_Nahum_______", "NAM"),
    ("A35", "_Habakkuk____", "HAB"),
    ("A36", "_Zephaniah___", "ZEP"),
    ("A37", "_Haggai______", "HAG"),
    ("A38", "_Zechariah___", "ZEC"),
    ("A39", "_Malachi_____", "MAL"),
    // NT (39..66)
    ("B01", "_Matthew_____", "MAT"),
    ("B02", "_Mark________", "MRK"),
    ("B03", "_Luke________", "LUK"),
    ("B04", "_John________", "JHN"),
    ("B05", "_Acts________", "ACT"),
    ("B06", "_Romans______", "ROM"),
    ("B07", "_1Corinthians", "1CO"),
    ("B08", "_2Corinthians", "2CO"),
    ("B09", "_Galatians___", "GAL"),
    ("B10", "_Ephesians___", "EPH"),
    ("B11", "_Philippians_", "PHP"),
    ("B12", "_Colossians__", "COL"),
    ("B13", "_1Thess______", "1TH"),
    ("B14", "_2Thess______", "2TH"),
    ("B15", "_1Timothy____", "1TI"),
    ("B16", "_2Timothy____", "2TI"),
    ("B17", "_Titus_______", "TIT"),
    ("B18", "_Philemon____", "PHM"),
    ("B19", "_Hebrews_____", "HEB"),
    ("B20", "_James_______", "JAS"),
    ("B21", "_1Peter______", "1PE"),
    ("B22", "_2Peter______", "2PE"),
    ("B23", "_1John_______", "1JN"),
    ("B24", "_2John_______", "2JN"),
    ("B25", "_3John_______", "3JN"),
    ("B26", "_Jude________", "JUD"),
    ("B27", "_Revelation__", "REV"),
];

pub(super) struct AudioChapterSpec {
    pub(super) canonical_book: &'static str,
    pub(super) cache_filename: String,
    pub(super) urls: Vec<String>,
}

pub(super) fn build_chapter_spec(
    style: AudioStyle,
    book: &str,
    chapter: u32,
) -> std::result::Result<AudioChapterSpec, AppError> {
    let idx = book_name_to_ordinal(book)
        .ok_or_else(|| AppError::Other(format!("Unknown Bible book: {book}")))?;
    let max_chapters = CHAPTER_COUNTS[idx];
    if chapter == 0 || chapter > max_chapters {
        return Err(AppError::Other(format!(
            "{} only has {max_chapters} chapter(s) (requested {chapter})",
            BOOK_NAMES[idx]
        )));
    }

    let (prefix, slug, usfm) = FCBH_BOOKS[idx];
    let is_nt = idx >= 39;
    let is_psalms = prefix == "A19";
    let chapter_part = if is_psalms {
        format!("__{chapter:03}")
    } else {
        format!("___{chapter:02}")
    };
    let fileset = style.fileset_suffix(is_nt);
    let cache_filename = format!("{prefix}{chapter_part}{slug}{fileset}.mp3");

    let mut urls = vec![format!("{}/{cache_filename}", style.archive_base())];
    if style == AudioStyle::Normal {
        urls.push(format!(
            "{HELLOAO_KJV_BASE}/{usfm}/{chapter}/audio/wordproject.mp3"
        ));
    }

    Ok(AudioChapterSpec {
        canonical_book: BOOK_NAMES[idx],
        cache_filename,
        urls,
    })
}

fn audio_root_dir(app: &AppHandle) -> std::result::Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Other(e.to_string()))?
        .join("audio");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn cached_file_size(dest: &Path) -> Option<u64> {
    std::fs::metadata(dest)
        .ok()
        .filter(|m| m.is_file() && m.len() >= 1024)
        .map(|m| m.len())
}

fn build_http_client() -> std::result::Result<reqwest::blocking::Client, AppError> {
    reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .user_agent("Yarda/0.7 (Bible Study Audio Client)")
        .build()
        .map_err(|e| AppError::Network(e.to_string()))
}

pub(super) fn download_chapter_bytes(
    client: &reqwest::blocking::Client,
    urls: &[String],
) -> std::result::Result<Vec<u8>, AppError> {
    let mut last_err: Option<AppError> = None;
    for url in urls {
        match client
            .get(url)
            .send()
            .and_then(|resp| resp.error_for_status())
        {
            Ok(resp) => {
                // Reject HTML/JSON error pages if a mirror ever returns 200 with non-audio body.
                let is_non_audio = resp
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|ct| {
                        let lower = ct.to_ascii_lowercase();
                        lower.contains("text/html") || lower.contains("application/json")
                    });
                if is_non_audio {
                    last_err = Some(AppError::Network(format!(
                        "Unexpected non-audio response from {url}"
                    )));
                    continue;
                }

                let bytes = resp.bytes().map_err(|e| AppError::Network(e.to_string()))?;
                if bytes.len() < 1024 {
                    last_err = Some(AppError::Network(format!(
                        "Audio response too small from {url}"
                    )));
                    continue;
                }

                return Ok(bytes.to_vec());
            }
            Err(e) => {
                last_err = Some(AppError::Network(format!("{url}: {e}")));
            }
        }
    }

    Err(last_err.unwrap_or_else(|| AppError::Network("Failed to download KJV audio".into())))
}

fn download_chapter_audio(
    client: &reqwest::blocking::Client,
    urls: &[String],
    dest: &Path,
) -> std::result::Result<u64, AppError> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let bytes = download_chapter_bytes(client, urls)?;
    let seq = NEXT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = dest.with_extension(format!("tmp-{}-{seq}", std::process::id()));
    std::fs::write(&tmp, &bytes)?;
    if let Err(e) = std::fs::rename(&tmp, dest) {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::Io(e));
    }
    Ok(bytes.len() as u64)
}

fn read_audio_prefs(db: &Database) -> std::result::Result<AudioPreferences, AppError> {
    let raw = db.get_meta(AUDIO_PREFS_META_KEY)?;
    Ok(raw
        .as_deref()
        .and_then(|s| serde_json::from_str::<AudioPreferences>(s).ok())
        .unwrap_or_default())
}

/// Resolves a KJV chapter for playback.
///
/// - In `stream` mode, returns direct remote URLs immediately without saving
///   anything to disk (unless the chapter is already cached locally).
/// - In `download` mode, caches the MP3 locally first so it works offline.
#[tauri::command]
pub async fn get_kjv_audio_chapter(
    app: AppHandle,
    db: State<'_, Arc<Database>>,
    style: String,
    book: String,
    chapter: u32,
    mode: Option<String>,
) -> std::result::Result<KjvAudioChapter, AppError> {
    let parsed_style = AudioStyle::parse(&style)?;
    let parsed_mode = match mode.as_deref() {
        Some(m) => AudioDeliveryMode::parse(m)?,
        None => read_audio_prefs(&db)?.delivery_mode,
    };
    let spec = build_chapter_spec(parsed_style, &book, chapter)?;
    let root = audio_root_dir(&app)?;
    let dest = root
        .join(parsed_style.dir_name())
        .join(&spec.cache_filename);

    tokio::task::spawn_blocking(move || {
        if let Some(bytes) = cached_file_size(&dest) {
            return Ok(KjvAudioChapter {
                file_path: Some(dest.to_string_lossy().into_owned()),
                stream_urls: spec.urls,
                style: parsed_style,
                mode: parsed_mode,
                book: spec.canonical_book.to_string(),
                chapter,
                cached: true,
                bytes,
            });
        }

        if parsed_mode == AudioDeliveryMode::Stream {
            return Ok(KjvAudioChapter {
                file_path: None,
                stream_urls: spec.urls,
                style: parsed_style,
                mode: parsed_mode,
                book: spec.canonical_book.to_string(),
                chapter,
                cached: false,
                bytes: 0,
            });
        }

        let client = build_http_client()?;
        let bytes = download_chapter_audio(&client, &spec.urls, &dest)?;
        Ok(KjvAudioChapter {
            file_path: Some(dest.to_string_lossy().into_owned()),
            stream_urls: spec.urls,
            style: parsed_style,
            mode: parsed_mode,
            book: spec.canonical_book.to_string(),
            chapter,
            cached: true,
            bytes,
        })
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

/// Downloads all chapters of a book for offline playback in the given KJV style.
#[tauri::command]
pub async fn download_kjv_audio_book(
    app: AppHandle,
    style: String,
    book: String,
) -> std::result::Result<AudioCacheStats, AppError> {
    let parsed_style = AudioStyle::parse(&style)?;
    let idx = book_name_to_ordinal(&book)
        .ok_or_else(|| AppError::Other(format!("Unknown Bible book: {book}")))?;
    let canonical_book = BOOK_NAMES[idx].to_string();
    let total = CHAPTER_COUNTS[idx];
    let root = audio_root_dir(&app)?;

    tokio::task::spawn_blocking(move || {
        let client = build_http_client()?;
        let mut total_bytes = 0u64;
        for ch in 1..=total {
            let spec = build_chapter_spec(parsed_style, &canonical_book, ch)?;
            let dest = root
                .join(parsed_style.dir_name())
                .join(&spec.cache_filename);
            let bytes = match cached_file_size(&dest) {
                Some(b) => b,
                None => download_chapter_audio(&client, &spec.urls, &dest)?,
            };
            total_bytes += bytes;
            let _ = app.emit(
                "kjv-audio-download-progress",
                AudioBookDownloadProgress {
                    style: parsed_style,
                    book: canonical_book.clone(),
                    completed: ch,
                    total,
                    bytes: total_bytes,
                },
            );
        }
        Ok(AudioCacheStats {
            file_count: total as u64,
            total_bytes,
        })
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub fn get_audio_preferences(
    db: State<Arc<Database>>,
) -> std::result::Result<AudioPreferences, AppError> {
    read_audio_prefs(&db)
}

#[tauri::command]
pub fn set_audio_preferences(
    prefs: AudioPreferences,
    db: State<Arc<Database>>,
) -> std::result::Result<AudioPreferences, AppError> {
    let clamped_rate = if (0.5..=2.5).contains(&prefs.playback_rate) {
        prefs.playback_rate
    } else {
        1.0
    };
    let clean = AudioPreferences {
        style: prefs.style,
        delivery_mode: prefs.delivery_mode,
        playback_rate: clamped_rate,
        auto_advance: prefs.auto_advance,
        follow_verse: prefs.follow_verse,
    };
    let json = serde_json::to_string(&clean).map_err(|e| AppError::Other(e.to_string()))?;
    db.set_meta(AUDIO_PREFS_META_KEY, &json)?;
    Ok(clean)
}

fn dir_audio_stats(dir: &Path) -> AudioCacheStats {
    let mut file_count = 0u64;
    let mut total_bytes = 0u64;
    if !dir.exists() {
        return AudioCacheStats {
            file_count,
            total_bytes,
        };
    }
    for entry in walkdir::WalkDir::new(dir).into_iter().flatten() {
        if entry.file_type().is_file() {
            let is_mp3 = entry
                .path()
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("mp3"));
            if is_mp3 {
                if let Ok(meta) = entry.metadata() {
                    file_count += 1;
                    total_bytes += meta.len();
                }
            }
        }
    }
    AudioCacheStats {
        file_count,
        total_bytes,
    }
}

#[tauri::command]
pub fn get_kjv_audio_cache_stats(app: AppHandle) -> std::result::Result<AudioCacheStats, AppError> {
    let root = audio_root_dir(&app)?;
    Ok(dir_audio_stats(&root))
}

#[tauri::command]
pub fn clear_kjv_audio_cache(app: AppHandle) -> std::result::Result<(), AppError> {
    let root = audio_root_dir(&app)?;
    for sub in ["normal", "theatrical", "timings"] {
        let dir = root.join(sub);
        if dir.exists() {
            std::fs::remove_dir_all(&dir)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn cancel_kjv_audio_pack_download() {
    AUDIO_PACK_CANCEL.store(true, Ordering::SeqCst);
}

/// Bulk-downloads offline KJV chapter MP3s for `"ot"` (Old Testament),
/// `"nt"` (New Testament), or `"all"` (entire Bible), skipping chapters already
/// cached on disk so interrupted downloads resume cleanly.
#[tauri::command]
pub async fn download_kjv_audio_pack(
    app: AppHandle,
    style: String,
    scope: String,
) -> std::result::Result<AudioCacheStats, AppError> {
    let parsed_style = AudioStyle::parse(&style)?;
    let range = match scope.trim().to_ascii_lowercase().as_str() {
        "ot" | "old_testament" => 0..39,
        "nt" | "new_testament" => 39..66,
        "all" | "full" | "bible" => 0..66,
        other => {
            return Err(AppError::Other(format!(
                "Unknown audio pack scope: {other} (expected ot, nt, or all)"
            )));
        }
    };

    AUDIO_PACK_CANCEL.store(false, Ordering::SeqCst);
    let total: u32 = range.clone().map(|i| CHAPTER_COUNTS[i]).sum();
    let root = audio_root_dir(&app)?;

    tokio::task::spawn_blocking(move || {
        let client = build_http_client()?;
        let mut completed = 0u32;
        let mut total_bytes = 0u64;

        for idx in range {
            let book = BOOK_NAMES[idx];
            let max_ch = CHAPTER_COUNTS[idx];
            for ch in 1..=max_ch {
                if AUDIO_PACK_CANCEL.load(Ordering::SeqCst) {
                    return Err(AppError::Other("Audio pack download cancelled.".into()));
                }
                let spec = build_chapter_spec(parsed_style, book, ch)?;
                let dest = root
                    .join(parsed_style.dir_name())
                    .join(&spec.cache_filename);
                let bytes = match cached_file_size(&dest) {
                    Some(b) => b,
                    None => download_chapter_audio(&client, &spec.urls, &dest)?,
                };
                completed += 1;
                total_bytes += bytes;
                let _ = app.emit(
                    "kjv-audio-download-progress",
                    AudioBookDownloadProgress {
                        style: parsed_style,
                        book: book.to_string(),
                        completed,
                        total,
                        bytes: total_bytes,
                    },
                );
            }
        }

        Ok(AudioCacheStats {
            file_count: u64::from(completed),
            total_bytes,
        })
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

/// 2nd-order Direct Form II transposed biquad filter for isolating the
/// 300 Hz – 3400 Hz speech band from music pads and low-frequency rumble.
struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl Biquad {
    fn highpass(sample_rate: f64, cutoff_hz: f64) -> Self {
        let fc = cutoff_hz.clamp(20.0, sample_rate * 0.45);
        let w0 = 2.0 * std::f64::consts::PI * fc / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / std::f64::consts::SQRT_2;
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 + cos_w0) * 0.5) / a0,
            b1: (-(1.0 + cos_w0)) / a0,
            b2: ((1.0 + cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn lowpass(sample_rate: f64, cutoff_hz: f64) -> Self {
        let fc = cutoff_hz.clamp(20.0, sample_rate * 0.45);
        let w0 = 2.0 * std::f64::consts::PI * fc / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / std::f64::consts::SQRT_2;
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 - cos_w0) * 0.5) / a0,
            b1: (1.0 - cos_w0) / a0,
            b2: ((1.0 - cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    #[inline]
    fn process(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

/// Lets a decoder read an MP3 that others are still using, without a copy.
struct SharedBytes(Arc<Vec<u8>>);

impl AsRef<[u8]> for SharedBytes {
    fn as_ref(&self) -> &[u8] {
        &self.0
    }
}

pub(super) struct DecodedAudioData {
    pub(super) duration_sec: f64,
    pub(super) rms: Vec<f32>,
    pub(super) pcm_16k: Vec<f32>,
}

pub(super) fn decode_mp3_audio(
    mp3_bytes: Arc<Vec<u8>>,
    collect_pcm_16k: bool,
) -> std::result::Result<DecodedAudioData, AppError> {
    let mss = MediaSourceStream::new(
        Box::new(Cursor::new(SharedBytes(mp3_bytes))),
        Default::default(),
    );
    let mut hint = Hint::new();
    hint.with_extension("mp3");

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| AppError::Other(format!("Failed to probe MP3 audio: {e}")))?;

    let mut format = probed.format;
    let track = format
        .default_track()
        .ok_or_else(|| AppError::Other("No audio track found in MP3".into()))?;
    let track_id = track.id;
    let sample_rate = track
        .codec_params
        .sample_rate
        .ok_or_else(|| AppError::Other("Unknown MP3 sample rate".into()))?;

    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| AppError::Other(format!("Failed to init MP3 decoder: {e}")))?;

    let frame_samples = ((sample_rate as f64) * ENVELOPE_STEP_SEC).round().max(1.0) as usize;
    let mut hp = Biquad::highpass(sample_rate as f64, 300.0);
    let mut lp = Biquad::lowpass(sample_rate as f64, 3400.0);

    let mut rms: Vec<f32> = Vec::new();
    let mut sum_sq = 0.0f64;
    let mut in_frame = 0usize;
    let mut total_mono_samples = 0u64;
    let mut mono_raw: Vec<f32> = Vec::new();
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(err))
                if err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(e) => return Err(AppError::Other(format!("MP3 read error: {e}"))),
        };

        if packet.track_id() != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(SymphoniaError::IoError(_)) => break,
            Err(e) => return Err(AppError::Other(format!("MP3 decode error: {e}"))),
        };

        let spec = *decoded.spec();
        let channels = spec.channels.count().max(1);
        let frames = decoded.frames();
        if frames == 0 {
            continue;
        }

        let buf = sample_buf
            .get_or_insert_with(|| SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        if buf.capacity() < frames * channels {
            *buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        }
        buf.copy_interleaved_ref(decoded);
        let samples = buf.samples();

        for chunk in samples.chunks_exact(channels) {
            let mono = if channels == 1 {
                chunk[0] as f64
            } else {
                chunk.iter().map(|&s| s as f64).sum::<f64>() / (channels as f64)
            };
            if collect_pcm_16k {
                mono_raw.push(mono as f32);
            }
            let filtered = lp.process(hp.process(mono));
            sum_sq += filtered * filtered;
            in_frame += 1;
            total_mono_samples += 1;
            if in_frame == frame_samples {
                rms.push((sum_sq / (frame_samples as f64)).sqrt() as f32);
                sum_sq = 0.0;
                in_frame = 0;
            }
        }
    }

    if in_frame > 0 {
        rms.push((sum_sq / (in_frame as f64)).sqrt() as f32);
    }

    let duration_sec = (total_mono_samples as f64) / (sample_rate as f64);
    let pcm_16k = if collect_pcm_16k && !mono_raw.is_empty() && sample_rate > 0 {
        if sample_rate == 16_000 {
            mono_raw
        } else {
            let ratio = f64::from(sample_rate) / 16_000.0;
            let out_len = ((mono_raw.len() as f64) / ratio).floor() as usize;
            let mut resampled = Vec::with_capacity(out_len);
            for i in 0..out_len {
                let pos = (i as f64) * ratio;
                let idx = (pos as usize).min(mono_raw.len() - 1);
                let next = (idx + 1).min(mono_raw.len() - 1);
                let frac = (pos - (idx as f64)) as f32;
                resampled.push(mono_raw[idx] * (1.0 - frac) + mono_raw[next] * frac);
            }
            resampled
        }
    } else {
        Vec::new()
    };

    Ok(DecodedAudioData {
        duration_sec,
        rms,
        pcm_16k,
    })
}

fn compute_mp3_speech_envelope(
    mp3_bytes: Arc<Vec<u8>>,
) -> std::result::Result<(f64, Vec<f32>), AppError> {
    let decoded = decode_mp3_audio(mp3_bytes, false)?;
    Ok((decoded.duration_sec, decoded.rms))
}

/// One spoken word with an estimated start time inside its transcript line.
struct SpokenWord {
    text: String,
    start_sec: f64,
    /// True when nothing is spoken before this word in its line, so its start
    /// is the line's measured start and not an estimate.
    opens_line: bool,
}

/// Lowercase words without punctuation. Apostrophes are dropped, not split on,
/// so "mother's" stays one word.
fn tokenize_words(text: &str) -> Vec<String> {
    text.split(|c: char| !(c.is_alphanumeric() || c == '\'' || c == '\u{2019}'))
        .map(|w| {
            w.chars()
                .filter(|c| c.is_alphanumeric())
                .flat_map(char::to_lowercase)
                .collect::<String>()
        })
        .filter(|w| !w.is_empty())
        .collect()
}

/// Spreads each line's words over its duration by length. Bare numbers are left
/// out: the transcriber invents verse numbers and writes "threescore" as digits.
fn spoken_words(lines: &[MoonshineTimedLine]) -> Vec<SpokenWord> {
    let mut out = Vec::new();
    for line in lines {
        let words = tokenize_words(&line.text);
        let is_number = |w: &str| w.chars().all(|c| c.is_ascii_digit());
        let weight = |w: &str| w.chars().count() as f64 + 1.5;
        let total: f64 = words
            .iter()
            .filter(|w| !is_number(w))
            .map(|w| weight(w))
            .sum();
        let span = (line.end_sec - line.start_sec).max(0.0);
        let mut said = 0.0;
        for text in words.into_iter().filter(|w| !is_number(w)) {
            let start_sec = line.start_sec + span * (said / total);
            let opens_line = said == 0.0;
            said += weight(&text);
            out.push(SpokenWord {
                text,
                start_sec,
                opens_line,
            });
        }
    }
    out
}

/// How well a printed word fits a heard one: positive for the same word or a
/// likely mishearing ("Zebulun" / "Zephyrnon"), negative otherwise.
fn word_match_score(printed: &str, heard: &str) -> f32 {
    if printed == heard {
        return 1.0 + printed.len().min(8) as f32 * 0.25;
    }
    let shared = printed
        .chars()
        .zip(heard.chars())
        .take_while(|(a, b)| a == b)
        .count();
    if shared >= 3 || (shared >= 2 && printed.len() <= 5) {
        0.6
    } else {
        -0.9
    }
}

/// Moves an estimated mid-line time to where speech resumes after the nearest
/// pause, using the speech-band loudness envelope.
fn snap_to_speech_onset(rms: &[f32], step_sec: f64, at_sec: f64, lo_sec: f64, hi_sec: f64) -> f64 {
    let lo = ((lo_sec / step_sec).ceil().max(0.0)) as usize;
    let hi = ((hi_sec / step_sec).floor().max(0.0) as usize).min(rms.len());
    if hi < lo + 6 {
        return at_sec;
    }
    let window = &rms[lo..hi];
    let mut sorted = window.to_vec();
    sorted.sort_by(f32::total_cmp);
    let loud = f64::from(sorted[sorted.len() * 4 / 5]).max(1e-6);
    // Quietest 150 ms, preferring one close to the estimate.
    let best = (1..window.len() - 1)
        .map(|i| {
            let level = window[i - 1..=i + 1]
                .iter()
                .map(|&v| f64::from(v))
                .sum::<f64>()
                / (3.0 * loud);
            let away = ((lo + i) as f64 * step_sec - at_sec).abs();
            (i, level, level + away * 0.25)
        })
        .min_by(|a, b| a.2.total_cmp(&b.2));
    let Some((mut i, level, _)) = best else {
        return at_sec;
    };
    if level > 0.45 {
        return at_sec; // No real pause here.
    }
    let resumes = level + (1.0 - level) * 0.25;
    while i + 1 < window.len() && f64::from(window[i]) / loud < resumes {
        i += 1;
    }
    (lo + i) as f64 * step_sec
}

/// Finds when each verse starts by matching the chapter's words, in order,
/// against the words the transcriber heard.
///
/// Matching word by word matters because transcript lines are phrases: a verse
/// usually spans several lines, and one line can hold the end of a verse and the
/// start of the next. Returns an empty list when the audio does not match the text.
pub(super) fn align_verses_to_transcript_lines(
    verses: &[VerseTextInput],
    lines: &[MoonshineTimedLine],
    duration_sec: f64,
    rms: &[f32],
    step_sec: f64,
) -> Vec<AlignedVerseTiming> {
    const GAP: f32 = -0.6;
    let heard = spoken_words(lines);
    let mut printed: Vec<String> = Vec::new();
    let mut verse_first_word = Vec::with_capacity(verses.len());
    for v in verses {
        verse_first_word.push(printed.len());
        printed.extend(tokenize_words(&v.text));
    }
    let (n, m) = (printed.len(), heard.len());
    if verses.is_empty() || n == 0 || m == 0 || duration_sec <= 0.0 {
        return Vec::new();
    }

    // Global alignment. Words heard before the first or after the last verse
    // (book and chapter announcements, music credits) cost nothing to skip.
    #[derive(Clone, Copy, PartialEq)]
    enum Step {
        Pair,
        SkipPrinted,
        SkipHeard,
    }
    let width = m + 1;
    let mut steps = vec![Step::SkipHeard; (n + 1) * width];
    let mut prev = vec![0.0f32; width];
    let mut cur = vec![0.0f32; width];
    for i in 1..=n {
        cur[0] = i as f32 * GAP;
        steps[i * width] = Step::SkipPrinted;
        let skip_heard = if i == n { 0.0 } else { GAP };
        for j in 1..=m {
            let pair = prev[j - 1] + word_match_score(&printed[i - 1], &heard[j - 1].text);
            let up = prev[j] + GAP;
            let left = cur[j - 1] + skip_heard;
            let (score, step) = if pair >= up && pair >= left {
                (pair, Step::Pair)
            } else if up >= left {
                (up, Step::SkipPrinted)
            } else {
                (left, Step::SkipHeard)
            };
            cur[j] = score;
            steps[i * width + j] = step;
        }
        std::mem::swap(&mut prev, &mut cur);
    }

    let mut heard_for = vec![None::<usize>; n];
    let mut matched = 0usize;
    let (mut i, mut j) = (n, m);
    while i > 0 {
        match steps[i * width + j] {
            Step::Pair => {
                if word_match_score(&printed[i - 1], &heard[j - 1].text) > 0.0 {
                    matched += 1;
                }
                heard_for[i - 1] = Some(j - 1);
                i -= 1;
                j -= 1;
            }
            Step::SkipPrinted => i -= 1,
            Step::SkipHeard => j -= 1,
        }
    }
    if matched * 2 < n {
        return Vec::new();
    }

    let mut starts: Vec<Option<f64>> = Vec::with_capacity(verses.len());
    for (v, &first) in verse_first_word.iter().enumerate() {
        let end = verse_first_word.get(v + 1).copied().unwrap_or(n);
        let Some((missed, h)) = (first..end).find_map(|w| heard_for[w].map(|h| (w - first, h)))
        else {
            starts.push(None);
            continue;
        };
        let word = &heard[h];
        if word.opens_line {
            starts.push(Some(word.start_sec));
            continue;
        }
        // Mid-line: the time is an estimate, so look for the pause around it.
        let at = word.start_sec - missed as f64 * 0.3;
        let lo = (at - 1.2).max(starts.last().copied().flatten().unwrap_or(0.0) + 0.3);
        starts.push(Some(snap_to_speech_onset(
            rms,
            step_sec,
            at.max(lo),
            lo,
            (at + 1.2).min(duration_sec),
        )));
    }

    // Place any verse that was not heard at all between its neighbours.
    let weight = |v: &VerseTextInput| v.text.trim().len().max(12) as f64;
    let mut v = 0;
    while v < starts.len() {
        if starts[v].is_some() {
            v += 1;
            continue;
        }
        let run_end = (v..starts.len())
            .find(|&k| starts[k].is_some())
            .unwrap_or(starts.len());
        let until = starts
            .get(run_end)
            .copied()
            .flatten()
            .unwrap_or(duration_sec);
        let from_idx = v.saturating_sub(1);
        let from = if v == 0 {
            0.0
        } else {
            starts[from_idx].unwrap_or(0.0)
        };
        let total: f64 = verses[from_idx..run_end].iter().map(weight).sum();
        let mut said = if v == 0 {
            0.0
        } else {
            weight(&verses[from_idx])
        };
        for k in v..run_end {
            starts[k] = Some(from + (until - from).max(0.0) * (said / total));
            said += weight(&verses[k]);
        }
        v = run_end;
    }

    let mut floor = 0.0f64;
    let starts: Vec<f64> = starts
        .into_iter()
        .map(|s| {
            floor = s.unwrap_or(floor).clamp(floor, duration_sec);
            floor
        })
        .collect();
    verses
        .iter()
        .enumerate()
        .map(|(k, verse)| AlignedVerseTiming {
            verse: verse.verse,
            start_sec: starts[k],
            end_sec: starts.get(k + 1).copied().unwrap_or(duration_sec),
        })
        .collect()
}

/// Timings for the archive.org recordings, worked out ahead of time so they are
/// exact from the first play. Built by `audio_timing_pack.rs`.
const BUILT_IN_TIMINGS_GZ: &[u8] = include_bytes!("kjv_verse_timings.json.gz");

/// One recording: MP3 size, length, and each verse's start as the time since the
/// one before it. Times are in hundredths of a second.
#[derive(Debug, Serialize, Deserialize)]
pub(super) struct BuiltInTimings(u64, u32, Vec<u32>);

impl BuiltInTimings {
    #[cfg(test)]
    pub(super) fn new(audio_bytes: u64, duration_sec: f64, timings: &[AlignedVerseTiming]) -> Self {
        let cs = |sec: f64| (sec * 100.0).round() as u32;
        let mut last = 0;
        let gaps = timings
            .iter()
            .map(|t| {
                let gap = cs(t.start_sec) - last;
                last += gap;
                gap
            })
            .collect();
        Self(audio_bytes, cs(duration_sec), gaps)
    }

    /// `None` when `verses` is not the KJV chapter these were made from.
    fn timings(&self, verses: &[VerseTextInput]) -> Option<Vec<AlignedVerseTiming>> {
        if self.2.len() != verses.len() {
            return None;
        }
        let mut at = 0u32;
        let starts: Vec<f64> = self
            .2
            .iter()
            .map(|gap| {
                at += gap;
                f64::from(at) / 100.0
            })
            .collect();
        let duration_sec = f64::from(self.1) / 100.0;
        Some(
            verses
                .iter()
                .enumerate()
                .map(|(k, v)| AlignedVerseTiming {
                    verse: v.verse,
                    start_sec: starts[k],
                    end_sec: starts.get(k + 1).copied().unwrap_or(duration_sec),
                })
                .collect(),
        )
    }
}

fn built_in_timings() -> &'static HashMap<String, BuiltInTimings> {
    static PACK: OnceLock<HashMap<String, BuiltInTimings>> = OnceLock::new();
    PACK.get_or_init(|| {
        serde_json::from_reader(flate2::read::GzDecoder::new(BUILT_IN_TIMINGS_GZ)).unwrap_or_else(
            |e| {
                log::error!("Built-in audio timings unreadable: {e}");
                HashMap::new()
            },
        )
    })
}

/// The audio the player is using: the saved file if there is one, else the
/// stream URL at `source` (the player moves to the next URL when one fails).
struct TimingAudio {
    local: Option<(PathBuf, u64)>,
    url: String,
    source: usize,
}

type SharedAudio = Arc<Mutex<Option<Arc<Vec<u8>>>>>;
/// Recent chapter MP3s, so the envelope and the transcript share one download.
static STREAM_AUDIO: Mutex<Vec<(String, SharedAudio)>> = Mutex::new(Vec::new());

impl TimingAudio {
    fn resolve(
        root: &Path,
        style: AudioStyle,
        spec: &AudioChapterSpec,
        source: Option<usize>,
    ) -> std::result::Result<Self, AppError> {
        let source = source.unwrap_or(0);
        let url = spec
            .urls
            .get(source)
            .ok_or_else(|| AppError::Other(format!("Unknown KJV audio source {source}")))?
            .clone();
        let dest = root.join(style.dir_name()).join(&spec.cache_filename);
        let local = cached_file_size(&dest).map(|size| (dest, size));
        Ok(Self {
            source: if local.is_some() { 0 } else { source },
            local,
            url,
        })
    }

    fn cache_key(&self) -> String {
        match &self.local {
            Some((path, size)) => format!("{}:{size}", path.display()),
            None => self.url.clone(),
        }
    }

    fn timings_file_name(&self, cache_filename: &str) -> String {
        if self.source == 0 {
            format!("{cache_filename}.json")
        } else {
            format!("{cache_filename}.alt{}.json", self.source)
        }
    }

    /// Saved timings are usable if this aligner made them from this audio.
    fn accepts(&self, saved: &KjvChapterTimings, verse_count: usize) -> bool {
        saved.version == TIMINGS_VERSION
            && saved.timings.len() == verse_count
            && self
                .local
                .as_ref()
                .is_none_or(|(_, size)| *size == saved.audio_bytes)
    }

    fn read(&self) -> std::result::Result<Arc<Vec<u8>>, AppError> {
        if let Some((path, _)) = &self.local {
            return Ok(Arc::new(std::fs::read(path)?));
        }
        let slot = {
            let mut recent = STREAM_AUDIO
                .lock()
                .map_err(|_| AppError::Other("Audio cache lock poisoned".into()))?;
            if let Some((_, slot)) = recent.iter().find(|(url, _)| *url == self.url) {
                slot.clone()
            } else {
                if recent.len() >= 2 {
                    recent.remove(0);
                }
                let slot = SharedAudio::default();
                recent.push((self.url.clone(), slot.clone()));
                slot
            }
        };
        // Held while downloading: a second caller waits instead of fetching again.
        let mut bytes = slot
            .lock()
            .map_err(|_| AppError::Other("Audio cache lock poisoned".into()))?;
        if let Some(ready) = bytes.as_ref() {
            return Ok(ready.clone());
        }
        let client = build_http_client()?;
        let fetched = Arc::new(download_chapter_bytes(
            &client,
            std::slice::from_ref(&self.url),
        )?);
        *bytes = Some(fetched.clone());
        Ok(fetched)
    }
}

/// Returns exact cached or Moonshine-aligned per-verse timestamps for a KJV chapter,
/// or `Ok(None)` when no Moonshine model is installed yet so the caller keeps using
/// speech-pause DP alignment seamlessly.
#[tauri::command]
pub async fn get_kjv_audio_verse_timings(
    app: AppHandle,
    style: String,
    book: String,
    chapter: u32,
    verses: Vec<VerseTextInput>,
    source: Option<usize>,
) -> std::result::Result<Option<KjvChapterTimings>, AppError> {
    if verses.is_empty() {
        return Ok(None);
    }
    let parsed_style = AudioStyle::parse(&style)?;
    let spec = build_chapter_spec(parsed_style, &book, chapter)?;
    let root = audio_root_dir(&app)?;
    let audio = TimingAudio::resolve(&root, parsed_style, &spec, source)?;
    if let Some(built_in) = built_in_timings().get(&spec.cache_filename) {
        let same_audio = match &audio.local {
            Some((_, size)) => *size == built_in.0,
            None => audio.source == 0,
        };
        if let Some(timings) = built_in.timings(&verses).filter(|_| same_audio) {
            return Ok(Some(KjvChapterTimings {
                style: parsed_style,
                book: spec.canonical_book.to_string(),
                chapter,
                duration_sec: f64::from(built_in.1) / 100.0,
                source: "built_in".into(),
                version: TIMINGS_VERSION,
                audio_bytes: built_in.0,
                timings,
            }));
        }
    }
    let timings_path = root
        .join("timings")
        .join(parsed_style.dir_name())
        .join(audio.timings_file_name(&spec.cache_filename));

    if timings_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&timings_path) {
            if let Ok(parsed) = serde_json::from_str::<KjvChapterTimings>(&raw) {
                if audio.accepts(&parsed, verses.len()) {
                    return Ok(Some(parsed));
                }
            }
        }
    }

    let Some(moon_spec) = find_installed_moonshine_model(&app) else {
        return Ok(None);
    };

    tokio::task::spawn_blocking(
        move || -> std::result::Result<Option<KjvChapterTimings>, AppError> {
            let bytes = audio.read()?;
            let audio_bytes = bytes.len() as u64;
            let decoded = decode_mp3_audio(bytes, true)?;
            if decoded.pcm_16k.is_empty() {
                return Ok(None);
            }
            let lines =
                transcribe_timed_lines_with_moonshine(&app, moon_spec, &decoded.pcm_16k, 16_000)?;
            if lines.is_empty() {
                return Ok(None);
            }
            let aligned = align_verses_to_transcript_lines(
                &verses,
                &lines,
                decoded.duration_sec,
                &decoded.rms,
                ENVELOPE_STEP_SEC,
            );
            if aligned.is_empty() {
                return Ok(None);
            }
            let res = KjvChapterTimings {
                style: parsed_style,
                book: spec.canonical_book.to_string(),
                chapter,
                duration_sec: decoded.duration_sec,
                source: "moonshine_aligned".into(),
                version: TIMINGS_VERSION,
                audio_bytes,
                timings: aligned,
            };
            if let Some(parent) = timings_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(json) = serde_json::to_string(&res) {
                let _ = std::fs::write(&timings_path, json);
            }
            Ok(Some(res))
        },
    )
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

/// Computes (and caches in memory) a 50ms speech-band RMS envelope for a KJV
/// chapter MP3 so the frontend can align verse boundaries to real speech pauses
/// for both Normal and Theatrical audio without saving Stream files to disk.
#[tauri::command]
pub async fn get_kjv_audio_envelope(
    app: AppHandle,
    style: String,
    book: String,
    chapter: u32,
    source: Option<usize>,
) -> std::result::Result<KjvAudioEnvelope, AppError> {
    let parsed_style = AudioStyle::parse(&style)?;
    let spec = build_chapter_spec(parsed_style, &book, chapter)?;
    let root = audio_root_dir(&app)?;
    let audio = TimingAudio::resolve(&root, parsed_style, &spec, source)?;
    let cache_key = audio.cache_key();

    if let Some(cached) = ENVELOPE_CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .ok()
        .and_then(|g| g.get(&cache_key).cloned())
    {
        return Ok(cached);
    }

    let envelope =
        tokio::task::spawn_blocking(move || -> std::result::Result<KjvAudioEnvelope, AppError> {
            let bytes = audio.read()?;
            let (duration_sec, rms) = compute_mp3_speech_envelope(bytes)?;
            Ok(KjvAudioEnvelope {
                style: parsed_style,
                book: spec.canonical_book.to_string(),
                chapter,
                duration_sec,
                step_sec: ENVELOPE_STEP_SEC,
                rms,
            })
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()))??;

    if let Ok(mut guard) = ENVELOPE_CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
    {
        if guard.len() >= ENVELOPE_CACHE_CAP {
            guard.clear();
        }
        guard.insert(cache_key, envelope.clone());
    }

    Ok(envelope)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fcbh_table_matches_66_canonical_books() {
        assert_eq!(FCBH_BOOKS.len(), BOOK_NAMES.len());
        assert_eq!(FCBH_BOOKS.len(), CHAPTER_COUNTS.len());
        for (_, slug, _) in FCBH_BOOKS {
            assert_eq!(slug.len(), 13, "slug must be 13 chars: {slug}");
        }
    }

    #[test]
    fn builds_exact_archive_filenames_for_normal_and_theatrical() {
        let gen_norm = build_chapter_spec(AudioStyle::Normal, "Genesis", 1).unwrap();
        assert_eq!(
            gen_norm.cache_filename,
            "A01___01_Genesis_____ENGKJVO1DA.mp3"
        );
        assert_eq!(gen_norm.urls.len(), 2);
        assert!(gen_norm.urls[0].ends_with("/A01___01_Genesis_____ENGKJVO1DA.mp3"));
        assert!(gen_norm.urls[1].ends_with("/GEN/1/audio/wordproject.mp3"));

        let psa_dram = build_chapter_spec(AudioStyle::Theatrical, "Psalms", 119).unwrap();
        assert_eq!(
            psa_dram.cache_filename,
            "A19__119_Psalms______ENGKJVO2DA.mp3"
        );
        assert_eq!(psa_dram.urls.len(), 1);
        assert!(psa_dram.urls[0].contains("kjvaudiodramatized1"));

        let sos_norm = build_chapter_spec(AudioStyle::Normal, "Song of Solomon", 2).unwrap();
        assert_eq!(
            sos_norm.cache_filename,
            "A22___02_SongofSongs_ENGKJVO1DA.mp3"
        );

        let rev_dram = build_chapter_spec(AudioStyle::Theatrical, "Revelation", 22).unwrap();
        assert_eq!(
            rev_dram.cache_filename,
            "B27___22_Revelation__ENGKJVN2DA.mp3"
        );
    }

    #[test]
    fn rejects_invalid_chapters_and_books_and_modes() {
        assert!(build_chapter_spec(AudioStyle::Normal, "Genesis", 0).is_err());
        assert!(build_chapter_spec(AudioStyle::Normal, "Genesis", 51).is_err());
        assert!(build_chapter_spec(AudioStyle::Normal, "NotABook", 1).is_err());
        assert!(AudioStyle::parse("unknown").is_err());
        assert_eq!(
            AudioDeliveryMode::parse("stream").unwrap(),
            AudioDeliveryMode::Stream
        );
        assert_eq!(
            AudioDeliveryMode::parse("download").unwrap(),
            AudioDeliveryMode::Download
        );
        assert!(AudioDeliveryMode::parse("invalid").is_err());
    }

    #[test]
    fn audio_preferences_deserialize_legacy_json_without_delivery_mode() {
        let legacy = r#"{"style":"theatrical","playback_rate":1.25,"auto_advance":true,"follow_verse":false}"#;
        let prefs: AudioPreferences = serde_json::from_str(legacy).unwrap();
        assert_eq!(prefs.style, AudioStyle::Theatrical);
        assert_eq!(prefs.delivery_mode, AudioDeliveryMode::Stream);
        assert_eq!(prefs.playback_rate, 1.25);
        assert!(prefs.auto_advance);
        assert!(!prefs.follow_verse);
    }

    #[test]
    fn aligns_verses_to_moonshine_timed_lines_monotonically() {
        let verses = vec![
            VerseTextInput {
                verse: 1,
                text: "In the beginning God created the heaven and the earth.".into(),
            },
            VerseTextInput {
                verse: 2,
                text: "And the earth was without form, and void.".into(),
            },
            VerseTextInput {
                verse: 3,
                text: "And God said, Let there be light: and there was light.".into(),
            },
        ];
        let lines = vec![
            MoonshineTimedLine {
                start_sec: 1.5,
                end_sec: 6.0,
                text: "In the beginning God created the heaven and the earth".into(),
            },
            MoonshineTimedLine {
                start_sec: 6.2,
                end_sec: 10.8,
                text: "And the earth was without form and void".into(),
            },
            MoonshineTimedLine {
                start_sec: 11.0,
                end_sec: 15.5,
                text: "And God said Let there be light and there was light".into(),
            },
        ];
        let aligned = align_verses_to_transcript_lines(&verses, &lines, 16.0, &[], 0.05);
        assert_eq!(aligned.len(), 3);
        assert!((aligned[0].start_sec - 1.5).abs() < 0.01);
        assert!((aligned[1].start_sec - 6.2).abs() < 0.01);
        assert!((aligned[2].start_sec - 11.0).abs() < 0.01);
        assert!((aligned[2].end_sec - 16.0).abs() < 0.01);
    }
    fn verse(verse: u32, text: &str) -> VerseTextInput {
        VerseTextInput {
            verse,
            text: text.into(),
        }
    }

    fn line(start_sec: f64, end_sec: f64, text: &str) -> MoonshineTimedLine {
        MoonshineTimedLine {
            start_sec,
            end_sec,
            text: text.into(),
        }
    }

    #[test]
    fn verse_starts_at_its_first_line_not_its_best_matching_line() {
        // Real transcript of John 3, normal voice. Verses 2 and 3 used to start at 15.7 and 28.5.
        let verses = [
            verse(1, "There was a man of the Pharisees, named Nicodemus, a ruler of the Jews:"),
            verse(2, "The same came to Jesus by night, and said unto him, Rabbi, we know that thou art a teacher come from God: for no man can do these miracles that thou doest, except God be with him."),
            verse(3, "Jesus answered and said unto him, Verily, verily, I say unto thee, Except a man be born again, he cannot see the kingdom of God."),
        ];
        let lines = [
            line(0.4, 2.0, "John 3."),
            line(
                3.0,
                7.9,
                "There was a man of the Pharisees named Nicodemus, a ruler of the Jews.",
            ),
            line(
                8.2,
                11.7,
                "The same came to Jesus by night and said unto him,",
            ),
            line(
                11.6,
                15.7,
                "Rabbi, we know that thou art a teacher come from God.",
            ),
            line(
                15.7,
                20.9,
                "For no man can do these miracles that thou doest except God be with him.",
            ),
            line(21.3, 23.6, "Jesus answered and said unto him,"),
            line(23.4, 26.0, "Verily, verily, I say unto thee,"),
            line(25.9, 28.5, "Except a man be born again."),
            line(28.5, 31.5, "He cannot see the kingdom of God."),
        ];
        let starts: Vec<f64> = align_verses_to_transcript_lines(&verses, &lines, 32.0, &[], 0.05)
            .iter()
            .map(|t| t.start_sec)
            .collect();
        assert_eq!(starts, [3.0, 8.2, 21.3]);
    }

    #[test]
    fn verse_starting_mid_line_moves_to_the_pause() {
        let verses = [
            verse(1, "Dan, and Naphtali, Gad, and Asher."),
            verse(2, "And Joseph died, and all his brethren."),
        ];
        let lines = [line(
            0.0,
            6.0,
            "Dan and Naftali, Gad and Asher. 14 And Joseph died and all his brethren.",
        )];
        let mut rms = vec![0.2f32; 120];
        rms[64..72].fill(0.001); // Silent from 3.2 to 3.6 seconds.
        let timings = align_verses_to_transcript_lines(&verses, &lines, 6.0, &rms, 0.05);
        assert!((timings[1].start_sec - 3.6).abs() < 0.11, "{timings:?}");
    }

    #[test]
    fn built_in_timings_survive_packing() {
        let verses = [verse(1, "a"), verse(2, "b"), verse(3, "c")];
        let timings = [(1, 3.0, 8.25), (2, 8.25, 21.3), (3, 21.3, 32.0)].map(
            |(verse, start_sec, end_sec)| AlignedVerseTiming {
                verse,
                start_sec,
                end_sec,
            },
        );
        let packed = BuiltInTimings::new(500, 32.0, &timings);
        let back = packed.timings(&verses).unwrap();
        for (a, b) in timings.iter().zip(&back) {
            assert_eq!(
                (a.verse, a.start_sec, a.end_sec),
                (b.verse, b.start_sec, b.end_sec)
            );
        }
        assert!(packed.timings(&verses[..2]).is_none());
    }

    #[test]
    fn unrelated_audio_gives_no_timings() {
        let verses = [verse(
            1,
            "In the beginning God created the heaven and the earth.",
        )];
        let lines = [line(0.0, 4.0, "Welcome back to the evening news bulletin")];
        assert!(align_verses_to_transcript_lines(&verses, &lines, 4.0, &[], 0.05).is_empty());
    }

    #[test]
    fn a_verse_that_was_not_heard_sits_between_its_neighbours() {
        let verses = [
            verse(1, "Rejoice evermore."),
            verse(2, "Quench not"),
            verse(3, "Abstain from all appearance of evil."),
        ];
        let lines = [
            line(1.0, 3.0, "Rejoice evermore."),
            line(8.0, 11.0, "Abstain from all appearance of evil."),
        ];
        let t = align_verses_to_transcript_lines(&verses, &lines, 12.0, &[], 0.05);
        assert_eq!((t[0].start_sec, t[2].start_sec), (1.0, 8.0));
        assert!(t[1].start_sec > 1.0 && t[1].start_sec < 8.0);
    }

    #[test]
    fn saved_timings_are_redone_when_old_or_from_other_audio() {
        let saved = |json: &str| serde_json::from_str::<KjvChapterTimings>(json).unwrap();
        let body = r#""style":"normal","book":"John","chapter":3,"duration_sec":9.0,"source":"moonshine_aligned","timings":[{"verse":1,"startSec":0.0,"endSec":9.0}]"#;
        let old = saved(&format!("{{{body}}}"));
        let new = saved(&format!(
            "{{{body},\"version\":{TIMINGS_VERSION},\"audio_bytes\":500}}"
        ));
        let audio = |local| TimingAudio {
            local,
            url: "https://example.test/a.mp3".into(),
            source: 0,
        };
        assert!(!audio(None).accepts(&old, 1));
        assert!(audio(None).accepts(&new, 1));
        assert!(!audio(None).accepts(&new, 2));
        assert!(audio(Some(("a.mp3".into(), 500))).accepts(&new, 1));
        assert!(!audio(Some(("a.mp3".into(), 900))).accepts(&new, 1));
    }
}
