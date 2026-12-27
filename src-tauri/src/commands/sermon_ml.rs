//! Native Rust Part B (CPU Intent Gate) & Part C (Hybrid BM25 + Soundex + ONNX Bi-Encoder).
//!
//! Uses `intent_gate.json`, `biencoder.onnx`, `bi_tokenizer/tokenizer.json`,
//! `verse_embeddings.npz`, `verse_meta.json`, and `calibration.json` directly inside
//! the Tauri process — zero Python runtime required.

use crate::commands::moonshine::find_onnxruntime_library;
use crate::types::AppError;
use flate2::read::GzDecoder;
use once_cell::sync::Lazy;
use ort::session::Session;
use ort::value::Tensor;
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

const DEFAULT_MATCH_THRESHOLD: f32 = 0.70;
const DEFAULT_RELATED_THRESHOLD: f32 = 0.50;
pub const DEFAULT_ML_ARTIFACTS_MANIFEST_URL: &str =
    "https://github.com/yarda-studio/desktop/releases/download/sermon-ml-latest/sermon-ml-manifest.json";
const ARTIFACTS_VERSION_FILE: &str = "version.txt";

static WORD_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"[a-z0-9']+").unwrap());
static TOKEN_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"[a-z]{2,}").unwrap());
static LOGISTICS_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)\b(?:good\s+morning\s+church|welcome\s+our\s+visitors|turn\s+to\s+your\s+neighbor|parking\s+lot|coffee\s+in\s+the\s+lobby|ushers?\s+(?:please|at\s+the)|announcements?|registration\s+closes|midweek\s+meeting|livestream\s+audio|check\s+(?:the\s+)?microphones?|silence\s+your\s+(?:cell|mobile)?\s*phones?|potluck|bake\s+sale|nursery\s+check.?in)\b",
    )
    .unwrap()
});
static SERMON_CHATTER_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)\b(?:next\s+slide|previous\s+slide|are\s+you\s+with\s+me|do\s+you\s+follow(?:\s+me)?|did\s+you\s+follow(?:\s+me)?|say\s+amen|wedding\s+ceremony|church\s+close\s+meeting|(?:brother|bro|sister|sis|pastor)\s+[a-z]+\s+(?:said|came|was|is|again|church))\b",
    )
    .unwrap()
});
static SCRIPTURE_CUE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)\b(?:bible|scripture|verse|gospel|testament|prophet|apostle|psalmist|(?:he|she|it|paul|jesus|christ|god|the\s+lord|peter|john|david|moses|solomon)\s+(?:wrote|said|says|tells|told|declares|declared)|there'?s\s+(?:a\s+)?verse|which\s+verse|what\s+verse|it\s+is\s+written|as\s+it\s+is\s+written|word\s+of\s+god|remember\s+when|the\s+one\s+about|saith\s+the\s+lord|thus\s+saith|whosoever|thou\s+(?:shalt|hast|art)|for\s+god\s+(?:so\s+loved|has\s+not\s+given)|the\s+lord\s+is\s+my|by\s+his\s+stripes|walk\s+by\s+faith|plans\s+i\s+have\s+for\s+you)\b",
    )
    .unwrap()
});

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalSermonMlStatus {
    pub ready: bool,
    pub intent_gate_loaded: bool,
    pub neural_loaded: bool,
    pub onnxruntime_found: bool,
    pub artifacts_dir: Option<String>,
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub download_approx_mb: Option<u32>,
    pub update_notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SermonMlManifestFile {
    pub url: String,
    pub sha256: String,
    #[serde(default)]
    pub gzip_sha256: Option<String>,
    #[serde(default)]
    pub compressed_bytes: u64,
    #[serde(default)]
    pub raw_bytes: u64,
    #[serde(default)]
    pub gzip: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SermonMlManifest {
    pub version: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub approx_mb: Option<u32>,
    #[serde(default)]
    pub min_app_version: Option<String>,
    #[serde(default)]
    pub release_notes: Option<String>,
    #[serde(default)]
    pub files: HashMap<String, SermonMlManifestFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalSermonHit {
    pub book: String,
    pub chapter: u32,
    pub verse: u32,
    pub end_verse: Option<u32>,
    pub score: f32,
    pub confidence: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalSermonClassification {
    pub intent: String,
    pub supersedes_previous: bool,
    pub hint_summary: Option<String>,
    pub results: Vec<LocalSermonHit>,
}

// ── Part B: TF-IDF Intent Gate ──────────────────────────────────────────────

#[derive(Debug, Deserialize)]
struct IntentGateJson {
    classes: Vec<String>,
    idf: HashMap<String, f64>,
    weights: HashMap<String, HashMap<String, f64>>,
    bias: HashMap<String, f64>,
    #[serde(default = "default_chatter_threshold")]
    chatter_threshold: f64,
}

fn default_chatter_threshold() -> f64 {
    0.72
}

pub struct TfidfIntentGate {
    data: IntentGateJson,
}

#[derive(Debug, Clone)]
pub struct IntentDecision {
    pub label: String,
    pub should_retrieve: bool,
}

impl TfidfIntentGate {
    pub fn from_file(path: &Path) -> std::result::Result<Self, AppError> {
        let raw = std::fs::read_to_string(path)?;
        let data: IntentGateJson = serde_json::from_str(&raw)
            .map_err(|e| AppError::Other(format!("Invalid intent_gate.json: {e}")))?;
        Ok(Self { data })
    }

    pub fn predict(&self, text: &str) -> IntentDecision {
        let lower = text.to_lowercase();
        let words: Vec<&str> = WORD_RE.find_iter(&lower).map(|m| m.as_str()).collect();
        let mut raw_tf: HashMap<String, f64> = HashMap::new();
        for w in &words {
            let k = format!("w:{w}");
            *raw_tf.entry(k).or_insert(0.0) += 1.0;
        }
        for pair in words.windows(2) {
            let k = format!("b:{}_{}", pair[0], pair[1]);
            *raw_tf.entry(k).or_insert(0.0) += 1.0;
        }

        let mut tfidf: Vec<(&String, f64)> = Vec::new();
        let mut norm_sq = 0.0_f64;
        for (feat, cnt) in &raw_tf {
            if let Some((k, idf_val)) = self.data.idf.get_key_value(feat) {
                let val = (1.0 + cnt.ln()) * idf_val;
                norm_sq += val * val;
                tfidf.push((k, val));
            }
        }
        let norm = norm_sq.sqrt().max(1.0);

        let mut logits: Vec<(&str, f64)> = Vec::with_capacity(self.data.classes.len());
        let mut max_l = f64::NEG_INFINITY;
        for cls in &self.data.classes {
            let mut s = *self.data.bias.get(cls).unwrap_or(&0.0);
            if let Some(cw) = self.data.weights.get(cls) {
                for (feat, val) in &tfidf {
                    if let Some(w) = cw.get(*feat) {
                        s += (*val / norm) * *w;
                    }
                }
            }
            if s > max_l {
                max_l = s;
            }
            logits.push((cls.as_str(), s));
        }

        let mut denom = 0.0_f64;
        let mut probs: Vec<(&str, f64)> = Vec::with_capacity(logits.len());
        for (c, l) in logits {
            let e = (l - max_l).exp();
            denom += e;
            probs.push((c, e));
        }
        denom = denom.max(1e-9);
        for (_, p) in &mut probs {
            *p /= denom;
        }

        let (best_lbl, _) = probs
            .iter()
            .copied()
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap_or(("scripture_hint", 0.5));
        let chatter_prob = probs
            .iter()
            .find(|(c, _)| *c == "chatter")
            .map(|(_, p)| *p)
            .unwrap_or(0.0);

        if best_lbl == "chatter" && chatter_prob >= self.data.chatter_threshold {
            return IntentDecision {
                label: "chatter".into(),
                should_retrieve: false,
            };
        }

        let top_scripture = probs
            .iter()
            .filter(|(c, _)| *c != "chatter")
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(c, _)| (*c).to_string())
            .unwrap_or_else(|| "scripture_hint".into());

        IntentDecision {
            label: top_scripture,
            should_retrieve: true,
        }
    }
}

fn heuristic_intent_predict(text: &str) -> IntentDecision {
    if SCRIPTURE_CUE_RE.is_match(text) {
        return IntentDecision {
            label: "scripture_hint".into(),
            should_retrieve: true,
        };
    }
    if LOGISTICS_RE.is_match(text) {
        return IntentDecision {
            label: "chatter".into(),
            should_retrieve: false,
        };
    }
    IntentDecision {
        label: "scripture_hint".into(),
        should_retrieve: true,
    }
}

// ── Part C.1: BM25 + Synonym + Soundex KJV Retriever ────────────────────────

const STOPWORDS: &[&str] = &[
    "the",
    "and",
    "for",
    "that",
    "this",
    "with",
    "you",
    "are",
    "was",
    "were",
    "have",
    "has",
    "had",
    "not",
    "but",
    "his",
    "her",
    "him",
    "she",
    "they",
    "them",
    "their",
    "our",
    "your",
    "who",
    "what",
    "when",
    "where",
    "which",
    "from",
    "into",
    "unto",
    "shall",
    "will",
    "would",
    "should",
    "could",
    "said",
    "say",
    "says",
    "all",
    "one",
    "out",
    "there",
    "then",
    "than",
    "also",
    "about",
    "what",
    "jesus",
    "god",
    "lord",
    "bible",
    "scripture",
    "verse",
    "yeah",
    "okay",
    "like",
    "just",
    "really",
    "actually",
    "something",
    "thing",
    "tells",
    "told",
    "talks",
    "talked",
    "thou",
    "thee",
    "thy",
    "thine",
    "hast",
    "shalt",
    "dar",
];

const SYNONYM_GROUPS: &[&[&str]] = &[
    &["love", "charity", "beloved"],
    &["worry", "anxious", "careful", "thought"],
    &["money", "mammon", "wealth", "riches"],
    &["allow", "permit", "suffer"],
    &["spirit", "ghost"],
    &["comfort", "comforter", "encourage", "consolation"],
    &["future", "expected", "hope"],
    &["plans", "thoughts", "purpose"],
    &["afraid", "fear", "terror", "dread"],
    &["patient", "suffereth", "longsuffering", "endure"],
    &["perish", "die", "destroy"],
    &["everlasting", "eternal", "forever"],
    &["shepherd", "pastor"],
    &["peace", "rest", "quiet"],
    &["deliver", "rescue", "save", "salvation"],
    &["furnace", "fire", "flame"],
    &["storm", "tempest", "wind", "waves"],
    &["window", "lattice", "loft"],
    &["asleep", "sleep", "slumber"],
];

static SYNONYM_MAP: Lazy<HashMap<&'static str, Vec<&'static str>>> = Lazy::new(|| {
    let mut map: HashMap<&'static str, Vec<&'static str>> = HashMap::new();
    for group in SYNONYM_GROUPS {
        for &word in *group {
            let others: Vec<&'static str> = group.iter().copied().filter(|&w| w != word).collect();
            map.insert(word, others);
        }
    }
    map
});

pub fn soundex(word: &str) -> String {
    let letters: String = word
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if letters.is_empty() {
        return String::new();
    }
    fn code(ch: char) -> Option<char> {
        match ch {
            'B' | 'F' | 'P' | 'V' => Some('1'),
            'C' | 'G' | 'J' | 'K' | 'Q' | 'S' | 'X' | 'Z' => Some('2'),
            'D' | 'T' => Some('3'),
            'L' => Some('4'),
            'M' | 'N' => Some('5'),
            'R' => Some('6'),
            _ => None,
        }
    }
    let mut chars = letters.chars();
    let first = chars.next().unwrap();
    let mut out = String::with_capacity(4);
    out.push(first);
    let mut prev = code(first);
    for ch in chars {
        let c = code(ch);
        if let Some(digit) = c {
            if Some(digit) != prev {
                out.push(digit);
            }
        }
        prev = c;
        if out.len() >= 4 {
            break;
        }
    }
    while out.len() < 4 {
        out.push('0');
    }
    out
}

fn expand_query_tokens(text: &str) -> (Vec<String>, HashSet<String>) {
    let lower = text.to_lowercase();
    let stop: HashSet<&str> = STOPWORDS.iter().copied().collect();
    let base: Vec<String> = TOKEN_RE
        .find_iter(&lower)
        .map(|m| m.as_str())
        .filter(|w| !stop.contains(w))
        .map(str::to_string)
        .collect();
    let mut expanded = base.clone();
    let mut phonetics = HashSet::new();
    for tok in &base {
        if tok.len() >= 5 {
            let sx = soundex(tok);
            if !sx.is_empty() {
                phonetics.insert(sx);
            }
        }
        if let Some(syns) = SYNONYM_MAP.get(tok.as_str()) {
            for s in syns {
                expanded.push((*s).to_string());
            }
        }
    }
    (expanded, phonetics)
}

#[derive(Debug, Clone, Deserialize)]
pub struct VerseMetaEntry {
    pub book: String,
    pub chapter: u32,
    pub verse: u32,
    pub end_verse: Option<u32>,
    #[serde(default)]
    pub text: String,
}

pub struct Bm25PhoneticIndex {
    docs: Vec<VerseMetaEntry>,
    doc_lens: Vec<f32>,
    avg_len: f32,
    idf: HashMap<String, f32>,
    postings: HashMap<String, Vec<(usize, f32)>>,
    phonetic_postings: HashMap<String, Vec<usize>>,
}

impl Bm25PhoneticIndex {
    pub fn from_verses(entries: Vec<VerseMetaEntry>) -> Self {
        let stop: HashSet<&str> = STOPWORDS.iter().copied().collect();
        let n = entries.len().max(1) as f32;
        let mut df: HashMap<String, usize> = HashMap::new();
        let mut postings: HashMap<String, Vec<(usize, f32)>> = HashMap::new();
        let mut phonetic_postings: HashMap<String, Vec<usize>> = HashMap::new();
        let mut doc_lens: Vec<f32> = Vec::with_capacity(entries.len());
        let mut total_len = 0_usize;

        for (doc_id, v) in entries.iter().enumerate() {
            let lower = v.text.to_lowercase();
            let toks: Vec<&str> = TOKEN_RE
                .find_iter(&lower)
                .map(|m| m.as_str())
                .filter(|w| !stop.contains(w))
                .collect();
            doc_lens.push(toks.len() as f32);
            total_len += toks.len();

            let mut tf: HashMap<String, usize> = HashMap::new();
            let mut sx_seen: HashSet<String> = HashSet::new();
            for &t in &toks {
                *tf.entry(t.to_string()).or_insert(0) += 1;
                if t.len() >= 5 {
                    sx_seen.insert(soundex(t));
                }
            }
            for (tok, cnt) in tf {
                *df.entry(tok.clone()).or_insert(0) += 1;
                postings.entry(tok).or_default().push((doc_id, cnt as f32));
            }
            for sx in sx_seen {
                phonetic_postings.entry(sx).or_default().push(doc_id);
            }
        }

        let avg_len = (total_len as f32 / n).max(1.0);
        let idf = df
            .into_iter()
            .map(|(t, freq)| {
                let val = ((n - freq as f32 + 0.5) / (freq as f32 + 0.5) + 1.0).ln();
                (t, val)
            })
            .collect();

        Self {
            docs: entries,
            doc_lens,
            avg_len,
            idf,
            postings,
            phonetic_postings,
        }
    }

    pub fn search(&self, query: &str, top_k: usize) -> Vec<(VerseMetaEntry, f32)> {
        let (q_toks, q_phon) = expand_query_tokens(query);
        if q_toks.is_empty() && q_phon.is_empty() {
            return Vec::new();
        }
        let k1 = 1.4_f32;
        let b = 0.75_f32;
        let mut scores: HashMap<usize, f32> = HashMap::new();
        let seen_toks: HashSet<&str> = q_toks.iter().map(String::as_str).collect();

        for tok in seen_toks {
            let Some(&idf) = self.idf.get(tok) else {
                continue;
            };
            let Some(plist) = self.postings.get(tok) else {
                continue;
            };
            for &(doc_id, tf) in plist {
                let dl = self.doc_lens[doc_id];
                let denom = tf + k1 * (1.0 - b + b * dl / self.avg_len);
                let delta = idf * (tf * (k1 + 1.0)) / denom.max(1e-6);
                *scores.entry(doc_id).or_insert(0.0) += delta;
            }
        }

        for sx in q_phon {
            if let Some(plist) = self.phonetic_postings.get(&sx) {
                if plist.len() <= 250 {
                    for &doc_id in plist {
                        *scores.entry(doc_id).or_insert(0.0) += 0.9;
                    }
                }
            }
        }

        if scores.is_empty() {
            return Vec::new();
        }
        let max_s = scores.values().copied().fold(0.0_f32, f32::max).max(1.0);
        let mut ranked: Vec<(usize, f32)> = scores.into_iter().collect();
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
        ranked
            .into_iter()
            .take(top_k)
            .map(|(id, raw)| {
                let norm = (0.35 + 0.62 * (raw / max_s)).min(0.99);
                (self.docs[id].clone(), norm)
            })
            .collect()
    }
}

// ── Part C.2: Pure-Rust BERT WordPiece Tokenizer & NPZ F16 Reader ────────────

pub struct BertWordPieceTokenizer {
    vocab: HashMap<String, i64>,
    cls_id: i64,
    sep_id: i64,
    unk_id: i64,
}

impl BertWordPieceTokenizer {
    pub fn from_tokenizer_json(path: &Path) -> std::result::Result<Self, AppError> {
        let raw = std::fs::read_to_string(path)?;
        let parsed: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|e| AppError::Other(format!("Invalid tokenizer.json: {e}")))?;
        let vocab_obj = parsed
            .get("model")
            .and_then(|m| m.get("vocab"))
            .and_then(|v| v.as_object())
            .ok_or_else(|| AppError::Other("Missing model.vocab in tokenizer.json".into()))?;
        let mut vocab = HashMap::with_capacity(vocab_obj.len());
        for (k, v) in vocab_obj {
            if let Some(id) = v.as_i64() {
                vocab.insert(k.clone(), id);
            }
        }
        let cls_id = *vocab.get("[CLS]").unwrap_or(&101);
        let sep_id = *vocab.get("[SEP]").unwrap_or(&102);
        let unk_id = *vocab.get("[UNK]").unwrap_or(&100);
        Ok(Self {
            vocab,
            cls_id,
            sep_id,
            unk_id,
        })
    }

    pub fn encode(&self, text: &str, max_len: usize) -> (Vec<i64>, Vec<i64>) {
        let words = bert_pretokenize(&text.to_lowercase());
        let mut ids = Vec::with_capacity(max_len.min(words.len() + 8));
        ids.push(self.cls_id);
        for w in words {
            if ids.len() >= max_len.saturating_sub(1) {
                break;
            }
            for wp_id in self.wordpiece_ids(&w) {
                if ids.len() >= max_len.saturating_sub(1) {
                    break;
                }
                ids.push(wp_id);
            }
        }
        ids.push(self.sep_id);
        let mask = vec![1_i64; ids.len()];
        (ids, mask)
    }

    fn wordpiece_ids(&self, word: &str) -> Vec<i64> {
        let chars: Vec<(usize, char)> = word.char_indices().collect();
        if chars.is_empty() || chars.len() > 80 {
            return if chars.is_empty() {
                Vec::new()
            } else {
                vec![self.unk_id]
            };
        }
        let mut sub_tokens = Vec::new();
        let mut start_ci = 0_usize;
        while start_ci < chars.len() {
            let byte_start = chars[start_ci].0;
            let mut found: Option<(usize, i64)> = None;
            let mut end_ci = chars.len();
            while end_ci > start_ci {
                let byte_end = if end_ci == chars.len() {
                    word.len()
                } else {
                    chars[end_ci].0
                };
                let slice = &word[byte_start..byte_end];
                let candidate = if start_ci > 0 {
                    format!("##{slice}")
                } else {
                    slice.to_string()
                };
                if let Some(&id) = self.vocab.get(&candidate) {
                    found = Some((end_ci, id));
                    break;
                }
                end_ci -= 1;
            }
            let Some((next_ci, id)) = found else {
                return vec![self.unk_id];
            };
            sub_tokens.push(id);
            start_ci = next_ci;
        }
        sub_tokens
    }
}

fn bert_pretokenize(lower: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in lower.chars() {
        if ch.is_whitespace() || ch.is_control() {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else if ch.is_ascii_punctuation() || is_unicode_punct(ch) {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            out.push(ch.to_string());
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn is_unicode_punct(ch: char) -> bool {
    let cp = ch as u32;
    (0x2000..=0x206F).contains(&cp) || (!ch.is_alphanumeric() && !ch.is_whitespace())
}

pub fn f16_to_f32(bits: u16) -> f32 {
    let sign = u32::from((bits >> 15) & 1) << 31;
    let exp = u32::from((bits >> 10) & 0x1F);
    let mant = u32::from(bits & 0x3FF);
    if exp == 0 {
        if mant == 0 {
            return f32::from_bits(sign);
        }
        let mut e = -14_i32;
        let mut m = mant;
        while (m & 0x400) == 0 {
            m <<= 1;
            e -= 1;
        }
        m &= 0x3FF;
        let out_exp = ((e + 127) as u32) << 23;
        return f32::from_bits(sign | out_exp | (m << 13));
    }
    if exp == 0x1F {
        let out_exp = 0xFF_u32 << 23;
        return f32::from_bits(sign | out_exp | (mant << 13));
    }
    let out_exp = (exp + (127 - 15)) << 23;
    f32::from_bits(sign | out_exp | (mant << 13))
}

fn read_f16_npz(path: &Path) -> std::result::Result<(usize, usize, Vec<f32>), AppError> {
    let file = File::open(path)?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| AppError::Other(format!("Invalid npz: {e}")))?;
    let mut entry = archive
        .by_name("embeddings.npy")
        .map_err(|e| AppError::Other(format!("Missing embeddings.npy in npz: {e}")))?;
    let mut raw = Vec::with_capacity(entry.size() as usize);
    entry.read_to_end(&mut raw)?;

    if raw.len() < 12 || &raw[0..6] != b"\x93NUMPY" {
        return Err(AppError::Other(
            "Invalid NPY header in verse_embeddings.npz".into(),
        ));
    }
    let major = raw[6];
    let (hdr_len, data_off) = if major == 1 {
        let hlen = u16::from_le_bytes([raw[8], raw[9]]) as usize;
        (hlen, 10 + hlen)
    } else {
        let hlen = u32::from_le_bytes([raw[8], raw[9], raw[10], raw[11]]) as usize;
        (hlen, 12 + hlen)
    };
    if raw.len() < data_off {
        return Err(AppError::Other("Truncated NPY file".into()));
    }
    let hdr = std::str::from_utf8(&raw[data_off - hdr_len..data_off])
        .map_err(|_| AppError::Other("Non-UTF8 NPY header".into()))?;
    let shape_re = Regex::new(r"\((\d+),\s*(\d+)\)").unwrap();
    let caps = shape_re
        .captures(hdr)
        .ok_or_else(|| AppError::Other(format!("Unexpected NPY shape: {hdr}")))?;
    let rows: usize = caps[1].parse().unwrap_or(0);
    let cols: usize = caps[2].parse().unwrap_or(0);
    let expected_bytes = rows * cols * 2;
    if raw.len() - data_off < expected_bytes {
        return Err(AppError::Other(
            "Truncated float16 embeddings buffer".into(),
        ));
    }

    let payload = &raw[data_off..data_off + expected_bytes];
    let mut out = Vec::with_capacity(rows * cols);
    for chunk in payload.as_chunks::<2>().0 {
        out.push(f16_to_f32(u16::from_le_bytes(*chunk)));
    }
    Ok((rows, cols, out))
}

#[derive(Debug, Deserialize)]
struct CalibrationJson {
    #[serde(default = "default_match_th")]
    match_threshold: f32,
    #[serde(default = "default_related_th")]
    related_threshold: f32,
    #[serde(default = "default_pooling")]
    bi_pooling: String,
    /// The reranker runs only when this is true, even if its files are present.
    #[serde(default)]
    use_reranker: bool,
}

fn default_match_th() -> f32 {
    DEFAULT_MATCH_THRESHOLD
}
fn default_related_th() -> f32 {
    DEFAULT_RELATED_THRESHOLD
}
fn default_pooling() -> String {
    "cls".into()
}

pub fn find_artifacts_dir(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(env_dir) = std::env::var("SERMON_ML_ARTIFACTS_DIR") {
        let t = env_dir.trim();
        if !t.is_empty() {
            candidates.push(PathBuf::from(t));
        }
    }
    if let Ok(app_dir) = app.path().app_data_dir() {
        candidates.push(app_dir.join("stt").join("ml_artifacts"));
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("ml_artifacts"));
        candidates.push(res_dir.join("ml").join("artifacts"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(
            cwd.join("services")
                .join("sermon-engine")
                .join("ml")
                .join("artifacts"),
        );
        candidates.push(
            cwd.join("..")
                .join("services")
                .join("sermon-engine")
                .join("ml")
                .join("artifacts"),
        );
    }

    candidates
        .into_iter()
        .find(|d| d.join("intent_gate.json").is_file() || d.join("biencoder.onnx").is_file())
}

struct LoadedSermonMl {
    artifacts_dir: PathBuf,
    intent_gate: Option<TfidfIntentGate>,
    bm25: Option<Bm25PhoneticIndex>,
    tokenizer: Option<BertWordPieceTokenizer>,
    biencoder: Option<Session>,
    rr_tokenizer: Option<BertWordPieceTokenizer>,
    reranker: Option<Session>,
    verse_vecs: Vec<f32>,
    emb_rows: usize,
    emb_cols: usize,
    verse_meta: Vec<VerseMetaEntry>,
    match_threshold: f32,
    related_threshold: f32,
    use_cls_pooling: bool,
}

static SERMON_ML_STATE: Lazy<Mutex<Option<LoadedSermonMl>>> = Lazy::new(|| Mutex::new(None));
static ORT_ENV: Lazy<Mutex<Option<ort::environment::Environment>>> = Lazy::new(|| Mutex::new(None));
static LATEST_MANIFEST_CACHE: Lazy<Mutex<Option<SermonMlManifest>>> =
    Lazy::new(|| Mutex::new(None));

fn app_ml_artifacts_dir(app: &AppHandle) -> std::result::Result<PathBuf, AppError> {
    let stt_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Other(e.to_string()))?
        .join("stt");
    std::fs::create_dir_all(&stt_dir)?;
    Ok(stt_dir.join("ml_artifacts"))
}

fn read_artifacts_version(dir: &Path) -> Option<String> {
    if let Ok(raw) = std::fs::read_to_string(dir.join(ARTIFACTS_VERSION_FILE)) {
        let trimmed = raw.trim().to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    if let Ok(raw) = std::fs::read_to_string(dir.join("calibration.json")) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(v) = val.get("version").and_then(|s| s.as_str()) {
                let trimmed = v.trim().to_string();
                if !trimmed.is_empty() {
                    return Some(trimmed);
                }
            }
        }
    }
    None
}

fn parse_version_parts(v: &str) -> Vec<u64> {
    v.trim()
        .trim_start_matches(['v', 'V'])
        .split(['.', '-', '_'])
        .filter_map(|seg| {
            let digits: String = seg.chars().take_while(|c| c.is_ascii_digit()).collect();
            if digits.is_empty() {
                None
            } else {
                digits.parse::<u64>().ok()
            }
        })
        .collect()
}

fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let pa = parse_version_parts(a);
    let pb = parse_version_parts(b);
    let len = pa.len().max(pb.len());
    for i in 0..len {
        let va = pa.get(i).copied().unwrap_or(0);
        let vb = pb.get(i).copied().unwrap_or(0);
        match va.cmp(&vb) {
            std::cmp::Ordering::Equal => continue,
            other => return other,
        }
    }
    std::cmp::Ordering::Equal
}

pub fn is_newer_version(remote: &str, local: Option<&str>) -> bool {
    let Some(loc) = local.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let rem = remote.trim();
    if rem.is_empty() || rem == loc {
        return false;
    }
    let pa = parse_version_parts(rem);
    let pb = parse_version_parts(loc);
    if pa.is_empty() || pb.is_empty() {
        rem != loc
    } else {
        compare_versions(rem, loc) == std::cmp::Ordering::Greater
    }
}

pub fn meets_min_app_version(min_app: Option<&str>, current_app: &str) -> bool {
    let Some(req) = min_app.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    compare_versions(current_app, req) != std::cmp::Ordering::Less
}

fn resolve_manifest_url(override_url: Option<&str>) -> String {
    if let Some(u) = override_url.map(str::trim).filter(|s| !s.is_empty()) {
        return u.to_string();
    }
    if let Ok(env_url) = std::env::var("SERMON_ML_MANIFEST_URL") {
        let trimmed = env_url.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    DEFAULT_ML_ARTIFACTS_MANIFEST_URL.to_string()
}

fn fetch_manifest_sync(url: &str) -> std::result::Result<SermonMlManifest, AppError> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("Yarda/0.7 (Sermon ML Manifest)")
        .build()
        .map_err(|e| AppError::Network(e.to_string()))?;
    let resp = client.get(url).send().map_err(|e| {
        AppError::Network(format!("Couldn't reach Sermon AI manifest ({url}): {e}"))
    })?;
    let status = resp.status();
    if !status.is_success() {
        return Err(AppError::Network(format!(
            "No downloadable Sermon AI pack published at {url} yet (HTTP {status})."
        )));
    }
    resp.json::<SermonMlManifest>()
        .map_err(|e| AppError::Other(format!("Invalid Sermon AI manifest JSON: {e}")))
}

/// Validates and maps an archive entry path inside a Sermon ML zip into a safe
/// relative target path under `ml_artifacts/`, stripping an optional top-level
/// `ml_artifacts/` or `artifacts/` folder and skipping non-runtime files.
fn map_artifact_zip_path(raw: &Path) -> Option<PathBuf> {
    let mut parts: Vec<String> = raw
        .components()
        .filter_map(|c| match c {
            std::path::Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    if parts.is_empty() {
        return None;
    }
    if matches!(parts[0].as_str(), "ml_artifacts" | "artifacts") {
        parts.remove(0);
    }
    if parts.is_empty() {
        return None;
    }
    match parts.as_slice() {
        [single]
            if matches!(
                single.as_str(),
                "intent_gate.json"
                    | "biencoder.onnx"
                    | "verse_embeddings.npz"
                    | "verse_meta.json"
                    | "calibration.json"
                    | "reranker.onnx"
                    | "version.txt"
            ) =>
        {
            Some(PathBuf::from(single))
        }
        [dir, file]
            if matches!(dir.as_str(), "bi_tokenizer" | "rr_tokenizer")
                && !file.is_empty()
                && !file.starts_with('.')
                && !file.contains(['/', '\\']) =>
        {
            Some(PathBuf::from(dir).join(file))
        }
        _ => None,
    }
}

fn hex_sha256_file(path: &Path) -> std::result::Result<String, AppError> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0_u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

fn compute_manifest_delta_bytes(manifest: &SermonMlManifest, existing_dir: Option<&Path>) -> u64 {
    if manifest.files.is_empty() {
        return u64::from(manifest.approx_mb.unwrap_or(67)) * 1024 * 1024;
    }
    let mut needed = 0_u64;
    for (rel_key, fspec) in &manifest.files {
        let Some(safe_rel) = map_artifact_zip_path(Path::new(rel_key)) else {
            continue;
        };
        let unchanged = existing_dir
            .map(|dir| dir.join(&safe_rel))
            .filter(|p| p.is_file())
            .and_then(|p| hex_sha256_file(&p).ok())
            .is_some_and(|local_hash| local_hash.eq_ignore_ascii_case(fspec.sha256.trim()));
        if !unchanged {
            let wire = if fspec.compressed_bytes > 0 {
                fspec.compressed_bytes
            } else {
                fspec.raw_bytes
            };
            needed += wire;
        }
    }
    needed
}

fn delta_bytes_to_approx_mb(bytes: u64, fallback: Option<u32>) -> Option<u32> {
    if bytes == 0 {
        fallback.or(Some(0))
    } else {
        Some(bytes.div_ceil(1024 * 1024).max(1) as u32)
    }
}

fn ensure_ort_env(
    ort_path: Option<&Path>,
) -> std::result::Result<ort::environment::Environment, AppError> {
    let mut guard = ORT_ENV
        .lock()
        .map_err(|_| AppError::Other("ORT init lock poisoned".into()))?;
    if let Some(env) = guard.as_ref() {
        return Ok(env.clone());
    }
    if let Some(path) = ort_path {
        let env = ort::init_from(path)
            .map_err(|e| {
                AppError::Other(format!(
                    "Failed to initialize ORT from {}: {e}",
                    path.display()
                ))
            })?
            .with_name("yarda_sermon_ml")
            .build()
            .map_err(|e| AppError::Other(format!("Failed to build ORT environment: {e}")))?;
        *guard = Some(env.clone());
        return Ok(env);
    }
    Err(AppError::Other(
        "ONNX Runtime shared library not found; download a Moonshine module first.".into(),
    ))
}

fn load_sermon_ml_from_dir(
    dir: &Path,
    ort_path: Option<&Path>,
) -> std::result::Result<LoadedSermonMl, AppError> {
    let intent_gate = if dir.join("intent_gate.json").is_file() {
        TfidfIntentGate::from_file(&dir.join("intent_gate.json")).ok()
    } else {
        None
    };

    let cal: CalibrationJson = if dir.join("calibration.json").is_file() {
        std::fs::read_to_string(dir.join("calibration.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or(CalibrationJson {
                match_threshold: DEFAULT_MATCH_THRESHOLD,
                related_threshold: DEFAULT_RELATED_THRESHOLD,
                bi_pooling: "cls".into(),
                use_reranker: false,
            })
    } else {
        CalibrationJson {
            match_threshold: DEFAULT_MATCH_THRESHOLD,
            related_threshold: DEFAULT_RELATED_THRESHOLD,
            bi_pooling: "cls".into(),
            use_reranker: false,
        }
    };

    let verse_meta: Vec<VerseMetaEntry> = if dir.join("verse_meta.json").is_file() {
        let raw = std::fs::read_to_string(dir.join("verse_meta.json"))?;
        serde_json::from_str(&raw).unwrap_or_default()
    } else {
        Vec::new()
    };

    let single_verses: Vec<VerseMetaEntry> = verse_meta
        .iter()
        .filter(|m| m.end_verse.unwrap_or(m.verse) == m.verse)
        .cloned()
        .collect();
    let bm25 = if !single_verses.is_empty() {
        Some(Bm25PhoneticIndex::from_verses(single_verses))
    } else {
        None
    };

    let mut tokenizer = None;
    let mut biencoder = None;
    let mut rr_tokenizer = None;
    let mut reranker = None;
    let mut verse_vecs = Vec::new();
    let mut emb_rows = 0;
    let mut emb_cols = 0;

    let bi_onnx = dir.join("biencoder.onnx");
    let tok_json = dir.join("bi_tokenizer").join("tokenizer.json");
    let npz_path = dir.join("verse_embeddings.npz");
    let rr_onnx = dir.join("reranker.onnx");
    let rr_tok_json = dir.join("rr_tokenizer").join("tokenizer.json");
    if bi_onnx.is_file() && tok_json.is_file() && npz_path.is_file() && !verse_meta.is_empty() {
        if let Ok(env) = ensure_ort_env(ort_path) {
            let sess_res = (|| -> ort::Result<Session> {
                let mut builder = Session::builder(&env)?;
                builder = builder.with_intra_threads(2)?;
                builder.commit_from_file(&bi_onnx)
            })();
            if let (Ok(tok), Ok((r, c, vecs)), Ok(sess)) = (
                BertWordPieceTokenizer::from_tokenizer_json(&tok_json),
                read_f16_npz(&npz_path),
                sess_res,
            ) {
                if r == verse_meta.len() && c > 0 {
                    tokenizer = Some(tok);
                    emb_rows = r;
                    emb_cols = c;
                    verse_vecs = vecs;
                    biencoder = Some(sess);
                }
            }
            if cal.use_reranker && biencoder.is_some() && rr_onnx.is_file() && rr_tok_json.is_file()
            {
                if let (Ok(rtok), Ok(rsess)) = (
                    BertWordPieceTokenizer::from_tokenizer_json(&rr_tok_json),
                    (|| -> ort::Result<Session> {
                        let mut builder = Session::builder(&env)?;
                        builder = builder.with_intra_threads(2)?;
                        builder.commit_from_file(&rr_onnx)
                    })(),
                ) {
                    rr_tokenizer = Some(rtok);
                    reranker = Some(rsess);
                }
            }
        }
    }

    Ok(LoadedSermonMl {
        artifacts_dir: dir.to_path_buf(),
        intent_gate,
        bm25,
        tokenizer,
        biencoder,
        rr_tokenizer,
        reranker,
        verse_vecs,
        emb_rows,
        emb_cols,
        verse_meta,
        match_threshold: cal.match_threshold,
        related_threshold: cal.related_threshold.max(DEFAULT_RELATED_THRESHOLD),
        use_cls_pooling: cal.bi_pooling.eq_ignore_ascii_case("cls"),
    })
}

impl LoadedSermonMl {
    fn encode_query(&mut self, query: &str) -> Option<Vec<f32>> {
        let tok = self.tokenizer.as_ref()?;
        let sess = self.biencoder.as_mut()?;
        let (ids, mask) = tok.encode(query, 128);
        let seq_len = ids.len();

        let id_tensor = Tensor::from_array(([1_usize, seq_len], ids)).ok()?;
        let mask_tensor = Tensor::from_array(([1_usize, seq_len], mask.clone())).ok()?;
        let outputs = sess
            .run(ort::inputs![
                "input_ids" => id_tensor,
                "attention_mask" => mask_tensor,
            ])
            .ok()?;

        let (shape, data) = outputs[0].try_extract_tensor::<f32>().ok()?;
        let dims: Vec<usize> = shape.iter().map(|&d| d.max(0) as usize).collect();
        let out_vec = if dims.len() == 3 && dims[0] >= 1 && dims[1] >= 1 {
            let hidden_dim = dims[2];
            if self.use_cls_pooling {
                data[0..hidden_dim].to_vec()
            } else {
                let mut sum = vec![0.0_f32; hidden_dim];
                let mut count = 0.0_f32;
                for (t_idx, &m) in mask.iter().enumerate().take(dims[1]) {
                    if m != 0 {
                        let base = t_idx * hidden_dim;
                        for d in 0..hidden_dim {
                            sum[d] += data[base + d];
                        }
                        count += 1.0;
                    }
                }
                let denom = count.max(1e-9);
                for x in &mut sum {
                    *x /= denom;
                }
                sum
            }
        } else if dims.len() == 2 && dims[0] >= 1 {
            data[0..dims[1]].to_vec()
        } else {
            return None;
        };

        let norm = out_vec.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-9);
        Some(out_vec.into_iter().map(|x| x / norm).collect())
    }

    fn score_rerank(&mut self, query: &str, verse_text: &str) -> Option<f32> {
        let tok = self.rr_tokenizer.as_ref()?;
        let sess = self.reranker.as_mut()?;
        let (a_ids, _) = tok.encode(query, 128);
        let (b_ids, _) = tok.encode(verse_text, 128);
        let mut ids = a_ids;
        let mut token_type_ids = vec![0_i64; ids.len()];
        if b_ids.len() > 1 {
            ids.extend_from_slice(&b_ids[1..]);
            token_type_ids.extend(std::iter::repeat_n(1_i64, b_ids.len() - 1));
        }
        let seq_len = ids.len();
        let mask = vec![1_i64; seq_len];

        let id_tensor = Tensor::from_array(([1_usize, seq_len], ids)).ok()?;
        let mask_tensor = Tensor::from_array(([1_usize, seq_len], mask)).ok()?;
        let tt_tensor = Tensor::from_array(([1_usize, seq_len], token_type_ids)).ok()?;
        let outputs = sess
            .run(ort::inputs![
                "input_ids" => id_tensor,
                "attention_mask" => mask_tensor,
                "token_type_ids" => tt_tensor,
            ])
            .ok()?;
        let (_, data) = outputs[0].try_extract_tensor::<f32>().ok()?;
        let raw_logit = *data.first()?;
        let clamped = raw_logit.clamp(-20.0, 20.0);
        Some(1.0 / (1.0 + (-clamped).exp()))
    }

    fn classify(&mut self, window: &str, force_ai: bool, cued: bool) -> LocalSermonClassification {
        let has_cue = cued || SCRIPTURE_CUE_RE.is_match(window);
        let mut gate_intent = "paraphrase".to_string();
        let mut strict_chatter = false;
        if !force_ai {
            if LOGISTICS_RE.is_match(window) || (!has_cue && SERMON_CHATTER_RE.is_match(window)) {
                return LocalSermonClassification {
                    intent: "none".into(),
                    supersedes_previous: false,
                    hint_summary: None,
                    results: Vec::new(),
                };
            }
            let dec = match &self.intent_gate {
                Some(gate) => gate.predict(window),
                None => heuristic_intent_predict(window),
            };
            strict_chatter = !dec.should_retrieve;
            gate_intent = if dec.label == "scripture_hint" {
                "hint".into()
            } else {
                "paraphrase".into()
            };
        }

        let bm25_hits = self
            .bm25
            .as_ref()
            .map(|b| b.search(window, 12))
            .unwrap_or_default();

        if self.biencoder.is_none() || self.emb_cols == 0 || self.verse_vecs.is_empty() {
            let results: Vec<LocalSermonHit> = bm25_hits
                .into_iter()
                .filter(|(_, sc)| {
                    if strict_chatter || (!has_cue && !force_ai) {
                        *sc >= self.match_threshold
                    } else {
                        *sc >= self.related_threshold
                    }
                })
                .take(5)
                .map(|(m, sc)| LocalSermonHit {
                    book: m.book,
                    chapter: m.chapter,
                    verse: m.verse,
                    end_verse: m.end_verse.filter(|&ev| ev > m.verse),
                    score: sc,
                    confidence: if sc >= self.match_threshold {
                        "match".into()
                    } else {
                        "related".into()
                    },
                })
                .collect();
            return LocalSermonClassification {
                intent: if results.is_empty() {
                    "none".into()
                } else {
                    gate_intent
                },
                supersedes_previous: false,
                hint_summary: (!results.is_empty()).then(|| "Local BM25 match".into()),
                results,
            };
        }

        let Some(q_vec) = self.encode_query(window) else {
            return LocalSermonClassification {
                intent: "none".into(),
                supersedes_previous: false,
                hint_summary: None,
                results: Vec::new(),
            };
        };

        let dim = self.emb_cols.min(q_vec.len());
        let mut sims: Vec<(usize, f32)> = Vec::with_capacity(self.emb_rows);
        for row in 0..self.emb_rows {
            let base = row * self.emb_cols;
            let row_slice = &self.verse_vecs[base..base + dim];
            let dot: f32 = row_slice
                .iter()
                .zip(&q_vec[..dim])
                .map(|(a, b)| a * b)
                .sum();
            sims.push((row, dot.clamp(0.0, 0.99)));
        }
        sims.sort_by(|a, b| b.1.total_cmp(&a.1));

        type SpanKey = (String, u32, u32, u32);
        struct Pooled {
            meta: VerseMetaEntry,
            dense: f32,
            bm25: f32,
        }
        let mut merged: HashMap<SpanKey, Pooled> = HashMap::new();
        for &(idx, dense) in sims.iter().take(14) {
            let m = &self.verse_meta[idx];
            let key = (
                m.book.clone(),
                m.chapter,
                m.verse,
                m.end_verse.unwrap_or(m.verse),
            );
            merged
                .entry(key)
                .and_modify(|p| {
                    if dense > p.dense {
                        p.dense = dense;
                    }
                })
                .or_insert_with(|| Pooled {
                    meta: m.clone(),
                    dense,
                    bm25: 0.0,
                });
        }
        for (m, b_sc) in bm25_hits.into_iter().take(8) {
            let key = (
                m.book.clone(),
                m.chapter,
                m.verse,
                m.end_verse.unwrap_or(m.verse),
            );
            if let Some(p) = merged.get_mut(&key) {
                p.bm25 = p.bm25.max(b_sc);
            } else if merged.len() < 20 {
                merged.insert(
                    key,
                    Pooled {
                        meta: m,
                        dense: 0.0,
                        bm25: b_sc,
                    },
                );
            }
        }

        // Preserve pure dense semantic paraphrases without a 15% penalty when KJV lexical
        // overlap (bm25) is low, while still letting BM25 boost matching wording.
        let mut pre_ranked: Vec<(Pooled, f32)> = merged
            .into_values()
            .map(|p| {
                let fused = if p.dense > 0.0 {
                    (p.dense + 0.12 * p.bm25).min(0.99)
                } else {
                    (0.50 * p.bm25).min(0.65)
                };
                (p, fused)
            })
            .collect();
        pre_ranked.sort_by(|a, b| b.1.total_cmp(&a.1));

        let related_floor = if has_cue || force_ai {
            self.related_threshold.max(0.48)
        } else {
            self.related_threshold.max(0.55)
        };
        let has_reranker = self.reranker.is_some() && self.rr_tokenizer.is_some();

        let mut scored: Vec<LocalSermonHit> = Vec::new();
        for (idx, (p, fused)) in pre_ranked.into_iter().take(8).enumerate() {
            if fused < related_floor && p.dense < related_floor {
                continue;
            }
            let rr = if has_reranker && idx < 5 && !p.meta.text.is_empty() {
                self.score_rerank(window, &p.meta.text)
            } else {
                None
            };

            let conf = match rr {
                Some(r) => {
                    if (r >= 0.78 && (p.dense >= 0.50 || fused >= 0.55))
                        || (fused >= self.match_threshold
                            && (has_cue || force_ai || r >= 0.25 || p.dense >= 0.78))
                    {
                        "match"
                    } else if (has_cue || force_ai)
                        && ((fused >= related_floor && (r >= 0.10 || fused >= 0.62))
                            || p.dense >= 0.58)
                    {
                        "related"
                    } else if !has_cue && !force_ai && (r >= 0.70 && p.dense >= 0.52) {
                        "match"
                    } else {
                        "unverified"
                    }
                }
                None => {
                    if fused >= self.match_threshold {
                        "match"
                    } else if (has_cue || force_ai) && fused >= related_floor {
                        "related"
                    } else {
                        "unverified"
                    }
                }
            };

            if conf == "unverified" || (strict_chatter && conf != "match") {
                continue;
            }
            if !has_cue && !force_ai && conf != "match" {
                continue;
            }

            let display_score = rr
                .map(|r| (0.55 * fused + 0.45 * r).max(fused))
                .unwrap_or(fused);

            scored.push(LocalSermonHit {
                book: p.meta.book,
                chapter: p.meta.chapter,
                verse: p.meta.verse,
                end_verse: p.meta.end_verse.filter(|&ev| ev > p.meta.verse),
                score: (display_score * 10_000.0).round() / 10_000.0,
                confidence: conf.into(),
            });
        }

        scored.sort_by(|a, b| b.score.total_cmp(&a.score));

        // Drop overlapping spans so a 1-verse and its 5-verse window count once
        let mut deduped: Vec<LocalSermonHit> = Vec::new();
        for cand in scored {
            let vs = cand.verse;
            let ve = cand.end_verse.unwrap_or(vs);
            let overlaps = deduped.iter().any(|o| {
                let ovs = o.verse;
                let ove = o.end_verse.unwrap_or(ovs);
                o.book == cand.book && o.chapter == cand.chapter && !(ve < ovs || vs > ove)
            });
            if !overlaps {
                deduped.push(cand);
                if deduped.len() >= 5 {
                    break;
                }
            }
        }

        LocalSermonClassification {
            intent: if deduped.is_empty() {
                "none".into()
            } else {
                gate_intent
            },
            supersedes_previous: false,
            hint_summary: (!deduped.is_empty()).then(|| "Local ML match".into()),
            results: deduped,
        }
    }
}

fn ensure_loaded(app: &AppHandle) -> std::result::Result<(), AppError> {
    let dir = find_artifacts_dir(app).ok_or_else(|| {
        AppError::Other("Local sermon ML artifacts (ml/artifacts) weren't found.".into())
    })?;
    let ort_path = find_onnxruntime_library(app);
    let mut guard = SERMON_ML_STATE
        .lock()
        .map_err(|_| AppError::Other("Sermon ML lock poisoned".into()))?;
    let needs_reload = match guard.as_ref() {
        Some(loaded) => {
            loaded.artifacts_dir != dir || (loaded.biencoder.is_none() && ort_path.is_some())
        }
        None => true,
    };
    if needs_reload {
        *guard = Some(load_sermon_ml_from_dir(&dir, ort_path.as_deref())?);
    }
    Ok(())
}

fn collect_status_sync(app: &AppHandle) -> std::result::Result<LocalSermonMlStatus, AppError> {
    let ort_found = find_onnxruntime_library(app).is_some();
    let dir_opt = find_artifacts_dir(app);
    let installed_version = dir_opt.as_deref().and_then(read_artifacts_version);
    let cached_manifest = LATEST_MANIFEST_CACHE.lock().ok().and_then(|g| g.clone());

    let (latest_version, update_available, download_approx_mb, update_notes) =
        if let Some(m) = cached_manifest {
            let compatible =
                meets_min_app_version(m.min_app_version.as_deref(), env!("CARGO_PKG_VERSION"));
            let delta_bytes = compute_manifest_delta_bytes(&m, dir_opt.as_deref());
            let version_newer =
                dir_opt.is_none() || is_newer_version(&m.version, installed_version.as_deref());
            let has_delta = m.files.is_empty() || delta_bytes > 0;
            let has_update = compatible && version_newer && has_delta;
            let approx_mb = if m.files.is_empty() {
                m.approx_mb
            } else {
                delta_bytes_to_approx_mb(delta_bytes, m.approx_mb)
            };
            let notes = if !compatible {
                Some(format!(
                    "Sermon AI v{} requires Yarda v{} or newer.",
                    m.version,
                    m.min_app_version.as_deref().unwrap_or("")
                ))
            } else {
                m.release_notes
            };
            (Some(m.version), has_update, approx_mb, notes)
        } else {
            (None, false, None, None)
        };

    let Some(dir) = dir_opt else {
        return Ok(LocalSermonMlStatus {
            ready: false,
            intent_gate_loaded: false,
            neural_loaded: false,
            onnxruntime_found: ort_found,
            artifacts_dir: None,
            installed_version: None,
            latest_version,
            update_available,
            download_approx_mb,
            update_notes,
        });
    };

    let _ = ensure_loaded(app);
    let guard = SERMON_ML_STATE
        .lock()
        .map_err(|_| AppError::Other("Sermon ML lock poisoned".into()))?;
    let Some(ml) = guard.as_ref() else {
        return Ok(LocalSermonMlStatus {
            ready: false,
            intent_gate_loaded: false,
            neural_loaded: false,
            onnxruntime_found: ort_found,
            artifacts_dir: Some(dir.to_string_lossy().into_owned()),
            installed_version,
            latest_version,
            update_available,
            download_approx_mb,
            update_notes,
        });
    };
    Ok(LocalSermonMlStatus {
        ready: ml.intent_gate.is_some() || ml.bm25.is_some() || ml.biencoder.is_some(),
        intent_gate_loaded: ml.intent_gate.is_some(),
        neural_loaded: ml.biencoder.is_some() && !ml.verse_vecs.is_empty(),
        onnxruntime_found: ort_found,
        artifacts_dir: Some(ml.artifacts_dir.to_string_lossy().into_owned()),
        installed_version,
        latest_version,
        update_available,
        download_approx_mb,
        update_notes,
    })
}

#[tauri::command]
pub async fn get_local_sermon_ml_status(
    app: AppHandle,
) -> std::result::Result<LocalSermonMlStatus, AppError> {
    tokio::task::spawn_blocking(move || collect_status_sync(&app))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn check_local_sermon_ml_update(
    app: AppHandle,
    manifest_url: Option<String>,
) -> std::result::Result<LocalSermonMlStatus, AppError> {
    let url = resolve_manifest_url(manifest_url.as_deref());
    tokio::task::spawn_blocking(
        move || -> std::result::Result<LocalSermonMlStatus, AppError> {
            let manifest = fetch_manifest_sync(&url)?;
            if let Ok(mut cache) = LATEST_MANIFEST_CACHE.lock() {
                *cache = Some(manifest);
            }
            collect_status_sync(&app)
        },
    )
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

fn install_incremental_manifest_files(
    app: &AppHandle,
    client: &reqwest::blocking::Client,
    manifest: &SermonMlManifest,
    existing_dir: Option<&Path>,
    staging_dir: &Path,
) -> std::result::Result<(), AppError> {
    if staging_dir.exists() {
        let _ = std::fs::remove_dir_all(staging_dir);
    }
    std::fs::create_dir_all(staging_dir)?;

    let mut installed = 0_usize;
    for (rel_key, fspec) in &manifest.files {
        let safe_rel = map_artifact_zip_path(Path::new(rel_key)).ok_or_else(|| {
            AppError::Other(format!(
                "Rejected unsafe artifact path in manifest: {rel_key}"
            ))
        })?;
        let dest = staging_dir.join(&safe_rel);
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }

        let reused = existing_dir
            .map(|d| d.join(&safe_rel))
            .filter(|p| p.is_file())
            .and_then(|src| {
                let hash = hex_sha256_file(&src).ok()?;
                if hash.eq_ignore_ascii_case(fspec.sha256.trim()) {
                    Some(src)
                } else {
                    None
                }
            });

        if let Some(src) = reused {
            std::fs::copy(&src, &dest)?;
            installed += 1;
            continue;
        }

        let _ = app.emit(
            "local-sermon-ml-progress",
            serde_json::json!({
                "status": "downloading",
                "version": manifest.version,
                "file": rel_key,
            }),
        );

        let dl_tmp = dest.with_extension(format!("dl-{}.tmp", std::process::id()));
        let mut resp = client
            .get(&fspec.url)
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|e| AppError::Network(format!("Failed to download {rel_key}: {e}")))?;

        {
            let mut out = File::create(&dl_tmp)?;
            std::io::copy(&mut resp, &mut out)?;
        }

        if let Some(gz_expected) = fspec
            .gzip_sha256
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let actual_gz = hex_sha256_file(&dl_tmp)?;
            if !actual_gz.eq_ignore_ascii_case(gz_expected) {
                let _ = std::fs::remove_file(&dl_tmp);
                return Err(AppError::Other(format!(
                    "Compressed checksum mismatch for {rel_key}."
                )));
            }
        }

        let is_gzip = fspec.gzip || fspec.url.ends_with(".gz");
        if is_gzip {
            let gz_file = File::open(&dl_tmp)?;
            let mut decoder = GzDecoder::new(gz_file);
            let mut out = File::create(&dest)?;
            std::io::copy(&mut decoder, &mut out)?;
            let _ = std::fs::remove_file(&dl_tmp);
        } else {
            std::fs::rename(&dl_tmp, &dest)?;
        }

        let expected = fspec.sha256.trim();
        if !expected.is_empty() {
            let actual = hex_sha256_file(&dest)?;
            if !actual.eq_ignore_ascii_case(expected) {
                return Err(AppError::Other(format!(
                    "Checksum mismatch for {rel_key} (expected {expected}, got {actual})."
                )));
            }
        }
        installed += 1;
    }

    if installed == 0
        || (!staging_dir.join("intent_gate.json").is_file()
            && !staging_dir.join("biencoder.onnx").is_file())
    {
        return Err(AppError::Other(
            "Sermon AI manifest did not install required model artifacts.".into(),
        ));
    }
    Ok(())
}

fn install_zip_manifest_bundle(
    app: &AppHandle,
    client: &reqwest::blocking::Client,
    manifest: &SermonMlManifest,
    zip_url: &str,
    zip_tmp: &Path,
    staging_dir: &Path,
) -> std::result::Result<(), AppError> {
    let mut resp = client
        .get(zip_url)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|e| AppError::Network(format!("Sermon AI download failed: {e}")))?;

    let mut out = File::create(zip_tmp)?;
    std::io::copy(&mut resp, &mut out)?;
    drop(out);

    if let Some(expected) = manifest
        .sha256
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let actual = hex_sha256_file(zip_tmp)?;
        if !actual.eq_ignore_ascii_case(expected) {
            return Err(AppError::Other(format!(
                "Sermon AI checksum mismatch (expected {expected}, got {actual})."
            )));
        }
    }

    let _ = app.emit(
        "local-sermon-ml-progress",
        serde_json::json!({ "status": "extracting", "version": manifest.version }),
    );

    if staging_dir.exists() {
        let _ = std::fs::remove_dir_all(staging_dir);
    }
    std::fs::create_dir_all(staging_dir)?;

    let zip_file = File::open(zip_tmp)?;
    let mut archive = zip::ZipArchive::new(zip_file)
        .map_err(|e| AppError::Other(format!("Invalid Sermon AI archive: {e}")))?;
    let mut extracted = 0_usize;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| AppError::Other(e.to_string()))?;
        if entry.is_dir() {
            continue;
        }
        let Some(enclosed) = entry.enclosed_name() else {
            continue;
        };
        let Some(rel) = map_artifact_zip_path(&enclosed) else {
            continue;
        };
        let dest = staging_dir.join(&rel);
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut f = File::create(&dest)?;
        std::io::copy(&mut entry, &mut f)?;
        extracted += 1;
    }

    if extracted == 0
        || (!staging_dir.join("intent_gate.json").is_file()
            && !staging_dir.join("biencoder.onnx").is_file())
    {
        return Err(AppError::Other(
            "Sermon AI package did not contain expected model artifacts.".into(),
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn download_local_sermon_ml_artifacts(
    app: AppHandle,
    manifest_url: Option<String>,
) -> std::result::Result<LocalSermonMlStatus, AppError> {
    let url = resolve_manifest_url(manifest_url.as_deref());
    tokio::task::spawn_blocking(
        move || -> std::result::Result<LocalSermonMlStatus, AppError> {
            let manifest = fetch_manifest_sync(&url)?;
            if !meets_min_app_version(
                manifest.min_app_version.as_deref(),
                env!("CARGO_PKG_VERSION"),
            ) {
                return Err(AppError::Other(format!(
                    "Sermon AI pack v{} requires Yarda v{} or newer — update Yarda first.",
                    manifest.version,
                    manifest.min_app_version.as_deref().unwrap_or("")
                )));
            }

            let existing_dir = find_artifacts_dir(&app);
            let target_dir = app_ml_artifacts_dir(&app)?;
            let stt_parent = target_dir
                .parent()
                .ok_or_else(|| AppError::Other("Invalid artifacts path".into()))?;
            let zip_tmp = stt_parent.join(format!("ml_artifacts-{}.zip.tmp", std::process::id()));
            let staging_dir =
                stt_parent.join(format!("ml_artifacts.staging-{}", std::process::id()));
            let backup_dir = stt_parent.join(format!("ml_artifacts.bak-{}", std::process::id()));

            let _ = app.emit(
                "local-sermon-ml-progress",
                serde_json::json!({ "status": "downloading", "version": manifest.version }),
            );

            let client = reqwest::blocking::Client::builder()
                .timeout(std::time::Duration::from_secs(600))
                .user_agent("Yarda/0.7 (Sermon ML Downloader)")
                .build()
                .map_err(|e| AppError::Network(e.to_string()))?;

            let dl_res = (|| -> std::result::Result<(), AppError> {
                if !manifest.files.is_empty() {
                    install_incremental_manifest_files(
                        &app,
                        &client,
                        &manifest,
                        existing_dir.as_deref(),
                        &staging_dir,
                    )?;
                } else if let Some(zip_url) = manifest
                    .url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    install_zip_manifest_bundle(
                        &app,
                        &client,
                        &manifest,
                        zip_url,
                        &zip_tmp,
                        &staging_dir,
                    )?;
                } else {
                    return Err(AppError::Other(
                        "Sermon AI manifest contained neither `files` nor `url`.".into(),
                    ));
                }

                std::fs::write(staging_dir.join(ARTIFACTS_VERSION_FILE), &manifest.version)?;

                if let Ok(mut guard) = SERMON_ML_STATE.lock() {
                    *guard = None;
                }
                if backup_dir.exists() {
                    let _ = std::fs::remove_dir_all(&backup_dir);
                }
                if target_dir.exists() {
                    std::fs::rename(&target_dir, &backup_dir)?;
                }
                if let Err(e) = std::fs::rename(&staging_dir, &target_dir) {
                    if backup_dir.exists() {
                        let _ = std::fs::rename(&backup_dir, &target_dir);
                    }
                    return Err(AppError::Io(e));
                }
                if backup_dir.exists() {
                    let _ = std::fs::remove_dir_all(&backup_dir);
                }
                Ok(())
            })();

            let _ = std::fs::remove_file(&zip_tmp);
            if staging_dir.exists() {
                let _ = std::fs::remove_dir_all(&staging_dir);
            }
            dl_res?;

            if let Ok(mut cache) = LATEST_MANIFEST_CACHE.lock() {
                *cache = Some(manifest.clone());
            }
            let _ = app.emit(
                "local-sermon-ml-progress",
                serde_json::json!({ "status": "ready", "version": manifest.version }),
            );
            collect_status_sync(&app)
        },
    )
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn classify_local_sermon_transcript(
    app: AppHandle,
    transcript: String,
    force_ai: Option<bool>,
    cued: Option<bool>,
) -> std::result::Result<LocalSermonClassification, AppError> {
    let clean = transcript.trim().to_string();
    if clean.split_whitespace().count() < 2 {
        return Ok(LocalSermonClassification {
            intent: "none".into(),
            supersedes_previous: false,
            hint_summary: None,
            results: Vec::new(),
        });
    }
    let force = force_ai.unwrap_or(false);
    let has_cue = cued.unwrap_or(false);
    tokio::task::spawn_blocking(
        move || -> std::result::Result<LocalSermonClassification, AppError> {
            ensure_loaded(&app)?;
            let mut guard = SERMON_ML_STATE
                .lock()
                .map_err(|_| AppError::Other("Sermon ML lock poisoned".into()))?;
            let ml = guard
                .as_mut()
                .ok_or_else(|| AppError::Other("Local sermon ML engine unavailable".into()))?;
            Ok(ml.classify(&clean, force, has_cue))
        },
    )
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn soundex_matches_phonetic_bible_variants() {
        assert_eq!(soundex("shepherd"), soundex("shepard"));
        assert_eq!(soundex("habakkuk"), soundex("habakuk"));
    }

    #[test]
    fn f16_conversion_handles_normal_and_zero_values() {
        assert_eq!(f16_to_f32(0x0000), 0.0);
        assert!((f16_to_f32(0x3C00) - 1.0).abs() < 1e-6);
        assert!((f16_to_f32(0xBC00) + 1.0).abs() < 1e-6);
        assert!((f16_to_f32(0x3800) - 0.5).abs() < 1e-6);
    }

    #[test]
    fn bm25_phonetic_index_resolves_modern_synonym_hints() {
        let index = Bm25PhoneticIndex::from_verses(vec![
            VerseMetaEntry {
                book: "1 Corinthians".into(),
                chapter: 13,
                verse: 4,
                end_verse: Some(4),
                text: "Charity suffereth long, and is kind; charity envieth not.".into(),
            },
            VerseMetaEntry {
                book: "Jeremiah".into(),
                chapter: 29,
                verse: 11,
                end_verse: Some(11),
                text: "For I know the thoughts that I think toward you, thoughts of peace, to give you an expected end.".into(),
            },
        ]);
        let hits = index.search("love is patient and kind", 2);
        assert!(!hits.is_empty());
        assert_eq!(hits[0].0.book, "1 Corinthians");

        let hits2 = index.search("plans for future hope and peace", 2);
        assert!(!hits2.is_empty());
        assert_eq!(hits2[0].0.book, "Jeremiah");
    }

    #[test]
    fn real_trained_artifacts_load_and_classify_when_present() {
        let dev_art = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("services")
            .join("sermon-engine")
            .join("ml")
            .join("artifacts");
        if !dev_art.join("intent_gate.json").is_file() {
            return;
        }
        let gate = TfidfIntentGate::from_file(&dev_art.join("intent_gate.json")).unwrap();
        assert!(
            !gate
                .predict("Good morning church please check the microphones and parking lot")
                .should_retrieve
        );
        assert!(
            gate.predict("For God so loved the world that he gave his only son")
                .should_retrieve
        );

        if dev_art
            .join("bi_tokenizer")
            .join("tokenizer.json")
            .is_file()
        {
            let tok = BertWordPieceTokenizer::from_tokenizer_json(
                &dev_art.join("bi_tokenizer").join("tokenizer.json"),
            )
            .unwrap();
            let (ids, mask) = tok.encode("For God so loved the world!", 32);
            assert_eq!(ids.first().copied(), Some(101));
            assert_eq!(ids.last().copied(), Some(102));
            assert_eq!(ids.len(), mask.len());
        }
        if dev_art.join("verse_embeddings.npz").is_file() {
            let (r, c, vecs) = read_f16_npz(&dev_art.join("verse_embeddings.npz")).unwrap();
            assert_eq!(r, 62204);
            assert_eq!(c, 384);
            assert_eq!(vecs.len(), r * c);
        }

        // End-to-end check with ONNX Runtime when present on this machine: verify casual
        // Deepgram sermon chatter is suppressed while real quotes/paraphrases succeed.
        let home_ort = std::env::var("HOME")
            .ok()
            .map(|h| {
                PathBuf::from(h)
                    .join("Library/Application Support/com.yarda.app/stt/moonshine/libonnxruntime.1.23.2.dylib")
            })
            .filter(|p| p.is_file());
        if let Some(ort) = home_ort {
            if let Ok(mut ml) = load_sermon_ml_from_dir(&dev_art, Some(&ort)) {
                let raw = std::fs::read_to_string(dev_art.join("calibration.json")).unwrap();
                let cal: CalibrationJson = serde_json::from_str(&raw).unwrap();
                if !cal.use_reranker {
                    assert!(ml.reranker.is_none(), "calibration.json turns it off");
                }
                for casual in [
                    "Next slide. sister Colin's wedding ceremony Next slide. Brother Polly's church close meeting.",
                    "And then, sister Ezekiel, we've discussed all this in details.",
                    "The meaning of that unwritten stone. The rock below the rock.",
                    "And the brother came up and said, Elijah is gonna speak tonight.",
                    "I mean, is about a wedding The bride is not ready.",
                    "Brother Brown said, that was me watching eastward Did you follow me, say amen?",
                ] {
                    let res = ml.classify(casual, false, false);
                    assert!(
                        res.results.is_empty(),
                        "expected no false detection for '{casual}', got {:?}",
                        res.results
                    );
                }

                let tim = ml.classify(
                    "God has not given us the spirit of fear, but of power and of love and of a sound mind.",
                    false,
                    false,
                );
                assert_eq!(
                    tim.results.first().map(|h| h.book.as_str()),
                    Some("2 Timothy")
                );
                assert_eq!(
                    tim.results.first().map(|h| h.confidence.as_str()),
                    Some("match")
                );

                let isa = ml.classify("By his stripes we are healed", false, true);
                assert_eq!(isa.results.first().map(|h| h.book.as_str()), Some("Isaiah"));
                assert_eq!(
                    isa.results.first().map(|h| h.confidence.as_str()),
                    Some("match")
                );

                let hab = ml.classify(
                    "Remember when the Lord tells you to write the vision down clearly so anyone reading it can run with it.",
                    false,
                    true,
                );
                assert_eq!(
                    hab.results.first().map(|h| h.book.as_str()),
                    Some("Habakkuk")
                );
            }
        }
    }

    #[test]
    fn manifest_version_and_zip_path_validation() {
        assert!(is_newer_version("2026.12.2", Some("2026.12.1")));
        assert!(!is_newer_version("2026.12.1", Some("2026.12.1")));
        assert!(!is_newer_version("2026.12.0", Some("2026.12.1")));
        assert!(is_newer_version("0.2.0", None));
        assert!(meets_min_app_version(Some("0.7.6"), "0.7.6"));
        assert!(!meets_min_app_version(Some("0.8.0"), "0.7.6"));

        assert_eq!(
            map_artifact_zip_path(Path::new("ml_artifacts/intent_gate.json")),
            Some(PathBuf::from("intent_gate.json"))
        );
        assert_eq!(
            map_artifact_zip_path(Path::new("artifacts/bi_tokenizer/tokenizer.json")),
            Some(PathBuf::from("bi_tokenizer").join("tokenizer.json"))
        );
        assert_eq!(
            map_artifact_zip_path(Path::new("rr_tokenizer/tokenizer.json")),
            Some(PathBuf::from("rr_tokenizer").join("tokenizer.json"))
        );
        assert_eq!(
            map_artifact_zip_path(Path::new("ml_artifacts/unexpected.sh")),
            None
        );
        assert_eq!(map_artifact_zip_path(Path::new("../outside.txt")), None);

        let tmp = std::env::temp_dir().join(format!("yarda_delta_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(tmp.join("calibration.json"), b"same-content").unwrap();
        let cal_hash = hex_sha256_file(&tmp.join("calibration.json")).unwrap();

        let mut files = HashMap::new();
        files.insert(
            "calibration.json".into(),
            SermonMlManifestFile {
                url: "https://example.com/calibration.json.gz".into(),
                sha256: cal_hash,
                gzip_sha256: None,
                compressed_bytes: 120,
                raw_bytes: 12,
                gzip: true,
            },
        );
        files.insert(
            "intent_gate.json".into(),
            SermonMlManifestFile {
                url: "https://example.com/intent_gate.json.gz".into(),
                sha256: "deadbeef".into(),
                gzip_sha256: None,
                compressed_bytes: 1_200_000,
                raw_bytes: 3_200_000,
                gzip: true,
            },
        );
        let manifest = SermonMlManifest {
            version: "2026.12.2".into(),
            url: None,
            sha256: None,
            approx_mb: Some(67),
            min_app_version: None,
            release_notes: None,
            files,
        };
        assert_eq!(
            compute_manifest_delta_bytes(&manifest, Some(&tmp)),
            1_200_000
        );
        assert_eq!(delta_bytes_to_approx_mb(1_200_000, Some(67)), Some(2));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn the_reranker_is_off_unless_calibration_turns_it_on() {
        let parse = |raw| serde_json::from_str::<CalibrationJson>(raw).unwrap();
        assert!(!parse("{}").use_reranker);
        assert!(!parse(r#"{"use_reranker": false}"#).use_reranker);
        assert!(parse(r#"{"use_reranker": true}"#).use_reranker);
    }

    #[test]
    fn classify_runs_retrieval_without_cue_words_and_blocks_logistics() {
        let index = Bm25PhoneticIndex::from_verses(vec![VerseMetaEntry {
            book: "1 Corinthians".into(),
            chapter: 13,
            verse: 4,
            end_verse: Some(4),
            text: "Charity suffereth long, and is kind; charity envieth not.".into(),
        }]);
        let mut ml = LoadedSermonMl {
            artifacts_dir: PathBuf::new(),
            intent_gate: None,
            bm25: Some(index),
            tokenizer: None,
            biencoder: None,
            rr_tokenizer: None,
            reranker: None,
            verse_vecs: Vec::new(),
            emb_rows: 0,
            emb_cols: 0,
            verse_meta: Vec::new(),
            match_threshold: 0.65,
            related_threshold: 0.45,
            use_cls_pooling: false,
        };

        let hit = ml.classify("Charity suffereth long and envieth not", false, false);
        assert_eq!(hit.results.len(), 1);
        assert_eq!(hit.results[0].book, "1 Corinthians");
        assert_eq!(hit.results[0].confidence, "match");

        let logistics = ml.classify(
            "Good morning church please check the microphones in the parking lot",
            false,
            false,
        );
        assert_eq!(logistics.intent, "none");
        assert!(logistics.results.is_empty());

        let stage_chatter = ml.classify(
            "Next slide. Brother Brown said, that was me watching eastward Did you follow me, say amen?",
            false,
            false,
        );
        assert_eq!(stage_chatter.intent, "none");
        assert!(stage_chatter.results.is_empty());
    }
}
