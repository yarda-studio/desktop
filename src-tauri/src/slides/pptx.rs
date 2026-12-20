//! PowerPoint (`.pptx`) deck importer built with `zip` + `quick-xml`.
//!
//! Reads `ppt/presentation.xml`, slide relationships, per-slide XML shapes
//! (`p:sp` text frames and `p:pic` embedded images), and normalizes coordinates
//! into Yarda's percentage-based `SlideDoc` (`freeform`).

use super::model::{SlideDoc, SlideElement, SlidePage};
use crate::types::{AppError, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::HashMap;
use std::io::{Cursor, Read};
use std::path::Path;
use zip::ZipArchive;

const MAX_PPTX_BYTES: u64 = 128 * 1024 * 1024;
const MAX_ENTRY_BYTES: u64 = 24 * 1024 * 1024;
const MAX_SLIDES: usize = 200;
const DEFAULT_SLIDE_CX: f64 = 12_192_000.0; // 16:9 EMU
const DEFAULT_SLIDE_CY: f64 = 6_858_000.0;

fn read_zip_bytes<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Option<Vec<u8>> {
    let mut entry = archive.by_name(name).ok()?;
    if entry.size() > MAX_ENTRY_BYTES {
        return None;
    }
    let mut buf = Vec::with_capacity(entry.size() as usize);
    entry.read_to_end(&mut buf).ok()?;
    Some(buf)
}

fn read_zip_string<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Option<String> {
    let bytes = read_zip_bytes(archive, name)?;
    String::from_utf8(bytes).ok()
}

fn attr_val(e: &BytesStart<'_>, keys: &[&str]) -> Option<String> {
    for attr in e.attributes().flatten() {
        let k = std::str::from_utf8(attr.key.as_ref()).ok()?;
        let local = k.rsplit(':').next().unwrap_or(k);
        if keys
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(local))
        {
            return attr
                .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                .ok()
                .map(|s| s.into_owned());
        }
    }
    None
}

