//! Builds the verse timings shipped with the app (`kjv_verse_timings.json.gz`).
//!
//! These are developer tools written as ignored tests so they can use the app's
//! own decoder, transcriber and aligner. See "KJV audio timings" in
//! docs/RELEASING.md for how to run them.

use super::audio::*;
use super::moonshine::{BatchTranscriber, MoonshineTimedLine};
use crate::sword::{bible::BibleReader, conf::ModuleConf, file_cache::FileCache};
use crate::versification::{BOOK_NAMES, CHAPTER_COUNTS};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// What one recording said, kept so timings can be realigned without
/// downloading and transcribing it again.
#[derive(Serialize, Deserialize)]
struct Heard {
    audio_bytes: u64,
    duration_sec: f64,
    lines: Vec<MoonshineTimedLine>,
    /// Speech-band loudness every 50 ms, in ten-thousandths.
    rms: Vec<u16>,
}

fn app_data() -> PathBuf {
    let home = std::env::var("HOME").expect("HOME");
    Path::new(&home).join("Library/Application Support/com.yarda.app")
}

fn work_dir() -> PathBuf {
    std::env::var("TIMINGS_DIR").map_or_else(
        |_| Path::new(env!("CARGO_MANIFEST_DIR")).join("target/audio-timings"),
        PathBuf::from,
    )
}

/// Every recording, both styles of a chapter together.
/// `TIMINGS_ONLY="John 3,Psalms 23"` limits it to those chapters.
fn recordings() -> Vec<(AudioStyle, &'static str, u32)> {
    let only = std::env::var("TIMINGS_ONLY").ok();
    let mut out = Vec::new();
    for (book, &chapters) in BOOK_NAMES.iter().zip(CHAPTER_COUNTS.iter()) {
        for chapter in 1..=chapters {
            let name = format!("{book} {chapter}");
            if only
                .as_ref()
                .is_some_and(|o| !o.split(',').any(|x| x == name))
            {
                continue;
            }
            out.push((AudioStyle::Normal, *book, chapter));
            out.push((AudioStyle::Theatrical, *book, chapter));
        }
    }
    out
}

fn heard_path(style: AudioStyle, book: &str, chapter: u32) -> PathBuf {
    let spec = build_chapter_spec(style, book, chapter).unwrap();
    work_dir()
        .join(style.dir_name())
        .join(format!("{}.json", spec.cache_filename))
}

fn write_atomic(path: &Path, bytes: &[u8]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes).unwrap();
    std::fs::rename(tmp, path).unwrap();
}

/// Step 1: download and transcribe every recording not done yet. Safe to stop
/// and run again. Audio is only held in memory.
#[test]
#[ignore = "developer tool: takes hours"]
fn transcribe_recordings() {
    let todo: Vec<_> = recordings()
        .into_iter()
        .filter(|(s, b, c)| !heard_path(*s, b, *c).exists())
        .collect();
    let total = todo.len();
    println!("{total} recordings to do");
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let client = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .timeout(Duration::from_secs(600))
            .build()
            .unwrap();
        let mut failed_in_a_row = 0;
        for (style, book, chapter) in todo {
            let spec = build_chapter_spec(style, book, chapter).unwrap();
            let mut result = Err(String::new());
            for wait in [0, 10, 60] {
                std::thread::sleep(Duration::from_secs(wait));
                result =
                    download_chapter_bytes(&client, &spec.urls[..1]).map_err(|e| e.to_string());
                if result.is_ok() {
                    break;
                }
            }
            failed_in_a_row = if result.is_ok() {
                0
            } else {
                failed_in_a_row + 1
            };
            if tx.send((style, book, chapter, result)).is_err() || failed_in_a_row >= 5 {
                return; // The server is refusing us; try again later.
            }
        }
    });

    let transcriber = BatchTranscriber::open(&app_data().join("stt"));
    let began = Instant::now();
    let (mut done, mut failed) = (0usize, 0usize);
    for (style, book, chapter, bytes) in rx {
        let name = format!("{} {book} {chapter}", style.dir_name());
        let outcome = bytes.and_then(|bytes| {
            let audio_bytes = bytes.len() as u64;
            let audio = decode_mp3_audio(bytes.into(), true).map_err(|e| e.to_string())?;
            let lines = transcriber
                .lines(&audio.pcm_16k)
                .map_err(|e| e.to_string())?;
            let heard = Heard {
                audio_bytes,
                duration_sec: audio.duration_sec,
                lines,
                rms: audio.rms.iter().map(|v| (v * 10_000.0) as u16).collect(),
            };
            write_atomic(
                &heard_path(style, book, chapter),
                &serde_json::to_vec(&heard).unwrap(),
            );
            Ok(audio.duration_sec)
        });
        match outcome {
            Ok(sec) => {
                done += 1;
                println!(
                    "{done}/{total} {name} ({sec:.0}s) elapsed {:.0}s",
                    began.elapsed().as_secs_f64()
                );
            }
            Err(e) => {
                failed += 1;
                println!("FAILED {name}: {e}");
            }
        }
    }
    println!("finished: {done} done, {failed} failed, {total} asked for");
}

