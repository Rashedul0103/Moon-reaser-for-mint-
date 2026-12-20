export const RUST_FORMATS_RS = `use quick_xml::events::Event;
use quick_xml::Reader;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use zip::ZipArchive;

use crate::library::{
    book_id_for_path, cache_dir, covers_dir, now_secs, parse_hex_rgb, parse_rgba_alpha,
    Highlight, InkStroke, PdfShape,
};

#[derive(Debug, Clone, Serialize)]
pub struct PdfSpan {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PdfLink {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
    pub target_page: Option<usize>,
    pub uri: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PdfPageData {
    pub page_num: usize,
    pub image_path: PathBuf,
    pub pdf_path: PathBuf,
    pub cache_dir: PathBuf,
    pub loaded: bool,
    pub reflow_loaded: bool,
    pub use_mutool: bool,
    pub crop_box: (f64, f64, f64, f64),
    pub spans: Vec<PdfSpan>,
    pub links: Vec<PdfLink>,
    pub plain_text: String,
    pub reflow_html: String,
}

#[derive(Debug, Clone)]
pub enum LazyImageKind {
    Djvu,
    Cbz,
}

#[derive(Debug, Clone)]
pub struct LazyImageData {
    pub page_num: usize,
    pub image_path: PathBuf,
    pub source_path: PathBuf,
    pub entry_name: String,
    pub kind: LazyImageKind,
    pub loaded: bool,
}

#[derive(Debug, Clone)]
pub enum ChapterContent {
    HtmlFile {
        path: PathBuf,
        plain_text: String,
    },
    HtmlInline {
        html: String,
        base_dir: Option<PathBuf>,
        plain_text: String,
    },
    PdfPage(PdfPageData),
    LazyImage(LazyImageData),
    #[allow(dead_code)]
    ImagePath(PathBuf),
}

#[derive(Debug, Clone)]
pub struct BookChapter {
    pub title: String,
    pub href_name: String,
    pub content: ChapterContent,
}

#[derive(Debug, Clone)]
pub struct TocEntry {
    pub title: String,
    pub level: usize,
    pub chapter_idx: usize,
    pub anchor: String,
}

#[derive(Debug, Clone)]
pub struct LoadedBook {
    pub title: String,
    pub author: String,
    pub format: String,
    pub cover_path: Option<PathBuf>,
    pub chapters: Vec<BookChapter>,
    pub toc: Vec<TocEntry>,
    pub footnotes: HashMap<String, String>,
    pub imported_highlights: Vec<Highlight>,
    pub imported_strokes: Vec<InkStroke>,
    pub imported_shapes: Vec<PdfShape>,
}

#[derive(Debug, Clone)]
pub struct OpdsEntry {
    pub title: String,
    pub author: String,
    pub summary: String,
    pub link_url: String,
    pub is_acquisition: bool,
}

pub fn is_supported_extension(path: &Path) -> bool {
    match path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) {
        Some(ext) => matches!(
            ext.as_str(),
            "epub" | "pdf" | "docx" | "fb2" | "cbz" | "mobi" | "prc" | "azw" | "djvu" | "chm" | "txt" | "md" | "html" | "htm"
        ),
        None => false,
    }
}

pub fn load_book(path: &Path, pdf_password: Option<&str>) -> Result<LoadedBook, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "epub" => load_epub(path),
        "docx" => load_docx(path),
        "fb2" => load_fb2(path),
        "cbz" => load_cbz(path),
        "pdf" => load_pdf(path, pdf_password),
        "djvu" => load_djvu(path),
        "chm" => load_chm(path),
        "mobi" | "prc" | "azw" => load_mobi(path),
        "md" => load_markdown(path),
        "html" | "htm" => load_html_file(path),
        _ => load_txt(path),
    }
}

fn strip_html_to_text(raw: &str) -> String {
    let mut reader = Reader::from_str(raw);
    let mut buf = Vec::new();
    let mut out = String::new();
    let mut skip_depth = 0usize;
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let n = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if matches!(n.as_str(), "script" | "style" | "head") {
                    skip_depth += 1;
                } else if skip_depth == 0 && matches!(n.as_str(), "p" | "div" | "h1" | "h2" | "h3" | "li" | "br" | "tr") {
                    out.push(' ');
                }
            }
            Ok(Event::End(e)) => {
                let n = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if matches!(n.as_str(), "script" | "style" | "head") && skip_depth > 0 {
                    skip_depth -= 1;
                } else if skip_depth == 0 && matches!(n.as_str(), "p" | "div" | "h1" | "h2" | "h3" | "li" | "tr") {
                    out.push('\\n');
                }
            }
            Ok(Event::Text(t)) => {
                if skip_depth == 0 {
                    if let Ok(u) = t.unescape() {
                        out.push_str(u.as_ref());
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn first_heading_from_html(raw: &str) -> Option<String> {
    let mut reader = Reader::from_str(raw);
    let mut buf = Vec::new();
    let mut capture = false;
    let mut acc = String::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let n = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if matches!(n.as_str(), "h1" | "h2" | "h3" | "title") {
                    capture = true;
                    acc.clear();
                }
            }
            Ok(Event::End(e)) => {
                let n = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if matches!(n.as_str(), "h1" | "h2" | "h3" | "title") && capture {
                    let clean = acc.split_whitespace().collect::<Vec<_>>().join(" ");
                    if !clean.is_empty() && clean.to_ascii_lowercase() != "unknown" {
                        return Some(clean);
                    }
                    capture = false;
                }
            }
            Ok(Event::Text(t)) => {
                if capture {
                    if let Ok(u) = t.unescape() {
                        acc.push_str(u.as_ref());
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    None
}

fn floor_char_boundary(s: &str, idx: usize) -> usize {
    let mut i = idx.min(s.len());
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn ceil_char_boundary(s: &str, idx: usize) -> usize {
    let mut i = idx.min(s.len());
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

// Broad footnote heuristics (#9): indexes epub:type="footnote", role="doc-footnote"/"doc-endnote",
// <aside>, <li id>, plus any element ID referenced by an <a> noteref or #fragment anywhere in the EPUB.
fn collect_broad_footnotes(raw: &str, file_rel: &str, linked_ids: &HashSet<String>, footnotes: &mut HashMap<String, String>) {
    let lower = raw.to_ascii_lowercase();
    let mut search_from = 0usize;
    while let Some(pos) = lower.get(search_from..).and_then(|s| s.find("id=")) {
        let abs = search_from + pos + 3;
        let Some(rest) = raw.get(abs..) else { break };
        let quote = rest.chars().next();
        if let Some(q) = quote.filter(|c| *c == '"' || *c == '\\'') {
            if let Some(end_q) = rest[1..].find(q) {
                let id_val = &rest[1..1 + end_q];
                let id_lower = id_val.to_ascii_lowercase();
                let ctx_start = floor_char_boundary(&lower, abs.saturating_sub(80));
                let ctx_end = ceil_char_boundary(&lower, abs.min(lower.len()));
                let tag_ctx = lower.get(ctx_start..ctx_end).unwrap_or("");
                let is_note_attr = tag_ctx.contains("footnote")
                    || tag_ctx.contains("endnote")
                    || tag_ctx.contains("<aside")
                    || tag_ctx.contains("doc-footnote")
                    || tag_ctx.contains("doc-endnote")
                    || id_lower.contains("fn")
                    || id_lower.contains("note")
                    || id_lower.contains("ftn")
                    || id_lower.contains("cite")
                    || linked_ids.contains(id_val);

                if is_note_attr {
                    let snip_end = floor_char_boundary(raw, (abs + 2400).min(raw.len()));
                    let snippet_raw = raw.get(abs..snip_end).unwrap_or("");
                    if let Some(close_el) = find_footnote_block_end(snippet_raw) {
                        if let Some(slice) = snippet_raw.get(..close_el) {
                            let clean = strip_html_to_text(slice);
                            if !clean.is_empty() && clean.len() < 1500 {
                                footnotes.insert(format!("#{}", id_val), clean.clone());
                                footnotes.insert(format!("{}#{}", file_rel, id_val), clean);
                            }
                        }
                    }
                }
                search_from = ceil_char_boundary(&lower, abs + end_q + 2);
                continue;
            }
        }
        search_from = ceil_char_boundary(&lower, abs + 1);
    }
}

fn collect_linked_fragment_ids(raw: &str, out: &mut HashSet<String>) {
    let lower = raw.to_ascii_lowercase();
    let mut pos = 0usize;
    while let Some(p) = lower[pos..].find("href=") {
        let abs = pos + p + 5;
        let rest = &raw[abs..];
        if let Some(q) = rest.chars().next().filter(|c| *c == '"' || *c == '\\'') {
            if let Some(end_q) = rest[1..].find(q) {
                let href = &rest[1..1 + end_q];
                if let Some((_, frag)) = href.split_once('#') {
                    if !frag.is_empty() {
                        out.insert(frag.to_string());
                    }
                }
                pos = abs + end_q + 2;
                continue;
            }
        }
        pos = abs + 1;
    }
}

fn find_footnote_block_end(snippet: &str) -> Option<usize> {
    let lower = snippet.to_ascii_lowercase();
    for tag in ["</aside>", "</li>", "</div>", "</p>", "</dd>"] {
        if let Some(p) = lower.find(tag) {
            return Some(p + tag.len());
        }
    }
    None
}

fn normalize_rel_path(base_dir: &str, rel: &str) -> String {
    let clean_rel = rel.split('#').next().unwrap_or(rel);
    let combined = if base_dir.is_empty() {
        clean_rel.to_string()
    } else {
        format!("{}/{}", base_dir, clean_rel)
    };
    let mut parts: Vec<&str> = Vec::new();
    for seg in combined.split('/') {
        match seg {
            "" | "." => {}
            ".." => { parts.pop(); }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

fn parse_ncx_toc(ncx_xml: &str, opf_dir: &str, ncx_dir: &str, rel_to_chap: &HashMap<String, usize>) -> Vec<TocEntry> {
    let mut reader = Reader::from_str(ncx_xml);
    let mut buf = Vec::new();
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut in_text = false;
    let mut cur_label = String::new();
    let mut cur_src = String::new();
    let mut stack: Vec<(String, String, usize)> = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let raw = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                let short = raw.rsplit(':').next().unwrap_or(&raw).to_string();
                if short == "navpoint" {
                    if !cur_label.is_empty() || !cur_src.is_empty() {
                        stack.push((std::mem::take(&mut cur_label), std::mem::take(&mut cur_src), depth));
                    }
                    depth += 1;
                } else if short == "text" {
                    in_text = true;
                    cur_label.clear();
                } else if short == "content" {
                    for a in e.attributes().flatten() {
                        if a.key.as_ref() == b"src" {
                            cur_src = String::from_utf8_lossy(&a.value).to_string();
                        }
                    }
                }
            }
            Ok(Event::Empty(e)) => {
                let raw = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                let short = raw.rsplit(':').next().unwrap_or(&raw).to_string();
                if short == "content" {
                    for a in e.attributes().flatten() {
                        if a.key.as_ref() == b"src" {
                            cur_src = String::from_utf8_lossy(&a.value).to_string();
                        }
                    }
                }
            }
            Ok(Event::Text(t)) => {
                if in_text {
                    if let Ok(u) = t.unescape() {
                        cur_label.push_str(u.as_ref());
                    }
                }
            }
            Ok(Event::End(e)) => {
                let raw = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                let short = raw.rsplit(':').next().unwrap_or(&raw).to_string();
                if short == "text" {
                    in_text = false;
                } else if short == "navpoint" {
                    let (lbl, src, lvl) = if !cur_label.is_empty() {
                        (std::mem::take(&mut cur_label), std::mem::take(&mut cur_src), depth.saturating_sub(1))
                    } else if let Some(prev) = stack.pop() {
                        prev
                    } else {
                        (String::new(), String::new(), 0)
                    };
                    if !lbl.trim().is_empty() && !src.is_empty() {
                        let base = if ncx_dir.is_empty() { opf_dir } else { ncx_dir };
                        let rel = normalize_rel_path(base, &src);
                        let anchor = src.split_once('#').map(|(_, a)| a.to_string()).unwrap_or_default();
                        let c_idx = rel_to_chap.get(&rel).copied().unwrap_or(0);
                        out.push(TocEntry { title: lbl.trim().to_string(), level: lvl, chapter_idx: c_idx, anchor });
                    }
                    depth = depth.saturating_sub(1);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}

fn parse_nav_xhtml_toc(nav_xml: &str, nav_dir: &str, rel_to_chap: &HashMap<String, usize>) -> Vec<TocEntry> {
    let mut reader = Reader::from_str(nav_xml);
    let mut buf = Vec::new();
    let mut out = Vec::new();
    let mut in_toc_nav = false;
    let mut ol_depth = 0usize;
    let mut in_a = false;
    let mut cur_href = String::new();
    let mut cur_txt = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let raw = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                let short = raw.rsplit(':').next().unwrap_or(&raw).to_string();
                if short == "nav" {
                    let mut is_toc = false;
                    for a in e.attributes().flatten() {
                        let val = String::from_utf8_lossy(&a.value).to_ascii_lowercase();
                        if val.contains("toc") { is_toc = true; }
                    }
                    if is_toc || !in_toc_nav {
                        in_toc_nav = is_toc;
                    }
                } else if in_toc_nav && short == "ol" {
                    ol_depth += 1;
                } else if in_toc_nav && short == "a" {
                    in_a = true;
                    cur_txt.clear();
                    cur_href.clear();
                    for a in e.attributes().flatten() {
                        if a.key.as_ref() == b"href" {
                            cur_href = String::from_utf8_lossy(&a.value).to_string();
                        }
                    }
                }
            }
            Ok(Event::Text(t)) => {
                if in_a {
                    if let Ok(u) = t.unescape() { cur_txt.push_str(u.as_ref()); }
                }
            }
            Ok(Event::End(e)) => {
                let raw = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                let short = raw.rsplit(':').next().unwrap_or(&raw).to_string();
                if short == "nav" && in_toc_nav {
                    in_toc_nav = false;
                } else if in_toc_nav && short == "ol" {
                    ol_depth = ol_depth.saturating_sub(1);
                } else if in_a && short == "a" {
                    in_a = false;
                    let lbl = cur_txt.split_whitespace().collect::<Vec<_>>().join(" ");
                    if !lbl.is_empty() && !cur_href.is_empty() {
                        let rel = normalize_rel_path(nav_dir, &cur_href);
                        let anchor = cur_href.split_once('#').map(|(_, a)| a.to_string()).unwrap_or_default();
                        let c_idx = rel_to_chap.get(&rel).copied().unwrap_or(0);
                        out.push(TocEntry { title: lbl, level: ol_depth.saturating_sub(1), chapter_idx: c_idx, anchor });
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}

fn load_epub(path: &Path) -> Result<LoadedBook, String> {
    let bid = book_id_for_path(path);
    let content_dir = cache_dir().join(&bid).join("epub_root");
    let _ = fs::create_dir_all(&content_dir);
    let _ = fs::create_dir_all(covers_dir());

    let marker = content_dir.join(".extracted_v4");
    if !marker.exists() {
        let file = File::open(path).map_err(|e| e.to_string())?;
        let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
        for i in 0..archive.len() {
            if let Ok(mut entry) = archive.by_index(i) {
                let Some(enclosed) = entry.enclosed_name().map(|p| p.to_path_buf()) else { continue };
                let target = content_dir.join(&enclosed);
                if entry.is_dir() {
                    let _ = fs::create_dir_all(&target);
                } else {
                    if let Some(parent) = target.parent() { let _ = fs::create_dir_all(parent); }
                    if let Ok(mut dst) = File::create(&target) { let _ = std::io::copy(&mut entry, &mut dst); }
                }
            }
        }
        let _ = fs::write(&marker, "1");
    }

    // Check DRM (META-INF/encryption.xml without font obfuscation)
    let enc_path = content_dir.join("META-INF/encryption.xml");
    let rights_path = content_dir.join("META-INF/rights.xml");
    if rights_path.exists() {
        return Err("This EPUB is DRM-protected (Adobe ADEPT rights.xml). Only DRM-free EPUBs can be opened.".to_string());
    }
    if let Ok(enc_xml) = fs::read_to_string(&enc_path) {
        let is_font_mangling = enc_xml.contains("idpf.org/2008/embedding") || enc_xml.contains("ns.adobe.com/pdf/enc#RC");
        if enc_xml.contains("EncryptedData") && !is_font_mangling {
            return Err("This EPUB contains encrypted DRM content (META-INF/encryption.xml).".to_string());
        }
    }

    let mut opf_rel: Option<String> = None;
    if let Ok(container_xml) = fs::read_to_string(content_dir.join("META-INF/container.xml")) {
        let mut reader = Reader::from_str(&container_xml);
        let mut buf = Vec::new();
        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Empty(e)) | Ok(Event::Start(e)) => {
                    let name = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    if name.ends_with("rootfile") {
                        for attr in e.attributes().flatten() {
                            if attr.key.as_ref() == b"full-path" {
                                opf_rel = Some(String::from_utf8_lossy(&attr.value).to_string());
                                break;
                            }
                        }
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
            buf.clear();
        }
    }

    if opf_rel.is_none() {
        let mut found = Vec::new();
        collect_files_by_ext(&content_dir, &["opf"], &mut found);
        if let Some(p) = found.first() {
            if let Ok(rel) = p.strip_prefix(&content_dir) {
                opf_rel = Some(rel.to_string_lossy().to_string());
            }
        }
    }

    let opf = opf_rel.ok_or_else(|| "Could not locate OPF manifest inside EPUB".to_string())?;
    let opf_dir = opf.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
    let opf_xml = fs::read_to_string(content_dir.join(&opf)).map_err(|e| e.to_string())?;

    let mut title = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "EPUB".to_string());
    let mut author = "Unknown Author".to_string();
    let mut manifest: HashMap<String, String> = HashMap::new();
    let mut spine: Vec<String> = Vec::new();
    let mut cover_id: Option<String> = None;
    let mut cover_href: Option<String> = None;
    let mut nav_href: Option<String> = None;
    let mut ncx_href: Option<String> = None;

    let mut reader = Reader::from_str(&opf_xml);
    let mut buf = Vec::new();
    let mut active_meta: Option<String> = None;
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                let raw_name = String::from_utf8_lossy(e.name().as_ref()).to_string();
                let short = raw_name.rsplit(':').next().unwrap_or(&raw_name).to_ascii_lowercase();
                if short == "title" || short == "creator" {
                    active_meta = Some(short);
                } else if short == "meta" {
                    parse_opf_meta_cover(&e, &mut cover_id);
                } else if short == "item" {
                    parse_opf_item(&e, &mut manifest, &mut cover_href, &mut nav_href, &mut ncx_href);
                } else if short == "itemref" {
                    parse_opf_itemref(&e, &mut spine);
                }
            }
            Ok(Event::Text(t)) => {
                if let Some(ref field) = active_meta {
                    if let Ok(val) = t.unescape() {
                        let clean = val.trim();
                        if !clean.is_empty() {
                            if field == "title" { title = clean.to_string(); }
                            else if field == "creator" { author = clean.to_string(); }
                        }
                    }
                }
            }
            Ok(Event::End(_)) => active_meta = None,
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    let resolved_cover_href = cover_href.or_else(|| cover_id.and_then(|id| manifest.get(&id).cloned()));
    let mut cover_path: Option<PathBuf> = None;
    if let Some(chref) = resolved_cover_href {
        let rel = normalize_rel_path(&opf_dir, &chref);
        let src_cover = content_dir.join(&rel);
        if src_cover.exists() {
            let ext = src_cover.extension().and_then(|e| e.to_str()).unwrap_or("jpg");
            let dst_cover = covers_dir().join(format!("{}.{}", bid, ext));
            if !dst_cover.exists() { let _ = fs::copy(&src_cover, &dst_cover); }
            cover_path = Some(if dst_cover.exists() { dst_cover } else { src_cover });
        }
    }

    let mut chapters = Vec::new();
    let mut rel_to_chap = HashMap::new();
    let mut raw_chap_cache: Vec<(String, String, String)> = Vec::new();
    let mut linked_ids = HashSet::new();

    for (idx, item_id) in spine.iter().enumerate() {
        if let Some(href) = manifest.get(item_id) {
            let rel = normalize_rel_path(&opf_dir, href);
            let file_path = content_dir.join(&rel);
            if let Ok(raw_html) = fs::read_to_string(&file_path) {
                collect_linked_fragment_ids(&raw_html, &mut linked_ids);
                let fname = Path::new(&rel).file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                let plain = strip_html_to_text(&raw_html);
                let chap_title = first_heading_from_html(&raw_html).unwrap_or_else(|| format!("Chapter {}", idx + 1));
                let chap_idx = chapters.len();
                rel_to_chap.insert(rel.clone(), chap_idx);
                raw_chap_cache.push((rel, fname.clone(), raw_html));
                chapters.push(BookChapter {
                    title: chap_title,
                    href_name: fname,
                    content: ChapterContent::HtmlFile { path: file_path, plain_text: plain },
                });
            }
        }
    }

    let mut footnotes = HashMap::new();
    for (_rel, fname, raw_html) in &raw_chap_cache {
        collect_broad_footnotes(raw_html, fname, &linked_ids, &mut footnotes);
    }

    // Parse nested EPUB3 nav.xhtml or EPUB2 toc.ncx hierarchy (#8)
    let mut toc = Vec::new();
    if let Some(nav_rel_raw) = nav_href {
        let nav_rel = normalize_rel_path(&opf_dir, &nav_rel_raw);
        let nav_dir = nav_rel.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
        if let Ok(nav_xml) = fs::read_to_string(content_dir.join(&nav_rel)) {
            toc = parse_nav_xhtml_toc(&nav_xml, nav_dir, &rel_to_chap);
        }
    }
    if toc.is_empty() {
        if let Some(ncx_rel_raw) = ncx_href {
            let ncx_rel = normalize_rel_path(&opf_dir, &ncx_rel_raw);
            let ncx_dir = ncx_rel.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
            if let Ok(ncx_xml) = fs::read_to_string(content_dir.join(&ncx_rel)) {
                toc = parse_ncx_toc(&ncx_xml, &opf_dir, ncx_dir, &rel_to_chap);
            }
        }
    }
    if toc.is_empty() {
        for (idx, c) in chapters.iter().enumerate() {
            toc.push(TocEntry { title: c.title.clone(), level: 0, chapter_idx: idx, anchor: String::new() });
        }
    }

    if chapters.is_empty() {
        chapters.push(BookChapter {
            title: title.clone(),
            href_name: String::new(),
            content: ChapterContent::HtmlInline {
                html: "<p>No readable chapters found inside EPUB.</p>".to_string(),
                base_dir: Some(content_dir),
                plain_text: "No readable chapters found inside EPUB.".to_string(),
            },
        });
    }

    Ok(LoadedBook {
        title,
        author,
        format: "EPUB".to_string(),
        cover_path,
        chapters,
        toc,
        footnotes,
        imported_highlights: Vec::new(),
        imported_strokes: Vec::new(),
        imported_shapes: Vec::new(),
    })
}

fn parse_opf_meta_cover(e: &quick_xml::events::BytesStart<'_>, cover_id: &mut Option<String>) {
    let mut is_cover = false;
    let mut content = None;
    for attr in e.attributes().flatten() {
        match attr.key.as_ref() {
            b"name" if attr.value.as_ref() == b"cover" => is_cover = true,
            b"content" => content = Some(String::from_utf8_lossy(&attr.value).to_string()),
            _ => {}
        }
    }
    if is_cover && cover_id.is_none() { *cover_id = content; }
}

fn parse_opf_item(
    e: &quick_xml::events::BytesStart<'_>,
    manifest: &mut HashMap<String, String>,
    cover_href: &mut Option<String>,
    nav_href: &mut Option<String>,
    ncx_href: &mut Option<String>,
) {
    let mut id = None;
    let mut href = None;
    let mut media_type = String::new();
    let mut is_cover_prop = false;
    let mut is_nav_prop = false;
    for attr in e.attributes().flatten() {
        match attr.key.as_ref() {
            b"id" => id = Some(String::from_utf8_lossy(&attr.value).to_string()),
            b"href" => href = Some(String::from_utf8_lossy(&attr.value).to_string()),
            b"media-type" => media_type = String::from_utf8_lossy(&attr.value).to_string(),
            b"properties" => {
                let props = String::from_utf8_lossy(&attr.value);
                if props.split_whitespace().any(|p| p == "cover-image") { is_cover_prop = true; }
                if props.split_whitespace().any(|p| p == "nav") { is_nav_prop = true; }
            }
            _ => {}
        }
    }
    if is_cover_prop && cover_href.is_none() { *cover_href = href.clone(); }
    if is_nav_prop && nav_href.is_none() { *nav_href = href.clone(); }
    if media_type.contains("dtbncx") && ncx_href.is_none() { *ncx_href = href.clone(); }
    if let (Some(k), Some(v)) = (id, href) { manifest.insert(k, v); }
}

fn parse_opf_itemref(e: &quick_xml::events::BytesStart<'_>, spine: &mut Vec<String>) {
    for attr in e.attributes().flatten() {
        if attr.key.as_ref() == b"idref" {
            spine.push(String::from_utf8_lossy(&attr.value).to_string());
        }
    }
}

// =========================================================================
// DOCX NATIVE PARSER (#10)
// =========================================================================
fn load_docx(path: &Path) -> Result<LoadedBook, String> {
    let bid = book_id_for_path(path);
    let out_dir = cache_dir().join(&bid).join("docx");
    let _ = fs::create_dir_all(&out_dir);

    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        if let Ok(mut entry) = archive.by_index(i) {
            let Some(enclosed) = entry.enclosed_name().map(|p| p.to_path_buf()) else { continue };
            let target = out_dir.join(&enclosed);
            if entry.is_dir() { let _ = fs::create_dir_all(&target); }
            else {
                if let Some(p) = target.parent() { let _ = fs::create_dir_all(p); }
                if let Ok(mut dst) = File::create(&target) { let _ = std::io::copy(&mut entry, &mut dst); }
            }
        }
    }

    let mut rel_images: HashMap<String, String> = HashMap::new();
    if let Ok(rels_xml) = fs::read_to_string(out_dir.join("word/_rels/document.xml.rels")) {
        let mut r = Reader::from_str(&rels_xml);
        let mut buf = Vec::new();
        loop {
            match r.read_event_into(&mut buf) {
                Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                    let mut id = None;
                    let mut target = None;
                    for a in e.attributes().flatten() {
                        match a.key.as_ref() {
                            b"Id" => id = Some(String::from_utf8_lossy(&a.value).to_string()),
                            b"Target" => target = Some(String::from_utf8_lossy(&a.value).to_string()),
                            _ => {}
                        }
                    }
                    if let (Some(k), Some(v)) = (id, target) {
                        let clean_v = v.trim_start_matches('/');
                        let resolved = if clean_v.starts_with("word/") {
                            normalize_rel_path("", clean_v)
                        } else {
                            normalize_rel_path("word", clean_v)
                        };
                        rel_images.insert(k, resolved);
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
            buf.clear();
        }
    }

    let doc_xml = fs::read_to_string(out_dir.join("word/document.xml"))
        .map_err(|_| "Not a valid DOCX file (missing word/document.xml).".to_string())?;
    let mut reader = Reader::from_str(&doc_xml);
    let mut buf = Vec::new();

    let mut chapters: Vec<BookChapter> = Vec::new();
    let mut cur_title = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "Document".to_string());
    let mut cur_html = String::new();
    let mut cur_plain = String::new();

    let mut p_style = String::new();
    let mut p_html = String::new();
    let mut p_plain = String::new();
    let mut in_p = false;
    let mut in_t = false;
    let mut is_bold = false;
    let mut is_italic = false;
    let mut in_tbl = false;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let raw = String::from_utf8_lossy(e.name().as_ref()).to_string();
                let short = raw.rsplit(':').next().unwrap_or(&raw).to_ascii_lowercase();
                match short.as_str() {
                    "tbl" => {
                        in_tbl = true;
                        cur_html.push_str("<table>");
                    }
                    "tr" if in_tbl => cur_html.push_str("<tr>"),
                    "tc" if in_tbl => cur_html.push_str("<td>"),
                    "p" => {
                        in_p = true;
                        p_style.clear(); p_html.clear(); p_plain.clear();
                    }
                    "r" => { is_bold = false; is_italic = false; }
                    "b" => is_bold = true,
                    "i" => is_italic = true,
                    "pstyle" => {
                        for a in e.attributes().flatten() {
                            if a.key.as_ref().ends_with(b"val") {
                                p_style = String::from_utf8_lossy(&a.value).to_string();
                            }
                        }
                    }
                    "t" => in_t = true,
                    "blip" => {
                        for a in e.attributes().flatten() {
                            if a.key.as_ref().ends_with(b"embed") {
                                let rid = String::from_utf8_lossy(&a.value).to_string();
                                if let Some(rel_p) = rel_images.get(&rid) {
                                    p_html.push_str(&format!("<img src='{}' />", rel_p));
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => {
                let raw = String::from_utf8_lossy(e.name().as_ref()).to_string();
                let short = raw.rsplit(':').next().unwrap_or(&raw).to_ascii_lowercase();
                match short.as_str() {
                    "b" => is_bold = true,
                    "i" => is_italic = true,
                    "br" => p_html.push_str("<br/>"),
                    "pstyle" => {
                        for a in e.attributes().flatten() {
                            if a.key.as_ref().ends_with(b"val") {
                                p_style = String::from_utf8_lossy(&a.value).to_string();
                            }
                        }
                    }
                    "blip" => {
                        for a in e.attributes().flatten() {
                            if a.key.as_ref().ends_with(b"embed") {
                                let rid = String::from_utf8_lossy(&a.value).to_string();
                                if let Some(rel_p) = rel_images.get(&rid) {
                                    p_html.push_str(&format!("<img src='{}' />", rel_p));
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(t)) => {
                if in_t && in_p {
                    if let Ok(u) = t.unescape() {
                        let s = u.as_ref();
                        p_plain.push_str(s);
                        let mut frag = escape_html(s);
                        if is_bold { frag = format!("<strong>{}</strong>", frag); }
                        if is_italic { frag = format!("<em>{}</em>", frag); }
                        p_html.push_str(&frag);
                    }
                }
            }
            Ok(Event::End(e)) => {
                let raw = String::from_utf8_lossy(e.name().as_ref()).to_string();
                let short = raw.rsplit(':').next().unwrap_or(&raw).to_ascii_lowercase();
                match short.as_str() {
                    "t" => in_t = false,
                    "p" if in_p => {
                        in_p = false;
                        let st_lower = p_style.to_ascii_lowercase();
                        if st_lower.contains("heading1") || st_lower == "1" {
                            if !cur_html.trim().is_empty() {
                                chapters.push(BookChapter {
                                    title: cur_title.clone(),
                                    href_name: format!("docx_{}", chapters.len() + 1),
                                    content: ChapterContent::HtmlInline {
                                        html: std::mem::take(&mut cur_html),
                                        base_dir: Some(out_dir.clone()),
                                        plain_text: std::mem::take(&mut cur_plain),
                                    },
                                });
                            }
                            if !p_plain.trim().is_empty() {
                                cur_title = p_plain.trim().to_string();
                            }
                            cur_html.push_str(&format!("<h1>{}</h1>", p_html));
                        } else if st_lower.contains("heading2") {
                            cur_html.push_str(&format!("<h2>{}</h2>", p_html));
                        } else if st_lower.contains("heading3") {
                            cur_html.push_str(&format!("<h3>{}</h3>", p_html));
                        } else if !p_html.trim().is_empty() {
                            cur_html.push_str(&format!("<p>{}</p>", p_html));
                        }
                        cur_plain.push_str(&p_plain);
                        cur_plain.push(' ');
                    }
                    "tc" if in_tbl => cur_html.push_str("</td>"),
                    "tr" if in_tbl => cur_html.push_str("</tr>"),
                    "tbl" if in_tbl => {
                        in_tbl = false;
                        cur_html.push_str("</table>");
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    if !cur_html.trim().is_empty() || chapters.is_empty() {
        chapters.push(BookChapter {
            title: cur_title.clone(),
            href_name: format!("docx_{}", chapters.len() + 1),
            content: ChapterContent::HtmlInline {
                html: cur_html,
                base_dir: Some(out_dir),
                plain_text: cur_plain,
            },
        });
    }

    let toc = chapters
        .iter()
        .enumerate()
        .map(|(i, c)| TocEntry { title: c.title.clone(), level: 0, chapter_idx: i, anchor: String::new() })
        .collect();

    Ok(LoadedBook {
        title: path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "DOCX".to_string()),
        author: "Word Document".to_string(),
        format: "DOCX".to_string(),
        cover_path: None,
        chapters,
        toc,
        footnotes: HashMap::new(),
        imported_highlights: Vec::new(),
        imported_strokes: Vec::new(),
        imported_shapes: Vec::new(),
    })
}

// =========================================================================
// MUPDF PDF ENGINE + OUTLINES + LINKS + PER-PAGE REFLOW + EMBEDDED ANNOTS
// =========================================================================
fn parse_bbox_or_quad(raw: &str, is_quad: bool) -> Option<(f64, f64, f64, f64)> {
    let nums: Vec<f64> = raw.split_whitespace().filter_map(|t| t.parse::<f64>().ok()).collect();
    if is_quad && nums.len() >= 8 {
        let xs = [nums[0], nums[2], nums[4], nums[6]];
        let ys = [nums[1], nums[3], nums[5], nums[7]];
        Some((
            xs.iter().copied().fold(f64::MAX, f64::min),
            ys.iter().copied().fold(f64::MAX, f64::min),
            xs.iter().copied().fold(f64::MIN, f64::max),
            ys.iter().copied().fold(f64::MIN, f64::max),
        ))
    } else if nums.len() >= 4 {
        Some((nums[0], nums[1], nums[2], nums[3]))
    } else {
        None
    }
}

fn parse_mupdf_stext_pages(xml_path: &Path) -> Vec<((f64, f64, f64, f64), Vec<PdfSpan>, String, (f64, f64))> {
    let Ok(raw) = fs::read_to_string(xml_path) else { return Vec::new(); };
    let mut reader = Reader::from_str(&raw);
    let mut buf = Vec::new();
    let mut pages_out = Vec::new();

    let mut pw = 612.0f64;
    let mut ph = 792.0f64;
    let mut min_x = f64::MAX;
    let mut min_y = f64::MAX;
    let mut max_x = 0.0f64;
    let mut max_y = 0.0f64;
    let mut spans: Vec<PdfSpan> = Vec::new();
    let mut plain_text = String::new();
    let mut word_text = String::new();
    let mut word_box: Option<(f64, f64, f64, f64)> = None;
    let mut in_page = false;

    let flush_word = |wt: &mut String, wb: &mut Option<(f64, f64, f64, f64)>, spans: &mut Vec<PdfSpan>, plain: &mut String, pw: f64, ph: f64| {
        if !wt.trim().is_empty() {
            if let Some((x0, y0, x1, y1)) = *wb {
                if spans.len() < 3000 {
                    spans.push(PdfSpan {
                        x0: (x0 / pw).clamp(0.0, 1.0),
                        y0: (y0 / ph).clamp(0.0, 1.0),
                        x1: (x1 / pw).clamp(0.0, 1.0),
                        y1: (y1 / ph).clamp(0.0, 1.0),
                        text: wt.clone(),
                    });
                }
                if plain.len() < 120_000 {
                    plain.push_str(wt);
                    plain.push(' ');
                }
            }
        }
        wt.clear();
        *wb = None;
    };

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if name == "page" {
                    in_page = true;
                    pw = 612.0; ph = 792.0;
                    min_x = f64::MAX; min_y = f64::MAX; max_x = 0.0; max_y = 0.0;
                    spans.clear(); plain_text.clear(); word_text.clear(); word_box = None;
                    for attr in e.attributes().flatten() {
                        match attr.key.as_ref() {
                            b"width" => if let Ok(v) = String::from_utf8_lossy(&attr.value).parse::<f64>() { if v > 1.0 { pw = v; } },
                            b"height" => if let Ok(v) = String::from_utf8_lossy(&attr.value).parse::<f64>() { if v > 1.0 { ph = v; } },
                            b"bbox" => if let Some((x0, y0, x1, y1)) = parse_bbox_or_quad(&String::from_utf8_lossy(&attr.value), false) {
                                if (x1 - x0) > 1.0 { pw = x1 - x0; }
                                if (y1 - y0) > 1.0 { ph = y1 - y0; }
                            },
                            _ => {}
                        }
                    }
                } else if in_page && name == "char" {
                    let mut c_str = String::new();
                    let mut bbox_opt = None;
                    let mut quad_opt = None;
                    for attr in e.attributes().flatten() {
                        match attr.key.as_ref() {
                            b"c" => c_str = attr.unescape_value().map(|v| v.to_string()).unwrap_or_default(),
                            b"bbox" => bbox_opt = parse_bbox_or_quad(&String::from_utf8_lossy(&attr.value), false),
                            b"quad" => quad_opt = parse_bbox_or_quad(&String::from_utf8_lossy(&attr.value), true),
                            _ => {}
                        }
                    }
                    if let Some((x0, y0, x1, y1)) = bbox_opt.or(quad_opt) {
                        min_x = min_x.min(x0); min_y = min_y.min(y0);
                        max_x = max_x.max(x1); max_y = max_y.max(y1);
                        if c_str.trim().is_empty() {
                            flush_word(&mut word_text, &mut word_box, &mut spans, &mut plain_text, pw, ph);
                        } else {
                            word_text.push_str(&c_str);
                            word_box = Some(match word_box {
                                Some((ax0, ay0, ax1, ay1)) => (ax0.min(x0), ay0.min(y0), ax1.max(x1), ay1.max(y1)),
                                None => (x0, y0, x1, y1),
                            });
                        }
                    }
                } else if in_page && name == "line" {
                    flush_word(&mut word_text, &mut word_box, &mut spans, &mut plain_text, pw, ph);
                }
            }
            Ok(Event::End(e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if name == "line" || name == "block" {
                    flush_word(&mut word_text, &mut word_box, &mut spans, &mut plain_text, pw, ph);
                } else if name == "page" && in_page {
                    flush_word(&mut word_text, &mut word_box, &mut spans, &mut plain_text, pw, ph);
                    let crop_box = if min_x < max_x && min_y < max_y {
                        let pad = 0.025;
                        ((min_x / pw - pad).clamp(0.0, 0.45), (min_y / ph - pad).clamp(0.0, 0.45), (max_x / pw + pad).clamp(0.55, 1.0), (max_y / ph + pad).clamp(0.55, 1.0))
                    } else { (0.0, 0.0, 1.0, 1.0) };
                    pages_out.push((crop_box, std::mem::take(&mut spans), std::mem::take(&mut plain_text).trim().to_string(), (pw, ph)));
                    in_page = false;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    pages_out
}

fn parse_pdf_outlines(pdf_path: &Path, pw_opt: Option<&str>, total_pages: usize) -> Vec<TocEntry> {
    let mut cmd = Command::new("mutool");
    cmd.arg("show");
    if let Some(pw) = pw_opt { if !pw.is_empty() { cmd.arg("-p").arg(pw); } }
    cmd.arg(pdf_path).arg("outline").stderr(Stdio::null());
    let Ok(out) = cmd.output() else { return Vec::new(); };
    if !out.status.success() { return Vec::new(); }

    let mut toc = Vec::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let indent = line.chars().take_while(|c| *c == ' ' || *c == '\\t').count();
        let level = (indent / 2).min(4);
        let trimmed = line.trim().trim_start_matches('+').trim_start_matches('-').trim();
        if trimmed.is_empty() { continue; }
        let mut title = trimmed.trim_matches('"').to_string();
        let mut target_chap = 0usize;
        if let Some(p_idx) = trimmed.rfind("#page=") {
            title = trimmed[..p_idx].trim().trim_matches('"').to_string();
            let p_str: String = trimmed[p_idx + 6..].chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(p_num) = p_str.parse::<usize>() {
                target_chap = p_num.saturating_sub(1).min(total_pages.saturating_sub(1));
            }
        }
        if !title.is_empty() {
            toc.push(TocEntry { title, level, chapter_idx: target_chap, anchor: String::new() });
        }
    }
    toc
}

#[allow(dead_code)]
fn split_pdf_reflow_per_page(raw_html: &str, total_pages: usize) -> Vec<String> {
    let mut pages = vec![String::new(); total_pages];
    let is_zero_based = raw_html.contains("id=\\"page0");
    let mut cur_idx: Option<usize> = None;
    for line in raw_html.lines() {
        if let Some(id_pos) = line.find("<div id=\\"page") {
            let num_part: String = line[id_pos + 13..].chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(n) = num_part.parse::<usize>() {
                let zero_based = if is_zero_based { n } else { n.saturating_sub(1) };
                if zero_based < total_pages { cur_idx = Some(zero_based); }
            }
        }
        if let Some(i) = cur_idx {
            pages[i].push_str(line);
            pages[i].push('\\n');
        }
    }
    pages
}

fn extract_ascii_objects(raw: &[u8]) -> HashMap<u32, String> {
    let txt = String::from_utf8_lossy(raw);
    let mut map = HashMap::new();
    let mut pos = 0usize;
    while let Some(obj_rel) = txt[pos..].find(" 0 obj") {
        let abs = pos + obj_rel;
        let line_start = txt[..abs].rfind('\\n').map(|x| x + 1).unwrap_or(0);
        if let Ok(obj_id) = txt[line_start..abs].trim().parse::<u32>() {
            if let Some(end_rel) = txt[abs..].find("endobj") {
                map.insert(obj_id, txt[abs + 6..abs + end_rel].to_string());
                pos = abs + end_rel + 6;
                continue;
            }
        }
        pos = abs + 6;
    }
    map
}

fn parse_pdf_rect_nums(dict: &str, key: &str) -> Option<(f64, f64, f64, f64)> {
    let idx = dict.find(key)?;
    let br = dict[idx..].find('[')?;
    let end = dict[idx + br..].find(']')?;
    let inside = &dict[idx + br + 1..idx + br + end];
    let nums: Vec<f64> = inside.split_whitespace().filter_map(|s| s.parse::<f64>().ok()).collect();
    if nums.len() >= 4 { Some((nums[0], nums[1], nums[2], nums[3])) } else { None }
}

fn find_page_object_ids_and_boxes(clean_pdf_bytes: &[u8]) -> (u32, Vec<(u32, (f64, f64, f64, f64))>) {
    let objs = extract_ascii_objects(clean_pdf_bytes);
    let max_id = objs.keys().copied().max().unwrap_or(1);
    let mut pages = Vec::new();
    let mut ordered_ids: Vec<u32> = objs.keys().copied().collect();
    ordered_ids.sort_unstable();
    for id in ordered_ids {
        let body = &objs[&id];
        if body.contains("/Type /Page") && !body.contains("/Type /Pages") {
            let mbox = parse_pdf_rect_nums(body, "/MediaBox").unwrap_or((0.0, 0.0, 612.0, 792.0));
            pages.push((id, mbox));
        }
    }
    (max_id, pages)
}

fn extract_existing_links_and_annots(clean_pdf: &Path, page_dims: &[(f64, f64)]) -> (Vec<Vec<PdfLink>>, Vec<Highlight>, Vec<InkStroke>, Vec<PdfShape>) {
    let mut page_links = vec![Vec::new(); page_dims.len()];
    let mut hls = Vec::new();
    let mut inks = Vec::new();
    let mut shapes = Vec::new();
    let Ok(bytes) = fs::read(clean_pdf) else { return (page_links, hls, inks, shapes); };
    let objs = extract_ascii_objects(&bytes);

    let mut page_idx = 0usize;
    let mut ids: Vec<u32> = objs.keys().copied().collect();
    ids.sort_unstable();
    for id in ids {
        let body = &objs[&id];
        if !(body.contains("/Type /Page") && !body.contains("/Type /Pages")) { continue; }
        let (pw, ph) = page_dims.get(page_idx).copied().unwrap_or((612.0, 792.0));
        if let Some(a_pos) = body.find("/Annots") {
            let after = body[a_pos + 7..].trim_start();
            let annots_slice_opt = if after.starts_with('[') {
                after.find(']').map(|br2| &after[1..br2])
            } else {
                let ref_id = after.split_whitespace().next().and_then(|s| s.parse::<u32>().ok());
                ref_id.and_then(|rid| objs.get(&rid)).and_then(|arr_body| {
                    let b1 = arr_body.find('[')?;
                    let b2 = arr_body[b1..].find(']')?;
                    Some(&arr_body[b1 + 1..b1 + b2])
                })
            };
            if let Some(inside) = annots_slice_opt {
                for tok in inside.split(" 0 R") {
                    if let Ok(aid) = tok.trim().parse::<u32>() {
                        if let Some(abody) = objs.get(&aid) {
                                if let Some((x0, y0, x1, y1)) = parse_pdf_rect_nums(abody, "/Rect") {
                                    let nx0 = (x0 / pw).clamp(0.0, 1.0);
                                    let nx1 = (x1 / pw).clamp(0.0, 1.0);
                                    let ny0 = ((ph - y1) / ph).clamp(0.0, 1.0);
                                    let ny1 = ((ph - y0) / ph).clamp(0.0, 1.0);
                                    if abody.contains("/Subtype /Link") {
                                        let mut uri = None;
                                        if let Some(u_pos) = abody.find("/URI") {
                                            if let Some(p1) = abody[u_pos..].find('(') {
                                                if let Some(p2) = abody[u_pos + p1..].find(')') {
                                                    uri = Some(abody[u_pos + p1 + 1..u_pos + p1 + p2].to_string());
                                                }
                                            }
                                        }
                                        if page_idx < page_links.len() {
                                            page_links[page_idx].push(PdfLink { x0: nx0, y0: ny0, x1: nx1, y1: ny1, target_page: None, uri });
                                        }
                                    } else if abody.contains("/Subtype /Highlight") {
                                        hls.push(Highlight {
                                            chapter: page_idx,
                                            chapter_title: format!("Page {}", page_idx + 1),
                                            text: "[PDF Highlight]".to_string(),
                                            color: "yellow".to_string(),
                                            style: "highlight".to_string(),
                                            created: now_secs(),
                                            pdf_rect: Some((nx0, ny0, nx1, ny1)),
                                            ..Default::default()
                                        });
                                    } else if abody.contains("/Subtype /Square") || abody.contains("/Subtype /Circle") || abody.contains("/Subtype /Stamp") || abody.contains("/Subtype /Text") {
                                        let kind = if abody.contains("/Circle") { "circle" }
                                            else if abody.contains("/Stamp") { "stamp" }
                                            else if abody.contains("/Text") { "note" }
                                            else { "rect" };
                                        shapes.push(PdfShape {
                                            page: page_idx,
                                            kind: kind.to_string(),
                                            color: "#dc2626".to_string(),
                                            width: 2.0,
                                            label: if kind == "stamp" { "APPROVED".to_string() } else { String::new() },
                                            rect: (nx0, ny0, nx1, ny1),
                                        });
                                    } else if abody.contains("/Subtype /Ink") {
                                        inks.push(InkStroke {
                                            page: page_idx,
                                            color: "#dc2626".to_string(),
                                            width: 2.5,
                                            points: vec![(nx0, ny0), (nx1, ny1)],
                                        });
                                    }
                                }
                        }
                    }
                }
            }
        }
        page_idx += 1;
    }
    (page_links, hls, inks, shapes)
}

// Writes embedded PDF /Annot objects (Highlight, Ink, Square, Circle, Line/Arrow, Stamp, Sticky Note)
// directly into a PDF file using mutool clean + valid incremental PDF update (#1)
pub fn export_pdf_with_annotations(
    src_pdf: &Path,
    out_pdf: &Path,
    highlights: &[Highlight],
    inks: &[InkStroke],
    shapes: &[PdfShape],
    password_opt: Option<&str>,
) -> Result<String, String> {
    let tmp_clean = cache_dir().join("tmp_annot_clean.pdf");
    let mut cmd = Command::new("mutool");
    cmd.arg("clean").arg("-d");
    if let Some(pw) = password_opt { if !pw.is_empty() { cmd.arg("-p").arg(pw); } }
    let st = cmd.arg(src_pdf).arg(&tmp_clean).status().map_err(|e| format!("mutool clean failed: {}", e))?;
    if !st.success() { return Err("Could not prepare PDF for annotation export.".to_string()); }

    let mut base_bytes = fs::read(&tmp_clean).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&tmp_clean);
    let base_text = String::from_utf8_lossy(&base_bytes);

    let prev_xref = base_text.rfind("startxref").and_then(|pos| {
        base_text[pos + 9..].split_whitespace().next().and_then(|n| n.parse::<usize>().ok())
    }).unwrap_or(0);
    let root_id = base_text.rfind("/Root ").and_then(|pos| {
        base_text[pos + 6..].split_whitespace().next().and_then(|n| n.parse::<u32>().ok())
    }).unwrap_or(1);

    let (max_id, pages_info) = find_page_object_ids_and_boxes(&base_bytes);
    if pages_info.is_empty() {
        return Err("Could not locate PDF page dictionary objects.".to_string());
    }

    let objs_map = extract_ascii_objects(&base_bytes);
    let mut next_id = max_id + 1;
    let mut new_objs: Vec<(u32, String)> = Vec::new();

    for (page_idx, (page_obj_id, (mx0, my0, mx1, my1))) in pages_info.iter().enumerate() {
        let pw = (mx1 - mx0).max(1.0);
        let ph = (my1 - my0).max(1.0);
        let to_pdf_x = |nx: f64| -> f64 { mx0 + nx.clamp(0.0, 1.0) * pw };
        let to_pdf_y = |ny: f64| -> f64 { my1 - ny.clamp(0.0, 1.0) * ph };

        let mut annot_ids = Vec::new();

        for hl in highlights.iter().filter(|h| h.chapter == page_idx) {
            if let Some((nx0, ny0, nx1, ny1)) = hl.pdf_rect {
                let x0 = to_pdf_x(nx0); let x1 = to_pdf_x(nx1);
                let y_top = to_pdf_y(ny0); let y_bot = to_pdf_y(ny1);
                let (r, g, b) = match hl.color.as_str() {
                    "green" => (0.52, 0.94, 0.67),
                    "blue" => (0.58, 0.77, 0.99),
                    "pink" => (0.98, 0.66, 0.83),
                    _ => (0.99, 0.88, 0.28),
                };
                let aid = next_id; next_id += 1;
                let contents = hl.note.replace(['(', ')', '\\\\'], " ");
                new_objs.push((aid, format!(
                    "<< /Type /Annot /Subtype /Highlight /Rect [{:.2} {:.2} {:.2} {:.2}] /QuadPoints [{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} {:.2}] /C [{:.2} {:.2} {:.2}] /Contents ({}) /F 4 >>",
                    x0, y_bot, x1, y_top, x0, y_top, x1, y_top, x0, y_bot, x1, y_bot, r, g, b, contents
                )));
                annot_ids.push(aid);
            }
        }

        for ink in inks.iter().filter(|s| s.page == page_idx && s.points.len() >= 2) {
            let mut min_px = f64::MAX; let mut min_py = f64::MAX;
            let mut max_px = f64::MIN; let mut max_py = f64::MIN;
            let mut pts_str = String::new();
            for (nx, ny) in &ink.points {
                let px = to_pdf_x(*nx); let py = to_pdf_y(*ny);
                min_px = min_px.min(px); min_py = min_py.min(py);
                max_px = max_px.max(px); max_py = max_py.max(py);
                pts_str.push_str(&format!("{:.2} {:.2} ", px, py));
            }
            let (cr, cg, cb) = parse_hex_rgb(&ink.color, (220, 38, 38));
            let ca = parse_rgba_alpha(&ink.color);
            let aid = next_id; next_id += 1;
            new_objs.push((aid, format!(
                "<< /Type /Annot /Subtype /Ink /Rect [{:.2} {:.2} {:.2} {:.2}] /InkList [[{}]] /BS << /W {:.1} >> /C [{:.2} {:.2} {:.2}] /CA {:.2} /F 4 >>",
                min_px - 4.0, min_py - 4.0, max_px + 4.0, max_py + 4.0,
                pts_str.trim(), ink.width.max(1.0),
                (cr as f64) / 255.0, (cg as f64) / 255.0, (cb as f64) / 255.0, ca
            )));
            annot_ids.push(aid);
        }

        for sh in shapes.iter().filter(|s| s.page == page_idx) {
            let x0 = to_pdf_x(sh.rect.0); let y_top = to_pdf_y(sh.rect.1);
            let x1 = to_pdf_x(sh.rect.2); let y_bot = to_pdf_y(sh.rect.3);
            let (rx0, rx1) = (x0.min(x1), x0.max(x1));
            let (ry0, ry1) = (y_bot.min(y_top), y_bot.max(y_top));
            let (cr, cg, cb) = parse_hex_rgb(&sh.color, (220, 38, 38));
            let c_str = format!("{:.2} {:.2} {:.2}", (cr as f64) / 255.0, (cg as f64) / 255.0, (cb as f64) / 255.0);
            let label = sh.label.replace(['(', ')', '\\\\'], " ");
            let aid = next_id; next_id += 1;
            let dict = match sh.kind.as_str() {
                "circle" => format!("<< /Type /Annot /Subtype /Circle /Rect [{:.2} {:.2} {:.2} {:.2}] /C [{}] /BS << /W {:.1} >> /F 4 >>", rx0, ry0, rx1, ry1, c_str, sh.width),
                "line" => format!("<< /Type /Annot /Subtype /Line /Rect [{:.2} {:.2} {:.2} {:.2}] /L [{:.2} {:.2} {:.2} {:.2}] /C [{}] /BS << /W {:.1} >> /F 4 >>", rx0, ry0, rx1, ry1, x0, y_top, x1, y_bot, c_str, sh.width),
                "arrow" => format!("<< /Type /Annot /Subtype /Line /Rect [{:.2} {:.2} {:.2} {:.2}] /L [{:.2} {:.2} {:.2} {:.2}] /LE [/None /ClosedArrow] /C [{}] /BS << /W {:.1} >> /F 4 >>", rx0, ry0, rx1, ry1, x0, y_top, x1, y_bot, c_str, sh.width),
                "stamp" => format!("<< /Type /Annot /Subtype /Stamp /Name /Approved /Rect [{:.2} {:.2} {:.2} {:.2}] /Contents ({}) /C [{}] /F 4 >>", rx0, ry0, rx1.max(rx0 + 90.0), ry1.max(ry0 + 30.0), label, c_str),
                "note" => format!("<< /Type /Annot /Subtype /Text /Rect [{:.2} {:.2} {:.2} {:.2}] /Contents ({}) /C [1.0 0.9 0.2] /F 4 >>", rx0, ry1 - 24.0, rx0 + 24.0, ry1, label),
                _ => format!("<< /Type /Annot /Subtype /Square /Rect [{:.2} {:.2} {:.2} {:.2}] /C [{}] /BS << /W {:.1} >> /F 4 >>", rx0, ry0, rx1, ry1, c_str, sh.width),
            };
            new_objs.push((aid, dict));
            annot_ids.push(aid);
        }

        if !annot_ids.is_empty() {
            if let Some(orig_page_dict) = objs_map.get(page_obj_id) {
                let refs: String = annot_ids.iter().map(|id| format!("{} 0 R", id)).collect::<Vec<_>>().join(" ");
                if let Some(apos) = orig_page_dict.find("/Annots") {
                    let tail = &orig_page_dict[apos + 7..];
                    let ws_len = tail.len() - tail.trim_start().len();
                    if tail.trim_start().starts_with('[') {
                        let br_idx = apos + 7 + ws_len;
                        let mut updated_page = String::with_capacity(orig_page_dict.len() + refs.len() + 2);
                        updated_page.push_str(&orig_page_dict[..br_idx + 1]);
                        updated_page.push_str(&refs);
                        updated_page.push(' ');
                        updated_page.push_str(&orig_page_dict[br_idx + 1..]);
                        new_objs.push((*page_obj_id, updated_page));
                    } else if let Some(ref_arr_id) = tail.split_whitespace().next().and_then(|s| s.parse::<u32>().ok()) {
                        if let Some(orig_arr) = objs_map.get(&ref_arr_id) {
                            if let Some(br_idx) = orig_arr.find('[') {
                                let mut updated_arr = String::with_capacity(orig_arr.len() + refs.len() + 2);
                                updated_arr.push_str(&orig_arr[..br_idx + 1]);
                                updated_arr.push_str(&refs);
                                updated_arr.push(' ');
                                updated_arr.push_str(&orig_arr[br_idx + 1..]);
                                new_objs.push((ref_arr_id, updated_arr));
                            }
                        }
                    }
                } else {
                    let updated_page = orig_page_dict.replacen("<<", &format!("<< /Annots [{}] ", refs), 1);
                    new_objs.push((*page_obj_id, updated_page));
                }
            }
        }
    }

    if !new_objs.is_empty() {
        let mut append = String::from("\\n");
        let mut offsets: Vec<(u32, usize)> = Vec::new();
        for (oid, body) in &new_objs {
            let off = base_bytes.len() + append.len();
            offsets.push((*oid, off));
            append.push_str(&format!("{} 0 obj\\n{}\\nendobj\\n", oid, body));
        }
        let xref_offset = base_bytes.len() + append.len();
        append.push_str("xref\\n");
        for (oid, off) in &offsets {
            append.push_str(&format!("{} 1\\n{:010} 00000 n \\n", oid, off));
        }
        append.push_str(&format!(
            "trailer\\n<< /Size {} /Root {} 0 R /Prev {} >>\\nstartxref\\n{}\\n%%EOF\\n",
            next_id, root_id, prev_xref, xref_offset
        ));
        base_bytes.extend_from_slice(append.as_bytes());
    }

    let mut out_f = File::create(out_pdf).map_err(|e| e.to_string())?;
    out_f.write_all(&base_bytes).map_err(|e| e.to_string())?;
    Ok(format!("Saved annotated PDF to {}", out_pdf.display()))
}

fn parse_pages_count_from_info(text: &str) -> usize {
    for line in text.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("Pages:") {
            if let Some(tok) = rest.split_whitespace().next() {
                if let Ok(n) = tok.parse::<usize>() {
                    if n > 0 { return n; }
                }
            }
        }
    }
    0
}

#[derive(Debug, Clone, Default)]
pub struct SinglePageAnnots {
    pub highlights: Vec<Highlight>,
    pub inks: Vec<InkStroke>,
    pub shapes: Vec<PdfShape>,
}

pub fn search_pdf_streaming(
    pdf_path: &Path,
    pw_opt: Option<&str>,
    query: &str,
    start_after_idx: usize,
) -> Option<usize> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() { return None; }
    let mut cmd = Command::new("pdftotext");
    if let Some(pw) = pw_opt { if !pw.is_empty() { cmd.arg("-upw").arg(pw); } }
    cmd.arg(pdf_path).arg("-").stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let stdout = child.stdout.take()?;
    let mut reader = BufReader::new(stdout);
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut page_idx = 0usize;
    let mut first_wrap: Option<usize> = None;
    let mut found_after: Option<usize> = None;

    loop {
        buf.clear();
        match reader.read_until(0x0c, &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let text = String::from_utf8_lossy(&buf).to_ascii_lowercase();
                if text.contains(&q) {
                    if page_idx > start_after_idx {
                        found_after = Some(page_idx);
                        break;
                    } else if first_wrap.is_none() {
                        first_wrap = Some(page_idx);
                    }
                }
                page_idx += 1;
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    found_after.or(first_wrap)
}

pub fn ensure_pdf_page_loaded(page: &mut PdfPageData, pw_opt: Option<&str>, need_reflow: bool) -> SinglePageAnnots {
    let mut annots = SinglePageAnnots::default();
    if !page.loaded {
        let _ = fs::create_dir_all(&page.cache_dir);
        let page_arg = page.page_num.to_string();

        if !page.image_path.exists() {
            if page.use_mutool {
                let mut c1 = Command::new("mutool");
                c1.arg("draw").arg("-r").arg("108");
                if let Some(pw) = pw_opt { if !pw.is_empty() { c1.arg("-p").arg(pw); } }
                let _ = c1.arg("-o").arg(&page.image_path).arg(&page.pdf_path).arg(&page_arg)
                    .stdout(Stdio::null()).stderr(Stdio::null()).status();
            } else {
                let prefix = page.cache_dir.join(format!("page_{:04}", page.page_num));
                let _ = Command::new("pdftoppm")
                    .arg("-png").arg("-r").arg("108")
                    .arg("-f").arg(&page_arg).arg("-l").arg(&page_arg).arg("-singlefile")
                    .arg(&page.pdf_path).arg(&prefix)
                    .stdout(Stdio::null()).stderr(Stdio::null()).status();
            }
        }

        let mut page_dims = (612.0f64, 792.0f64);
        if page.use_mutool {
            let stext_page = page.cache_dir.join(format!("stext_{:04}.xml", page.page_num));
            if !stext_page.exists() {
                let mut c2 = Command::new("mutool");
                c2.arg("draw").arg("-F").arg("stext");
                if let Some(pw) = pw_opt { if !pw.is_empty() { c2.arg("-p").arg(pw); } }
                let _ = c2.arg("-o").arg(&stext_page).arg(&page.pdf_path).arg(&page_arg)
                    .stdout(Stdio::null()).stderr(Stdio::null()).status();
            }
            if let Some((crop_box, spans, plain_text, dims)) = parse_mupdf_stext_pages(&stext_page).into_iter().next() {
                page.crop_box = crop_box;
                page.spans = spans;
                page.plain_text = plain_text;
                page_dims = dims;
            }

            // Lightweight single-page link & embedded annotation extraction (8 MB guard)
            let tmp_pdf = page.cache_dir.join(format!("annot_p{:04}.pdf", page.page_num));
            let mut c_ann = Command::new("mutool");
            c_ann.arg("clean").arg("-d");
            if let Some(pw) = pw_opt { if !pw.is_empty() { c_ann.arg("-p").arg(pw); } }
            let ok = c_ann.arg(&page.pdf_path).arg(&tmp_pdf).arg(&page_arg)
                .stdout(Stdio::null()).stderr(Stdio::null()).status()
                .map(|s| s.success()).unwrap_or(false);
            if ok {
                let size_ok = fs::metadata(&tmp_pdf).map(|m| m.len() <= 8 * 1024 * 1024).unwrap_or(false);
                if size_ok {
                    let (mut plinks, mut phls, mut pinks, mut pshapes) = extract_existing_links_and_annots(&tmp_pdf, &[page_dims]);
                    if let Some(l) = plinks.pop() { page.links = l; }
                    let real_idx = page.page_num.saturating_sub(1);
                    for h in &mut phls { h.chapter = real_idx; h.chapter_title = format!("Page {}", page.page_num); }
                    for k in &mut pinks { k.page = real_idx; }
                    for sh in &mut pshapes { sh.page = real_idx; }
                    annots.highlights = phls;
                    annots.inks = pinks;
                    annots.shapes = pshapes;
                }
            }
            let _ = fs::remove_file(&tmp_pdf);
        } else if page.plain_text.is_empty() {
            if let Ok(out) = Command::new("pdftotext")
                .arg("-f").arg(&page_arg).arg("-l").arg(&page_arg)
                .arg(&page.pdf_path).arg("-")
                .stderr(Stdio::null()).output()
            {
                if out.status.success() {
                    let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    page.plain_text = if txt.len() > 120_000 { txt[..floor_char_boundary(&txt, 120_000)].to_string() } else { txt };
                }
            }
        }

        page.loaded = true;
    }

    if need_reflow && !page.reflow_loaded {
        let _ = fs::create_dir_all(&page.cache_dir);
        let page_arg = page.page_num.to_string();
        let mut html_out = String::new();
        if page.use_mutool {
            let reflow_page = page.cache_dir.join(format!("reflow_{:04}.html", page.page_num));
            if !reflow_page.exists() {
                let mut c3 = Command::new("mutool");
                c3.arg("draw").arg("-F").arg("html");
                if let Some(pw) = pw_opt { if !pw.is_empty() { c3.arg("-p").arg(pw); } }
                let _ = c3.arg("-o").arg(&reflow_page).arg(&page.pdf_path).arg(&page_arg)
                    .stdout(Stdio::null()).stderr(Stdio::null()).status();
            }
            html_out = fs::read_to_string(&reflow_page).unwrap_or_default();
        }
        if html_out.trim().is_empty() {
            html_out = format!(
                "<p>{}</p><img src='file://{}' style='max-width:100%'/>",
                escape_html(&page.plain_text),
                page.image_path.display()
            );
        }
        page.reflow_html = html_out;
        page.reflow_loaded = true;
    }

    annots
}

fn load_pdf(path: &Path, pw_opt: Option<&str>) -> Result<LoadedBook, String> {
    let mutool_ok = Command::new("which").arg("mutool").output().map(|o| o.status.success()).unwrap_or(false);
    let mut total_pages = 0usize;

    if mutool_ok {
        let mut info_cmd = Command::new("mutool");
        info_cmd.arg("info");
        if let Some(pw) = pw_opt { if !pw.is_empty() { info_cmd.arg("-p").arg(pw); } }
        let out = info_cmd.arg(path).output().map_err(|e| format!("mutool info failed: {}", e))?;
        let stderr = String::from_utf8_lossy(&out.stderr).to_ascii_lowercase();
        if !out.status.success() && (stderr.contains("password") || stderr.contains("encrypted")) {
            return Err("PASSWORD_REQUIRED".to_string());
        }
        if out.status.success() {
            total_pages = parse_pages_count_from_info(&String::from_utf8_lossy(&out.stdout));
        }
    }

    if total_pages == 0 {
        let mut pinfo = Command::new("pdfinfo");
        if let Some(pw) = pw_opt { if !pw.is_empty() { pinfo.arg("-upw").arg(pw); } }
        match pinfo.arg(path).output() {
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr).to_ascii_lowercase();
                if !out.status.success() && (stderr.contains("password") || stderr.contains("encrypted")) {
                    return Err("PASSWORD_REQUIRED".to_string());
                }
                if out.status.success() {
                    total_pages = parse_pages_count_from_info(&String::from_utf8_lossy(&out.stdout));
                }
            }
            Err(_) if !mutool_ok => {
                return Err("Install mupdf-tools or poppler-utils to open PDF files.".to_string());
            }
            Err(_) => {}
        }
    }

    if total_pages == 0 {
        return Err("Could not read PDF page count. The file may be corrupted or encrypted.".to_string());
    }

    let bid = book_id_for_path(path);
    let out_dir = cache_dir().join(&bid).join("mupdf");
    fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;

    // Clean up legacy bloated whole-PDF cache files from older versions
    for stale in ["stext.xml", "reflow.html", "clean_inspect.pdf", ".mupdf_v4"] {
        let sp = out_dir.join(stale);
        if sp.exists() { let _ = fs::remove_file(sp); }
    }

    // Generate only a tiny cover thumbnail for page 1 if missing
    let _ = fs::create_dir_all(covers_dir());
    let cover_png = covers_dir().join(format!("{}.png", bid));
    if !cover_png.exists() {
        if mutool_ok {
            let mut cov_cmd = Command::new("mutool");
            cov_cmd.arg("draw").arg("-r").arg("48");
            if let Some(pw) = pw_opt { if !pw.is_empty() { cov_cmd.arg("-p").arg(pw); } }
            let _ = cov_cmd.arg("-o").arg(&cover_png).arg(path).arg("1")
                .stdout(Stdio::null()).stderr(Stdio::null()).status();
        } else {
            let cov_prefix = covers_dir().join(&bid);
            let _ = Command::new("pdftoppm")
                .arg("-png").arg("-r").arg("48")
                .arg("-f").arg("1").arg("-l").arg("1").arg("-singlefile")
                .arg(path).arg(&cov_prefix)
                .stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
    }

    let pdf_path = path.to_path_buf();
    let mut chapters = Vec::with_capacity(total_pages);
    for idx in 0..total_pages {
        let page_num = idx + 1;
        let png_path = out_dir.join(format!("page_{:04}.png", page_num));
        chapters.push(BookChapter {
            title: format!("Page {}", page_num),
            href_name: format!("page_{}", page_num),
            content: ChapterContent::PdfPage(PdfPageData {
                page_num,
                image_path: png_path,
                pdf_path: pdf_path.clone(),
                cache_dir: out_dir.clone(),
                loaded: false,
                reflow_loaded: false,
                use_mutool: mutool_ok,
                crop_box: (0.0, 0.0, 1.0, 1.0),
                spans: Vec::new(),
                links: Vec::new(),
                plain_text: String::new(),
                reflow_html: String::new(),
            }),
        });
    }

    let mut toc = if mutool_ok {
        parse_pdf_outlines(path, pw_opt, total_pages)
    } else {
        Vec::new()
    };
    if toc.is_empty() {
        toc = chapters.iter().enumerate().map(|(i, c)| TocEntry {
            title: c.title.clone(), level: 0, chapter_idx: i, anchor: String::new()
        }).collect();
    }

    Ok(LoadedBook {
        title: path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "PDF".to_string()),
        author: "MuPDF Document".to_string(),
        format: "PDF".to_string(),
        cover_path: if cover_png.exists() { Some(cover_png) } else { None },
        chapters,
        toc,
        footnotes: HashMap::new(),
        imported_highlights: Vec::new(),
        imported_strokes: Vec::new(),
        imported_shapes: Vec::new(),
    })
}

fn decompress_palmdoc(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() * 2);
    let mut i = 0;
    while i < data.len() {
        let b = data[i]; i += 1;
        if b == 0 { out.push(0); }
        else if (1..=8).contains(&b) {
            let count = b as usize;
            let end = (i + count).min(data.len());
            out.extend_from_slice(&data[i..end]);
            i = end;
        } else if b <= 0x7F { out.push(b); }
        else if b >= 0xC0 { out.push(b' '); out.push(b ^ 0x80); }
        else {
            if i >= data.len() { break; }
            let b2 = data[i]; i += 1;
            let combined = (((b as u16) << 8) | (b2 as u16)) & 0x3FFF;
            let distance = ((combined >> 3) & 0x07FF) as usize;
            let length = ((combined & 0x07) + 3) as usize;
            if distance == 0 || distance > out.len() { continue; }
            for _ in 0..length {
                let byte = out[out.len() - distance];
                out.push(byte);
            }
        }
    }
    out
}

pub fn ensure_lazy_image_loaded(img: &mut LazyImageData) {
    if img.loaded && img.image_path.exists() { return; }
    if let Some(parent) = img.image_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if !img.image_path.exists() {
        match img.kind {
            LazyImageKind::Djvu => {
                let page_arg = format!("-page={}", img.page_num);
                let _ = Command::new("ddjvu")
                    .arg("-format=ppm")
                    .arg("-size=1400x2000")
                    .arg(&page_arg)
                    .arg(&img.source_path)
                    .arg(&img.image_path)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            LazyImageKind::Cbz => {
                if let Ok(file) = File::open(&img.source_path) {
                    if let Ok(mut archive) = ZipArchive::new(file) {
                        if let Ok(mut entry) = archive.by_name(&img.entry_name) {
                            if let Ok(mut out_f) = File::create(&img.image_path) {
                                let _ = std::io::copy(&mut entry, &mut out_f);
                            }
                        }
                    }
                }
            }
        }
    }
    img.loaded = img.image_path.exists();
}

fn split_html_into_chapters(html: &str, base_dir: Option<PathBuf>, max_bytes: usize, label_prefix: &str) -> Vec<BookChapter> {
    let mut chapters = Vec::new();
    let mut start = 0usize;
    let total = html.len();
    let mut idx = 1usize;

    while start < total {
        let mut end = floor_char_boundary(html, (start + max_bytes).min(total));
        if end < total {
            let window = &html[start..end];
            if let Some(pb) = window.rfind("<mbp:pagebreak") {
                if pb > max_bytes / 4 { end = start + pb; }
            } else if let Some(pe) = window.rfind("</p>") {
                if pe > max_bytes / 4 { end = start + pe + 4; }
            } else if let Some(br) = window.rfind("<br") {
                if br > max_bytes / 3 { end = start + br; }
            } else if let Some(sec) = window.rfind("</section>") {
                if sec > max_bytes / 4 { end = start + sec + 10; }
            }
        }
        if end <= start {
            end = ceil_char_boundary(html, (start + 1).min(total));
        }
        let chunk = html[start..end].trim();
        if !chunk.is_empty() {
            let plain = strip_html_to_text(chunk);
            let title = first_heading_from_html(chunk).unwrap_or_else(|| format!("{} {}", label_prefix, idx));
            chapters.push(BookChapter {
                title,
                href_name: format!("{}_{}", label_prefix.to_ascii_lowercase(), idx),
                content: ChapterContent::HtmlInline {
                    html: chunk.to_string(),
                    base_dir: base_dir.clone(),
                    plain_text: plain,
                },
            });
            idx += 1;
        }
        start = end;
    }

    if chapters.is_empty() {
        chapters.push(BookChapter {
            title: format!("{} 1", label_prefix),
            href_name: format!("{}_1", label_prefix.to_ascii_lowercase()),
            content: ChapterContent::HtmlInline {
                html: "<p>Empty document.</p>".to_string(),
                base_dir,
                plain_text: String::new(),
            },
        });
    }
    chapters
}

fn strip_fb2_binaries(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(256_000));
    let mut rest = raw;
    while let Some(start) = rest.find("<binary") {
        out.push_str(&rest[..start]);
        let after = &rest[start..];
        if let Some(end) = after.find("</binary>") {
            rest = &after[end + 9..];
        } else {
            break;
        }
    }
    out.push_str(rest);
    out
}

fn load_mobi(path: &Path) -> Result<LoadedBook, String> {
    let data = fs::read(path).map_err(|e| e.to_string())?;
    if data.len() < 86 { return Err("Invalid MOBI/PalmDOC file.".to_string()); }
    let raw_t = String::from_utf8_lossy(&data[0..32]).trim_end_matches('\\0').replace('_', " ").trim().to_string();
    let title = if raw_t.is_empty() {
        path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "MOBI".to_string())
    } else { raw_t };

    let num_records = u16::from_be_bytes([data[76], data[77]]) as usize;
    if num_records < 2 || data.len() < 78 + num_records * 8 { return Err("Corrupt MOBI record table.".to_string()); }
    let mut offsets = Vec::with_capacity(num_records + 1);
    for idx in 0..num_records {
        let base = 78 + idx * 8;
        let off = u32::from_be_bytes([data[base], data[base + 1], data[base + 2], data[base + 3]]) as usize;
        offsets.push(off.min(data.len()));
    }
    offsets.push(data.len());

    let rec0 = &data[offsets[0]..offsets[1]];
    if rec0.len() < 16 { return Err("Missing PalmDOC header.".to_string()); }
    let compression = u16::from_be_bytes([rec0[0], rec0[1]]);
    let enc_type = u16::from_be_bytes([rec0[12], rec0[13]]);
    if enc_type != 0 {
        return Err("This Kindle/MOBI file is DRM-locked. Only DRM-free MOBI/AZW files are supported.".to_string());
    }
    let text_records = u16::from_be_bytes([rec0[8], rec0[9]]) as usize;
    let mut raw_text = Vec::new();
    for r in 1..=text_records.min(num_records.saturating_sub(1)) {
        let slice = &data[offsets[r]..offsets[r + 1]];
        match compression {
            1 => raw_text.extend_from_slice(slice),
            2 => raw_text.extend_from_slice(&decompress_palmdoc(slice)),
            17480 => return Err("HuffDic-compressed MOBI/KF8 requires Calibre conversion to EPUB/MOBI.".to_string()),
            _ => raw_text.extend_from_slice(slice),
        }
    }

    let decoded = String::from_utf8_lossy(&raw_text).to_string();
    let chapters = split_html_into_chapters(&decoded, None, 28_000, "Chapter");
    let toc = chapters.iter().enumerate().map(|(i, c)| TocEntry {
        title: c.title.clone(), level: 0, chapter_idx: i, anchor: String::new(),
    }).collect();
    Ok(LoadedBook {
        title,
        author: "MOBI / Kindle".to_string(),
        format: "MOBI".to_string(),
        cover_path: None,
        chapters,
        toc,
        footnotes: HashMap::new(),
        imported_highlights: Vec::new(),
        imported_strokes: Vec::new(),
        imported_shapes: Vec::new(),
    })
}

fn load_djvu(path: &Path) -> Result<LoadedBook, String> {
    let bid = book_id_for_path(path);
    let out_dir = cache_dir().join(&bid).join("djvu");
    fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let n_out = Command::new("djvused").arg("-e").arg("n").arg(path)
        .stderr(Stdio::null()).output()
        .map_err(|e| format!("Install djvulibre-bin for DJVU: {}", e))?;
    let total_pages: usize = String::from_utf8_lossy(&n_out.stdout).trim().parse().unwrap_or(0);
    if total_pages == 0 {
        return Err("Could not read DJVU page count.".to_string());
    }

    let _ = fs::create_dir_all(covers_dir());
    let cover_ppm = covers_dir().join(format!("{}_djvu.ppm", bid));
    if !cover_ppm.exists() {
        let _ = Command::new("ddjvu")
            .arg("-format=ppm").arg("-page=1").arg("-size=360x520")
            .arg(path).arg(&cover_ppm)
            .stdout(Stdio::null()).stderr(Stdio::null()).status();
    }

    let src = path.to_path_buf();
    let mut chapters = Vec::with_capacity(total_pages);
    for i in 0..total_pages {
        let page_num = i + 1;
        let dst = out_dir.join(format!("page_{:04}.ppm", page_num));
        chapters.push(BookChapter {
            title: format!("Page {}", page_num),
            href_name: format!("djvu_{}", page_num),
            content: ChapterContent::LazyImage(LazyImageData {
                page_num,
                image_path: dst,
                source_path: src.clone(),
                entry_name: String::new(),
                kind: LazyImageKind::Djvu,
                loaded: false,
            }),
        });
    }
    let toc = chapters.iter().enumerate().map(|(i, c)| TocEntry { title: c.title.clone(), level: 0, chapter_idx: i, anchor: String::new() }).collect();
    Ok(LoadedBook {
        title: path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "DJVU".to_string()),
        author: "DJVU Document".to_string(),
        format: "DJVU".to_string(),
        cover_path: if cover_ppm.exists() { Some(cover_ppm) } else { None },
        chapters,
        toc,
        footnotes: HashMap::new(),
        imported_highlights: Vec::new(),
        imported_strokes: Vec::new(),
        imported_shapes: Vec::new(),
    })
}

fn load_chm(path: &Path) -> Result<LoadedBook, String> {
    let bid = book_id_for_path(path);
    let out_dir = cache_dir().join(&bid).join("chm");
    fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let marker = out_dir.join(".chm_v4");
    if !marker.exists() {
        let status = Command::new("7z").arg("x").arg("-y").arg(format!("-o{}", out_dir.display())).arg(path)
            .stdout(Stdio::null()).stderr(Stdio::null()).status()
            .map_err(|e| format!("Install p7zip-full for CHM: {}", e))?;
        if !status.success() { return Err("Failed to extract CHM.".to_string()); }
        let _ = fs::write(&marker, "1");
    }
    let mut htmls = Vec::new();
    collect_files_by_ext(&out_dir, &["html", "htm"], &mut htmls);
    htmls.sort();
    let mut chapters = Vec::new();
    for (idx, hf) in htmls.into_iter().take(250).enumerate() {
        let fname = hf.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        let fallback_title = hf.file_stem().map(|s| s.to_string_lossy().replace('_', " ")).unwrap_or_else(|| format!("Topic {}", idx + 1));
        chapters.push(BookChapter {
            title: fallback_title,
            href_name: fname,
            content: ChapterContent::HtmlFile { path: hf, plain_text: String::new() },
        });
    }
    let toc = chapters.iter().enumerate().map(|(i, c)| TocEntry { title: c.title.clone(), level: 0, chapter_idx: i, anchor: String::new() }).collect();
    Ok(LoadedBook {
        title: path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "CHM".to_string()),
        author: "CHM Manual".to_string(),
        format: "CHM".to_string(),
        cover_path: None,
        chapters,
        toc,
        footnotes: HashMap::new(),
        imported_highlights: Vec::new(),
        imported_strokes: Vec::new(),
        imported_shapes: Vec::new(),
    })
}

fn collect_files_by_ext(dir: &Path, exts: &[&str], out: &mut Vec<PathBuf>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for ent in entries.flatten() {
            let p = ent.path();
            if p.is_dir() { collect_files_by_ext(&p, exts, out); }
            else if let Some(ext) = p.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) {
                if exts.contains(&ext.as_str()) { out.push(p); }
            }
        }
    }
}

fn load_fb2(path: &Path) -> Result<LoadedBook, String> {
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let stripped = strip_fb2_binaries(&raw);
    let title = first_heading_from_html(&stripped)
        .unwrap_or_else(|| path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "FB2".to_string()));
    let html_body = stripped
        .replace("<book-title>", "<h1>").replace("</book-title>", "</h1>")
        .replace("<subtitle>", "<h3>").replace("</subtitle>", "</h3>")
        .replace("<title>", "<h2>").replace("</title>", "</h2>")
        .replace("<emphasis>", "<em>").replace("</emphasis>", "</em>")
        .replace("<cite>", "<blockquote>").replace("</cite>", "</blockquote>")
        .replace("<poem>", "<blockquote class='poem'>").replace("</poem>", "</blockquote>")
        .replace("<stanza>", "<p>").replace("</stanza>", "</p>")
        .replace("<v>", "").replace("</v>", "<br/>")
        .replace("<empty-line/>", "<br/>");
    let chapters = split_html_into_chapters(&html_body, path.parent().map(|p| p.to_path_buf()), 28_000, "Section");
    let toc = chapters.iter().enumerate().map(|(i, c)| TocEntry {
        title: c.title.clone(), level: 0, chapter_idx: i, anchor: String::new(),
    }).collect();
    Ok(LoadedBook {
        title,
        author: "FictionBook".to_string(),
        format: "FB2".to_string(),
        cover_path: None,
        chapters,
        toc,
        footnotes: HashMap::new(),
        imported_highlights: Vec::new(),
        imported_strokes: Vec::new(),
        imported_shapes: Vec::new(),
    })
}

fn load_cbz(path: &Path) -> Result<LoadedBook, String> {
    let bid = book_id_for_path(path);
    let out_dir = cache_dir().join(&bid).join("cbz");
    fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
    let mut names: Vec<String> = (0..archive.len())
        .filter_map(|i| archive.by_index(i).ok().map(|f| f.name().to_string()))
        .filter(|n| {
            let l = n.to_ascii_lowercase();
            l.ends_with(".jpg") || l.ends_with(".jpeg") || l.ends_with(".png") || l.ends_with(".webp")
        })
        .collect();
    names.sort();

    let mut cover_path = None;
    if let Some(first_name) = names.first() {
        let ext = Path::new(first_name).extension().and_then(|e| e.to_str()).unwrap_or("png");
        let cov_dst = out_dir.join(format!("page_0001.{}", ext));
        if !cov_dst.exists() {
            if let Ok(mut entry) = archive.by_name(first_name) {
                if let Ok(mut out_f) = File::create(&cov_dst) {
                    let _ = std::io::copy(&mut entry, &mut out_f);
                }
            }
        }
        if cov_dst.exists() { cover_path = Some(cov_dst); }
    }

    let src = path.to_path_buf();
    let chapters: Vec<BookChapter> = names.into_iter().enumerate().map(|(idx, name)| {
        let ext = Path::new(&name).extension().and_then(|e| e.to_str()).unwrap_or("png");
        let target = out_dir.join(format!("page_{:04}.{}", idx + 1, ext));
        let already = target.exists();
        BookChapter {
            title: format!("Page {}", idx + 1),
            href_name: format!("cbz_{}", idx + 1),
            content: ChapterContent::LazyImage(LazyImageData {
                page_num: idx + 1,
                image_path: target,
                source_path: src.clone(),
                entry_name: name,
                kind: LazyImageKind::Cbz,
                loaded: already,
            }),
        }
    }).collect();
    let toc = chapters.iter().enumerate().map(|(i, c)| TocEntry { title: c.title.clone(), level: 0, chapter_idx: i, anchor: String::new() }).collect();
    Ok(LoadedBook {
        title: path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "CBZ".to_string()),
        author: "Comic Archive".to_string(),
        format: "CBZ".to_string(),
        cover_path,
        chapters,
        toc,
        footnotes: HashMap::new(),
        imported_highlights: Vec::new(),
        imported_strokes: Vec::new(),
        imported_shapes: Vec::new(),
    })
}

fn load_html_file(path: &Path) -> Result<LoadedBook, String> {
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let title = first_heading_from_html(&raw).unwrap_or_else(|| path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "HTML".to_string()));
    if raw.len() > 36_000 {
        let base_dir = path.parent().map(|p| p.to_path_buf());
        let chapters = split_html_into_chapters(&raw, base_dir, 28_000, "Section");
        let toc: Vec<TocEntry> = chapters
            .iter()
            .enumerate()
            .map(|(i, ch)| TocEntry { title: ch.title.clone(), level: 0, chapter_idx: i, anchor: String::new() })
            .collect();
        return Ok(LoadedBook {
            title, author: "HTML Document".to_string(), format: "HTML".to_string(), cover_path: None,
            chapters, toc, footnotes: HashMap::new(), imported_highlights: Vec::new(), imported_strokes: Vec::new(), imported_shapes: Vec::new(),
        });
    }
    let plain = strip_html_to_text(&raw);
    let toc = vec![TocEntry { title: title.clone(), level: 0, chapter_idx: 0, anchor: String::new() }];
    Ok(LoadedBook {
        title: title.clone(), author: "HTML Document".to_string(), format: "HTML".to_string(), cover_path: None,
        chapters: vec![BookChapter { title, href_name: String::new(), content: ChapterContent::HtmlFile { path: path.to_path_buf(), plain_text: plain } }],
        toc, footnotes: HashMap::new(), imported_highlights: Vec::new(), imported_strokes: Vec::new(), imported_shapes: Vec::new(),
    })
}

pub fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn load_markdown(path: &Path) -> Result<LoadedBook, String> {
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let title = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "Markdown".to_string());
    let mut chapters = Vec::new();
    let mut cur_title = "Introduction".to_string();
    let mut html_buf = String::new();
    let mut plain_buf = String::new();

    for line in raw.lines() {
        if let Some(h) = line.strip_prefix("# ") {
            if !html_buf.is_empty() {
                chapters.push(BookChapter {
                    title: cur_title.clone(),
                    href_name: String::new(),
                    content: ChapterContent::HtmlInline {
                        html: std::mem::take(&mut html_buf),
                        base_dir: None,
                        plain_text: std::mem::take(&mut plain_buf),
                    },
                });
            }
            cur_title = h.trim().to_string();
            html_buf.push_str(&format!("<h1>{}</h1>", escape_html(&cur_title)));
            plain_buf.push_str(&cur_title);
        } else if let Some(h) = line.strip_prefix("## ") {
            html_buf.push_str(&format!("<h2>{}</h2>", escape_html(h.trim())));
            plain_buf.push_str(h.trim());
        } else if !line.trim().is_empty() {
            html_buf.push_str(&format!("<p>{}</p>", escape_html(line)));
            plain_buf.push_str(line); plain_buf.push(' ');
        }
    }
    if !html_buf.is_empty() || chapters.is_empty() {
        chapters.push(BookChapter { title: cur_title, href_name: String::new(), content: ChapterContent::HtmlInline { html: html_buf, base_dir: None, plain_text: plain_buf } });
    }
    let toc = chapters.iter().enumerate().map(|(i, c)| TocEntry { title: c.title.clone(), level: 0, chapter_idx: i, anchor: String::new() }).collect();
    Ok(LoadedBook { title, author: "Markdown".to_string(), format: "MD".to_string(), cover_path: None, chapters, toc, footnotes: HashMap::new(), imported_highlights: Vec::new(), imported_strokes: Vec::new(), imported_shapes: Vec::new() })
}

fn load_txt(path: &Path) -> Result<LoadedBook, String> {
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let title = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "Text Book".to_string());
    let mut chapters = Vec::new();
    let mut html_chunk = String::new();
    let mut plain_chunk = String::new();
    let mut part = 1;

    for para in raw.split("\\n\\n") {
        let p = para.trim();
        if p.is_empty() { continue; }
        html_chunk.push_str(&format!("<p>{}</p>", escape_html(p).replace('\\n', "<br/>")));
        plain_chunk.push_str(p); plain_chunk.push(' ');
        if plain_chunk.len() >= 18000 {
            chapters.push(BookChapter {
                title: format!("Part {}", part),
                href_name: String::new(),
                content: ChapterContent::HtmlInline {
                    html: std::mem::take(&mut html_chunk),
                    base_dir: None,
                    plain_text: std::mem::take(&mut plain_chunk),
                },
            });
            part += 1;
        }
    }
    if !html_chunk.is_empty() || chapters.is_empty() {
        chapters.push(BookChapter { title: format!("Part {}", part), href_name: String::new(), content: ChapterContent::HtmlInline { html: html_chunk, base_dir: None, plain_text: plain_chunk } });
    }
    let toc = chapters.iter().enumerate().map(|(i, c)| TocEntry { title: c.title.clone(), level: 0, chapter_idx: i, anchor: String::new() }).collect();
    Ok(LoadedBook { title, author: "Plain Text".to_string(), format: "TXT".to_string(), cover_path: None, chapters, toc, footnotes: HashMap::new(), imported_highlights: Vec::new(), imported_strokes: Vec::new(), imported_shapes: Vec::new() })
}

pub fn fetch_opds_feed(url: &str) -> Result<Vec<OpdsEntry>, String> {
    let output = Command::new("curl").arg("-fsSL").arg("--max-time").arg("15").arg("-A").arg("MintMoonReader/4.0").arg(url).output().map_err(|e| format!("curl failed: {}", e))?;
    if !output.status.success() { return Err("Could not reach OPDS catalog URL.".to_string()); }
    let xml = String::from_utf8_lossy(&output.stdout);
    let mut reader = Reader::from_str(&xml);
    let mut buf = Vec::new();
    let mut entries = Vec::new();
    let mut in_entry = false;
    let mut active_tag = String::new();
    let (mut cur_title, mut cur_author, mut cur_summary, mut cur_acq, mut cur_nav) = (String::new(), String::new(), String::new(), String::new(), String::new());

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if name == "entry" { in_entry = true; cur_title.clear(); cur_author.clear(); cur_summary.clear(); cur_acq.clear(); cur_nav.clear(); }
                else if in_entry {
                    active_tag = name.clone();
                    if name == "link" { parse_opds_link(&e, url, &mut cur_acq, &mut cur_nav); }
                }
            }
            Ok(Event::Empty(e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if in_entry && name == "link" { parse_opds_link(&e, url, &mut cur_acq, &mut cur_nav); }
            }
            Ok(Event::Text(t)) => {
                if in_entry {
                    if let Ok(val) = t.unescape() {
                        match active_tag.as_str() {
                            "title" => cur_title.push_str(val.as_ref()),
                            "name" => cur_author.push_str(val.as_ref()),
                            "summary" | "content" => cur_summary.push_str(val.as_ref()),
                            _ => {}
                        }
                    }
                }
            }
            Ok(Event::End(e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if name == "entry" && in_entry {
                    let chosen = if !cur_acq.is_empty() { (cur_acq.clone(), true) } else { (cur_nav.clone(), false) };
                    if !chosen.0.is_empty() && !cur_title.trim().is_empty() {
                        entries.push(OpdsEntry {
                            title: cur_title.trim().to_string(),
                            author: if cur_author.trim().is_empty() { "Catalog".to_string() } else { cur_author.trim().to_string() },
                            summary: cur_summary.trim().chars().take(120).collect(),
                            link_url: chosen.0,
                            is_acquisition: chosen.1,
                        });
                    }
                    in_entry = false;
                }
                active_tag.clear();
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    Ok(entries)
}

fn resolve_url(base: &str, href: &str) -> String {
    if href.starts_with("http://") || href.starts_with("https://") { return href.to_string(); }
    if let Some(idx) = base.find("://") {
        let after = &base[idx + 3..];
        let origin = match after.find('/') { Some(s) => &base[..idx + 3 + s], None => base };
        if href.starts_with('/') { return format!("{}{}", origin, href); }
        let dir = base.rsplit_once('/').map(|(d, _)| d).unwrap_or(origin);
        return format!("{}/{}", dir, href);
    }
    href.to_string()
}

fn parse_opds_link(e: &quick_xml::events::BytesStart<'_>, base_url: &str, cur_acq: &mut String, cur_nav: &mut String) {
    let mut href = None; let mut rel = String::new(); let mut ltype = String::new();
    for attr in e.attributes().flatten() {
        match attr.key.as_ref() {
            b"href" => href = Some(String::from_utf8_lossy(&attr.value).to_string()),
            b"rel" => rel = String::from_utf8_lossy(&attr.value).to_string(),
            b"type" => ltype = String::from_utf8_lossy(&attr.value).to_string(),
            _ => {}
        }
    }
    if let Some(h) = href {
        let full = resolve_url(base_url, &h);
        if ltype.contains("epub") || rel.contains("acquisition") {
            if cur_acq.is_empty() || ltype.contains("epub") { *cur_acq = full; }
        } else if ltype.contains("atom+xml") || cur_nav.is_empty() { *cur_nav = full; }
    }
}

pub fn download_opds_epub(url: &str, title: &str, dest_dir: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;
    let safe_name: String = title.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).take(50).collect();
    let target = dest_dir.join(format!("{}.epub", safe_name.trim_matches('_')));
    let status = Command::new("curl").arg("-fsSL").arg("--max-time").arg("30").arg("-A").arg("MintMoonReader/4.0").arg("-o").arg(&target).arg(url).status()
        .map_err(|e| format!("Download failed: {}", e))?;
    if !status.success() { return Err("Failed to download EPUB from catalog.".to_string()); }
    Ok(target)
}
`;
