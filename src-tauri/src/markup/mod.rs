pub mod gbf;
pub mod osis;
pub mod thml;
pub mod xml_text;

use crate::sword::conf::MarkupType;
use crate::types::TextSpan;

/// A verse's text, plus what was wrong with its markup if part of it had to be skipped.
#[derive(Default)]
pub struct Parsed {
    pub spans: Vec<TextSpan>,
    pub warning: Option<String>,
}

/// Dispatch to the appropriate parser based on the module's declared markup type.
/// Returns a structured list of text spans (not raw HTML).
pub fn parse(raw: &str, markup: &MarkupType) -> Parsed {
    if raw.trim().is_empty() {
        return Parsed::default();
    }
    match markup {
        MarkupType::Osis => osis::parse(raw),
        MarkupType::Gbf => Parsed {
            spans: gbf::parse(raw),
            warning: None,
        },
        MarkupType::ThMl => thml::parse(raw),
        MarkupType::Plain => Parsed {
            spans: vec![TextSpan::plain(raw.trim())],
            warning: None,
        },
    }
}