/// Step 2: align every transcript and write the file the app ships, plus
/// `report.json` with what a check needs to compare them.
#[test]
#[ignore = "developer tool: needs transcribe_recordings first"]
fn write_timing_pack() {
    let module = app_data().join("modules/KJV");
    let conf = ModuleConf::parse("KJV", &module.join("mods.d/kjv.conf")).unwrap();
    let cache = FileCache::new();
    let kjv = BibleReader::open(&module, &conf, &cache).unwrap();

    let mut pack = BTreeMap::new();
    let mut report = Vec::new();
    let (mut missing, mut unmatched) = (0, Vec::new());
    for (style, book, chapter) in recordings() {
        let Ok(raw) = std::fs::read(heard_path(style, book, chapter)) else {
            missing += 1;
            continue;
        };
        let heard: Heard = serde_json::from_slice(&raw).unwrap();
        let verses: Vec<VerseTextInput> = kjv
            .get_chapter(book, chapter)
            .unwrap()
            .verses
            .iter()
            .map(|v| VerseTextInput {
                verse: v.verse,
                text: v
                    .spans
                    .iter()
                    .filter(|s| s.is_footnote != Some(true) && s.is_title != Some(true))
                    .map(|s| s.text.as_str())
                    .collect(),
            })
            .collect();
        let rms: Vec<f32> = heard.rms.iter().map(|&v| f32::from(v) / 10_000.0).collect();
        let timings = align_verses_to_transcript_lines(
            &verses,
            &heard.lines,
            heard.duration_sec,
            &rms,
            ENVELOPE_STEP_SEC,
        );
        if timings.is_empty() {
            unmatched.push(format!("{} {book} {chapter}", style.dir_name()));
            continue;
        }
        let spec = build_chapter_spec(style, book, chapter).unwrap();
        pack.insert(
            spec.cache_filename,
            BuiltInTimings::new(heard.audio_bytes, heard.duration_sec, &timings),
        );
        report.push(serde_json::json!({
            "style": style, "book": book, "chapter": chapter,
            "path": heard_path(style, book, chapter),
            "verses": verses.iter().map(|v| (v.verse, &v.text)).collect::<Vec<_>>(),
            "starts": timings.iter().map(|t| t.start_sec).collect::<Vec<_>>(),
        }));
    }
    write_atomic(
        &work_dir().join("report.json"),
        &serde_json::to_vec(&report).unwrap(),
    );
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
    gz.write_all(&serde_json::to_vec(&pack).unwrap()).unwrap();
    let gz = gz.finish().unwrap();
    println!(
        "{} recordings packed in {} bytes; {missing} not transcribed; unmatched: {unmatched:?}",
        pack.len(),
        gz.len()
    );
    let out = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands/kjv_verse_timings.json.gz");
    write_atomic(&out, &gz);
}
