use super::model::{ImportSummary, RemoteTeamSong, Song, SongSection, SongSummary};
use crate::types::{AppError, CleanRecordKey, DirtySyncRecord, RemoteSyncRecord, Result};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use uuid::Uuid;

const MAX_SECTIONS: usize = 200;
const MAX_LYRICS_BYTES: usize = 200_000;
const DEFAULT_COLLECTION: &str = "default";
const SYNC_COLLECTION: &str = "songs";

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS songs (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    title          TEXT NOT NULL,
    author         TEXT NOT NULL DEFAULT '',
    copyright      TEXT NOT NULL DEFAULT '',
    ccli_number    TEXT NOT NULL DEFAULT '',
    song_key       TEXT NOT NULL DEFAULT '',
    tempo          TEXT NOT NULL DEFAULT '',
    tags           TEXT NOT NULL DEFAULT '[]',
    notes          TEXT NOT NULL DEFAULT '',
    arrangement    TEXT NOT NULL DEFAULT '[]',
    favourite      INTEGER NOT NULL DEFAULT 0,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL,
    sync_uuid      TEXT,
    org_id         TEXT,
    remote_id      TEXT,
    remote_version INTEGER NOT NULL DEFAULT 0,
    source_hymn_id   TEXT,
    source_hymn_hash TEXT
);
CREATE TABLE IF NOT EXISTS song_sections (
    song_id  INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    key      TEXT NOT NULL,
    label    TEXT NOT NULL,
    lyrics   TEXT NOT NULL,
    PRIMARY KEY (song_id, position)
);
CREATE TABLE IF NOT EXISTS song_schedule (
    song_id  INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS song_sync_state (
    sync_uuid  TEXT PRIMARY KEY,
    dirty      INTEGER NOT NULL DEFAULT 1,
    deleted    INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS song_sync_meta (
    id     INTEGER PRIMARY KEY CHECK (id = 1),
    cursor INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_songs_title ON songs(title COLLATE NOCASE);
CREATE VIRTUAL TABLE IF NOT EXISTS songs_fts USING fts5(
    title, author, lyrics, tokenize = 'unicode61 remove_diacritics 2'
);
";

/// Holds the song database, or the reason it could not be opened. Commands return
/// that reason instead of panicking, so a broken `songs.db` shows up as an error
/// in the Songs view only.
pub struct SongStore(std::result::Result<SongDb, String>);

impl SongStore {
    pub fn open(path: &Path) -> Self {
        Self(SongDb::open(path).map_err(|e| e.to_string()))
    }

    pub fn db(&self) -> Result<&SongDb> {
        self.0
            .as_ref()
            .map_err(|e| AppError::Other(format!("Song library unavailable: {e}")))
    }
}

pub struct SongDb(Mutex<Connection>);

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn stamp_rfc3339(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn next_sync_stamp(tx: &Transaction, sync_uuid: &str) -> Result<String> {
    let prev: Option<String> = tx
        .query_row(
            "SELECT updated_at FROM song_sync_state WHERE sync_uuid = ?1",
            [sync_uuid],
            |r| r.get(0),
        )
        .optional()?;
    let mut at =
        DateTime::from_timestamp_millis(Utc::now().timestamp_millis()).unwrap_or_else(Utc::now);
    if let Some(prev_str) = prev {
        if let Ok(prev_dt) = DateTime::parse_from_rfc3339(&prev_str) {
            let prev_utc = prev_dt.with_timezone(&Utc);
            if at <= prev_utc {
                at = prev_utc + Duration::milliseconds(1);
            }
        }
    }
    Ok(stamp_rfc3339(at))
}

fn ensure_columns(conn: &Connection) -> Result<()> {
    let mut stmt = conn.prepare("PRAGMA table_info(songs)")?;
    let existing: HashSet<String> = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    drop(stmt);

    let additions = [
        ("sync_uuid", "ALTER TABLE songs ADD COLUMN sync_uuid TEXT"),
        ("org_id", "ALTER TABLE songs ADD COLUMN org_id TEXT"),
        ("remote_id", "ALTER TABLE songs ADD COLUMN remote_id TEXT"),
        (
            "remote_version",
            "ALTER TABLE songs ADD COLUMN remote_version INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "source_hymn_id",
            "ALTER TABLE songs ADD COLUMN source_hymn_id TEXT",
        ),
        (
            "source_hymn_hash",
            "ALTER TABLE songs ADD COLUMN source_hymn_hash TEXT",
        ),
    ];
    for (col, sql) in additions {
        if !existing.contains(col) {
            conn.execute(sql, [])?;
        }
    }
    conn.execute_batch(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_songs_sync_uuid ON songs(sync_uuid) WHERE sync_uuid IS NOT NULL;
         CREATE UNIQUE INDEX IF NOT EXISTS idx_songs_org_remote ON songs(org_id, remote_id) WHERE org_id IS NOT NULL AND remote_id IS NOT NULL;",
    )?;
    Ok(())
}

fn backfill_defaults_and_sync(conn: &mut Connection) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE songs SET tags = '[\"default\"]' WHERE org_id IS NULL AND (trim(tags) = '' OR trim(tags) = '[]')",
        [],
    )?;
    let missing_ids: Vec<i64> = {
        let mut stmt =
            tx.prepare("SELECT id FROM songs WHERE org_id IS NULL AND sync_uuid IS NULL")?;
        let rows = stmt
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        rows
    };
    let now = stamp_rfc3339(
        DateTime::from_timestamp_millis(Utc::now().timestamp_millis()).unwrap_or_else(Utc::now),
    );
    for id in missing_ids {
        let uuid = Uuid::new_v4().to_string();
        tx.execute(
            "UPDATE songs SET sync_uuid = ?1 WHERE id = ?2",
            params![uuid, id],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO song_sync_state (sync_uuid, dirty, deleted, updated_at)
             VALUES (?1, 1, 0, ?2)",
            params![uuid, now],
        )?;
    }
    tx.commit()?;
    Ok(())
}

const FUZZY_FALLBACK_THRESHOLD: usize = 5;
const SEARCH_RESULT_LIMIT: usize = 200;

fn fts_phrase_query(input: &str) -> Option<String> {
    let words: Vec<String> = input
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|w| !w.is_empty())
        .map(|w| w.replace('"', ""))
        .collect();
    if words.len() < 2 {
        None
    } else {
        // Prefix-match the trailing word so typing mid-word still locks onto the phrase.
        Some(format!("\"{}\"*", words.join(" ")))
    }
}

/// Turn free text into a safe FTS5 prefix query: every word quoted, last-token
/// prefix-matched. Returns None when nothing searchable remains.
fn fts_query(input: &str) -> Option<String> {
    let words: Vec<String> = input
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{}\"*", w.replace('"', "")))
        .collect();
    if words.is_empty() {
        None
    } else {
        Some(words.join(" "))
    }
}

/// Drop back-to-back repeats ("even me even me" -> "even me"), or None if there are
/// none. Mirrors `collapseRepeats` in globalHymnsLogic.ts.
fn collapse_repeats(input: &str) -> Option<String> {
    let lower = input.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|w| !w.is_empty())
        .collect();
    let mut out: Vec<&str> = Vec::with_capacity(words.len());
    for w in &words {
        out.push(w);
        let n = out.len();
        if let Some(len) = (1..=n / 2).find(|&l| out[n - 2 * l..n - l] == out[n - l..]) {
            out.truncate(n - len);
        }
    }
    (out.len() < words.len()).then(|| out.join(" "))
}

