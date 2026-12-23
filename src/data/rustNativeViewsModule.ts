export const RUST_NATIVE_REFLOW_RS = `use gdk::EventMask;
use gtk::cairo::{Context, Format, ImageSurface};
use gtk::prelude::*;
use pango::{Alignment, FontDescription, Layout, WrapMode};
use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;

use crate::library::{apply_eye_care_hex, resolve_theme_rgb, Highlight, ReaderSettings};

#[derive(Clone)]
struct TextBlock {
    text: String,
    kind: BlockKind,
    char_start: usize,
    char_end: usize,
}

#[derive(Clone, Copy, PartialEq)]
enum BlockKind {
    H1,
    H2,
    H3,
    Paragraph,
    Quote,
    ListItem,
}

#[derive(Clone)]
struct PageSlice {
    lines: Vec<RenderedLine>,
    first_char: usize,
    last_char: usize,
}

#[derive(Clone)]
struct RenderedLine {
    block_idx: usize,
    text: String,
    x: f64,
    y: f64,
    height: f64,
    kind: BlockKind,
    is_drop_cap: bool,
    char_start: usize,
    char_end: usize,
}

struct ReflowInner {
    area: gtk::DrawingArea,
    chapter_idx: usize,
    blocks: Vec<TextBlock>,
    plain_text: String,
    pages: Vec<PageSlice>,
    current_page: usize,
    scroll_y: f64,
    total_scroll_h: f64,
    layout_key: (i32, i32, i32, i32, i32, bool, bool, bool, String, String),
    content_gen: u64,
    page_cache: Vec<(u64, usize, ImageSurface)>,
    page_cache_dim: (i32, i32, i32),
    unsupported_notice: Option<String>,
    anim_offset: f64,
    anim_alpha: f64,
    anim_timer: Option<glib::SourceId>,
    ruler_y: Option<f64>,
    bg_hex: String,
    fg_hex: String,
    font_family: String,
    font_size: i32,
    line_spacing: i32,
    paragraph_spacing: i32,
    margin_px: i32,
    justify: bool,
    drop_caps: bool,
    first_line_indent: bool,
    dual_page: bool,
    paginated: bool,
    page_anim: String,
    reading_ruler: bool,
    brightness: i32,
    blue_light: i32,
    bg_texture: String,
    grain_pattern: Option<ImageSurface>,
    highlights: Vec<Highlight>,
    search_term: String,
    tts_sentence: String,
    drag_start: Option<(f64, f64)>,
    drag_cur: Option<(f64, f64)>,
    pressed_xy: Option<(f64, f64)>,
    dragging: bool,
    on_metrics: Option<Box<dyn Fn(usize, usize, usize)>>,
    on_tap_zone: Option<Box<dyn Fn(usize)>>,
    on_selection: Option<Box<dyn Fn(String, i32, i32, (f64, f64))>>,
    on_next_chap: Option<Box<dyn Fn()>>,
    on_prev_chap: Option<Box<dyn Fn()>>,
}

#[derive(Clone)]
pub struct NativeReflowView {
    pub widget: gtk::DrawingArea,
    inner: Rc<RefCell<ReflowInner>>,
}

fn snap_byte_boundary(s: &str, idx: usize) -> usize {
    let mut i = idx.min(s.len());
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn x_to_byte_offset(pango_ctx: &pango::Context, desc: &FontDescription, text: &str, local_x: f64) -> usize {
    if text.is_empty() { return 0; }
    if local_x <= 0.0 { return 0; }
    let layout = Layout::new(pango_ctx);
    layout.set_font_description(Some(desc));
    layout.set_text(text);
    let total_w = layout.pixel_size().0 as f64;
    if local_x >= total_w { return text.len(); }
    let (_, idx, trailing) = layout.xy_to_index((local_x * pango::SCALE as f64).round() as i32, 0);
    let mut b = snap_byte_boundary(text, idx.max(0) as usize);
    for _ in 0..trailing.max(0) {
        if let Some(ch) = text[b..].chars().next() {
            b += ch.len_utf8();
        }
    }
    snap_byte_boundary(text, b)
}

fn byte_span_to_x(pango_ctx: &pango::Context, desc: &FontDescription, text: &str, s_b: usize, e_b: usize) -> (f64, f64) {
    let layout = Layout::new(pango_ctx);
    layout.set_font_description(Some(desc));
    layout.set_text(text);
    let a = snap_byte_boundary(text, s_b);
    let b = snap_byte_boundary(text, e_b).max(a);
    let p0 = layout.index_to_pos(a as i32);
    let p1 = layout.index_to_pos(b as i32);
    let x0 = p0.x() as f64 / pango::SCALE as f64;
    let x1 = if b >= text.len() {
        layout.pixel_size().0 as f64
    } else {
        (p1.x() as f64 / pango::SCALE as f64).max(x0 + 4.0)
    };
    (x0, x1.max(x0 + 4.0))
}

fn line_font_desc(font_family: &str, font_size: i32, kind: BlockKind) -> FontDescription {
    let mut desc = FontDescription::from_string(&format!("{} {}", font_family, match kind {
        BlockKind::H1 => font_size + 10,
        BlockKind::H2 => font_size + 6,
        BlockKind::H3 => font_size + 3,
        _ => font_size,
    }));
    if matches!(kind, BlockKind::H1 | BlockKind::H2 | BlockKind::H3) {
        desc.set_weight(pango::Weight::Bold);
    }
    if kind == BlockKind::Quote {
        desc.set_style(pango::Style::Italic);
    }
    desc
}

fn parse_hex_rgb(hex: &str) -> (f64, f64, f64) {
    let h = hex.trim().trim_start_matches('#');
    if h.len() == 6 {
        let r = u8::from_str_radix(&h[0..2], 16).unwrap_or(244) as f64 / 255.0;
        let g = u8::from_str_radix(&h[2..4], 16).unwrap_or(236) as f64 / 255.0;
        let b = u8::from_str_radix(&h[4..6], 16).unwrap_or(216) as f64 / 255.0;
        (r, g, b)
    } else {
        (0.957, 0.925, 0.847)
    }
}

fn decode_entities(s: &str) -> String {
    s.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\\\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–")
        .replace("&hellip;", "…")
        .replace("&ldquo;", "“")
        .replace("&rdquo;", "”")
        .replace("&lsquo;", "‘")
        .replace("&rsquo;", "’")
}

fn strip_tags_clean(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let mut in_tag = false;
    let mut in_skip = false;
    let bytes = html.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'<' {
            let tail = &html[i..html.len().min(i + 12)].to_ascii_lowercase();
            if tail.starts_with("<script") || tail.starts_with("<style") {
                in_skip = true;
            } else if tail.starts_with("</script") || tail.starts_with("</style") {
                in_skip = false;
            } else if tail.starts_with("<br") {
                out.push('\\n');
            }
            in_tag = true;
            i += 1;
            continue;
        }
        if b == b'>' {
            in_tag = false;
            i += 1;
            continue;
        }
        if !in_tag && !in_skip {
            let ch = html[i..].chars().next().unwrap_or(' ');
            out.push(ch);
            i += ch.len_utf8();
        } else {
            i += 1;
        }
    }
    decode_entities(&out)
}

fn html_to_blocks(html: &str) -> (Vec<TextBlock>, String) {
    let mut blocks = Vec::new();
    let mut plain = String::new();
    let lower = html.to_ascii_lowercase();
    let mut pos = 0usize;

    // Fast block splitter over common e-book tags
    while pos < html.len() {
        let rest_lo = &lower[pos..];
        let next_tag = ["<h1", "<h2", "<h3", "<p", "<blockquote", "<li", "<div"]
            .iter()
            .filter_map(|t| rest_lo.find(t).map(|idx| (idx, *t)))
            .min_by_key(|(idx, _)| *idx);

        let Some((rel, tag)) = next_tag else {
            let tail = strip_tags_clean(&html[pos..]).trim().to_string();
            if !tail.is_empty() {
                let start = plain.len();
                plain.push_str(&tail);
                plain.push(' ');
                blocks.push(TextBlock { text: tail, kind: BlockKind::Paragraph, char_start: start, char_end: plain.len() });
            }
            break;
        };

        let tag_start = pos + rel;
        let close_tag = match tag {
            "<h1" => "</h1>",
            "<h2" => "</h2>",
            "<h3" => "</h3>",
            "<blockquote" => "</blockquote>",
            "<li" => "</li>",
            "<div" => "</div>",
            _ => "</p>",
        };
        let kind = match tag {
            "<h1" => BlockKind::H1,
            "<h2" => BlockKind::H2,
            "<h3" => BlockKind::H3,
            "<blockquote" => BlockKind::Quote,
            "<li" => BlockKind::ListItem,
            _ => BlockKind::Paragraph,
        };
        let Some(gt_rel) = lower[tag_start..].find('>') else { break; };
        let content_start = tag_start + gt_rel + 1;
        let content_end = lower[content_start..].find(close_tag).map(|c| content_start + c).unwrap_or(html.len());
        let raw_seg = &html[content_start..content_end];
        let cleaned = strip_tags_clean(raw_seg);
        let norm = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
        if !norm.is_empty() && !(tag == "<div" && norm.len() > 2400) {
            let start = plain.len();
            plain.push_str(&norm);
            plain.push(' ');
            blocks.push(TextBlock { text: norm, kind, char_start: start, char_end: plain.len() });
        }
        pos = (content_end + close_tag.len()).min(html.len());
    }

    if blocks.is_empty() {
        let fallback = strip_tags_clean(html).split_whitespace().collect::<Vec<_>>().join(" ");
        if !fallback.is_empty() {
            plain = fallback.clone();
            blocks.push(TextBlock { text: fallback, kind: BlockKind::Paragraph, char_start: 0, char_end: plain.len() });
        }
    }
    (blocks, plain)
}

fn make_paper_grain() -> Option<ImageSurface> {
    let sz = 128i32;
    let stride = Format::ARgb32.stride_for_width(sz as u32).ok()?;
    let mut data = vec![0u8; (stride * sz) as usize];
    let mut seed: u32 = 0x12345678;
    for y in 0..sz {
        for x in 0..sz {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let n = ((seed >> 24) & 0x1f) as u8;
            let off = (y * stride + x * 4) as usize;
            data[off] = n;
            data[off + 1] = n;
            data[off + 2] = n;
            data[off + 3] = 16;
        }
    }
    ImageSurface::create_for_data(data, Format::ARgb32, sz, sz, stride).ok()
}

impl NativeReflowView {
    pub fn new() -> Self {
        let area = gtk::DrawingArea::new();
        area.set_hexpand(true);
        area.set_vexpand(true);
        area.set_can_focus(true);
        area.add_events(
            EventMask::BUTTON_PRESS_MASK
                | EventMask::BUTTON_RELEASE_MASK
                | EventMask::POINTER_MOTION_MASK
                | EventMask::SCROLL_MASK
                | EventMask::SMOOTH_SCROLL_MASK,
        );

        let inner = Rc::new(RefCell::new(ReflowInner {
            area: area.clone(),
            chapter_idx: 0,
            blocks: Vec::new(),
            plain_text: String::new(),
            pages: Vec::new(),
            current_page: 0,
            scroll_y: 0.0,
            total_scroll_h: 0.0,
            layout_key: (0, 0, 0, 0, 0, false, false, false, String::new(), String::new()),
            content_gen: 0,
            page_cache: Vec::new(),
            page_cache_dim: (0, 0, 1),
            unsupported_notice: None,
            anim_offset: 0.0,
            anim_alpha: 1.0,
            anim_timer: None,
            ruler_y: None,
            bg_hex: "#f4ecd8".to_string(),
            fg_hex: "#3b2f21".to_string(),
            font_family: "Serif".to_string(),
            font_size: 17,
            line_spacing: 6,
            paragraph_spacing: 12,
            margin_px: 52,
            justify: true,
            drop_caps: false,
            first_line_indent: true,
            dual_page: false,
            paginated: true,
            page_anim: "Slide".to_string(),
            reading_ruler: false,
            brightness: 100,
            blue_light: 0,
            bg_texture: "None".to_string(),
            grain_pattern: make_paper_grain(),
            highlights: Vec::new(),
            search_term: String::new(),
            tts_sentence: String::new(),
            drag_start: None,
            drag_cur: None,
            pressed_xy: None,
            dragging: false,
            on_metrics: None,
            on_tap_zone: None,
            on_selection: None,
            on_next_chap: None,
            on_prev_chap: None,
        }));

        let view = Self { widget: area.clone(), inner: Rc::clone(&inner) };
        {
            let v = view.clone();
            area.connect_draw(move |da, cr| {
                v.draw(da, cr);
                glib::Propagation::Stop
            });
        }
        {
            let v = view.clone();
            area.connect_scroll_event(move |da, ev| {
                v.handle_scroll(da, ev);
                glib::Propagation::Stop
            });
        }
        {
            let v = view.clone();
            area.connect_button_press_event(move |da, ev| {
                da.grab_focus();
                if ev.button() == 1 {
                    if ev.event_type() == gdk::EventType::DoubleButtonPress {
                        v.handle_double_click(da, ev);
                        return glib::Propagation::Stop;
                    }
                    let mut s = v.inner.borrow_mut();
                    s.pressed_xy = Some(ev.position());
                    s.drag_start = Some(ev.position());
                    s.dragging = false;
                }
                glib::Propagation::Stop
            });
        }
        {
            let v = view.clone();
            area.connect_motion_notify_event(move |da, ev| {
                let mut s = v.inner.borrow_mut();
                if s.reading_ruler {
                    s.ruler_y = Some(ev.position().1);
                    da.queue_draw();
                }
                if let Some(p0) = s.pressed_xy {
                    let (x, y) = ev.position();
                    if (x - p0.0).hypot(y - p0.1) > 10.0 {
                        s.dragging = true;
                    }
                    if s.dragging {
                        s.drag_cur = Some((x, y));
                        da.queue_draw();
                    }
                }
                glib::Propagation::Stop
            });
        }
        {
            let v = view.clone();
            area.connect_button_release_event(move |da, ev| {
                v.handle_release(da, ev);
                glib::Propagation::Stop
            });
        }
        view
    }

    pub fn set_callbacks(
        &self,
        on_metrics: Box<dyn Fn(usize, usize, usize)>,
        on_tap_zone: Box<dyn Fn(usize)>,
        on_selection: Box<dyn Fn(String, i32, i32, (f64, f64))>,
        on_next_chap: Box<dyn Fn()>,
        on_prev_chap: Box<dyn Fn()>,
    ) {
        let mut s = self.inner.borrow_mut();
        s.on_metrics = Some(on_metrics);
        s.on_tap_zone = Some(on_tap_zone);
        s.on_selection = Some(on_selection);
        s.on_next_chap = Some(on_next_chap);
        s.on_prev_chap = Some(on_prev_chap);
    }

    pub fn clear(&self) {
        let mut s = self.inner.borrow_mut();
        if let Some(id) = s.anim_timer.take() { id.remove(); }
        s.blocks.clear();
        s.blocks.shrink_to_fit();
        s.plain_text.clear();
        s.plain_text.shrink_to_fit();
        s.pages.clear();
        s.pages.shrink_to_fit();
        s.highlights.clear();
        s.search_term.clear();
        s.tts_sentence.clear();
        s.page_cache.clear();
        s.unsupported_notice = None;
    }

    pub fn load_html(&self, chapter_idx: usize, raw_html: &str, init_char_offset: usize, settings: &ReaderSettings, highlights: Vec<Highlight>, search_term: &str) {
        let lo = raw_html.to_ascii_lowercase();
        let mut limited: Vec<&str> = Vec::new();
        if lo.contains("<math") { limited.push("MathML"); }
        if lo.contains("<table") { limited.push("complex tables"); }
        if lo.contains("<svg") { limited.push("inline SVG"); }
        if lo.contains("pre-paginated") || lo.contains("rendition:layout") { limited.push("fixed-layout EPUB"); }

        let (mut blocks, mut plain) = html_to_blocks(raw_html);
        let notice = if plain.trim().is_empty() {
            let msg = if !limited.is_empty() {
                format!("This section uses {} which cannot be rendered natively in this zero-WebKit build.", limited.join(", "))
            } else {
                "This section has no extractable text to display natively (it may contain only images, complex layout, or scanned pages).".to_string()
            };
            blocks = vec![TextBlock {
                text: msg.clone(),
                kind: BlockKind::Paragraph,
                char_start: 0,
                char_end: msg.len(),
            }];
            plain = msg;
            Some("Native display notice: non-text / rich layout content".to_string())
        } else if !limited.is_empty() {
            Some(format!("Simplified native display: {} may not render faithfully.", limited.join(", ")))
        } else {
            None
        };
        {
            let mut s = self.inner.borrow_mut();
            s.chapter_idx = chapter_idx;
            s.blocks = blocks;
            s.plain_text = plain;
            s.pages.clear();
            s.scroll_y = 0.0;
            s.current_page = 0;
            s.highlights = highlights;
            s.search_term = search_term.to_string();
            s.layout_key.0 = -1;
            s.content_gen = s.content_gen.wrapping_add(1);
            s.page_cache.clear();
            s.unsupported_notice = notice;
            self.apply_settings_inner(&mut s, settings);
            // Jump to saved char_offset on first paginate inside draw
            if init_char_offset > 0 {
                let w = s.area.allocated_width().max(400) as f64;
                let h = s.area.allocated_height().max(400) as f64;
                self.repaginate(&mut s, w, h);
                if let Some(pg) = s.pages.iter().position(|p| p.last_char >= init_char_offset) {
                    s.current_page = pg;
                }
            }
            s.area.queue_draw();
        }
        self.emit_metrics();
    }

    pub fn apply_settings(&self, settings: &ReaderSettings) {
        let mut s = self.inner.borrow_mut();
        let prev_char = s.pages.get(s.current_page).map(|p| p.first_char).unwrap_or(0);
        self.apply_settings_inner(&mut s, settings);
        let w = s.area.allocated_width().max(400) as f64;
        let h = s.area.allocated_height().max(400) as f64;
        self.repaginate(&mut s, w, h);
        if let Some(pg) = s.pages.iter().position(|p| p.last_char >= prev_char) {
            s.current_page = pg;
        }
        s.area.queue_draw();
    }

    fn apply_settings_inner(&self, s: &mut ReflowInner, settings: &ReaderSettings) {
        s.page_cache.clear();
        let (raw_bg, raw_fg) = resolve_theme_rgb(settings);
        s.bg_hex = apply_eye_care_hex(raw_bg, settings.brightness, settings.blue_light_filter);
        s.fg_hex = apply_eye_care_hex(raw_fg, settings.brightness, settings.blue_light_filter);
        s.font_family = if settings.custom_font_path.is_empty() {
            settings.font_family.clone()
        } else {
            Path::new(&settings.custom_font_path)
                .file_stem()
                .map(|x| x.to_string_lossy().to_string())
                .unwrap_or_else(|| settings.font_family.clone())
        };
        s.font_size = settings.font_size.clamp(12, 38);
        s.line_spacing = settings.line_spacing.clamp(0, 24);
        s.paragraph_spacing = settings.paragraph_spacing.clamp(4, 32);
        s.margin_px = settings.margin_px.clamp(16, 160);
        s.justify = settings.justify != "left";
        s.drop_caps = settings.drop_caps;
        s.first_line_indent = settings.first_line_indent;
        s.dual_page = settings.dual_page;
        s.paginated = settings.paginated;
        s.page_anim = settings.page_anim.clone();
        s.reading_ruler = settings.reading_ruler;
        s.brightness = settings.brightness;
        s.blue_light = settings.blue_light_filter;
        s.bg_texture = settings.bg_texture.clone();
        s.layout_key.0 = -1;
    }

    pub fn set_highlights(&self, highlights: Vec<Highlight>) {
        let mut s = self.inner.borrow_mut();
        s.highlights = highlights;
        s.area.queue_draw();
    }

    pub fn set_search_term(&self, term: &str) {
        let mut s = self.inner.borrow_mut();
        s.search_term = term.to_string();
        if !term.is_empty() {
            let q = term.to_ascii_lowercase();
            if let Some(pos) = s.plain_text.to_ascii_lowercase().find(&q) {
                if let Some(pg) = s.pages.iter().position(|p| p.last_char >= pos) {
                    s.current_page = pg;
                }
            }
        }
        s.area.queue_draw();
    }

    pub fn set_tts_sentence(&self, sent: &str) {
        let mut s = self.inner.borrow_mut();
        s.tts_sentence = sent.to_string();
        if !sent.is_empty() {
            if let Some(pos) = s.plain_text.find(sent) {
                if let Some(pg) = s.pages.iter().position(|p| p.last_char >= pos) {
                    s.current_page = pg;
                }
            }
        }
        s.area.queue_draw();
    }

    pub fn scroll_step(&self, px: f64) {
        let vh = self.widget.allocated_height().max(200) as f64;
        let mut s = self.inner.borrow_mut();
        if s.blocks.is_empty() || s.paginated { return; }
        let max_y = (s.total_scroll_h - vh).max(0.0);
        s.scroll_y = (s.scroll_y + px).clamp(0.0, max_y);
        s.area.queue_draw();
    }

    pub fn step_page(&self, delta: i32) {
        let (go_next, go_prev) = {
            let mut s = self.inner.borrow_mut();
            let vh = s.area.allocated_height().max(200) as f64;
            if !s.paginated {
                let max_y = (s.total_scroll_h - vh).max(0.0);
                s.scroll_y = (s.scroll_y + delta as f64 * vh * 0.85).clamp(0.0, max_y);
                s.area.queue_draw();
                (false, false)
            } else {
                let step = if s.dual_page { 2 } else { 1 };
                let target = s.current_page as i32 + delta * step;
                if target < 0 {
                    (false, true)
                } else if target as usize >= s.pages.len() {
                    (true, false)
                } else {
                    s.current_page = target as usize;
                    self.start_page_anim(&mut s, delta);
                    (false, false)
                }
            }
        };
        if go_next {
            if let Some(cb) = self.inner.borrow_mut().on_next_chap.take() {
                cb();
                self.inner.borrow_mut().on_next_chap = Some(cb);
            }
        } else if go_prev {
            if let Some(cb) = self.inner.borrow_mut().on_prev_chap.take() {
                cb();
                self.inner.borrow_mut().on_prev_chap = Some(cb);
            }
        } else {
            self.emit_metrics();
        }
    }

    fn start_page_anim(&self, s: &mut ReflowInner, delta: i32) {
        if let Some(id) = s.anim_timer.take() { id.remove(); }
        if s.page_anim == "Instant" {
            s.anim_offset = 0.0;
            s.anim_alpha = 1.0;
            s.area.queue_draw();
            return;
        }
        s.anim_offset = if s.page_anim == "Slide" { delta as f64 * 90.0 } else { 0.0 };
        s.anim_alpha = if s.page_anim == "Fade" { 0.3 } else { 1.0 };
        let inner_c = Rc::clone(&self.inner);
        let id = glib::timeout_add_local(std::time::Duration::from_millis(16), move || {
            let mut si = inner_c.borrow_mut();
            si.anim_offset *= 0.62;
            si.anim_alpha = (si.anim_alpha + 0.16).min(1.0);
            let done = si.anim_offset.abs() < 1.5 && si.anim_alpha >= 0.99;
            if done {
                si.anim_offset = 0.0;
                si.anim_alpha = 1.0;
                si.anim_timer = None;
            }
            si.area.queue_draw();
            if done { glib::ControlFlow::Break } else { glib::ControlFlow::Continue }
        });
        s.anim_timer = Some(id);
    }

    fn repaginate(&self, s: &mut ReflowInner, view_w: f64, view_h: f64) {
        let key = (
            view_w.round() as i32,
            view_h.round() as i32,
            s.font_size,
            s.line_spacing,
            s.margin_px,
            s.justify,
            s.drop_caps,
            s.dual_page,
            s.font_family.clone(),
            if s.paginated { "P".to_string() } else { "S".to_string() },
        );
        if s.layout_key == key && !s.pages.is_empty() { return; }
        s.layout_key = key;

        let margin = (s.margin_px as f64).min(view_w * 0.22);
        let col_w = if s.dual_page && s.paginated {
            ((view_w - margin * 3.0) * 0.5).max(160.0)
        } else {
            (view_w - margin * 2.0).max(180.0).min(880.0)
        };
        let top_pad = 36.0;
        let max_y = (view_h - 46.0).max(top_pad + 80.0);
        let pango_ctx = s.area.pango_context();

        let mut pages: Vec<PageSlice> = Vec::new();
        let mut cur_lines: Vec<RenderedLine> = Vec::new();
        let mut y = top_pad;
        let mut first_char = 0usize;
        let mut last_char = 0usize;
        let mut drop_used = false;

        for (bi, blk) in s.blocks.iter().enumerate() {
            let mut desc = FontDescription::from_string(&format!("{} {}", s.font_family, match blk.kind {
                BlockKind::H1 => s.font_size + 10,
                BlockKind::H2 => s.font_size + 6,
                BlockKind::H3 => s.font_size + 3,
                _ => s.font_size,
            }));
            if matches!(blk.kind, BlockKind::H1 | BlockKind::H2 | BlockKind::H3) {
                desc.set_weight(pango::Weight::Bold);
            }
            if blk.kind == BlockKind::Quote {
                desc.set_style(pango::Style::Italic);
            }

            let indent = if blk.kind == BlockKind::Paragraph && s.first_line_indent && !s.drop_caps { 24 } else { 0 };
            let extra_x = match blk.kind {
                BlockKind::Quote => 18.0,
                BlockKind::ListItem => 16.0,
                _ => 0.0,
            };

            let layout = Layout::new(&pango_ctx);
            layout.set_font_description(Some(&desc));
            layout.set_wrap(WrapMode::WordChar);
            layout.set_width(((col_w - extra_x).max(100.0) * pango::SCALE as f64) as i32);
            layout.set_spacing(s.line_spacing * pango::SCALE);
            layout.set_indent(indent * pango::SCALE);
            layout.set_alignment(if s.justify && blk.kind == BlockKind::Paragraph {
                Alignment::Left
            } else {
                Alignment::Left
            });
            layout.set_justify(s.justify && blk.kind == BlockKind::Paragraph);
            let display_text = if blk.kind == BlockKind::ListItem { format!("• {}", blk.text) } else { blk.text.clone() };
            layout.set_text(&display_text);

            let line_count = layout.line_count();
            for li in 0..line_count {
                if let Some(pl) = layout.line_readonly(li) {
                    let (_, log_rect) = pl.extents();
                    let lh = (log_rect.height() as f64 / pango::SCALE as f64).max(s.font_size as f64 * 1.2) + s.line_spacing as f64;
                    if s.paginated && y + lh > max_y && !cur_lines.is_empty() {
                        pages.push(PageSlice { lines: std::mem::take(&mut cur_lines), first_char, last_char });
                        y = top_pad;
                        first_char = blk.char_start;
                    }
                    let start_b = (pl.start_index() as usize).min(display_text.len());
                    let end_b = (start_b + pl.length() as usize).min(display_text.len());
                    let slice = display_text.get(start_b..end_b).unwrap_or("").to_string();
                    let c0 = blk.char_start + start_b.min(blk.text.len());
                    let c1 = blk.char_start + end_b.min(blk.text.len());
                    if cur_lines.is_empty() { first_char = c0; }
                    last_char = c1;
                    let is_dc = s.drop_caps && !drop_used && blk.kind == BlockKind::Paragraph && li == 0;
                    if is_dc { drop_used = true; }
                    cur_lines.push(RenderedLine {
                        block_idx: bi,
                        text: slice,
                        x: extra_x,
                        y,
                        height: lh,
                        kind: blk.kind,
                        is_drop_cap: is_dc,
                        char_start: c0,
                        char_end: c1,
                    });
                    y += lh;
                }
            }
            y += match blk.kind {
                BlockKind::H1 | BlockKind::H2 => s.paragraph_spacing as f64 * 1.4,
                _ => s.paragraph_spacing as f64,
            };
        }
        if !cur_lines.is_empty() || pages.is_empty() {
            pages.push(PageSlice { lines: cur_lines, first_char, last_char });
        }
        s.total_scroll_h = y + 108.0;
        s.pages = pages;
        s.current_page = s.current_page.min(s.pages.len().saturating_sub(1));
    }

    fn draw_page_slice(&self, s: &ReflowInner, cr: &Context, pango_ctx: &pango::Context, page: &PageSlice, origin_x: f64, col_w: f64, y_shift: f64, draw_text: bool, draw_overlays: bool) {
        let (fr, fg, fb) = parse_hex_rgb(&s.fg_hex);
        let q_lo = s.search_term.to_ascii_lowercase();
        let tts = s.tts_sentence.trim();

        for ln in &page.lines {
            let py = ln.y + y_shift;
            if py < -60.0 || py > s.area.allocated_height() as f64 + 60.0 { continue; }
            let desc = line_font_desc(&s.font_family, s.font_size, ln.kind);
            if draw_text && ln.kind == BlockKind::Quote {
                cr.set_source_rgba(fr, fg, fb, 0.35);
                cr.rectangle(origin_x + 4.0, py + 2.0, 3.0, ln.height - 4.0);
                let _ = cr.fill();
            }

            let layout = Layout::new(pango_ctx);
            layout.set_font_description(Some(&desc));
            layout.set_text(&ln.text);
            let txt_w = (layout.pixel_size().0 as f64).max(16.0).min((col_w - ln.x).max(16.0));

            if draw_overlays {
                let span_x_for = |ls_raw: usize, le_raw: usize| -> (f64, f64) {
                    let ls = snap_byte_boundary(&ln.text, ls_raw);
                    let le = snap_byte_boundary(&ln.text, le_raw).max(ls);
                    if ln.is_drop_cap && !ln.text.is_empty() {
                        if let Some(first_ch) = ln.text.chars().next() {
                            let fc_len = first_ch.len_utf8();
                            let mut dc_desc = desc.clone();
                            dc_desc.set_size(((s.font_size + 12) * pango::SCALE).max(12 * pango::SCALE));
                            dc_desc.set_weight(pango::Weight::Bold);
                            let dc_layout = Layout::new(pango_ctx);
                            dc_layout.set_font_description(Some(&dc_desc));
                            dc_layout.set_text(&first_ch.to_string());
                            let dc_w = dc_layout.pixel_size().0 as f64;
                            let rest = &ln.text[fc_len..];
                            let x0 = if ls < fc_len {
                                0.0
                            } else {
                                dc_w + 4.0 + byte_span_to_x(pango_ctx, &desc, rest, ls - fc_len, ls - fc_len).0
                            };
                            let x1 = if le <= fc_len {
                                dc_w
                            } else {
                                dc_w + 4.0 + byte_span_to_x(pango_ctx, &desc, rest, le - fc_len, le - fc_len).1
                            };
                            return (origin_x + ln.x + x0, origin_x + ln.x + x1.max(x0 + 4.0));
                        }
                    }
                    let (x0, x1) = byte_span_to_x(pango_ctx, &desc, &ln.text, ls, le);
                    (origin_x + ln.x + x0, origin_x + ln.x + x1)
                };

                // Render ALL overlapping highlights with exact mid-line byte-offset spans
                let mut drew_hl = false;
                for h in s.highlights.iter().filter(|h| h.chapter == s.chapter_idx && (h.end_char.max(0) as usize) > ln.char_start && (h.start_char.max(0) as usize) < ln.char_end) {
                    drew_hl = true;
                    let ls = (h.start_char.max(0) as usize).saturating_sub(ln.char_start).min(ln.text.len());
                    let le = (h.end_char.max(0) as usize).saturating_sub(ln.char_start).min(ln.text.len());
                    let (hx0, hx1) = span_x_for(ls, le);
                    let hw = (hx1 - hx0).max(4.0).min((origin_x + col_w - hx0).max(4.0));
                    let end_x = hx0 + hw;
                    let (hr, hg, hb, ha) = match h.color.as_str() {
                        "green" => (0.29, 0.87, 0.50, 0.36),
                        "blue" => (0.22, 0.74, 0.97, 0.36),
                        "pink" => (0.96, 0.45, 0.71, 0.36),
                        "purple" => (0.75, 0.52, 0.99, 0.36),
                        _ => (0.99, 0.87, 0.27, 0.40),
                    };
                    match h.style.as_str() {
                        "underline" => {
                            cr.set_source_rgba(hr, hg, hb, 0.92);
                            cr.set_line_width(2.0);
                            cr.move_to(hx0, py + ln.height - 3.0);
                            cr.line_to(end_x, py + ln.height - 3.0);
                            let _ = cr.stroke();
                        }
                        "wavy" => {
                            cr.set_source_rgba(hr, hg, hb, 0.92);
                            cr.set_line_width(1.6);
                            let wy = py + ln.height - 3.0;
                            let mut wx = hx0;
                            cr.move_to(wx, wy);
                            let mut up = true;
                            while wx < end_x {
                                wx = (wx + 4.0).min(end_x);
                                cr.line_to(wx, if up { wy - 2.0 } else { wy + 1.5 });
                                up = !up;
                            }
                            let _ = cr.stroke();
                        }
                        "strike" => {
                            cr.set_source_rgba(hr, hg, hb, 0.92);
                            cr.set_line_width(2.0);
                            cr.move_to(hx0, py + ln.height * 0.52);
                            cr.line_to(end_x, py + ln.height * 0.52);
                            let _ = cr.stroke();
                        }
                        _ => {
                            cr.set_source_rgba(hr, hg, hb, ha);
                            cr.rectangle(hx0 - 1.0, py, hw + 2.0, ln.height - 2.0);
                            let _ = cr.fill();
                        }
                    }
                }
                if !q_lo.is_empty() {
                    let ln_lo = ln.text.to_ascii_lowercase();
                    let mut search_from = 0usize;
                    while let Some(rel) = ln_lo[search_from..].find(&q_lo) {
                        let s_b = search_from + rel;
                        let e_b = (s_b + q_lo.len()).min(ln.text.len());
                        let (sx0, sx1) = span_x_for(s_b, e_b);
                        cr.set_source_rgba(0.98, 0.80, 0.08, 0.45);
                        cr.rectangle(sx0 - 1.0, py, (sx1 - sx0).max(4.0) + 2.0, ln.height - 2.0);
                        let _ = cr.fill();
                        search_from = e_b.max(s_b + 1);
                    }
                } else if !drew_hl && !tts.is_empty() && tts.contains(ln.text.trim()) && ln.text.trim().len() > 8 {
                    cr.set_source_rgba(0.22, 0.74, 0.97, 0.28);
                    cr.rectangle(origin_x + ln.x - 2.0, py, txt_w + 4.0, ln.height - 2.0);
                    let _ = cr.fill();
                }
            }

            if draw_text {
                let _ = ln.block_idx;
                cr.set_source_rgba(fr, fg, fb, s.anim_alpha);
                if ln.is_drop_cap && !ln.text.is_empty() {
                    let mut chars = ln.text.chars();
                    if let Some(first_ch) = chars.next() {
                        let rest: String = chars.collect();
                        let mut dc_desc = desc.clone();
                        dc_desc.set_size(((s.font_size + 12) * pango::SCALE).max(12 * pango::SCALE));
                        dc_desc.set_weight(pango::Weight::Bold);
                        let dc_layout = Layout::new(pango_ctx);
                        dc_layout.set_font_description(Some(&dc_desc));
                        dc_layout.set_text(&first_ch.to_string());
                        let dc_w = dc_layout.pixel_size().0 as f64;
                        cr.move_to(origin_x + ln.x + s.anim_offset, py - 8.0);
                        pangocairo::functions::show_layout(cr, &dc_layout);
                        layout.set_text(&rest);
                        cr.move_to(origin_x + ln.x + dc_w + 4.0 + s.anim_offset, py);
                        pangocairo::functions::show_layout(cr, &layout);
                    }
                } else {
                    cr.move_to(origin_x + ln.x + s.anim_offset, py);
                    pangocairo::functions::show_layout(cr, &layout);
                }
            }
        }
    }

    fn page_cache_hash(s: &ReflowInner, iw: i32, ih: i32, scale: i32) -> u64 {
        use std::collections::hash_map::DefaultHasher;
        use std::hash::{Hash, Hasher};
        let mut h = DefaultHasher::new();
        iw.hash(&mut h);
        ih.hash(&mut h);
        scale.hash(&mut h);
        s.content_gen.hash(&mut h);
        s.current_page.hash(&mut h);
        (s.scroll_y.round() as i32).hash(&mut h);
        s.paginated.hash(&mut h);
        s.dual_page.hash(&mut h);
        s.font_family.hash(&mut h);
        s.font_size.hash(&mut h);
        s.line_spacing.hash(&mut h);
        s.paragraph_spacing.hash(&mut h);
        s.margin_px.hash(&mut h);
        s.justify.hash(&mut h);
        s.drop_caps.hash(&mut h);
        s.first_line_indent.hash(&mut h);
        s.bg_hex.hash(&mut h);
        s.fg_hex.hash(&mut h);
        s.bg_texture.hash(&mut h);
        h.finish()
    }

    fn draw_background_and_text(&self, s: &ReflowInner, cr: &Context, pango_ctx: &pango::Context, vw: f64, vh: f64, margin: f64) {
        let (br, bg, bb) = parse_hex_rgb(&s.bg_hex);
        cr.set_source_rgb(br, bg, bb);
        let _ = cr.paint();

        if s.bg_texture != "None" {
            if let Some(ref pat) = s.grain_pattern {
                let mut x = 0.0;
                while x < vw {
                    let mut y = 0.0;
                    while y < vh {
                        let _ = cr.set_source_surface(pat, x, y);
                        let _ = cr.paint();
                        y += 128.0;
                    }
                    x += 128.0;
                }
            }
        }

        if s.paginated && s.dual_page {
            let col_w = ((vw - margin * 3.0) * 0.5).max(160.0);
            if let Some(p1) = s.pages.get(s.current_page) {
                self.draw_page_slice(s, cr, pango_ctx, p1, margin, col_w, 0.0, true, false);
            }
            let (fr, fg, fb) = parse_hex_rgb(&s.fg_hex);
            cr.set_source_rgba(fr, fg, fb, 0.14);
            cr.rectangle(vw * 0.5 - 0.5, 24.0, 1.0, (vh - 48.0).max(10.0));
            let _ = cr.fill();
            if let Some(p2) = s.pages.get(s.current_page + 1) {
                self.draw_page_slice(s, cr, pango_ctx, p2, vw * 0.5 + margin * 0.5, col_w, 0.0, true, false);
            }
        } else {
            let col_w = (vw - margin * 2.0).max(180.0).min(880.0);
            let origin_x = (vw - col_w) * 0.5;
            let y_shift = if s.paginated { 0.0 } else { -s.scroll_y };
            if let Some(p) = s.pages.get(if s.paginated { s.current_page } else { 0 }) {
                self.draw_page_slice(s, cr, pango_ctx, p, origin_x, col_w, y_shift, true, false);
            }
        }

        if let Some(ref msg) = s.unsupported_notice {
            cr.set_source_rgba(0.96, 0.78, 0.18, 0.18);
            cr.rectangle(margin, 8.0, (vw - margin * 2.0).max(120.0), 24.0);
            let _ = cr.fill();
            cr.set_source_rgba(0.70, 0.45, 0.02, 0.85);
            cr.set_line_width(1.0);
            cr.rectangle(margin, 8.0, (vw - margin * 2.0).max(120.0), 24.0);
            let _ = cr.stroke();
            let notice_layout = Layout::new(pango_ctx);
            let mut nd = FontDescription::from_string("Sans 9");
            nd.set_weight(pango::Weight::Medium);
            notice_layout.set_font_description(Some(&nd));
            notice_layout.set_text(msg);
            cr.set_source_rgba(0.55, 0.34, 0.02, 0.96);
            cr.move_to(margin + 8.0, 12.0);
            pangocairo::functions::show_layout(cr, &notice_layout);
        }
    }

    fn draw(&self, da: &gtk::DrawingArea, cr: &Context) {
        let iw = da.allocated_width().max(1);
        let ih = da.allocated_height().max(1);
        let vw = iw as f64;
        let vh = ih as f64;
        let mut s = self.inner.borrow_mut();

        if s.blocks.is_empty() {
            let (br, bg, bb) = parse_hex_rgb(&s.bg_hex);
            cr.set_source_rgb(br, bg, bb);
            let _ = cr.paint();
            return;
        }
        self.repaginate(&mut s, vw, vh);
        let pango_ctx = da.pango_context();
        let margin = (s.margin_px as f64).min(vw * 0.22);

        // Byte-capped Cairo ImageSurface cache (max 16 MB, at most 2 surfaces: current + 1 neighbor).
        // On HiDPI screens where a single surface exceeds the cap, we skip caching to keep RAM low.
        const MAX_PAGE_CACHE_BYTES: usize = 16 * 1024 * 1024;
        let scale = da.scale_factor().max(1);
        if s.page_cache_dim != (iw, ih, scale) {
            s.page_cache.clear();
            s.page_cache_dim = (iw, ih, scale);
        }
        let is_animating = s.anim_offset.abs() > 0.2 || s.anim_alpha < 0.995;
        if is_animating {
            self.draw_background_and_text(&s, cr, &pango_ctx, vw, vh, margin);
        } else {
            let sw = iw.saturating_mul(scale);
            let sh = ih.saturating_mul(scale);
            let est_bytes = (sw as usize)
                .saturating_mul(sh as usize)
                .saturating_mul(4);
            let key = Self::page_cache_hash(&s, iw, ih, scale);
            if est_bytes > MAX_PAGE_CACHE_BYTES || est_bytes == 0 {
                self.draw_background_and_text(&s, cr, &pango_ctx, vw, vh, margin);
            } else {
                let hit_pos = s.page_cache.iter().position(|(k, _, _)| *k == key);
                if let Some(pos) = hit_pos {
                    let entry = s.page_cache.remove(pos);
                    s.page_cache.push(entry);
                } else if let Ok(surf) = ImageSurface::create(Format::ARgb32, sw, sh) {
                    surf.set_device_scale(scale as f64, scale as f64);
                    if let Ok(scr) = Context::new(&surf) {
                        self.draw_background_and_text(&s, &scr, &pango_ctx, vw, vh, margin);
                    }
                    while s.page_cache.len() >= 2 {
                        s.page_cache.remove(0);
                    }
                    let mut total_bytes: usize = s.page_cache.iter().map(|(_, b, _)| *b).sum();
                    while !s.page_cache.is_empty() && total_bytes.saturating_add(est_bytes) > MAX_PAGE_CACHE_BYTES {
                        let (_, evicted_b, _) = s.page_cache.remove(0);
                        total_bytes = total_bytes.saturating_sub(evicted_b);
                    }
                    s.page_cache.push((key, est_bytes, surf));
                }
                if let Some((_, _, ref surf)) = s.page_cache.iter().rev().find(|(k, _, _)| *k == key) {
                    let _ = cr.set_source_surface(surf, 0.0, 0.0);
                    let _ = cr.paint();
                } else {
                    self.draw_background_and_text(&s, cr, &pango_ctx, vw, vh, margin);
                }
            }
        }

        // Dynamic overlays painted cleanly on top of the cached text surface
        if s.paginated && s.dual_page {
            let col_w = ((vw - margin * 3.0) * 0.5).max(160.0);
            if let Some(p1) = s.pages.get(s.current_page) {
                self.draw_page_slice(&s, cr, &pango_ctx, p1, margin, col_w, 0.0, false, true);
            }
            if let Some(p2) = s.pages.get(s.current_page + 1) {
                self.draw_page_slice(&s, cr, &pango_ctx, p2, vw * 0.5 + margin * 0.5, col_w, 0.0, false, true);
            }
        } else {
            let col_w = (vw - margin * 2.0).max(180.0).min(880.0);
            let origin_x = (vw - col_w) * 0.5;
            let y_shift = if s.paginated { 0.0 } else { -s.scroll_y };
            if let Some(p) = s.pages.get(if s.paginated { s.current_page } else { 0 }) {
                self.draw_page_slice(&s, cr, &pango_ctx, p, origin_x, col_w, y_shift, false, true);
            }
        }

        // Live Moon+ translucent exact mid-line selection highlight band while dragging
        if s.dragging {
            if let (Some((x0, y0)), Some((x1, y1))) = (s.drag_start, s.drag_cur) {
                let y_shift = if s.paginated { 0.0 } else { -s.scroll_y };
                let (pg_idx, col_ox, _col_w) = if s.paginated && s.dual_page {
                    let cw = ((vw - margin * 3.0) * 0.5).max(160.0);
                    if x0 >= vw * 0.5 {
                        (s.current_page + 1, vw * 0.5 + margin * 0.5, cw)
                    } else {
                        (s.current_page, margin, cw)
                    }
                } else {
                    let cw = (vw - margin * 2.0).max(180.0).min(880.0);
                    (if s.paginated { s.current_page } else { 0 }, (vw - cw) * 0.5, cw)
                };
                if let Some(pg) = s.pages.get(pg_idx) {
                    let find_line_idx = |yy: f64| -> Option<usize> {
                        pg.lines.iter().position(|ln| {
                            let ly = ln.y + y_shift;
                            yy >= ly - 6.0 && yy <= ly + ln.height + 6.0
                        }).or_else(|| {
                            pg.lines.iter().enumerate().min_by(|(_, a), (_, b)| {
                                ((a.y + y_shift + a.height * 0.5) - yy).abs()
                                    .partial_cmp(&((b.y + y_shift + b.height * 0.5) - yy).abs())
                                    .unwrap_or(std::cmp::Ordering::Equal)
                            }).map(|(i, _)| i)
                        })
                    };
                    if let (Some(i_a), Some(i_b)) = (find_line_idx(y0), find_line_idx(y1)) {
                        let ((li_s, sx), (li_e, ex)) = if i_a < i_b || (i_a == i_b && x0 <= x1) {
                            ((i_a, x0), (i_b, x1))
                        } else {
                            ((i_b, x1), (i_a, x0))
                        };
                        cr.set_source_rgba(0.14, 0.56, 0.92, 0.24);
                        for li in li_s..=li_e {
                            let ln = &pg.lines[li];
                            let ly = ln.y + y_shift;
                            let desc = line_font_desc(&s.font_family, s.font_size, ln.kind);
                            let b0 = if li == li_s { x_to_byte_offset(&pango_ctx, &desc, &ln.text, sx - (col_ox + ln.x)) } else { 0 };
                            let b1 = if li == li_e { x_to_byte_offset(&pango_ctx, &desc, &ln.text, ex - (col_ox + ln.x)) } else { ln.text.len() };
                            let (bx0, bx1) = byte_span_to_x(&pango_ctx, &desc, &ln.text, b0.min(b1), b0.max(b1));
                            cr.rectangle(col_ox + ln.x + bx0, ly - 1.0, (bx1 - bx0).max(4.0), ln.height + 2.0);
                            let _ = cr.fill();
                        }
                        cr.set_source_rgba(0.08, 0.48, 0.85, 0.9);
                        cr.rectangle(x0 - 1.5, y0 - 8.0, 3.0, 22.0);
                        cr.rectangle(x1 - 1.5, y1 - 8.0, 3.0, 22.0);
                        let _ = cr.fill();
                    }
                }
            }
        }

        if s.reading_ruler {
            if let Some(ry) = s.ruler_y {
                cr.set_source_rgba(0.0, 0.0, 0.0, 0.34);
                cr.rectangle(0.0, 0.0, vw, (ry - 32.0).max(0.0));
                let _ = cr.fill();
                cr.rectangle(0.0, ry + 32.0, vw, (vh - (ry + 32.0)).max(0.0));
                let _ = cr.fill();
            }
        }
        if s.blue_light > 0 {
            cr.set_source_rgba(0.95, 0.62, 0.12, (s.blue_light as f64 / 100.0) * 0.22);
            cr.rectangle(0.0, 0.0, vw, vh);
            let _ = cr.fill();
        }
        if s.brightness < 100 {
            cr.set_source_rgba(0.0, 0.0, 0.0, ((100 - s.brightness) as f64 / 100.0) * 0.62);
            cr.rectangle(0.0, 0.0, vw, vh);
            let _ = cr.fill();
        }
    }

    fn handle_double_click(&self, da: &gtk::DrawingArea, ev: &gdk::EventButton) {
        let vw = da.allocated_width().max(1) as f64;
        let (x, y) = ev.position();
        let sel_payload = {
            let s = self.inner.borrow();
            let margin = (s.margin_px as f64).min(vw * 0.22);
            let (pg_idx, col_ox, col_w) = if s.paginated && s.dual_page {
                let cw = ((vw - margin * 3.0) * 0.5).max(160.0);
                if x >= vw * 0.5 { (s.current_page + 1, vw * 0.5 + margin * 0.5, cw) }
                else { (s.current_page, margin, cw) }
            } else {
                let cw = (vw - margin * 2.0).max(180.0).min(880.0);
                (if s.paginated { s.current_page } else { 0 }, (vw - cw) * 0.5, cw)
            };
            let y_shift = if s.paginated { 0.0 } else { -s.scroll_y };
            let mut out = None;
            if let Some(pg) = s.pages.get(pg_idx) {
                if let Some(ln) = pg.lines.iter().find(|ln| {
                    let ly = ln.y + y_shift;
                    y >= ly - 4.0 && y <= ly + ln.height + 4.0
                }) {
                    let ratio = ((x - (col_ox + ln.x)) / (col_w - ln.x).max(40.0)).clamp(0.0, 0.99);
                    let chars: Vec<char> = ln.text.chars().collect();
                    if !chars.is_empty() {
                        let idx = (ratio * chars.len() as f64).floor() as usize;
                        let mut a = idx.min(chars.len() - 1);
                        let mut b = a;
                        while a > 0 && (chars[a - 1].is_alphanumeric() || chars[a - 1] == '\\'' || chars[a - 1] == '-') { a -= 1; }
                        while b + 1 < chars.len() && (chars[b + 1].is_alphanumeric() || chars[b + 1] == '\\'' || chars[b + 1] == '-') { b += 1; }
                        let raw_word: String = chars[a..=b].iter().collect();
                        let word = raw_word.trim_matches(|c: char| !c.is_alphanumeric()).to_string();
                        if !word.is_empty() {
                            let b_start = ln.text.char_indices().nth(a).map(|(i, _)| i).unwrap_or(0);
                            let b_end = ln.text.char_indices().nth(b + 1).map(|(i, _)| i).unwrap_or(ln.text.len());
                            let c0 = ln.char_start + b_start;
                            let c1 = ln.char_start + b_end;
                            let anchor = (x.clamp(24.0, (vw - 24.0).max(24.0)), (ln.y + y_shift).max(16.0));
                            out = Some((word, c0 as i32, c1 as i32, anchor));
                        }
                    }
                }
            }
            out
        };
        if let Some((txt, a, b, anchor)) = sel_payload {
            if let Some(cb) = self.inner.borrow_mut().on_selection.take() {
                cb(txt, a, b, anchor);
                self.inner.borrow_mut().on_selection = Some(cb);
            }
        }
    }

    fn handle_scroll(&self, _da: &gtk::DrawingArea, ev: &gdk::EventScroll) {
        let dy = match ev.direction() {
            gdk::ScrollDirection::Up => -1.0,
            gdk::ScrollDirection::Down => 1.0,
            gdk::ScrollDirection::Smooth => ev.scroll_deltas().map(|(_, y)| y).unwrap_or(0.0),
            _ => 0.0,
        };
        if dy == 0.0 { return; }
        let paginated = self.inner.borrow().paginated;
        if paginated {
            self.step_page(if dy > 0.0 { 1 } else { -1 });
        } else {
            self.scroll_step(dy * 72.0);
        }
    }

    fn handle_release(&self, da: &gtk::DrawingArea, ev: &gdk::EventButton) {
        if ev.button() != 1 { return; }
        let vw = da.allocated_width().max(1) as f64;
        let vh = da.allocated_height().max(1) as f64;
        let (x, y) = ev.position();
        let pango_ctx = da.pango_context();
        let mut sel_payload = None;
        let mut tap_zone_idx: Option<usize> = None;
        {
            let mut s = self.inner.borrow_mut();
            let was_drag = s.dragging;
            let p0 = s.drag_start.take();
            s.drag_cur = None;
            s.pressed_xy = None;
            s.dragging = false;
            if was_drag {
                da.queue_draw();
                if let Some((x0, y0)) = p0 {
                    let y_shift = if s.paginated { 0.0 } else { -s.scroll_y };
                    let margin = (s.margin_px as f64).min(vw * 0.22);
                    let (pg_idx, col_ox) = if s.paginated && s.dual_page {
                        if x0 >= vw * 0.5 { (s.current_page + 1, vw * 0.5 + margin * 0.5) }
                        else { (s.current_page, margin) }
                    } else {
                        let cw = (vw - margin * 2.0).max(180.0).min(880.0);
                        (if s.paginated { s.current_page } else { 0 }, (vw - cw) * 0.5)
                    };
                    if let Some(pg) = s.pages.get(pg_idx) {
                        let find_line_idx = |yy: f64| -> Option<usize> {
                            pg.lines.iter().position(|ln| {
                                let ly = ln.y + y_shift;
                                yy >= ly - 6.0 && yy <= ly + ln.height + 6.0
                            }).or_else(|| {
                                pg.lines.iter().enumerate().min_by(|(_, a), (_, b)| {
                                    ((a.y + y_shift + a.height * 0.5) - yy).abs()
                                        .partial_cmp(&((b.y + y_shift + b.height * 0.5) - yy).abs())
                                        .unwrap_or(std::cmp::Ordering::Equal)
                                }).map(|(i, _)| i)
                            })
                        };
                        if let (Some(i_a), Some(i_b)) = (find_line_idx(y0), find_line_idx(y)) {
                            let ((li_s, sx), (li_e, ex)) = if i_a < i_b || (i_a == i_b && x0 <= x) {
                                ((i_a, x0), (i_b, x))
                            } else {
                                ((i_b, x), (i_a, x0))
                            };
                            let mut parts = Vec::new();
                            let mut c_lo = i32::MAX;
                            let mut c_hi = 0i32;
                            for li in li_s..=li_e {
                                let ln = &pg.lines[li];
                                let desc = line_font_desc(&s.font_family, s.font_size, ln.kind);
                                let b0 = if li == li_s { x_to_byte_offset(&pango_ctx, &desc, &ln.text, sx - (col_ox + ln.x)) } else { 0 };
                                let b1 = if li == li_e { x_to_byte_offset(&pango_ctx, &desc, &ln.text, ex - (col_ox + ln.x)) } else { ln.text.len() };
                                let sb = snap_byte_boundary(&ln.text, b0.min(b1));
                                let eb = snap_byte_boundary(&ln.text, b0.max(b1));
                                if eb > sb {
                                    let seg = ln.text[sb..eb].trim();
                                    if !seg.is_empty() {
                                        parts.push(seg.to_string());
                                        c_lo = c_lo.min((ln.char_start + sb) as i32);
                                        c_hi = c_hi.max((ln.char_start + eb) as i32);
                                    }
                                }
                            }
                            let txt = parts.join(" ");
                            if !txt.is_empty() && c_lo != i32::MAX && c_hi > c_lo {
                                let anchor = (((x0 + x) * 0.5).clamp(24.0, (vw - 24.0).max(24.0)), y0.min(y).max(16.0));
                                sel_payload = Some((txt, c_lo, c_hi, anchor));
                            }
                        }
                    }
                }
            } else {
                let col = ((x / vw) * 3.0).floor().clamp(0.0, 2.0) as usize;
                let row = ((y / vh) * 3.0).floor().clamp(0.0, 2.0) as usize;
                tap_zone_idx = Some(row * 3 + col);
            }
        }
        if let Some((txt, a, b, anchor)) = sel_payload {
            if let Some(cb) = self.inner.borrow_mut().on_selection.take() {
                cb(txt, a, b, anchor);
                self.inner.borrow_mut().on_selection = Some(cb);
            }
        } else if let Some(zone) = tap_zone_idx {
            if let Some(cb) = self.inner.borrow_mut().on_tap_zone.take() {
                cb(zone);
                self.inner.borrow_mut().on_tap_zone = Some(cb);
            }
        }
    }

    fn emit_metrics(&self) {
        let (pg, tot, off) = {
            let s = self.inner.borrow();
            let off = s.pages.get(s.current_page).map(|p| p.first_char).unwrap_or(0);
            (s.current_page + 1, s.pages.len().max(1), off)
        };
        if let Some(cb) = self.inner.borrow_mut().on_metrics.take() {
            cb(pg, tot, off);
            self.inner.borrow_mut().on_metrics = Some(cb);
        }
    }
}
`;

