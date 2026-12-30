//! Forgiving verse search: the pieces `Database::search_fts` uses to rank exact
//! phrases first and to find a verse that was misquoted or misspelled.

use crate::songs::store::{damerau_levenshtein_chars, FuzzyScratch};
use std::collections::HashMap;

/// Fewer exact results than this and close matches are offered as well.
pub const FEW_RESULTS: usize = 3;
/// Most close matches worth showing.
pub const CLOSE_LIMIT: usize = 8;
/// How many verses are read and re-ranked to find the closest ones.
pub const CLOSE_CANDIDATES: u32 = 300;
/// Share of the query's weight a verse must contain to count as close.
const MIN_COVERAGE: f64 = 0.55;

/// Lowercase alphanumeric runs, as the FTS tokenizer sees them.
pub fn tokens(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|p| !p.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// The words as one exact phrase; the last may be unfinished.
pub fn phrase_query(words: &[String], whole_word: bool) -> Option<String> {
    let suffix = if whole_word { "" } else { " *" };
    (words.len() > 1).then(|| format!("\"{}\"{suffix}", words.join(" ")))
}

/// The words in any order with at most a few others between them.
pub fn near_query(words: &[String], whole_word: bool) -> Option<String> {
    let suffix = if whole_word { "" } else { " *" };
    let mut unique: Vec<&String> = Vec::new();
    for w in words {
        if !unique.contains(&w) {
            unique.push(w);
        }
    }
    let last = unique.len().checked_sub(1).filter(|&n| n > 0)?;
    let parts: Vec<String> = unique
        .iter()
        .enumerate()
        .map(|(i, w)| format!("\"{w}\"{}", if i == last { suffix } else { "" }))
        .collect();
    Some(format!("NEAR({}, 3)", parts.join(" ")))
}

/// Every word of one Bible, with how often it occurs.
#[derive(Default)]
pub struct Vocabulary(HashMap<String, u32>);

impl Vocabulary {
    pub fn add_text(&mut self, text: &str) {
        for t in tokens(text) {
            *self.0.entry(t).or_insert(0) += 1;
        }
    }

    fn count(&self, term: &Term) -> u32 {
        if term.prefix {
            self.0
                .iter()
                .filter(|(w, _)| w.starts_with(&term.text))
                .map(|(_, n)| n)
                .sum()
        } else {
            self.0.get(&term.text).copied().unwrap_or(0)
        }
    }

    fn total(&self) -> u32 {
        self.0.values().sum()
    }

    fn knows(&self, word: &str) -> bool {
        self.0.contains_key(word) || self.0.keys().any(|w| w.starts_with(word))
    }
}

/// British and American spellings of a word share a key: saviour/savior, baptise/baptize.
fn spelling_key(word: &str) -> String {
    word.replace("our", "or")
        .replace("is", "iz")
        .replace("ll", "l")
}

/// Replace words this Bible does not have with its spelling of them. `others` are the
/// other installed Bibles: a word they use ("charity") is another translation's wording,
/// not a typo, so only its spelling may change. None when nothing needed correcting.
pub fn correct(
    words: &[String],
    bible: &Vocabulary,
    others: &[&Vocabulary],
) -> Option<Vec<String>> {
    let mut changed = false;
    let mut scratch = FuzzyScratch::default();
    let out = words
        .iter()
        .map(|word| {
            let len = word.chars().count();
            if len < 4 || bible.knows(word) {
                return word.clone();
            }
            let key = spelling_key(word);
            let real_word = others.iter().any(|v| v.0.contains_key(word));
            let max = if len >= 9 { 2 } else { 1 };
            let chars: Vec<char> = word.chars().collect();
            let best = bible
                .0
                .iter()
                .filter_map(|(w, n)| {
                    if spelling_key(w) == key {
                        return Some((0, std::cmp::Reverse(*n), w));
                    }
                    if real_word || !w.starts_with(chars[0]) {
                        return None;
                    }
                    let wc: Vec<char> = w.chars().collect();
                    let d = damerau_levenshtein_chars(&chars, &wc, max, &mut scratch);
                    (d <= max).then_some((d, std::cmp::Reverse(*n), w))
                })
                .min();
            match best {
                Some((_, _, w)) => {
                    changed = true;
                    w.clone()
                }
                None => word.clone(),
            }
        })
        .collect();
    changed.then_some(out)
}

/// A query word reduced to what its forms share, so "loves" also finds "loved".
#[derive(Debug, Clone, PartialEq)]
pub struct Term {
    text: String,
    prefix: bool,
}

impl Term {
    fn new(word: &str) -> Self {
        let mut text = word.to_string();
        if word.is_ascii() && word.len() >= 5 {
            for end in ["eth", "est", "ing", "ed", "es", "s"] {
                if let Some(stem) = word.strip_suffix(end) {
                    let keep = end == "s" && ["s", "u", "i"].iter().any(|c| stem.ends_with(c));
                    if stem.len() >= 3 && !keep {
                        text = stem.to_string();
                        break;
                    }
                }
            }
        }
        if text == word && word.len() >= 4 {
            if let Some(stem) = word.strip_suffix('e') {
                text = stem.to_string();
            }
        }
        let prefix = word.chars().count() > 3;
        Self { text, prefix }
    }

    fn matches(&self, word: &str) -> bool {
        if self.prefix {
            word.starts_with(&self.text)
        } else {
            word == self.text
        }
    }
}

/// A misremembered quote: its words weighted by rarity, so "truth" and "free" decide
/// which verse is meant rather than "the" and "you".
pub struct LooseQuery {
    terms: Vec<(Term, f64)>,
}

impl LooseQuery {
    /// `bibles` are all installed ones. A word counts as common if any of them uses it a
    /// lot: "shall" is rare in modern Bibles, yet says little about which verse is meant.
    pub fn new(words: &[String], bibles: &[&Vocabulary]) -> Self {
        let totals: Vec<f64> = bibles.iter().map(|b| f64::from(b.total().max(1))).collect();
        let mut terms: Vec<(Term, Option<f64>)> = Vec::new();
        for w in words {
            let term = Term::new(w);
            let weight = bibles
                .iter()
                .zip(&totals)
                .map(|(b, total)| (b.count(&term), total))
                .filter(|(n, _)| *n > 0)
                .map(|(n, total)| (total / f64::from(n)).ln().max(0.1))
                .min_by(f64::total_cmp);
            terms.push((term, weight));
        }
        // A word no Bible uses still counts against a match, as an average word.
        let known: Vec<f64> = terms.iter().filter_map(|t| t.1).collect();
        let average = known.iter().sum::<f64>() / known.len().max(1) as f64;
        Self {
            terms: terms
                .into_iter()
                .map(|(t, w)| (t, w.unwrap_or(average)))
                .collect(),
        }
    }

    /// Any of the few most telling words.
    pub fn fts(&self) -> Option<String> {
        let mut by_weight: Vec<&(Term, f64)> = Vec::new();
        for t in &self.terms {
            if !by_weight.iter().any(|b| b.0 == t.0) {
                by_weight.push(t);
            }
        }
        by_weight.sort_by(|a, b| b.1.total_cmp(&a.1));
        let parts: Vec<String> = by_weight
            .iter()
            .take(5)
            .map(|(t, _)| format!("\"{}\"{}", t.text, if t.prefix { " *" } else { "" }))
            .collect();
        (!parts.is_empty()).then(|| parts.join(" OR "))
    }

    /// How close a verse is, or None when it shares too little with the query.
    pub fn score(&self, verse: &str) -> Option<f64> {
        let words = tokens(verse);
        let total: f64 = self.terms.iter().map(|t| t.1).sum();
        let found: f64 = self
            .terms
            .iter()
            .filter(|(t, _)| words.iter().any(|w| t.matches(w)))
            .map(|t| t.1)
            .sum();
        let coverage = found / total;
        if coverage.is_nan() || coverage < MIN_COVERAGE {
            return None;
        }
        // Longest run of query words the verse has in the same order.
        let mut row = vec![0usize; words.len() + 1];
        for (t, _) in &self.terms {
            let mut diagonal = 0;
            for (j, w) in words.iter().enumerate() {
                let above = row[j + 1];
                row[j + 1] = if t.matches(w) {
                    diagonal + 1
                } else {
                    above.max(row[j])
                };
                diagonal = above;
            }
        }
        let ordered = row[words.len()] as f64 / self.terms.len() as f64;
        // A long verse contains more words by chance.
        Some(coverage + 0.5 * ordered - 0.1 * (words.len() as f64).ln())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vocab(text: &str) -> Vocabulary {
        let mut v = Vocabulary::default();
        v.add_text(text);
        v
    }

    #[test]
    fn corrects_typos_and_spelling_but_not_another_translations_words() {
        let bible = vocab("the LORD is my shepherd a Saviour a sweet savour savour with clarity");
        let other = vocab("faith hope charity");
        let fix = |q: &str| correct(&tokens(q), &bible, &[&other]).map(|w| w.join(" "));
        assert_eq!(fix("my sheperd").as_deref(), Some("my shepherd"));
        // The British spelling beats a more frequent word that is just as near.
        assert_eq!(fix("savior").as_deref(), Some("saviour"));
        assert_eq!(fix("charity"), None);
        assert_eq!(fix("the lord is my sheph"), None, "still being typed");
    }

    #[test]
    fn near_query_drops_repeated_words() {
        assert_eq!(near_query(&tokens("holy holy"), false), None);
        assert_eq!(
            near_query(&tokens("god is love"), false).as_deref(),
            Some("NEAR(\"god\" \"is\" \"love\" *, 3)")
        );
    }
}
