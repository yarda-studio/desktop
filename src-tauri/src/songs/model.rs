use serde::{Deserialize, Serialize};

/// One labelled block of lyrics (a verse, the chorus, …). `key` is a short stable
/// id ("v1", "c", "b") that the song's arrangement refers to, so a chorus is
/// stored once and played wherever the arrangement lists it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SongSection {
    pub key: String,
    pub label: String,
    pub lyrics: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Song {
    /// `None` until the song has been saved once.
    pub id: Option<i64>,
    pub title: String,
    pub author: String,
    pub copyright: String,
    pub ccli_number: String,
    pub key: String,
    pub tempo: String,
    pub tags: Vec<String>,
    pub notes: String,
    /// Section keys in playing order. Empty means "sections in stored order".
    pub arrangement: Vec<String>,
    pub favourite: bool,
    pub sections: Vec<SongSection>,
    pub updated_at: i64,
    /// Personal cloud sync identity (`None` until assigned or for team songs).
    pub sync_uuid: Option<String>,
    /// Owning organization id when cached from Team Shared Library (`None` for personal songs).
    pub org_id: Option<String>,
    /// Remote `org_resources.id` when cached from Team Shared Library.
    pub remote_id: Option<String>,
    /// Remote `org_resources.version` for optimistic concurrency.
    pub remote_version: i64,
    /// Global catalog hymn id if copied from `yarda-studio/hymns`.
    pub source_hymn_id: Option<String>,
    /// Global catalog hymn hash if copied from `yarda-studio/hymns`.
    pub source_hymn_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SongSummary {
    pub id: i64,
    pub title: String,
    pub author: String,
    pub copyright: String,
    pub ccli_number: String,
    pub tags: Vec<String>,
    pub favourite: bool,
    pub updated_at: i64,
    pub org_id: Option<String>,
    pub remote_id: Option<String>,
    pub remote_version: i64,
    pub source_hymn_id: Option<String>,
    pub source_hymn_hash: Option<String>,
    /// How well it matched the search: 1 exact phrase, 2 repeated phrase,
    /// 3 all words, 4 typos; 0 when not searching.
    pub match_rank: u8,
    /// Lyrics of a search result, so the UI can show the line that matched.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub match_sections: Vec<SongSection>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct RemoteTeamSong {
    pub remote_id: String,
    pub title: String,
    pub version: i64,
    pub data: serde_json::Value,
    pub updated_at: i64,
}

impl Default for RemoteTeamSong {
    fn default() -> Self {
        Self {
            remote_id: String::new(),
            title: String::new(),
            version: 1,
            data: serde_json::Value::Null,
            updated_at: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportSummary {
    pub imported: Vec<SongSummary>,
    /// Titles skipped because the library already has that song.
    pub skipped: Vec<String>,
}
