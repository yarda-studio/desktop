use super::super::import::{parse_label, parse_plain_text};
use super::super::model::Song;
use super::file_stem;
use crate::slides::pptx::import_pptx_bytes;
use crate::types::{AppError, Result};
use std::path::Path;

pub fn parse_pptx(path: &Path) -> Result<Vec<Song>> {
    let bytes = std::fs::read(path)?;
    let stem = file_stem(path);
    parse_pptx_bytes(&stem, &bytes)
}

pub fn parse_pptx_bytes(stem: &str, bytes: &[u8]) -> Result<Vec<Song>> {
    let doc = import_pptx_bytes(stem, bytes)?;
    let mut slide_blocks: Vec<String> = Vec::new();

    for page in &doc.pages {
        let mut text_elems: Vec<_> = page
            .elements
            .iter()
            .filter(|e| e.kind == "text" && !e.text.trim().is_empty())
            .collect();
        text_elems.sort_by(|a, b| {
            a.y.partial_cmp(&b.y)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal))
        });

        let mut lines: Vec<String> = Vec::new();
        for el in text_elems {
            let trimmed = el.text.trim();
            // Skip PowerPoint footer slide numbers (e.g. "1", "2") near the bottom edge.
            if el.y >= 82.0 && trimmed.len() <= 3 && trimmed.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            lines.push(trimmed.to_string());
        }
        let block = lines.join("\n").trim().to_string();
        if !block.is_empty() {
            slide_blocks.push(block);
        }
    }

    if slide_blocks.is_empty() {
        return Err(AppError::Other(
            "No text found in PowerPoint slides.".into(),
        ));
    }

    let mut fallback_title = stem.trim().to_string();
    let mut extra_author = String::new();
    let mut extra_copyright = String::new();

    // Detect an explicit title slide (1-2 short lines, not a section header, followed by multi-line lyrics).
    if slide_blocks.len() >= 2 {
        let first_lines: Vec<&str> = slide_blocks[0]
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect();
        let second_line_count = slide_blocks[1]
            .lines()
            .filter(|l| !l.trim().is_empty())
            .count();
        let first_is_header = first_lines
            .first()
            .is_some_and(|l| parse_label(l).is_some());
        if !first_is_header
            && !first_lines.is_empty()
            && first_lines.len() <= 2
            && first_lines.iter().all(|l| l.chars().count() <= 80)
            && second_line_count >= 2
        {
            fallback_title = first_lines[0].to_string();
            if let Some(sub) = first_lines.get(1) {
                if sub.starts_with('©') || sub.to_lowercase().starts_with("copyright") {
                    extra_copyright = (*sub).to_string();
                } else {
                    extra_author = (*sub).to_string();
                }
            }
            slide_blocks.remove(0);
        }
    }

    let joined = slide_blocks.join("\n\n");
    let mut song = parse_plain_text(&joined, &fallback_title);
    if song.sections.is_empty() {
        return Err(AppError::Other(
            "No lyrics found in PowerPoint slides.".into(),
        ));
    }
    if song.title.trim().is_empty() {
        song.title = if fallback_title.is_empty() {
            "Imported Song".into()
        } else {
            fallback_title
        };
    }
    if song.author.is_empty() && !extra_author.is_empty() {
        song.author = extra_author;
    }
    if song.copyright.is_empty() && !extra_copyright.is_empty() {
        song.copyright = extra_copyright;
    }

    Ok(vec![song])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn make_pptx(slides: &[&str]) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buf);
            let opt = SimpleFileOptions::default();

            let mut sld_ids = String::new();
            let mut rels = String::new();
            for (i, _) in slides.iter().enumerate() {
                let n = i + 1;
                sld_ids.push_str(&format!(r#"<p:sldId id="{}" r:id="rId{n}"/>"#, 255 + n));
                rels.push_str(&format!(
                    r#"<Relationship Id="rId{n}" Target="slides/slide{n}.xml"/>"#
                ));
            }

            zip.start_file("ppt/presentation.xml", opt).unwrap();
            zip.write_all(
                format!(
                    r#"<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>{sld_ids}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>"#
                )
                .as_bytes(),
            )
            .unwrap();

            zip.start_file("ppt/_rels/presentation.xml.rels", opt)
                .unwrap();
            zip.write_all(
                format!(
                    r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rels}</Relationships>"#
                )
                .as_bytes(),
            )
            .unwrap();

            for (i, body) in slides.iter().enumerate() {
                let n = i + 1;
                zip.start_file(format!("ppt/slides/slide{n}.xml"), opt)
                    .unwrap();
                zip.write_all(body.as_bytes()).unwrap();
            }

            zip.finish().unwrap();
        }
        buf.into_inner()
    }

    fn slide_xml(paragraphs: &[&str]) -> String {
        let ps: String = paragraphs
            .iter()
            .map(|p| format!("<a:p><a:r><a:t>{p}</a:t></a:r></a:p>"))
            .collect();
        format!(
            r#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody>{ps}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#
        )
    }

    #[test]
    fn imports_song_from_pptx_with_title_slide_and_repeated_chorus() {
        let s1 = slide_xml(&["Great Is Thy Faithfulness", "Thomas Chisholm"]);
        let s2 = slide_xml(&["Verse 1", "Great is Thy faithfulness, O God my Father"]);
        let s3 = slide_xml(&["Chorus", "Great is Thy faithfulness! Morning by morning"]);
        let s4 = slide_xml(&["Verse 2", "Summer and winter and springtime and harvest"]);
        let s5 = slide_xml(&["Chorus", "Great is Thy faithfulness! Morning by morning"]);
        let bytes = make_pptx(&[&s1, &s2, &s3, &s4, &s5]);

        let songs = parse_pptx_bytes("deck", &bytes).unwrap();
        assert_eq!(songs.len(), 1);
        let song = &songs[0];
        assert_eq!(song.title, "Great Is Thy Faithfulness");
        assert_eq!(song.author, "Thomas Chisholm");
        assert_eq!(song.sections.len(), 3);
        assert_eq!(song.arrangement, vec!["v1", "c", "v2", "c"]);
    }
}