fn ranked(mut rows: Vec<SongSummary>, rank: u8) -> Vec<SongSummary> {
    for r in &mut rows {
        r.match_rank = rank;
    }
    rows
}

fn fold_latin_char(c: char) -> char {
    match c {
        'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'ö' | 'õ' | 'ø' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ñ' => 'n',
        'ç' => 'c',
        'ý' | 'ÿ' => 'y',
        _ => c,
    }
}

fn normalize_search_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = true;
    for ch in input.chars() {
        if matches!(ch, '\'' | '’' | '`') {
            continue;
        }
        for lc in ch.to_lowercase() {
            let folded = fold_latin_char(lc);
            if folded.is_alphanumeric() {
                out.push(folded);
                prev_space = false;
            } else if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

#[derive(Default)]
pub(crate) struct FuzzyScratch {
    prev2: Vec<usize>,
    prev: Vec<usize>,
    curr: Vec<usize>,
}

fn chars_bitmask(chars: &[char]) -> u32 {
    let mut mask = 0u32;
    for &c in chars {
        let b = c as u32;
        if (97..=122).contains(&b) {
            mask |= 1u32 << (b - 97);
        } else if (48..=57).contains(&b) {
            mask |= 1u32 << 26;
        }
    }
    mask
}

fn unique_word_chars(norm: &str) -> Vec<(Vec<char>, u32)> {
    let mut seen = HashSet::new();
    let mut words = Vec::new();
    for w in norm.split(' ').filter(|w| !w.is_empty()) {
        if seen.insert(w) {
            let chars: Vec<char> = w.chars().collect();
            let mask = chars_bitmask(&chars);
            words.push((chars, mask));
        }
    }
    words
}

/// Optimal string alignment (Damerau-Levenshtein) bounded by `max_dist`.
pub(crate) fn damerau_levenshtein_chars(
    a: &[char],
    b: &[char],
    max_dist: usize,
    scratch: &mut FuzzyScratch,
) -> usize {
    let la = a.len();
    let lb = b.len();
    if la.abs_diff(lb) > max_dist {
        return max_dist + 1;
    }
    if la == 0 {
        return lb;
    }
    if lb == 0 {
        return la;
    }

    let need = lb + 1;
    if scratch.prev2.len() < need {
        scratch.prev2.resize(need, 0);
        scratch.prev.resize(need, 0);
        scratch.curr.resize(need, 0);
    }
    for j in 0..=lb {
        scratch.prev[j] = j;
        scratch.prev2[j] = 0;
    }

    for i in 1..=la {
        scratch.curr[0] = i;
        let mut row_min = i;
        for j in 1..=lb {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut val = (scratch.prev[j] + 1)
                .min(scratch.curr[j - 1] + 1)
                .min(scratch.prev[j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                val = val.min(scratch.prev2[j - 2] + 1);
            }
            scratch.curr[j] = val;
            row_min = row_min.min(val);
        }
        if row_min > max_dist {
            return max_dist + 1;
        }
        std::mem::swap(&mut scratch.prev2, &mut scratch.prev);
        std::mem::swap(&mut scratch.prev, &mut scratch.curr);
    }
    scratch.prev[lb]
}

fn token_similarity_chars(
    qt: &[char],
    q_mask: u32,
    wt: &[char],
    w_mask: u32,
    scratch: &mut FuzzyScratch,
) -> i64 {
    if wt == qt {
        return 100;
    }
    if wt.starts_with(qt) {
        return 90;
    }
    let qlen = qt.len();
    // Require 4+ chars for inner-substring or fuzzy edits so short words don't flood results.
    if qlen >= 4 && wt.windows(qlen).any(|w| w == qt) {
        return 72;
    }
    if qlen < 4 {
        return 0;
    }

    let max_edits = if qlen <= 6 { 1 } else { 2 };
    let missing_from_w = (q_mask & !w_mask).count_ones() as usize;
    if missing_from_w <= max_edits && (w_mask & !q_mask).count_ones() as usize <= max_edits {
        let dist = damerau_levenshtein_chars(qt, wt, max_edits, scratch);
        if dist <= max_edits {
            if dist == 1 {
                return 62;
            }
            if dist == 2 {
                return 42;
            }
        }
    }
    if qlen >= 5 && wt.len() > qlen + 1 && missing_from_w <= 1 {
        let d1 = damerau_levenshtein_chars(qt, &wt[..qlen], 1, scratch);
        let d2 = damerau_levenshtein_chars(qt, &wt[..qlen + 1], 1, scratch);
        if d1.min(d2) <= 1 {
            return 55;
        }
    }
    0
}

fn best_token_score_chars(
    qt: &[char],
    q_mask: u32,
    words: &[(Vec<char>, u32)],
    scratch: &mut FuzzyScratch,
) -> i64 {
    let mut best = 0;
    for (wt, w_mask) in words {
        let s = token_similarity_chars(qt, q_mask, wt, *w_mask, scratch);
        if s > best {
            best = s;
            if best == 100 {
                break;
            }
        }
    }
    best
}

fn score_song_fuzzy(
    q_norm: &str,
    q_tokens: &[(Vec<char>, u32)],
    title: &str,
    author: &str,
    tags: &[String],
    lyrics: &str,
    scratch: &mut FuzzyScratch,
) -> i64 {
    if q_tokens.is_empty() {
        return 0;
    }
    let title_norm = normalize_search_text(title);
    let title_words = unique_word_chars(&title_norm);
    let meta_norm = normalize_search_text(&format!("{author} {}", tags.join(" ")));
    let meta_words = unique_word_chars(&meta_norm);
    let lyrics_norm = normalize_search_text(lyrics);
    let lyrics_words = unique_word_chars(&lyrics_norm);

    let mut total = 0i64;
    for (qt, q_mask) in q_tokens {
        let s_title = best_token_score_chars(qt, *q_mask, &title_words, scratch);
        let s_meta = best_token_score_chars(qt, *q_mask, &meta_words, scratch);
        let s_lyrics = best_token_score_chars(qt, *q_mask, &lyrics_words, scratch);
        if s_title.max(s_meta).max(s_lyrics) == 0 {
            return 0;
        }
        total += s_title * 12 + s_meta * 4 + s_lyrics * 2;
    }

    if title_norm == q_norm {
        total += 6000;
    } else if title_norm.starts_with(q_norm) {
        total += 4000;
    } else if title_norm.contains(q_norm) {
        total += 2800;
    }
    if !lyrics_norm.is_empty() && lyrics_norm.contains(q_norm) {
        total += 1200;
    }
    total
}

fn row_to_summary(r: &rusqlite::Row) -> rusqlite::Result<SongSummary> {
    Ok(SongSummary {
        id: r.get(0)?,
        title: r.get(1)?,
        author: r.get(2)?,
        ccli_number: r.get(3)?,
        favourite: r.get::<_, i64>(4)? != 0,
        updated_at: r.get(5)?,
        copyright: r.get(6)?,
        tags: serde_json::from_str(&r.get::<_, String>(7)?).unwrap_or_default(),
        org_id: r.get(8)?,
        remote_id: r.get(9)?,
        remote_version: r.get(10)?,
        source_hymn_id: r.get(11)?,
        source_hymn_hash: r.get(12)?,
        match_rank: 0,
        match_sections: Vec::new(),
    })
}

impl SongDb {
    pub fn open(path: &Path) -> Result<Self> {
        let mut conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;",
        )?;
        conn.execute_batch(SCHEMA)?;
        ensure_columns(&conn)?;
        backfill_defaults_and_sync(&mut conn)?;
        Ok(Self(Mutex::new(conn)))
    }

    /// Recover from a poisoned lock rather than bricking the library for the rest
    /// of the session; the SQLite connection itself is unaffected by a Rust panic.
    pub(crate) fn conn(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The id of the song with exactly this title (ignoring case); the oldest if
    /// several share it. Used to re-link a plan that came from another device.
    pub fn find_id_by_title(&self, title: &str) -> Result<Option<i64>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id FROM songs WHERE title = ?1 COLLATE NOCASE ORDER BY id LIMIT 1",
                [title.trim()],
                |r| r.get(0),
            )
            .optional()?)
    }

    #[cfg(test)]
    pub fn list(&self, query: Option<&str>) -> Result<Vec<SongSummary>> {
        self.list_with_org(query, None)
    }

    pub fn list_with_org(
        &self,
        query: Option<&str>,
        org_id: Option<&str>,
    ) -> Result<Vec<SongSummary>> {
        let conn = self.conn();
        let cols = "s.id, s.title, s.author, s.ccli_number, s.favourite, s.updated_at, s.copyright, s.tags, s.org_id, s.remote_id, s.remote_version, s.source_hymn_id, s.source_hymn_hash";
        let q_trimmed = query.map(str::trim).filter(|q| !q.is_empty());
        let fts_phrase = q_trimmed.and_then(fts_phrase_query);
        let fts_q = q_trimmed.and_then(fts_query);
        let is_multi_word = fts_phrase.is_some();

        let run_fts = |q: &str| -> Result<Vec<SongSummary>> {
            match org_id {
                Some(oid) => {
                    let mut stmt = conn.prepare(&format!(
                        "SELECT {cols} FROM songs_fts f JOIN songs s ON s.id = f.rowid
                         WHERE songs_fts MATCH ?1 AND (s.org_id IS NULL OR s.org_id = ?2)
                         ORDER BY bm25(songs_fts, 10.0, 3.0, 1.0) LIMIT {SEARCH_RESULT_LIMIT}"
                    ))?;
                    let it = stmt.query_map(params![q, oid], row_to_summary)?;
                    Ok(it.collect::<rusqlite::Result<Vec<_>>>()?)
                }
                None => {
                    let mut stmt = conn.prepare(&format!(
                        "SELECT {cols} FROM songs_fts f JOIN songs s ON s.id = f.rowid
                         WHERE songs_fts MATCH ?1 AND s.org_id IS NULL
                         ORDER BY bm25(songs_fts, 10.0, 3.0, 1.0) LIMIT {SEARCH_RESULT_LIMIT}"
                    ))?;
                    let it = stmt.query_map([q], row_to_summary)?;
                    Ok(it.collect::<rusqlite::Result<Vec<_>>>()?)
                }
            }
        };

        let mut rows = if let Some(raw_q) = q_trimmed {
            // For multi-word queries, prefer exact phrase FTS5 hits first so long lyric
            // searches aren't flooded with unrelated bag-of-words matches.
            let mut found = match fts_phrase.as_deref() {
                Some(pq) => ranked(run_fts(pq).unwrap_or_default(), 1),
                None => Vec::new(),
            };
            // A repeated refrain ("even me, even me") is often printed only once.
            // A single word ("holy holy holy") only widens when nothing repeats it.
            let once = collapse_repeats(raw_q).filter(|q| found.is_empty() || q.contains(' '));
            if let Some(once) = once {
                if let Some(q) = fts_phrase_query(&once).or_else(|| fts_query(&once)) {
                    let seen: HashSet<i64> = found.iter().map(|s| s.id).collect();
                    let extra = ranked(run_fts(&q).unwrap_or_default(), 2);
                    found.extend(extra.into_iter().filter(|s| !seen.contains(&s.id)));
                    found.truncate(SEARCH_RESULT_LIMIT);
                }
            }
            if found.is_empty() {
                if let Some(q) = fts_q.as_deref() {
                    found = ranked(run_fts(q)?, if is_multi_word { 3 } else { 1 });
                }
            }
            found
        } else {
            match org_id {
                Some(oid) => {
                    let mut stmt = conn.prepare(&format!(
                        "SELECT {cols} FROM songs s
                         WHERE s.org_id IS NULL OR s.org_id = ?1
                         ORDER BY s.title COLLATE NOCASE LIMIT 5000"
                    ))?;
                    let it = stmt.query_map([oid], row_to_summary)?;
                    it.collect::<rusqlite::Result<Vec<_>>>()?
                }
                None => {
                    let mut stmt = conn.prepare(&format!(
                        "SELECT {cols} FROM songs s
                         WHERE s.org_id IS NULL
                         ORDER BY s.title COLLATE NOCASE LIMIT 5000"
                    ))?;
                    let it = stmt.query_map([], row_to_summary)?;
                    it.collect::<rusqlite::Result<Vec<_>>>()?
                }
            }
        };

        // Augment empty (or sparse single-word) FTS5 results with fuzzy + normalized matching
        // across titles, authors, tags, and lyrics (e.g. typos, apostrophes, diacritics).
        // Multi-word queries that already matched FTS5 skip fuzzy expansion so long lyric
        // searches stay tightly focused.
        if let Some(raw_q) = q_trimmed {
            let q_norm = normalize_search_text(raw_q);
            let q_tokens: Vec<(Vec<char>, u32)> = q_norm
                .split(' ')
                .filter(|w| !w.is_empty())
                .map(|w| {
                    let chars: Vec<char> = w.chars().collect();
                    let mask = chars_bitmask(&chars);
                    (chars, mask)
                })
                .collect();
            let need_fuzzy = if is_multi_word {
                rows.is_empty()
            } else {
                rows.len() < FUZZY_FALLBACK_THRESHOLD
            };
            if !q_tokens.is_empty() && need_fuzzy {
                let sql = if org_id.is_some() {
                    format!(
                        "SELECT {cols}, COALESCE(GROUP_CONCAT(ss.lyrics, ' '), '')
                         FROM songs s
                         LEFT JOIN song_sections ss ON ss.song_id = s.id
                         WHERE s.org_id IS NULL OR s.org_id = ?1
                         GROUP BY s.id"
                    )
                } else {
                    format!(
                        "SELECT {cols}, COALESCE(GROUP_CONCAT(ss.lyrics, ' '), '')
                         FROM songs s
                         LEFT JOIN song_sections ss ON ss.song_id = s.id
                         WHERE s.org_id IS NULL
                         GROUP BY s.id"
                    )
                };
                let mut stmt = conn.prepare(&sql)?;
                let mut map_with_lyrics =
                    |r: &rusqlite::Row| -> rusqlite::Result<(SongSummary, String)> {
                        Ok((row_to_summary(r)?, r.get(13)?))
                    };
                let candidates: Vec<(SongSummary, String)> = match org_id {
                    Some(oid) => stmt
                        .query_map([oid], &mut map_with_lyrics)?
                        .collect::<rusqlite::Result<Vec<_>>>()?,
                    None => stmt
                        .query_map([], &mut map_with_lyrics)?
                        .collect::<rusqlite::Result<Vec<_>>>()?,
                };

                let seen: HashSet<i64> = rows.iter().map(|s| s.id).collect();
                let mut scratch = FuzzyScratch::default();
                let mut fuzzy_hits: Vec<(i64, SongSummary)> = candidates
                    .into_iter()
                    .filter(|(s, _)| !seen.contains(&s.id))
                    .filter_map(|(s, lyrics)| {
                        let sc = score_song_fuzzy(
                            &q_norm,
                            &q_tokens,
                            &s.title,
                            &s.author,
                            &s.tags,
                            &lyrics,
                            &mut scratch,
                        );
                        (sc > 0).then_some((sc, s))
                    })
                    .collect();
                fuzzy_hits.sort_by(|a, b| {
                    b.0.cmp(&a.0)
                        .then_with(|| a.1.title.to_lowercase().cmp(&b.1.title.to_lowercase()))
                });
                for (_, mut s) in fuzzy_hits {
                    s.match_rank = 4;
                    if rows.len() >= SEARCH_RESULT_LIMIT {
                        break;
                    }
                    rows.push(s);
                }
            }
        }

        if q_trimmed.is_some() {
            let mut stmt = conn.prepare(
                "SELECT key, label, lyrics FROM song_sections WHERE song_id = ?1 ORDER BY position",
            )?;
            for row in &mut rows {
                row.match_sections = stmt
                    .query_map([row.id], |r| {
                        Ok(SongSection {
                            key: r.get(0)?,
                            label: r.get(1)?,
                            lyrics: r.get(2)?,
                        })
                    })?
                    .collect::<rusqlite::Result<_>>()?;
            }
        }

        Ok(rows)
    }

    /// The service schedule: songs in running order. Rows vanish with their song.
    pub fn schedule(&self) -> Result<Vec<SongSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT s.id, s.title, s.author, s.ccli_number, s.favourite, s.updated_at, s.copyright, s.tags,
                    s.org_id, s.remote_id, s.remote_version, s.source_hymn_id, s.source_hymn_hash
             FROM song_schedule q JOIN songs s ON s.id = q.song_id ORDER BY q.position",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(SongSummary {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    author: r.get(2)?,
                    ccli_number: r.get(3)?,
                    favourite: r.get::<_, i64>(4)? != 0,
                    updated_at: r.get(5)?,
                    copyright: r.get(6)?,
                    tags: serde_json::from_str(&r.get::<_, String>(7)?).unwrap_or_default(),
                    org_id: r.get(8)?,
                    remote_id: r.get(9)?,
                    remote_version: r.get(10)?,
                    source_hymn_id: r.get(11)?,
                    source_hymn_hash: r.get(12)?,
                    match_rank: 0,
                    match_sections: Vec::new(),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Replace the whole schedule with `ids` in order (unknown ids and repeats are dropped).
    pub fn set_schedule(&self, ids: &[i64]) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM song_schedule", [])?;
        let mut seen = std::collections::HashSet::new();
        let mut pos = 0i64;
        for id in ids {
            if !seen.insert(*id) {
                continue;
            }
            let n = tx.execute(
                "INSERT INTO song_schedule (song_id, position) SELECT id, ?2 FROM songs WHERE id = ?1",
                params![id, pos],
            )?;
            pos += n as i64;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn get(&self, id: i64) -> Result<Song> {
        let conn = self.conn();
        Self::read_song(&conn, id)
    }

    fn read_song(conn: &Connection, id: i64) -> Result<Song> {
        let mut song = conn
            .query_row(
                "SELECT title, author, copyright, ccli_number, song_key, tempo, tags, notes,
                        arrangement, favourite, updated_at, sync_uuid, org_id, remote_id,
                        remote_version, source_hymn_id, source_hymn_hash
                 FROM songs WHERE id = ?1",
                [id],
                |r| {
                    let tags: String = r.get(6)?;
                    let arrangement: String = r.get(8)?;
                    Ok(Song {
                        id: Some(id),
                        title: r.get(0)?,
                        author: r.get(1)?,
                        copyright: r.get(2)?,
                        ccli_number: r.get(3)?,
                        key: r.get(4)?,
                        tempo: r.get(5)?,
                        tags: serde_json::from_str(&tags).unwrap_or_default(),
                        notes: r.get(7)?,
                        arrangement: serde_json::from_str(&arrangement).unwrap_or_default(),
                        favourite: r.get::<_, i64>(9)? != 0,
                        updated_at: r.get(10)?,
                        sync_uuid: r.get(11)?,
                        org_id: r.get(12)?,
                        remote_id: r.get(13)?,
                        remote_version: r.get(14)?,
                        source_hymn_id: r.get(15)?,
                        source_hymn_hash: r.get(16)?,
                        sections: Vec::new(),
                    })
                },
            )
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => AppError::Other("Song not found".into()),
                other => other.into(),
            })?;
        let mut stmt = conn.prepare(
            "SELECT key, label, lyrics FROM song_sections WHERE song_id = ?1 ORDER BY position",
        )?;
        song.sections = stmt
            .query_map([id], |r| {
                Ok(SongSection {
                    key: r.get(0)?,
                    label: r.get(1)?,
                    lyrics: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(song)
    }

    /// Insert or replace a whole song (metadata, sections, search index) atomically.
    pub fn save(&self, song: &Song) -> Result<Song> {
        let song = sanitize(song)?;
        let mut conn = self.conn();
        let id = Self::write_song(&mut conn, &song, true)?;
        Self::read_song(&conn, id)
    }

    fn write_song(conn: &mut Connection, song: &Song, mark_sync: bool) -> Result<i64> {
        let now = now_millis();
        let tags = serde_json::to_string(&song.tags).unwrap_or_else(|_| "[\"default\"]".into());
        let arrangement = serde_json::to_string(&song.arrangement).unwrap_or_else(|_| "[]".into());
        let tx = conn.transaction()?;
        let is_personal = song.org_id.is_none();

        let existing_uuid: Option<String> = match song.id {
            Some(id) => tx
                .query_row("SELECT sync_uuid FROM songs WHERE id = ?1", [id], |r| {
                    r.get(0)
                })
                .optional()?
                .flatten(),
            None => None,
        };
        let sync_uuid = if is_personal {
            Some(
                existing_uuid
                    .or_else(|| song.sync_uuid.clone().filter(|s| !s.trim().is_empty()))
                    .unwrap_or_else(|| Uuid::new_v4().to_string()),
            )
        } else {
            None
        };

        let id = match song.id {
            Some(id) => {
                let n = tx.execute(
                    "UPDATE songs SET title=?2, author=?3, copyright=?4, ccli_number=?5, song_key=?6,
                        tempo=?7, tags=?8, notes=?9, arrangement=?10, favourite=?11, updated_at=?12,
                        sync_uuid=?13, org_id=?14, remote_id=?15, remote_version=?16,
                        source_hymn_id=?17, source_hymn_hash=?18
                     WHERE id=?1",
                    params![
                        id,
                        song.title,
                        song.author,
                        song.copyright,
                        song.ccli_number,
                        song.key,
                        song.tempo,
                        tags,
                        song.notes,
                        arrangement,
                        song.favourite as i64,
                        now,
                        sync_uuid,
                        song.org_id,
                        song.remote_id,
                        song.remote_version,
                        song.source_hymn_id,
                        song.source_hymn_hash,
                    ],
                )?;
                if n == 0 {
                    return Err(AppError::Other("Song not found".into()));
                }
                id
            }
            None => {
                tx.execute(
                    "INSERT INTO songs (title, author, copyright, ccli_number, song_key, tempo, tags,
                        notes, arrangement, favourite, created_at, updated_at, sync_uuid, org_id,
                        remote_id, remote_version, source_hymn_id, source_hymn_hash)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?11,?12,?13,?14,?15,?16,?17)",
                    params![
                        song.title,
                        song.author,
                        song.copyright,
                        song.ccli_number,
                        song.key,
                        song.tempo,
                        tags,
                        song.notes,
                        arrangement,
                        song.favourite as i64,
                        now,
                        sync_uuid,
                        song.org_id,
                        song.remote_id,
                        song.remote_version,
                        song.source_hymn_id,
                        song.source_hymn_hash,
                    ],
                )?;
                tx.last_insert_rowid()
            }
        };
        Self::write_sections_and_fts(&tx, id, song)?;

        if mark_sync {
            if let Some(ref uuid) = sync_uuid {
                let stamp = next_sync_stamp(&tx, uuid)?;
                tx.execute(
                    "INSERT INTO song_sync_state (sync_uuid, dirty, deleted, updated_at)
                     VALUES (?1, 1, 0, ?2)
                     ON CONFLICT(sync_uuid) DO UPDATE SET dirty = 1, deleted = 0, updated_at = excluded.updated_at",
                    params![uuid, stamp],
                )?;
            }
        }
        tx.commit()?;
        Ok(id)
    }

    fn write_sections_and_fts(tx: &Transaction, id: i64, song: &Song) -> Result<()> {
        tx.execute("DELETE FROM song_sections WHERE song_id = ?1", [id])?;
        for (pos, s) in song.sections.iter().enumerate() {
            tx.execute(
                "INSERT INTO song_sections (song_id, position, key, label, lyrics) VALUES (?1,?2,?3,?4,?5)",
                params![id, pos as i64, s.key, s.label, s.lyrics],
            )?;
        }
        let lyrics = song
            .sections
            .iter()
            .map(|s| s.lyrics.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        tx.execute("DELETE FROM songs_fts WHERE rowid = ?1", [id])?;
        tx.execute(
            "INSERT INTO songs_fts (rowid, title, author, lyrics) VALUES (?1,?2,?3,?4)",
            params![id, song.title, song.author, lyrics],
        )?;
        Ok(())
    }

    pub fn delete(&self, id: i64) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let meta: Option<(Option<String>, Option<String>)> = tx
            .query_row(
                "SELECT sync_uuid, org_id FROM songs WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        tx.execute("DELETE FROM songs_fts WHERE rowid = ?1", [id])?;
        tx.execute("DELETE FROM songs WHERE id = ?1", [id])?;
        if let Some((Some(uuid), None)) = meta {
            let stamp = next_sync_stamp(&tx, &uuid)?;
            tx.execute(
                "INSERT INTO song_sync_state (sync_uuid, dirty, deleted, updated_at)
                 VALUES (?1, 1, 1, ?2)
                 ON CONFLICT(sync_uuid) DO UPDATE SET dirty = 1, deleted = 1, updated_at = excluded.updated_at",
                params![uuid, stamp],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Save parsed songs, skipping any the personal library already has (same CCLI number,
    /// or same title + author ignoring case).
    pub fn import(&self, songs: &[Song]) -> Result<ImportSummary> {
        let mut conn = self.conn();
        let mut imported = Vec::new();
        let mut skipped = Vec::new();
        for song in songs {
            let mut song = sanitize(song)?;
            song.id = None;
            let dup: bool = if song.org_id.is_none() {
                conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM songs WHERE org_id IS NULL AND (
                        (?1 != '' AND ccli_number = ?1)
                        OR (title = ?2 COLLATE NOCASE AND author = ?3 COLLATE NOCASE)))",
                    params![song.ccli_number, song.title, song.author],
                    |r| r.get(0),
                )?
            } else {
                false
            };
            if dup {
                skipped.push(song.title.clone());
                continue;
            }
            let id = Self::write_song(&mut conn, &song, true)?;
            imported.push(SongSummary {
                id,
                title: song.title.clone(),
                author: song.author.clone(),
                copyright: song.copyright.clone(),
                tags: song.tags.clone(),
                ccli_number: song.ccli_number.clone(),
                favourite: song.favourite,
                updated_at: now_millis(),
                org_id: song.org_id.clone(),
                remote_id: song.remote_id.clone(),
                remote_version: song.remote_version,
                source_hymn_id: song.source_hymn_id.clone(),
                source_hymn_hash: song.source_hymn_hash.clone(),
                match_rank: 0,
                match_sections: Vec::new(),
            });
        }
        Ok(ImportSummary { imported, skipped })
    }

    // ── Personal cloud sync (collection = "songs") ──────────────────────────

    pub fn sync_get_cursor(&self) -> Result<i64> {
        Ok(self
            .conn()
            .query_row("SELECT cursor FROM song_sync_meta WHERE id = 1", [], |r| {
                r.get(0)
            })
            .optional()?
            .unwrap_or(0))
    }

    pub fn sync_pending(&self, limit: usize) -> Result<Vec<DirtySyncRecord>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT sync_uuid, deleted, updated_at
             FROM song_sync_state
             WHERE dirty = 1
             ORDER BY updated_at ASC
             LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(params![limit as i64], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)? != 0,
                    r.get::<_, String>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut out = Vec::new();
        for (uuid, deleted, updated_at) in rows {
            if deleted {
                out.push(DirtySyncRecord {
                    collection: SYNC_COLLECTION.into(),
                    record_id: uuid,
                    data: serde_json::json!({}),
                    deleted: true,
                    client_updated_at: updated_at,
                });
                continue;
            }

            let song_id: Option<i64> = conn
                .query_row(
                    "SELECT id FROM songs WHERE sync_uuid = ?1 AND org_id IS NULL",
                    [&uuid],
                    |r| r.get(0),
                )
                .optional()?;

            match song_id {
                Some(id) => {
                    let s = Self::read_song(&conn, id)?;
                    let data = serde_json::json!({
                        "title": s.title,
                        "author": s.author,
                        "copyright": s.copyright,
                        "ccli_number": s.ccli_number,
                        "key": s.key,
                        "tempo": s.tempo,
                        "tags": s.tags,
                        "notes": s.notes,
                        "arrangement": s.arrangement,
                        "favourite": s.favourite,
                        "sections": s.sections,
                        "source_hymn_id": s.source_hymn_id,
                        "source_hymn_hash": s.source_hymn_hash,
                    });
                    out.push(DirtySyncRecord {
                        collection: SYNC_COLLECTION.into(),
                        record_id: uuid,
                        data,
                        deleted: false,
                        client_updated_at: updated_at,
                    });
                }
                None => {
                    out.push(DirtySyncRecord {
                        collection: SYNC_COLLECTION.into(),
                        record_id: uuid,
                        data: serde_json::json!({}),
                        deleted: true,
                        client_updated_at: updated_at,
                    });
                }
            }
        }
        Ok(out)
    }

    pub fn sync_mark_clean(&self, items: &[CleanRecordKey]) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        for item in items {
            if item.collection != SYNC_COLLECTION {
                continue;
            }
            tx.execute(
                "UPDATE song_sync_state SET dirty = 0 WHERE sync_uuid = ?1 AND updated_at = ?2",
                params![item.record_id, item.client_updated_at],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn sync_apply_remote(&self, records: &[RemoteSyncRecord]) -> Result<bool> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let mut max_seq: Option<i64> = None;
        let mut changed = false;

        for r in records {
            if let Some(s) = r.seq {
                max_seq = Some(max_seq.map_or(s, |cur| cur.max(s)));
            }
            if r.collection != SYNC_COLLECTION {
                continue;
            }

            let local_status: Option<(i64, String)> = tx
                .query_row(
                    "SELECT dirty, updated_at FROM song_sync_state WHERE sync_uuid = ?1",
                    [&r.record_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;

            if let Some((dirty, local_updated_at)) = local_status {
                if dirty != 0 && local_updated_at >= r.client_updated_at {
                    continue;
                }
            }

            let existing_id: Option<i64> = tx
                .query_row(
                    "SELECT id FROM songs WHERE sync_uuid = ?1 AND org_id IS NULL",
                    [&r.record_id],
                    |row| row.get(0),
                )
                .optional()?;

            if r.deleted {
                if let Some(id) = existing_id {
                    tx.execute("DELETE FROM songs_fts WHERE rowid = ?1", [id])?;
                    tx.execute("DELETE FROM songs WHERE id = ?1", [id])?;
                    changed = true;
                }
                tx.execute(
                    "INSERT INTO song_sync_state (sync_uuid, dirty, deleted, updated_at)
                     VALUES (?1, 0, 1, ?2)
                     ON CONFLICT(sync_uuid) DO UPDATE SET dirty = 0, deleted = 1, updated_at = excluded.updated_at",
                    params![r.record_id, r.client_updated_at],
                )?;
            } else {
                let mut parsed = song_from_json(&r.data);
                parsed.id = existing_id;
                parsed.sync_uuid = Some(r.record_id.clone());
                parsed.org_id = None;
                parsed.remote_id = None;
                parsed.remote_version = 0;

                if let Ok(sanitized) = sanitize(&parsed) {
                    let now = now_millis();
                    let tags = serde_json::to_string(&sanitized.tags)
                        .unwrap_or_else(|_| "[\"default\"]".into());
                    let arrangement = serde_json::to_string(&sanitized.arrangement)
                        .unwrap_or_else(|_| "[]".into());
                    let id = match existing_id {
                        Some(id) => {
                            tx.execute(
                                "UPDATE songs SET title=?2, author=?3, copyright=?4, ccli_number=?5, song_key=?6,
                                    tempo=?7, tags=?8, notes=?9, arrangement=?10, favourite=?11, updated_at=?12,
                                    source_hymn_id=?13, source_hymn_hash=?14
                                 WHERE id=?1",
                                params![
                                    id,
                                    sanitized.title,
                                    sanitized.author,
                                    sanitized.copyright,
                                    sanitized.ccli_number,
                                    sanitized.key,
                                    sanitized.tempo,
                                    tags,
                                    sanitized.notes,
                                    arrangement,
                                    sanitized.favourite as i64,
                                    now,
                                    sanitized.source_hymn_id,
                                    sanitized.source_hymn_hash,
                                ],
                            )?;
                            id
                        }
                        None => {
                            tx.execute(
                                "INSERT INTO songs (title, author, copyright, ccli_number, song_key, tempo, tags,
                                    notes, arrangement, favourite, created_at, updated_at, sync_uuid,
                                    source_hymn_id, source_hymn_hash)
                                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?11,?12,?13,?14)",
                                params![
                                    sanitized.title,
                                    sanitized.author,
                                    sanitized.copyright,
                                    sanitized.ccli_number,
                                    sanitized.key,
                                    sanitized.tempo,
                                    tags,
                                    sanitized.notes,
                                    arrangement,
                                    sanitized.favourite as i64,
                                    now,
                                    r.record_id,
                                    sanitized.source_hymn_id,
                                    sanitized.source_hymn_hash,
                                ],
                            )?;
                            tx.last_insert_rowid()
                        }
                    };
                    Self::write_sections_and_fts(&tx, id, &sanitized)?;
                    tx.execute(
                        "INSERT INTO song_sync_state (sync_uuid, dirty, deleted, updated_at)
                         VALUES (?1, 0, 0, ?2)
                         ON CONFLICT(sync_uuid) DO UPDATE SET dirty = 0, deleted = 0, updated_at = excluded.updated_at",
                        params![r.record_id, r.client_updated_at],
                    )?;
                    changed = true;
                }
            }
        }

        if let Some(seq) = max_seq {
            tx.execute(
                "INSERT INTO song_sync_meta (id, cursor) VALUES (1, ?1)
                 ON CONFLICT(id) DO UPDATE SET cursor = MAX(cursor, excluded.cursor)",
                [seq],
            )?;
        }
        tx.commit()?;
        Ok(changed)
    }

    pub fn sync_reset(&self, replace_with_cloud: bool) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO song_sync_meta (id, cursor) VALUES (1, 0)
             ON CONFLICT(id) DO UPDATE SET cursor = 0",
            [],
        )?;
        if replace_with_cloud {
            let ids: Vec<i64> = {
                let mut stmt = tx.prepare("SELECT id FROM songs WHERE org_id IS NULL")?;
                let rows = stmt
                    .query_map([], |r| r.get(0))?
                    .collect::<rusqlite::Result<Vec<i64>>>()?;
                rows
            };
            for id in ids {
                tx.execute("DELETE FROM songs_fts WHERE rowid = ?1", [id])?;
                tx.execute("DELETE FROM songs WHERE id = ?1", [id])?;
            }
            tx.execute("DELETE FROM song_sync_state", [])?;
        } else {
            let now = stamp_rfc3339(
                DateTime::from_timestamp_millis(Utc::now().timestamp_millis())
                    .unwrap_or_else(Utc::now),
            );
            let uuids: Vec<String> = {
                let mut stmt = tx.prepare(
                    "SELECT sync_uuid FROM songs WHERE org_id IS NULL AND sync_uuid IS NOT NULL",
                )?;
                let rows = stmt
                    .query_map([], |r| r.get(0))?
                    .collect::<rusqlite::Result<Vec<String>>>()?;
                rows
            };
            for uuid in uuids {
                tx.execute(
                    "INSERT INTO song_sync_state (sync_uuid, dirty, deleted, updated_at)
                     VALUES (?1, 1, 0, ?2)
                     ON CONFLICT(sync_uuid) DO UPDATE SET dirty = 1, deleted = 0",
                    params![uuid, now],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    // ── Team shared library cache (org_resources where kind = "song") ───────

    /// Sync the cached team songs for `org_id` to match `items` from Supabase,
    /// preserving local SQLite row ids when updating existing `remote_id`s so
    /// schedules and service plan links stay intact. Returns true if anything changed.
    pub fn replace_org_songs(&self, org_id: &str, items: &[RemoteTeamSong]) -> Result<bool> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;

        let existing: HashMap<String, (i64, i64, String)> = {
            let mut stmt = tx.prepare(
                "SELECT remote_id, id, remote_version, title FROM songs WHERE org_id = ?1 AND remote_id IS NOT NULL",
            )?;
            let rows = stmt
                .query_map([org_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        (
                            r.get::<_, i64>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, String>(3)?,
                        ),
                    ))
                })?
                .collect::<rusqlite::Result<HashMap<_, _>>>()?;
            rows
        };

        let incoming_ids: HashSet<&str> = items.iter().map(|i| i.remote_id.as_str()).collect();
        let mut changed = false;

        // Remove songs deleted from the team library.
        for (remote_id, (id, _, _)) in &existing {
            if !incoming_ids.contains(remote_id.as_str()) {
                tx.execute("DELETE FROM songs_fts WHERE rowid = ?1", [id])?;
                tx.execute("DELETE FROM songs WHERE id = ?1", [id])?;
                changed = true;
            }
        }

        for item in items {
            let mut song = song_from_json(&item.data);
            if !item.title.trim().is_empty() {
                song.title = item.title.clone();
            }
            song.org_id = Some(org_id.to_string());
            song.remote_id = Some(item.remote_id.clone());
            song.remote_version = item.version;
            song.sync_uuid = None;

            let Ok(sanitized) = sanitize(&song) else {
                continue;
            };
            let tags =
                serde_json::to_string(&sanitized.tags).unwrap_or_else(|_| "[\"default\"]".into());
            let arrangement =
                serde_json::to_string(&sanitized.arrangement).unwrap_or_else(|_| "[]".into());
            let stamp = if item.updated_at > 0 {
                item.updated_at
            } else {
                now_millis()
            };

            match existing.get(&item.remote_id) {
                Some(&(id, old_ver, ref old_title))
                    if old_ver == item.version && old_title == &sanitized.title =>
                {
                    let _ = id;
                    continue;
                }
                Some(&(id, _, _)) => {
                    tx.execute(
                        "UPDATE songs SET title=?2, author=?3, copyright=?4, ccli_number=?5, song_key=?6,
                            tempo=?7, tags=?8, notes=?9, arrangement=?10, favourite=?11, updated_at=?12,
                            remote_version=?13, source_hymn_id=?14, source_hymn_hash=?15
                         WHERE id=?1",
                        params![
                            id,
                            sanitized.title,
                            sanitized.author,
                            sanitized.copyright,
                            sanitized.ccli_number,
                            sanitized.key,
                            sanitized.tempo,
                            tags,
                            sanitized.notes,
                            arrangement,
                            sanitized.favourite as i64,
                            stamp,
                            item.version,
                            sanitized.source_hymn_id,
                            sanitized.source_hymn_hash,
                        ],
                    )?;
                    Self::write_sections_and_fts(&tx, id, &sanitized)?;
                    changed = true;
                }
                None => {
                    tx.execute(
                        "INSERT INTO songs (title, author, copyright, ccli_number, song_key, tempo, tags,
                            notes, arrangement, favourite, created_at, updated_at, sync_uuid, org_id,
                            remote_id, remote_version, source_hymn_id, source_hymn_hash)
                         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?11,NULL,?12,?13,?14,?15,?16)",
                        params![
                            sanitized.title,
                            sanitized.author,
                            sanitized.copyright,
                            sanitized.ccli_number,
                            sanitized.key,
                            sanitized.tempo,
                            tags,
                            sanitized.notes,
                            arrangement,
                            sanitized.favourite as i64,
                            stamp,
                            org_id,
                            item.remote_id,
                            item.version,
                            sanitized.source_hymn_id,
                            sanitized.source_hymn_hash,
                        ],
                    )?;
                    let id = tx.last_insert_rowid();
                    Self::write_sections_and_fts(&tx, id, &sanitized)?;
                    changed = true;
                }
            }
        }

        tx.commit()?;
        Ok(changed)
    }
}

fn song_from_json(val: &serde_json::Value) -> Song {
    serde_json::from_value::<Song>(val.clone()).unwrap_or_default()
}

/// Trim and bound user-supplied song data so a bad payload can't bloat the store
/// or leave the arrangement pointing at sections that don't exist.
fn sanitize(song: &Song) -> Result<Song> {
    let mut s = song.clone();
    s.title = s.title.trim().to_string();
    if s.title.is_empty() {
        return Err(AppError::Other("A song needs a title".into()));
    }
    if s.sections.len() > MAX_SECTIONS {
        return Err(AppError::Other("Too many sections".into()));
    }
    let total: usize = s.sections.iter().map(|x| x.lyrics.len()).sum();
    if total > MAX_LYRICS_BYTES {
        return Err(AppError::Other("Lyrics are too long".into()));
    }
    for sec in &mut s.sections {
        sec.lyrics = sec.lyrics.replace("\r\n", "\n").trim_end().to_string();
    }
    // Unique, non-empty section keys.
    let mut seen = std::collections::HashSet::new();
    for (i, sec) in s.sections.iter_mut().enumerate() {
        let mut key = sec.key.trim().to_string();
        if key.is_empty() {
            key = format!("s{}", i + 1);
        }
        let base = key.clone();
        let mut n = 2;
        while !seen.insert(key.clone()) {
            key = format!("{base}{n}");
            n += 1;
        }
        sec.key = key;
    }
    s.arrangement
        .retain(|k| s.sections.iter().any(|sec| &sec.key == k));
    let mut tag_seen = HashSet::new();
    let mut clean_tags = Vec::new();
    for t in &s.tags {
        let trimmed = t.trim();
        if !trimmed.is_empty() && tag_seen.insert(trimmed.to_lowercase()) {
            clean_tags.push(trimmed.to_string());
        }
    }
    if clean_tags.is_empty() {
        clean_tags.push(DEFAULT_COLLECTION.to_string());
    }
    s.tags = clean_tags;
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db() -> SongDb {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static N: AtomicUsize = AtomicUsize::new(0);
        let p = std::env::temp_dir().join(format!(
            "scriptura-songs-{}-{}.db",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_file(&p);
        SongDb::open(&p).unwrap()
    }

    #[test]
    fn a_song_is_found_by_exact_title_ignoring_case() {
        let db = temp_db();
        let a = db.save(&song("Amazing Grace", "a")).unwrap().id.unwrap();
        db.save(&song("Amazing Grace", "b")).unwrap();
        assert_eq!(
            db.find_id_by_title("amazing grace").unwrap(),
            Some(a),
            "the oldest wins"
        );
        assert_eq!(db.find_id_by_title("  Amazing Grace ").unwrap(), Some(a));
        assert_eq!(
            db.find_id_by_title("Amazing").unwrap(),
            None,
            "whole title only"
        );
    }

    fn song(title: &str, lyrics: &str) -> Song {
        Song {
            title: title.into(),
            sections: vec![SongSection {
                key: "v1".into(),
                label: "Verse 1".into(),
                lyrics: lyrics.into(),
            }],
            ..Default::default()
        }
    }

    #[test]
    fn save_get_search_delete() {
        let db = temp_db();
        let saved = db
            .save(&song("Amazing Grace", "Amazing grace how sweet the sound"))
            .unwrap();
        let id = saved.id.unwrap();
        assert_eq!(db.get(id).unwrap().sections.len(), 1);
        assert_eq!(db.list(Some("sweet sou")).unwrap().len(), 1);
        assert_eq!(db.list(Some("amaz")).unwrap().len(), 1);
        assert!(db.list(Some("zzz")).unwrap().is_empty());
        // Fuzzy typo tolerance across both titles and lyrics
        assert_eq!(db.list(Some("amzing grace")).unwrap().len(), 1);
        assert_eq!(db.list(Some("swet soud")).unwrap().len(), 1);
        // Re-saving replaces the index entry rather than duplicating it.
        let mut again = saved.clone();
        again.sections[0].lyrics = "Totally different words".into();
        db.save(&again).unwrap();
        assert!(db.list(Some("sweet")).unwrap().is_empty());
        assert_eq!(db.list(Some("different")).unwrap().len(), 1);
        db.delete(id).unwrap();
        assert!(db.list(None).unwrap().is_empty());
    }

    #[test]
    fn fuzzy_search_handles_typos_apostrophes_and_ranks_title_above_lyrics() {
        let db = temp_db();
        db.save(&song(
            "Morning Praise",
            "We sing of God's faithfulness every morning",
        ))
        .unwrap();
        db.save(&song(
            "Great Is Thy Faithfulness",
            "Morning by morning new mercies I see",
        ))
        .unwrap();

        // Apostrophe normalization: "gods" matches "God's"
        let gods_hits = db.list(Some("gods faithfullness")).unwrap();
        assert_eq!(gods_hits.len(), 1);
        assert_eq!(gods_hits[0].title, "Morning Praise");

        // Typo in title ranks title match ahead of lyric-only match
        let faith_hits = db.list(Some("faithfullness")).unwrap();
        assert_eq!(faith_hits.len(), 2);
        assert_eq!(faith_hits[0].title, "Great Is Thy Faithfulness");
    }

    #[test]
    fn a_repeated_refrain_finds_songs_that_print_it_once() {
        let db = temp_db();
        db.save(&song("Abide With Me", "Fast falls the eventide"))
            .unwrap();
        db.save(&song(
            "Lord, I hear of showers of blessing",
            "Let some droppings fall on me----\nEven me!",
        ))
        .unwrap();
        db.save(&song("Sung Twice", "Even me, even me")).unwrap();

        let hits = db.list(Some("even me, even me")).unwrap();
        assert_eq!(hits[0].match_sections[0].lyrics, "Even me, even me");
        assert!(db.list(None).unwrap()[0].match_sections.is_empty());
        let found: Vec<_> = hits
            .iter()
            .map(|s| (s.title.as_str(), s.match_rank))
            .collect();
        assert_eq!(
            found,
            [
                ("Sung Twice", 1),
                ("Lord, I hear of showers of blessing", 2)
            ]
        );
        assert_eq!(
            collapse_repeats("Fall on me, even me, EVEN me").as_deref(),
            Some("fall on me even me")
        );
        assert_eq!(collapse_repeats("amazing grace"), None);

        db.save(&song("Trisagion", "Holy, holy, holy")).unwrap();
        db.save(&song("Night", "O holy night")).unwrap();
        assert_eq!(db.list(Some("holy holy holy")).unwrap().len(), 1);
    }

    #[test]
    fn schedule_orders_dedupes_and_follows_deletes() {
        let db = temp_db();
        let a = db.save(&song("A", "a")).unwrap().id.unwrap();
        let b = db.save(&song("B", "b")).unwrap().id.unwrap();
        db.set_schedule(&[b, a, b, 999]).unwrap();
        let titles: Vec<_> = db
            .schedule()
            .unwrap()
            .into_iter()
            .map(|s| s.title)
            .collect();
        assert_eq!(titles, ["B", "A"]);
        db.delete(b).unwrap();
        assert_eq!(db.schedule().unwrap().len(), 1);
    }

    #[test]
    fn import_skips_duplicates_and_search_is_injection_safe() {
        let db = temp_db();
        let a = song("Holy", "Holy holy holy");
        let first = db.import(std::slice::from_ref(&a)).unwrap();
        assert_eq!(first.imported.len(), 1);
        let second = db.import(&[a]).unwrap();
        assert_eq!(second.skipped, vec!["Holy".to_string()]);
        assert!(db.list(Some("\" OR * NEAR(")).is_ok());
    }

    #[test]
    fn sanitize_fixes_keys_and_arrangement() {
        let mut s = song("T", "x");
        s.sections.push(SongSection {
            key: "v1".into(),
            label: "Verse 2".into(),
            lyrics: "y".into(),
        });
        s.arrangement = vec!["v1".into(), "nope".into()];
        let out = sanitize(&s).unwrap();
        assert_eq!(out.sections[1].key, "v12");
        assert_eq!(out.arrangement, vec!["v1".to_string()]);
        assert_eq!(out.tags, vec!["default".to_string()]);
        assert!(sanitize(&song("  ", "x")).is_err());
    }

    #[test]
    fn default_collection_applies_unless_custom_collection_set() {
        let db = temp_db();
        let plain = db.save(&song("Default Song", "lyrics")).unwrap();
        assert_eq!(plain.tags, vec!["default".to_string()]);

        let mut custom = song("Sunday Song", "lyrics");
        custom.tags = vec!["Sunday Worship".into()];
        let saved_custom = db.save(&custom).unwrap();
        assert_eq!(saved_custom.tags, vec!["Sunday Worship".to_string()]);
    }

    #[test]
    fn personal_song_sync_tracks_saves_deletes_and_remote_applies() {
        let db = temp_db();
        let saved = db
            .save(&song("Blessed Assurance", "Jesus is mine"))
            .unwrap();
        let uuid = saved.sync_uuid.clone().unwrap();

        let pending = db.sync_pending(50).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].collection, "songs");
        assert_eq!(pending[0].record_id, uuid);
        assert!(!pending[0].deleted);

        db.sync_mark_clean(&[CleanRecordKey {
            collection: "songs".into(),
            record_id: uuid.clone(),
            client_updated_at: pending[0].client_updated_at.clone(),
        }])
        .unwrap();
        assert!(db.sync_pending(50).unwrap().is_empty());

        // Delete creates tombstone
        db.delete(saved.id.unwrap()).unwrap();
        let tomb = db.sync_pending(50).unwrap();
        assert_eq!(tomb.len(), 1);
        assert!(tomb[0].deleted);
        db.sync_mark_clean(&[CleanRecordKey {
            collection: "songs".into(),
            record_id: uuid.clone(),
            client_updated_at: tomb[0].client_updated_at.clone(),
        }])
        .unwrap();

        // Remote insert applies and updates cursor
        let remote = RemoteSyncRecord {
            collection: "songs".into(),
            record_id: "remote-uuid-1".into(),
            data: serde_json::json!({
                "title": "Holy Holy Holy",
                "author": "Reginald Heber",
                "copyright": "Public Domain",
                "tags": ["Hymns"],
                "sections": [{"key": "v1", "label": "Verse 1", "lyrics": "Holy holy holy"}],
                "arrangement": [],
                "favourite": true
            }),
            deleted: false,
            client_updated_at: "2026-12-13T12:00:00.000Z".into(),
            seq: Some(42),
        };
        assert!(db.sync_apply_remote(&[remote]).unwrap());
        assert_eq!(db.sync_get_cursor().unwrap(), 42);
        let list = db.list(None).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "Holy Holy Holy");
        assert!(db.sync_pending(50).unwrap().is_empty());
    }

    #[test]
    fn team_songs_cache_preserves_id_and_never_enters_personal_sync() {
        let db = temp_db();
        let org = "org-123";
        let changed = db
            .replace_org_songs(
                org,
                &[RemoteTeamSong {
                    remote_id: "res-1".into(),
                    title: "Team Anthem".into(),
                    version: 1,
                    data: serde_json::json!({
                        "author": "Team",
                        "sections": [{"key": "v1", "label": "Verse 1", "lyrics": "Sing together"}],
                        "tags": ["Sunday"]
                    }),
                    updated_at: 1000,
                }],
            )
            .unwrap();
        assert!(changed);
        assert!(db.sync_pending(50).unwrap().is_empty());

        let all = db.list_with_org(None, Some(org)).unwrap();
        assert_eq!(all.len(), 1);
        let first_id = all[0].id;
        assert_eq!(all[0].org_id.as_deref(), Some(org));
        db.set_schedule(&[first_id]).unwrap();

        // Update version 2 preserves SQLite row id and schedule link
        let updated = db
            .replace_org_songs(
                org,
                &[RemoteTeamSong {
                    remote_id: "res-1".into(),
                    title: "Team Anthem v2".into(),
                    version: 2,
                    data: serde_json::json!({
                        "author": "Team",
                        "sections": [{"key": "v1", "label": "Verse 1", "lyrics": "Sing louder"}],
                    }),
                    updated_at: 2000,
                }],
            )
            .unwrap();
        assert!(updated);
        let sched = db.schedule().unwrap();
        assert_eq!(sched.len(), 1);
        assert_eq!(sched[0].id, first_id);
        assert_eq!(sched[0].title, "Team Anthem v2");

        // Personal-only list does not show team songs
        assert!(db.list_with_org(None, None).unwrap().is_empty());
    }
}
