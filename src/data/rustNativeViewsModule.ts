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
    pressed_xy: Option<(f64, f64)>,
    dragging: bool,
    on_metrics: Option<Box<dyn Fn(usize, usize, usize)>>,
    on_center_tap: Option<Box<dyn Fn()>>,
    on_selection: Option<Box<dyn Fn(String, i32, i32)>>,
    on_next_chap: Option<Box<dyn Fn()>>,
    on_prev_chap: Option<Box<dyn Fn()>>,
}

#[derive(Clone)]
pub struct NativeReflowView {
    pub widget: gtk::DrawingArea,
    inner: Rc<RefCell<ReflowInner>>,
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
            pressed_xy: None,
            dragging: false,
            on_metrics: None,
            on_center_tap: None,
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
        on_center_tap: Box<dyn Fn()>,
        on_selection: Box<dyn Fn(String, i32, i32)>,
        on_next_chap: Box<dyn Fn()>,
        on_prev_chap: Box<dyn Fn()>,
    ) {
        let mut s = self.inner.borrow_mut();
        s.on_metrics = Some(on_metrics);
        s.on_center_tap = Some(on_center_tap);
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
    }

    pub fn load_html(&self, chapter_idx: usize, raw_html: &str, init_char_offset: usize, settings: &ReaderSettings, highlights: Vec<Highlight>, search_term: &str) {
        let (blocks, plain) = html_to_blocks(raw_html);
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
        s.total_scroll_h = y + 40.0;
        s.pages = pages;
        s.current_page = s.current_page.min(s.pages.len().saturating_sub(1));
    }

    fn draw_page_slice(&self, s: &ReflowInner, cr: &Context, pango_ctx: &pango::Context, page: &PageSlice, origin_x: f64, col_w: f64, y_shift: f64) {
        let (fr, fg, fb) = parse_hex_rgb(&s.fg_hex);
        let q_lo = s.search_term.to_ascii_lowercase();
        let tts = s.tts_sentence.trim();

        for ln in &page.lines {
            let py = ln.y + y_shift;
            if py < -60.0 || py > s.area.allocated_height() as f64 + 60.0 { continue; }
            let mut desc = FontDescription::from_string(&format!("{} {}", s.font_family, match ln.kind {
                BlockKind::H1 => s.font_size + 10,
                BlockKind::H2 => s.font_size + 6,
                BlockKind::H3 => s.font_size + 3,
                _ => s.font_size,
            }));
            if matches!(ln.kind, BlockKind::H1 | BlockKind::H2 | BlockKind::H3) {
                desc.set_weight(pango::Weight::Bold);
            }
            if ln.kind == BlockKind::Quote {
                desc.set_style(pango::Style::Italic);
                cr.set_source_rgba(fr, fg, fb, 0.35);
                cr.rectangle(origin_x + 4.0, py + 2.0, 3.0, ln.height - 4.0);
                let _ = cr.fill();
            }

            // Highlight / Search / TTS background tint
            let overlaps_hl = s.highlights.iter().any(|h| h.chapter == s.chapter_idx && (h.end_char.max(0) as usize) > ln.char_start && (h.start_char.max(0) as usize) < ln.char_end);
            if overlaps_hl {
                cr.set_source_rgba(0.99, 0.87, 0.27, 0.36);
                cr.rectangle(origin_x + ln.x - 2.0, py, col_w - ln.x + 4.0, ln.height - 2.0);
                let _ = cr.fill();
            } else if !q_lo.is_empty() && ln.text.to_ascii_lowercase().contains(&q_lo) {
                cr.set_source_rgba(0.98, 0.80, 0.08, 0.45);
                cr.rectangle(origin_x + ln.x - 2.0, py, col_w - ln.x + 4.0, ln.height - 2.0);
                let _ = cr.fill();
            } else if !tts.is_empty() && tts.contains(ln.text.trim()) && ln.text.trim().len() > 8 {
                cr.set_source_rgba(0.22, 0.74, 0.97, 0.28);
                cr.rectangle(origin_x + ln.x - 2.0, py, col_w - ln.x + 4.0, ln.height - 2.0);
                let _ = cr.fill();
            }

            let layout = Layout::new(pango_ctx);
            layout.set_font_description(Some(&desc));
            layout.set_text(&ln.text);
            let _ = ln.is_drop_cap;
            let _ = ln.block_idx;
            cr.set_source_rgba(fr, fg, fb, s.anim_alpha);
            cr.move_to(origin_x + ln.x + s.anim_offset, py);
            pangocairo::functions::show_layout(cr, &layout);
        }
    }

    fn draw(&self, da: &gtk::DrawingArea, cr: &Context) {
        let vw = da.allocated_width().max(1) as f64;
        let vh = da.allocated_height().max(1) as f64;
        let mut s = self.inner.borrow_mut();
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

        if s.blocks.is_empty() { return; }
        self.repaginate(&mut s, vw, vh);
        let pango_ctx = da.pango_context();
        let margin = (s.margin_px as f64).min(vw * 0.22);

        if s.paginated && s.dual_page {
            let col_w = ((vw - margin * 3.0) * 0.5).max(160.0);
            if let Some(p1) = s.pages.get(s.current_page) {
                self.draw_page_slice(&s, cr, &pango_ctx, p1, margin, col_w, 0.0);
            }
            // Spine shadow
            let (fr, fg, fb) = parse_hex_rgb(&s.fg_hex);
            cr.set_source_rgba(fr, fg, fb, 0.14);
            cr.rectangle(vw * 0.5 - 0.5, 24.0, 1.0, (vh - 48.0).max(10.0));
            let _ = cr.fill();
            if let Some(p2) = s.pages.get(s.current_page + 1) {
                self.draw_page_slice(&s, cr, &pango_ctx, p2, vw * 0.5 + margin * 0.5, col_w, 0.0);
            }
        } else {
            let col_w = (vw - margin * 2.0).max(180.0).min(880.0);
            let origin_x = (vw - col_w) * 0.5;
            let y_shift = if s.paginated { 0.0 } else { -s.scroll_y };
            if let Some(p) = s.pages.get(if s.paginated { s.current_page } else { 0 }) {
                self.draw_page_slice(&s, cr, &pango_ctx, p, origin_x, col_w, y_shift);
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

    fn handle_scroll(&self, _da: &gtk::DrawingArea, ev: &gdk::EventScroll) {
        let dy = match ev.direction() {
            gdk::ScrollDirection::Up => -1.0,
            gdk::ScrollDirection::Down => 1.0,
            gdk::ScrollDirection::Smooth => ev.scroll_deltas().map(|(_, y)| y).unwrap_or(0.0),
            _ => 0.0,
        };
        if dy == 0.0 { return; }
        self.step_page(if dy > 0.0 { 1 } else { -1 });
    }

    fn handle_release(&self, da: &gtk::DrawingArea, ev: &gdk::EventButton) {
        if ev.button() != 1 { return; }
        let vw = da.allocated_width().max(1) as f64;
        let (x, y) = ev.position();
        let mut sel_payload = None;
        let mut tap_dir = 0;
        let mut tap_center = false;
        {
            let mut s = self.inner.borrow_mut();
            let was_drag = s.dragging;
            let p0 = s.drag_start.take();
            s.pressed_xy = None;
            s.dragging = false;
            if was_drag {
                if let Some((_x0, y0)) = p0 {
                    let lo = y0.min(y) - 8.0;
                    let hi = y0.max(y) + 8.0;
                    let y_shift = if s.paginated { 0.0 } else { -s.scroll_y };
                    let pg_idx = if s.paginated { s.current_page } else { 0 };
                    if let Some(pg) = s.pages.get(pg_idx) {
                        let mut parts = Vec::new();
                        let mut c_lo = i32::MAX;
                        let mut c_hi = 0i32;
                        for ln in &pg.lines {
                            let ly = ln.y + y_shift;
                            if ly + ln.height >= lo && ly <= hi {
                                parts.push(ln.text.trim().to_string());
                                c_lo = c_lo.min(ln.char_start as i32);
                                c_hi = c_hi.max(ln.char_end as i32);
                            }
                        }
                        let txt = parts.join(" ");
                        if !txt.is_empty() && c_lo != i32::MAX {
                            sel_payload = Some((txt, c_lo, c_hi));
                        }
                    }
                }
            } else {
                let ratio = x / vw;
                if ratio < 0.25 { tap_dir = -1; }
                else if ratio > 0.75 { tap_dir = 1; }
                else { tap_center = true; }
            }
        }
        if let Some((txt, a, b)) = sel_payload {
            if let Some(cb) = self.inner.borrow_mut().on_selection.take() {
                cb(txt, a, b);
                self.inner.borrow_mut().on_selection = Some(cb);
            }
        } else if tap_dir != 0 {
            self.step_page(tap_dir);
        } else if tap_center {
            if let Some(cb) = self.inner.borrow_mut().on_center_tap.take() {
                cb();
                self.inner.borrow_mut().on_center_tap = Some(cb);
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
use std::sync::{Arc, Mutex};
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
    on_center_tap: Option<Box<dyn Fn()>>,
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
            on_center_tap: None,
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
                let ratio = ev.position().0 / da.allocated_width().max(1) as f64;
                if ratio < 0.25 {
                    if let Some(cb) = v.inner.borrow_mut().on_step.take() {
                        cb(-1);
                        v.inner.borrow_mut().on_step = Some(cb);
                    }
                } else if ratio > 0.75 {
                    if let Some(cb) = v.inner.borrow_mut().on_step.take() {
                        cb(1);
                        v.inner.borrow_mut().on_step = Some(cb);
                    }
                } else if let Some(cb) = v.inner.borrow_mut().on_center_tap.take() {
                    cb();
                    v.inner.borrow_mut().on_center_tap = Some(cb);
                }
                glib::Propagation::Stop
            });
        }
        view
    }

    pub fn set_callbacks(&self, on_center_tap: Box<dyn Fn()>, on_step: Box<dyn Fn(i32)>) {
        let mut s = self.inner.borrow_mut();
        s.on_center_tap = Some(on_center_tap);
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
        let slot = Arc::new(Mutex::new(None::<LazyImageData>));
        let slot_bg = Arc::clone(&slot);
        thread::spawn(move || {
            ensure_lazy_image_loaded(&mut data);
            *slot_bg.lock().unwrap() = Some(data);
        });
        let view_c = self.clone();
        glib::timeout_add_local(std::time::Duration::from_millis(35), move || {
            let Some(loaded) = slot.lock().unwrap().take() else { return glib::ControlFlow::Continue; };
            let path = loaded.image_path.clone();
            on_loaded(loaded);
            view_c.inner.borrow_mut().loading = false;
            view_c.show_path(idx, total, path);
            glib::ControlFlow::Break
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