export const RUST_NATIVE_IMAGE_RS = `use gdk::EventMask;
use gdk_pixbuf::Pixbuf;
use gtk::cairo::Context;
use gtk::prelude::*;
use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::thread;

use crate::formats::{ensure_lazy_image_loaded, LazyImageData};
use crate::library::{apply_eye_care_hex, resolve_theme_rgb, ReaderSettings};

struct ImgInner {
    area: gtk::DrawingArea,
    lru: Vec<(usize, Pixbuf)>,
    current_idx: usize,
    total: usize,
    zoom: f64,
    bg_hex: String,
    dark_invert: bool,
    brightness: i32,
    blue_light: i32,
    loading: bool,
    on_tap_zone: Option<Box<dyn Fn(usize)>>,
    on_step: Option<Box<dyn Fn(i32)>>,
}

#[derive(Clone)]
pub struct NativeImageView {
    pub widget: gtk::DrawingArea,
    inner: Rc<RefCell<ImgInner>>,
}

fn parse_hex_rgb(hex: &str) -> (f64, f64, f64) {
    let h = hex.trim().trim_start_matches('#');
    if h.len() == 6 {
        let r = u8::from_str_radix(&h[0..2], 16).unwrap_or(20) as f64 / 255.0;
        let g = u8::from_str_radix(&h[2..4], 16).unwrap_or(20) as f64 / 255.0;
        let b = u8::from_str_radix(&h[4..6], 16).unwrap_or(24) as f64 / 255.0;
        (r, g, b)
    } else {
        (0.1, 0.1, 0.12)
    }
}

impl NativeImageView {
    pub fn new() -> Self {
        let area = gtk::DrawingArea::new();
        area.set_hexpand(true);
        area.set_vexpand(true);
        area.set_can_focus(true);
        area.add_events(EventMask::BUTTON_PRESS_MASK | EventMask::SCROLL_MASK | EventMask::SMOOTH_SCROLL_MASK);

        let inner = Rc::new(RefCell::new(ImgInner {
            area: area.clone(),
            lru: Vec::new(),
            current_idx: 0,
            total: 1,
            zoom: 1.0,
            bg_hex: "#18181b".to_string(),
            dark_invert: false,
            brightness: 100,
            blue_light: 0,
            loading: false,
            on_tap_zone: None,
            on_step: None,
        }));

        let view = Self { widget: area.clone(), inner: Rc::clone(&inner) };
        {
            let v = view.clone();
            area.connect_draw(move |da, cr| {
                v.draw(da, cr);
                glib::Propagation::Stop
            });
        }
        {
            let v = view.clone();
            area.connect_scroll_event(move |_, ev| {
                let ctrl = ev.state().contains(gdk::ModifierType::CONTROL_MASK);
                let dy = match ev.direction() {
                    gdk::ScrollDirection::Up => -1.0,
                    gdk::ScrollDirection::Down => 1.0,
                    gdk::ScrollDirection::Smooth => ev.scroll_deltas().map(|(_, y)| y).unwrap_or(0.0),
                    _ => 0.0,
                };
                if dy != 0.0 {
                    if ctrl {
                        let mut s = v.inner.borrow_mut();
                        s.zoom = (s.zoom + if dy < 0.0 { 0.15 } else { -0.15 }).clamp(0.45, 3.5);
                        s.area.queue_draw();
                    } else if let Some(cb) = v.inner.borrow_mut().on_step.take() {
                        cb(if dy > 0.0 { 1 } else { -1 });
                        v.inner.borrow_mut().on_step = Some(cb);
                    }
                }
                glib::Propagation::Stop
            });
        }
        {
            let v = view.clone();
            area.connect_button_press_event(move |da, ev| {
                if ev.button() != 1 { return glib::Propagation::Stop; }
                let vw = da.allocated_width().max(1) as f64;
                let vh = da.allocated_height().max(1) as f64;
                let (x, y) = ev.position();
                let col = ((x / vw) * 3.0).floor().clamp(0.0, 2.0) as usize;
                let row = ((y / vh) * 3.0).floor().clamp(0.0, 2.0) as usize;
                let zone = row * 3 + col;
                if let Some(cb) = v.inner.borrow_mut().on_tap_zone.take() {
                    cb(zone);
                    v.inner.borrow_mut().on_tap_zone = Some(cb);
                }
                glib::Propagation::Stop
            });
        }
        view
    }

    pub fn set_callbacks(&self, on_tap_zone: Box<dyn Fn(usize)>, on_step: Box<dyn Fn(i32)>) {
        let mut s = self.inner.borrow_mut();
        s.on_tap_zone = Some(on_tap_zone);
        s.on_step = Some(on_step);
    }

    pub fn clear(&self) {
        let mut s = self.inner.borrow_mut();
        s.lru.clear();
        s.lru.shrink_to_fit();
        s.loading = false;
    }

    pub fn apply_settings(&self, settings: &ReaderSettings, zoom: f64) {
        let mut s = self.inner.borrow_mut();
        let (raw_bg, raw_fg) = resolve_theme_rgb(settings);
        s.bg_hex = apply_eye_care_hex(raw_bg, settings.brightness, settings.blue_light_filter);
        let fg = apply_eye_care_hex(raw_fg, settings.brightness, settings.blue_light_filter).to_ascii_lowercase();
        s.dark_invert = fg.starts_with("#e") || fg.starts_with("#f");
        s.brightness = settings.brightness;
        s.blue_light = settings.blue_light_filter;
        s.zoom = zoom.clamp(0.45, 3.5);
        s.area.queue_draw();
    }

    pub fn show_path(&self, idx: usize, total: usize, path: PathBuf) {
        let mut s = self.inner.borrow_mut();
        s.current_idx = idx;
        s.total = total.max(1);
        if s.lru.iter().any(|(i, _)| *i == idx) {
            s.area.queue_draw();
            return;
        }
        let max_w = s.area.allocated_width().max(800);
        let max_h = s.area.allocated_height().max(900);
        if let Ok(pb) = Pixbuf::from_file_at_scale(&path, max_w, max_h, true) {
            s.lru.retain(|(i, _)| *i != idx);
            s.lru.push((idx, pb));
            while s.lru.len() > 3 { s.lru.remove(0); }
        }
        s.area.queue_draw();
    }

    pub fn show_lazy(&self, idx: usize, total: usize, mut data: LazyImageData, on_loaded: Box<dyn Fn(LazyImageData)>) {
        {
            let mut s = self.inner.borrow_mut();
            s.current_idx = idx;
            s.total = total.max(1);
            if s.lru.iter().any(|(i, _)| *i == idx) {
                s.area.queue_draw();
                return;
            }
            s.loading = true;
            s.area.queue_draw();
        }
        let (tx, rx) = async_channel::bounded::<LazyImageData>(1);
        thread::spawn(move || {
            ensure_lazy_image_loaded(&mut data);
            let _ = tx.send_blocking(data);
        });
        let view_c = self.clone();
        glib::spawn_future_local(async move {
            if let Ok(loaded) = rx.recv().await {
                let path = loaded.image_path.clone();
                on_loaded(loaded);
                let still_here = {
                    let mut st = view_c.inner.borrow_mut();
                    st.loading = false;
                    st.current_idx == idx
                };
                if still_here {
                    view_c.show_path(idx, total, path);
                }
            }
        });
    }

    fn draw(&self, da: &gtk::DrawingArea, cr: &Context) {
        let vw = da.allocated_width().max(1) as f64;
        let vh = da.allocated_height().max(1) as f64;
        let s = self.inner.borrow();
        let (br, bg, bb) = parse_hex_rgb(&s.bg_hex);
        cr.set_source_rgb(br, bg, bb);
        let _ = cr.paint();

        if let Some((_, pb)) = s.lru.iter().find(|(i, _)| *i == s.current_idx) {
            let pw = pb.width().max(1) as f64;
            let ph = pb.height().max(1) as f64;
            let fit = ((vw - 24.0) / pw).min((vh - 24.0) / ph) * s.zoom;
            let dw = pw * fit;
            let dh = ph * fit;
            let x = (vw - dw) * 0.5;
            let y = (vh - dh) * 0.5;
            let _ = cr.save();
            cr.translate(x, y);
            cr.scale(fit, fit);
            gdk::prelude::GdkContextExt::set_source_pixbuf(cr, pb, 0.0, 0.0);
            let _ = cr.paint();
            let _ = cr.restore();
        } else if s.loading {
            cr.set_source_rgb(0.65, 0.7, 0.78);
            cr.move_to(vw * 0.44, vh * 0.5);
            let _ = cr.show_text(&format!("Loading page {}/{}...", s.current_idx + 1, s.total));
        }

        if s.blue_light > 0 {
            cr.set_source_rgba(0.95, 0.62, 0.12, (s.blue_light as f64 / 100.0) * 0.22);
            cr.rectangle(0.0, 0.0, vw, vh);
            let _ = cr.fill();
        }
        if s.brightness < 100 {
            cr.set_source_rgba(0.0, 0.0, 0.0, ((100 - s.brightness) as f64 / 100.0) * 0.62);
            cr.rectangle(0.0, 0.0, vw, vh);
            let _ = cr.fill();
        }
    }
}
`;
