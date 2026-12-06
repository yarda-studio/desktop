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
use std::collections::{HashMap, HashSet};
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

const ENVELOPE_STEP_SEC: f64 = 0.05;
const ENVELOPE_CACHE_CAP: usize = 64;
static ENVELOPE_CACHE: OnceLock<Mutex<HashMap<String, KjvAudioEnvelope>>> = OnceLock::new();

const NORMAL_ARCHIVE_BASE: &str = "https://archive.org/download/a-19-119-psalms-engkjvo-1-da";
const THEATRICAL_ARCHIVE_BASE: &str = "https://archive.org/download/kjvaudiodramatized1";
const HELLOAO_KJV_BASE: &str = "https://audio.bible.helloao.org/api/eng_kjv";
const AUDIO_PREFS_META_KEY: &str = "kjv_audio_preferences";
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

struct AudioChapterSpec {
    canonical_book: &'static str,
    cache_filename: String,
    urls: Vec<String>,
}

fn build_chapter_spec(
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

fn download_chapter_bytes(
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

struct DecodedAudioData {
    duration_sec: f64,
    rms: Vec<f32>,
    pcm_16k: Vec<f32>,
}

fn decode_mp3_audio(
    mp3_bytes: Vec<u8>,
    collect_pcm_16k: bool,
) -> std::result::Result<DecodedAudioData, AppError> {
    let mss = MediaSourceStream::new(Box::new(Cursor::new(mp3_bytes)), Default::default());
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
    mp3_bytes: Vec<u8>,
) -> std::result::Result<(f64, Vec<f32>), AppError> {
    let decoded = decode_mp3_audio(mp3_bytes, false)?;
    Ok((decoded.duration_sec, decoded.rms))
}

fn tokenize_words_ascii(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| s.len() >= 2)
        .map(|s| s.to_ascii_lowercase())
        .collect()
}

/// Aligns ordered KJV verses against timestamped speech segments returned by
/// Moonshine using monotonic DP over word-overlap anchors and spoken-length priors.
fn align_verses_to_transcript_lines(
    verses: &[VerseTextInput],
    lines: &[MoonshineTimedLine],
    duration_sec: f64,
) -> Vec<AlignedVerseTiming> {
    let n = verses.len();
    if n == 0 || duration_sec <= 0.0 {
        return Vec::new();
    }
    if lines.is_empty() {
        return Vec::new();
    }

    let verse_tokens: Vec<HashSet<String>> = verses
        .iter()
        .map(|v| tokenize_words_ascii(&v.text).into_iter().collect())
        .collect();
    let verse_weights: Vec<f64> = verses
        .iter()
        .map(|v| (v.text.trim().len() as f64).max(12.0))
        .collect();
    let total_weight: f64 = verse_weights.iter().sum::<f64>().max(1.0);
    let line_tokens: Vec<HashSet<String>> = lines
        .iter()
        .map(|l| tokenize_words_ascii(&l.text).into_iter().collect())
        .collect();

    let first_speech = lines[0]
        .start_sec
        .clamp(0.0, (duration_sec * 0.25).min(8.0));
    let m = lines.len();

    // Monotonic DP mapping verse i (0..n) -> best starting transcript line j (0..m).
    let mut dp = vec![vec![f64::NEG_INFINITY; m]; n];
    let mut back = vec![vec![0usize; m]; n];

    let mut cum_w = 0.0f64;
    for i in 0..n {
        let exp_frac = cum_w / total_weight;
        cum_w += verse_weights[i];
        let vset = &verse_tokens[i];
        let vdenom = (vset.len().max(1) as f64).sqrt();

        for j in 0..m {
            let line_frac = (lines[j].start_sec / duration_sec).clamp(0.0, 1.0);
            let drift_pen = (line_frac - exp_frac).powi(2) * 3.0;
            let overlap = vset.intersection(&line_tokens[j]).count() as f64;
            let score = (overlap / vdenom) - drift_pen;

            if i == 0 {
                dp[0][j] = score;
            } else {
                let mut best_prev = f64::NEG_INFINITY;
                let mut best_k = 0usize;
                for (k, &prev_val) in dp[i - 1].iter().enumerate().take(j + 1) {
                    if prev_val > best_prev {
                        best_prev = prev_val;
                        best_k = k;
                    }
                }
                if best_prev.is_finite() {
                    dp[i][j] = best_prev + score;
                    back[i][j] = best_k;
                }
            }
        }
    }

    let mut chosen = vec![0usize; n];
    let mut cur = dp[n - 1]
        .iter()
        .enumerate()
        .max_by(|a, b| a.1.total_cmp(b.1))
        .map(|(idx, _)| idx)
        .unwrap_or(0);
    for i in (0..n).rev() {
        chosen[i] = cur;
        if i > 0 {
            cur = back[i][cur];
        }
    }

    // Build start times; interpolate smoothly when multiple consecutive verses share one transcript line.
    let mut starts = vec![0.0f64; n];
    let mut i = 0usize;
    while i < n {
        let line_idx = chosen[i];
        let mut run_end = i + 1;
        while run_end < n && chosen[run_end] == line_idx {
            run_end += 1;
        }
        let seg_start = if i == 0 {
            first_speech
        } else {
            lines[line_idx].start_sec.clamp(0.0, duration_sec)
        };
        let next_start = if run_end < n {
            lines[chosen[run_end]]
                .start_sec
                .clamp(seg_start, duration_sec)
        } else {
            duration_sec
        };
        let span = (next_start - seg_start).max(0.0);
        let run_weight: f64 = verse_weights[i..run_end].iter().sum::<f64>().max(1.0);
        let mut cursor = seg_start;
        for idx in i..run_end {
            starts[idx] = cursor;
            cursor += span * (verse_weights[idx] / run_weight);
        }
        i = run_end;
    }

    let mut out = Vec::with_capacity(n);
    for idx in 0..n {
        let start_sec = starts[idx].clamp(0.0, duration_sec);
        let end_sec = if idx + 1 < n {
            starts[idx + 1].max(start_sec).min(duration_sec)
        } else {
            duration_sec
        };
        out.push(AlignedVerseTiming {
            verse: verses[idx].verse,
            start_sec,
            end_sec,
        });
    }
    out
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
) -> std::result::Result<Option<KjvChapterTimings>, AppError> {
    if verses.is_empty() {
        return Ok(None);
    }
    let parsed_style = AudioStyle::parse(&style)?;
    let spec = build_chapter_spec(parsed_style, &book, chapter)?;
    let root = audio_root_dir(&app)?;
    let timings_path = root
        .join("timings")
        .join(parsed_style.dir_name())
        .join(format!("{}.json", spec.cache_filename));

    if timings_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&timings_path) {
            if let Ok(parsed) = serde_json::from_str::<KjvChapterTimings>(&raw) {
                if parsed.timings.len() == verses.len() {
                    return Ok(Some(parsed));
                }
            }
        }
    }

    let Some(moon_spec) = find_installed_moonshine_model(&app) else {
        return Ok(None);
    };

    let dest = root
        .join(parsed_style.dir_name())
        .join(&spec.cache_filename);

    tokio::task::spawn_blocking(
        move || -> std::result::Result<Option<KjvChapterTimings>, AppError> {
            let bytes = if cached_file_size(&dest).is_some() {
                std::fs::read(&dest)?
            } else {
                let client = build_http_client()?;
                download_chapter_bytes(&client, &spec.urls)?
            };
            let decoded = decode_mp3_audio(bytes, true)?;
            if decoded.pcm_16k.is_empty() {
                return Ok(None);
            }
            let lines =
                transcribe_timed_lines_with_moonshine(&app, moon_spec, &decoded.pcm_16k, 16_000)?;
            if lines.is_empty() {
                return Ok(None);
            }
            let aligned = align_verses_to_transcript_lines(&verses, &lines, decoded.duration_sec);
            if aligned.is_empty() {
                return Ok(None);
            }
            let res = KjvChapterTimings {
                style: parsed_style,
                book: spec.canonical_book.to_string(),
                chapter,
                duration_sec: decoded.duration_sec,
                source: "moonshine_aligned".into(),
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
) -> std::result::Result<KjvAudioEnvelope, AppError> {
    let parsed_style = AudioStyle::parse(&style)?;
    let spec = build_chapter_spec(parsed_style, &book, chapter)?;
    let cache_key = format!(
        "{}:{}:{chapter}",
        parsed_style.dir_name(),
        spec.canonical_book
    );

    if let Some(cached) = ENVELOPE_CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .ok()
        .and_then(|g| g.get(&cache_key).cloned())
    {
        return Ok(cached);
    }

    let root = audio_root_dir(&app)?;
    let dest = root
        .join(parsed_style.dir_name())
        .join(&spec.cache_filename);

    let envelope =
        tokio::task::spawn_blocking(move || -> std::result::Result<KjvAudioEnvelope, AppError> {
            let bytes = if cached_file_size(&dest).is_some() {
                std::fs::read(&dest)?
            } else {
                let client = build_http_client()?;
                download_chapter_bytes(&client, &spec.urls)?
            };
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
        let aligned = align_verses_to_transcript_lines(&verses, &lines, 16.0);
        assert_eq!(aligned.len(), 3);
        assert!((aligned[0].start_sec - 1.5).abs() < 0.01);
        assert!((aligned[1].start_sec - 6.2).abs() < 0.01);
        assert!((aligned[2].start_sec - 11.0).abs() < 0.01);
        assert!((aligned[2].end_sec - 16.0).abs() < 0.01);
    }
}