fn normalize_zip_rel(base_dir: &str, target: &str) -> String {
    let clean = target.trim_start_matches('/');
    let mut parts: Vec<&str> = if target.starts_with('/') {
        Vec::new()
    } else {
        base_dir.split('/').filter(|s| !s.is_empty()).collect()
    };
    for seg in clean.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                let _ = parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

fn parse_rels(xml: &str, base_dir: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    while let Ok(ev) = reader.read_event_into(&mut buf) {
        match ev {
            Event::Start(e) | Event::Empty(e)
                if e.local_name()
                    .as_ref()
                    .eq_ignore_ascii_case(b"Relationship") =>
            {
                if let (Some(id), Some(target)) = (attr_val(&e, &["Id"]), attr_val(&e, &["Target"]))
                {
                    map.insert(id, normalize_zip_rel(base_dir, &target));
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    map
}

fn parse_presentation(xml: &str) -> ((f64, f64), Vec<String>) {
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut cx = DEFAULT_SLIDE_CX;
    let mut cy = DEFAULT_SLIDE_CY;
    let mut rel_ids = Vec::new();

    while let Ok(ev) = reader.read_event_into(&mut buf) {
        match ev {
            Event::Start(e) | Event::Empty(e) => {
                let local = e.local_name();
                if local.as_ref() == b"sldSz" {
                    if let Some(w) = attr_val(&e, &["cx"]).and_then(|v| v.parse::<f64>().ok()) {
                        if w > 0.0 {
                            cx = w;
                        }
                    }
                    if let Some(h) = attr_val(&e, &["cy"]).and_then(|v| v.parse::<f64>().ok()) {
                        if h > 0.0 {
                            cy = h;
                        }
                    }
                } else if local.as_ref() == b"sldId" {
                    if let Some(rid) = attr_val(&e, &["id", "r:id"]) {
                        rel_ids.push(rid);
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    ((cx, cy), rel_ids)
}

fn mime_for_media(path: &str) -> Option<&'static str> {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".png") {
        Some("image/png")
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        Some("image/jpeg")
    } else if lower.ends_with(".webp") {
        Some("image/webp")
    } else if lower.ends_with(".gif") {
        Some("image/gif")
    } else {
        None
    }
}

fn is_hex6(s: &str) -> bool {
    s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn parse_rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let h = hex.trim().strip_prefix('#')?;
    if !is_hex6(h) {
        return None;
    }
    let r = u8::from_str_radix(&h[0..2], 16).ok()?;
    let g = u8::from_str_radix(&h[2..4], 16).ok()?;
    let b = u8::from_str_radix(&h[4..6], 16).ok()?;
    Some((r, g, b))
}

fn relative_luminance(hex: &str) -> Option<f64> {
    let (r, g, b) = parse_rgb(hex)?;
    let lin = |c: u8| -> f64 {
        let v = c as f64 / 255.0;
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    Some(0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b))
}

fn contrast_ratio(a: &str, b: &str) -> Option<f64> {
    let la = relative_luminance(a)?;
    let lb = relative_luminance(b)?;
    Some((la.max(lb) + 0.05) / (la.min(lb) + 0.05))
}

/// Pick `#ffffff` on dark backgrounds or `#000000` on light backgrounds when no
/// explicit text color is given or when the given color has insufficient contrast.
pub(crate) fn pick_contrast_text(bg_hex: &str, candidate: Option<&str>) -> String {
    let Some(bg_lum) = relative_luminance(bg_hex) else {
        return candidate.unwrap_or("#ffffff").to_string();
    };
    let auto = if bg_lum > 0.179 { "#000000" } else { "#ffffff" };
    match candidate {
        Some(c) => match contrast_ratio(c, bg_hex) {
            Some(ratio) if ratio >= 2.5 => c.to_string(),
            Some(_) => auto.to_string(),
            None => auto.to_string(),
        },
        None => auto.to_string(),
    }
}

fn parse_theme_colors(xml: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut in_scheme = false;
    let mut current_slot: Option<String> = None;

    while let Ok(ev) = reader.read_event_into(&mut buf) {
        match ev {
            Event::Start(e) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_string();
                if local == "clrScheme" {
                    in_scheme = true;
                } else if in_scheme && current_slot.is_none() {
                    current_slot = Some(local);
                } else if in_scheme
                    && current_slot.is_some()
                    && (local == "srgbClr" || local == "sysClr")
                {
                    let val = attr_val(&e, &["lastClr"]).or_else(|| attr_val(&e, &["val"]));
                    if let (Some(slot), Some(hex)) = (current_slot.as_ref(), val) {
                        if is_hex6(&hex) {
                            map.insert(
                                slot.to_ascii_lowercase(),
                                format!("#{}", hex.to_ascii_lowercase()),
                            );
                        }
                    }
                }
            }
            Event::Empty(e) if in_scheme && current_slot.is_some() => {
                let local = e.local_name();
                if local.as_ref() == b"srgbClr" || local.as_ref() == b"sysClr" {
                    let val = attr_val(&e, &["lastClr"]).or_else(|| attr_val(&e, &["val"]));
                    if let (Some(slot), Some(hex)) = (current_slot.as_ref(), val) {
                        if is_hex6(&hex) {
                            map.insert(
                                slot.to_ascii_lowercase(),
                                format!("#{}", hex.to_ascii_lowercase()),
                            );
                        }
                    }
                }
            }
            Event::End(e) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_string();
                if local == "clrScheme" {
                    in_scheme = false;
                    current_slot = None;
                } else if current_slot.as_deref() == Some(local.as_str()) {
                    current_slot = None;
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    map
}

fn resolve_scheme_color(val: &str, theme_colors: &HashMap<String, String>) -> Option<String> {
    let lower = val.to_ascii_lowercase();
    let key = match lower.as_str() {
        "tx1" => "dk1",
        "bg1" => "lt1",
        "tx2" => "dk2",
        "bg2" => "lt2",
        other => other,
    };
    if let Some(hex) = theme_colors.get(key) {
        return Some(hex.clone());
    }
    match key {
        "dk1" | "dk2" => Some("#000000".into()),
        "lt1" | "lt2" => Some("#ffffff".into()),
        _ => None,
    }
}

#[derive(Default)]
struct ParsedShape {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    has_box: bool,
    paragraphs: Vec<String>,
    cur_para: String,
    font_size_pt: Option<f64>,
    color_hex: Option<String>,
    bold: Option<bool>,
    align: Option<String>,
}

fn parse_slide_xml<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    slide_xml: &str,
    slide_rels: &HashMap<String, String>,
    theme_colors: &HashMap<String, String>,
    (slide_cx, slide_cy): (f64, f64),
    page_idx: usize,
) -> SlidePage {
    let mut reader = Reader::from_str(slide_xml);
    let mut buf = Vec::new();
    let mut background = "theme".to_string();
    let mut elements: Vec<SlideElement> = Vec::new();

    let mut in_bg = false;
    let mut in_sp = false;
    let mut in_pic = false;
    let mut in_xfrm = false;
    let mut in_p = false;
    let mut in_t = false;
    let mut in_rpr = false;
    let mut pic_r_id: Option<String> = None;
    let mut cur = ParsedShape::default();
    let mut elem_seq = 0usize;

    let next_id = |seq: &mut usize| -> String {
        *seq += 1;
        format!("pptx-{}-{}", page_idx + 1, *seq)
    };

    while let Ok(ev) = reader.read_event_into(&mut buf) {
        match ev {
            Event::Start(e) => {
                let local = e.local_name();
                match local.as_ref() {
                    b"bg" => in_bg = true,
                    b"sp" if !in_sp && !in_pic => {
                        in_sp = true;
                        cur = ParsedShape::default();
                    }
                    b"pic" if !in_sp && !in_pic => {
                        in_pic = true;
                        pic_r_id = None;
                        cur = ParsedShape::default();
                    }
                    b"xfrm" if (in_sp || in_pic) => in_xfrm = true,
                    b"off" if in_xfrm => {
                        if let (Some(x), Some(y)) = (
                            attr_val(&e, &["x"]).and_then(|v| v.parse::<f64>().ok()),
                            attr_val(&e, &["y"]).and_then(|v| v.parse::<f64>().ok()),
                        ) {
                            cur.x = (x / slide_cx * 100.0).clamp(0.0, 96.0);
                            cur.y = (y / slide_cy * 100.0).clamp(0.0, 96.0);
                            cur.has_box = true;
                        }
                    }
                    b"ext" if in_xfrm => {
                        if let (Some(w), Some(h)) = (
                            attr_val(&e, &["cx"]).and_then(|v| v.parse::<f64>().ok()),
                            attr_val(&e, &["cy"]).and_then(|v| v.parse::<f64>().ok()),
                        ) {
                            cur.w = (w / slide_cx * 100.0).clamp(4.0, 100.0);
                            cur.h = (h / slide_cy * 100.0).clamp(4.0, 100.0);
                            cur.has_box = true;
                        }
                    }
                    b"p" if in_sp => {
                        in_p = true;
                        cur.cur_para.clear();
                    }
                    b"pPr" if in_sp && in_p => {
                        if cur.align.is_none() {
                            if let Some(a) = attr_val(&e, &["algn"]) {
                                cur.align = Some(match a.as_str() {
                                    "l" => "left".into(),
                                    "r" => "right".into(),
                                    _ => "center".into(),
                                });
                            }
                        }
                    }
                    b"rPr" if in_sp => {
                        in_rpr = true;
                        if cur.font_size_pt.is_none() {
                            if let Some(sz) =
                                attr_val(&e, &["sz"]).and_then(|v| v.parse::<f64>().ok())
                            {
                                // PowerPoint `sz` is hundredths of a point; scale ~1.5x for 1080p readability.
                                cur.font_size_pt = Some((sz / 100.0 * 1.5).clamp(20.0, 160.0));
                            }
                        }
                        if cur.bold.is_none() {
                            if let Some(b) = attr_val(&e, &["b"]) {
                                cur.bold = Some(b == "1" || b.eq_ignore_ascii_case("true"));
                            }
                        }
                    }
                    b"t" if in_sp && in_p => in_t = true,
                    b"srgbClr" => {
                        if let Some(val) = attr_val(&e, &["val"]) {
                            if is_hex6(&val) {
                                if in_bg && !in_sp && !in_pic {
                                    background = format!("#{}", val.to_ascii_lowercase());
                                } else if in_rpr && cur.color_hex.is_none() {
                                    cur.color_hex = Some(format!("#{}", val.to_ascii_lowercase()));
                                }
                            }
                        }
                    }
                    b"schemeClr" => {
                        if let Some(val) = attr_val(&e, &["val"]) {
                            if let Some(hex) = resolve_scheme_color(&val, theme_colors) {
                                if in_bg && !in_sp && !in_pic {
                                    background = hex;
                                } else if in_rpr && cur.color_hex.is_none() {
                                    cur.color_hex = Some(hex);
                                }
                            }
                        }
                    }
                    b"blip" if in_pic => {
                        if let Some(rid) = attr_val(&e, &["embed", "r:embed"]) {
                            pic_r_id = Some(rid);
                        }
                    }
                    _ => {}
                }
            }
            Event::Empty(e) => {
                let local = e.local_name();
                match local.as_ref() {
                    b"off" if in_xfrm => {
                        if let (Some(x), Some(y)) = (
                            attr_val(&e, &["x"]).and_then(|v| v.parse::<f64>().ok()),
                            attr_val(&e, &["y"]).and_then(|v| v.parse::<f64>().ok()),
                        ) {
                            cur.x = (x / slide_cx * 100.0).clamp(0.0, 96.0);
                            cur.y = (y / slide_cy * 100.0).clamp(0.0, 96.0);
                            cur.has_box = true;
                        }
                    }
                    b"ext" if in_xfrm => {
                        if let (Some(w), Some(h)) = (
                            attr_val(&e, &["cx"]).and_then(|v| v.parse::<f64>().ok()),
                            attr_val(&e, &["cy"]).and_then(|v| v.parse::<f64>().ok()),
                        ) {
                            cur.w = (w / slide_cx * 100.0).clamp(4.0, 100.0);
                            cur.h = (h / slide_cy * 100.0).clamp(4.0, 100.0);
                            cur.has_box = true;
                        }
                    }
                    b"br" if in_sp && in_p => cur.cur_para.push('\n'),
                    b"pPr" if in_sp && in_p && cur.align.is_none() => {
                        if let Some(a) = attr_val(&e, &["algn"]) {
                            cur.align = Some(match a.as_str() {
                                "l" => "left".into(),
                                "r" => "right".into(),
                                _ => "center".into(),
                            });
                        }
                    }
                    b"rPr" if in_sp => {
                        if cur.font_size_pt.is_none() {
                            if let Some(sz) =
                                attr_val(&e, &["sz"]).and_then(|v| v.parse::<f64>().ok())
                            {
                                cur.font_size_pt = Some((sz / 100.0 * 1.5).clamp(20.0, 160.0));
                            }
                        }
                        if cur.bold.is_none() {
                            if let Some(b) = attr_val(&e, &["b"]) {
                                cur.bold = Some(b == "1" || b.eq_ignore_ascii_case("true"));
                            }
                        }
                    }
                    b"srgbClr" => {
                        if let Some(val) = attr_val(&e, &["val"]) {
                            if is_hex6(&val) {
                                if in_bg && !in_sp && !in_pic {
                                    background = format!("#{}", val.to_ascii_lowercase());
                                } else if in_rpr && cur.color_hex.is_none() {
                                    cur.color_hex = Some(format!("#{}", val.to_ascii_lowercase()));
                                }
                            }
                        }
                    }
                    b"schemeClr" => {
                        if let Some(val) = attr_val(&e, &["val"]) {
                            if let Some(hex) = resolve_scheme_color(&val, theme_colors) {
                                if in_bg && !in_sp && !in_pic {
                                    background = hex;
                                } else if in_rpr && cur.color_hex.is_none() {
                                    cur.color_hex = Some(hex);
                                }
                            }
                        }
                    }
                    b"blip" if in_pic => {
                        if let Some(rid) = attr_val(&e, &["embed", "r:embed"]) {
                            pic_r_id = Some(rid);
                        }
                    }
                    _ => {}
                }
            }
            Event::Text(e) if in_t => {
                cur.cur_para.push_str(&crate::markup::xml_text::text(&e));
            }
            Event::GeneralRef(e) if in_t => {
                cur.cur_para
                    .push_str(&crate::markup::xml_text::reference(&e));
            }
            Event::End(e) => {
                let local = e.local_name();
                match local.as_ref() {
                    b"bg" => in_bg = false,
                    b"xfrm" => in_xfrm = false,
                    b"rPr" => in_rpr = false,
                    b"t" => in_t = false,
                    b"p" if in_sp => {
                        in_p = false;
                        let trimmed = cur.cur_para.trim();
                        if !trimmed.is_empty() {
                            cur.paragraphs.push(trimmed.to_string());
                        }
                        cur.cur_para.clear();
                    }
                    b"sp" if in_sp => {
                        in_sp = false;
                        let joined = cur.paragraphs.join("\n").trim().to_string();
                        if !joined.is_empty() {
                            let is_first = elements.is_empty();
                            let default_y = if is_first { 12.0 } else { 34.0 };
                            let default_h = if is_first { 22.0 } else { 52.0 };
                            elements.push(SlideElement {
                                id: next_id(&mut elem_seq),
                                kind: "text".into(),
                                x: if cur.has_box { cur.x } else { 8.0 },
                                y: if cur.has_box { cur.y } else { default_y },
                                w: if cur.has_box && cur.w > 0.0 {
                                    cur.w.min(100.0 - cur.x)
                                } else {
                                    84.0
                                },
                                h: if cur.has_box && cur.h > 0.0 {
                                    cur.h.min(100.0 - cur.y)
                                } else {
                                    default_h
                                },
                                text: joined,
                                font_size: cur.font_size_pt.unwrap_or(if is_first {
                                    84.0
                                } else {
                                    52.0
                                }),
                                color: cur.color_hex.take().unwrap_or_default(),
                                align: cur.align.take().unwrap_or_else(|| "center".into()),
                                bold: cur.bold.unwrap_or(is_first),
                                auto_fit: true,
                                image: None,
                            });
                        }
                    }
                    b"pic" if in_pic => {
                        in_pic = false;
                        if let Some(rid) = pic_r_id.take() {
                            if let Some(media_path) = slide_rels.get(&rid) {
                                if let (Some(mime), Some(bytes)) = (
                                    mime_for_media(media_path),
                                    read_zip_bytes(archive, media_path),
                                ) {
                                    let b64 = STANDARD.encode(bytes);
                                    let data_url = format!("data:{mime};base64,{b64}");
                                    elements.push(SlideElement {
                                        id: next_id(&mut elem_seq),
                                        kind: "image".into(),
                                        x: if cur.has_box { cur.x } else { 0.0 },
                                        y: if cur.has_box { cur.y } else { 0.0 },
                                        w: if cur.has_box && cur.w > 0.0 {
                                            cur.w
                                        } else {
                                            100.0
                                        },
                                        h: if cur.has_box && cur.h > 0.0 {
                                            cur.h
                                        } else {
                                            100.0
                                        },
                                        text: String::new(),
                                        font_size: 48.0,
                                        color: "#ffffff".into(),
                                        align: "center".into(),
                                        bold: false,
                                        auto_fit: false,
                                        image: Some(data_url),
                                    });
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }

    for el in &mut elements {
        if el.kind == "text" {
            let candidate = if el.color.is_empty() {
                None
            } else {
                Some(el.color.as_str())
            };
            el.color = if background.starts_with('#') {
                pick_contrast_text(&background, candidate)
            } else {
                candidate.unwrap_or("#ffffff").to_string()
            };
        }
    }

    SlidePage {
        id: format!("p{}", page_idx + 1),
        background,
        elements,
    }
}

pub fn import_pptx_bytes(title: &str, bytes: &[u8]) -> Result<SlideDoc> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| AppError::Other(format!("Invalid .pptx file: {e}")))?;

    let theme_colors = read_zip_string(&mut archive, "ppt/theme/theme1.xml")
        .map(|xml| parse_theme_colors(&xml))
        .unwrap_or_default();

    let pres_xml = read_zip_string(&mut archive, "ppt/presentation.xml")
        .ok_or_else(|| AppError::Other("Missing ppt/presentation.xml in deck.".into()))?;
    let pres_rels_xml =
        read_zip_string(&mut archive, "ppt/_rels/presentation.xml.rels").unwrap_or_default();
    let pres_rels = parse_rels(&pres_rels_xml, "ppt");
    let (slide_size, slide_rids) = parse_presentation(&pres_xml);

    let mut slide_paths: Vec<String> = slide_rids
        .into_iter()
        .filter_map(|rid| pres_rels.get(&rid).cloned())
        .take(MAX_SLIDES)
        .collect();

    if slide_paths.is_empty() {
        let mut names: Vec<String> = (0..archive.len())
            .filter_map(|i| {
                archive
                    .by_index(i)
                    .ok()
                    .and_then(|f| f.name().ok().map(|s| s.into_owned()))
            })
            .filter(|n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml"))
            .collect();
        names.sort();
        names.truncate(MAX_SLIDES);
        slide_paths = names;
    }

    if slide_paths.is_empty() {
        return Err(AppError::Other("No slides found inside .pptx file.".into()));
    }

    let mut pages = Vec::with_capacity(slide_paths.len());
    for (idx, spath) in slide_paths.iter().enumerate() {
        let Some(sxml) = read_zip_string(&mut archive, spath) else {
            continue;
        };
        let fname = Path::new(spath)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        let rels_path = format!("ppt/slides/_rels/{fname}.rels");
        let srels_xml = read_zip_string(&mut archive, &rels_path).unwrap_or_default();
        let srels = parse_rels(&srels_xml, "ppt/slides");
        pages.push(parse_slide_xml(
            &mut archive,
            &sxml,
            &srels,
            &theme_colors,
            slide_size,
            idx,
        ));
    }

    if pages.is_empty() {
        return Err(AppError::Other(
            "Could not decode any slides from .pptx.".into(),
        ));
    }

    let clean_title = title.trim();
    Ok(SlideDoc {
        id: None,
        title: if clean_title.is_empty() {
            "Imported Deck".into()
        } else {
            clean_title.into()
        },
        kind: "freeform".into(),
        pages,
        updated_at: 0,
    })
}

pub fn import_pptx_file(path: &Path) -> Result<SlideDoc> {
    let meta = std::fs::metadata(path)?;
    if meta.len() > MAX_PPTX_BYTES {
        return Err(AppError::Other(
            "PowerPoint file exceeds 128 MB limit.".into(),
        ));
    }
    let bytes = std::fs::read(path)?;
    let title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Imported Deck");
    import_pptx_bytes(title, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    #[test]
    fn imports_pptx_slides_text_background_and_image() {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buf);
            let opt = SimpleFileOptions::default();

            zip.start_file("ppt/presentation.xml", opt).unwrap();
            zip.write_all(
                br#"<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>"#,
            )
            .unwrap();

            zip.start_file("ppt/_rels/presentation.xml.rels", opt)
                .unwrap();
            zip.write_all(
                br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>"#,
            )
            .unwrap();

            zip.start_file("ppt/slides/slide1.xml", opt).unwrap();
            zip.write_all(
                br#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="102030"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="1219200" y="685800"/><a:ext cx="9753600" cy="1371600"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="4000" b="1"/><a:t>Welcome &amp; Worship</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#,
            )
            .unwrap();

            zip.start_file("ppt/slides/slide2.xml", opt).unwrap();
            zip.write_all(
                br#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:pic><p:blipFill><a:blip r:embed="rIdPic1"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/></a:xfrm></p:spPr></p:pic></p:spTree></p:cSld></p:sld>"#,
            )
            .unwrap();

            zip.start_file("ppt/slides/_rels/slide2.xml.rels", opt)
                .unwrap();
            zip.write_all(
                br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdPic1" Target="../media/image1.png"/></Relationships>"#,
            )
            .unwrap();

            zip.start_file("ppt/media/image1.png", opt).unwrap();
            // 1x1 valid PNG bytes
            zip.write_all(&[
                0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
                0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
                0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78,
                0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
                0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
            ])
            .unwrap();

            zip.finish().unwrap();
        }

        let doc = import_pptx_bytes("Sunday Deck", buf.get_ref()).unwrap();
        assert_eq!(doc.title, "Sunday Deck");
        assert_eq!(doc.pages.len(), 2);
        assert_eq!(doc.pages[0].background, "#102030");
        assert_eq!(doc.pages[0].elements[0].text, "Welcome & Worship");
        assert_eq!(doc.pages[0].elements[0].color, "#ffffff");
        assert_eq!(doc.pages[1].elements[0].kind, "image");
        assert!(doc.pages[1].elements[0]
            .image
            .as_deref()
            .unwrap()
            .starts_with("data:image/png;base64,"));
    }

    #[test]
    fn picks_contrasting_text_color_for_light_and_dark_slides() {
        assert_eq!(pick_contrast_text("#ffffff", None), "#000000");
        assert_eq!(pick_contrast_text("#f3f4f6", Some("#ffffff")), "#000000");
        assert_eq!(pick_contrast_text("#000000", None), "#ffffff");
        assert_eq!(pick_contrast_text("#111827", Some("#000000")), "#ffffff");
        assert_eq!(pick_contrast_text("#102030", Some("#fbbf24")), "#fbbf24");
    }
}
