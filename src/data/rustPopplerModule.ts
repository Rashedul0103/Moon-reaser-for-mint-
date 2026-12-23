export const RUST_BUILD_RS = `use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=src/poppler_shim.c");

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
    let obj_path = out_dir.join("poppler_shim.o");
    let lib_path = out_dir.join("libpoppler_shim.a");

    let cflags_out = Command::new("pkg-config")
        .args(["--cflags", "poppler-glib", "cairo", "glib-2.0"])
        .output()
        .expect("pkg-config failed for poppler-glib");
    if !cflags_out.status.success() {
        panic!(
            "pkg-config --cflags poppler-glib cairo glib-2.0 failed: {}",
            String::from_utf8_lossy(&cflags_out.stderr)
        );
    }
    let cflags_str = String::from_utf8_lossy(&cflags_out.stdout);

    let mut cc = Command::new("cc");
    cc.arg("-O2").arg("-fPIC").arg("-Wall").arg("-Wextra").arg("-Wno-unused-parameter");
    for flag in cflags_str.split_whitespace() {
        cc.arg(flag);
    }
    cc.arg("-c").arg("src/poppler_shim.c").arg("-o").arg(&obj_path);
    let cc_status = cc.status().expect("failed to invoke C compiler cc");
    if !cc_status.success() {
        panic!("compiling src/poppler_shim.c failed");
    }

    let ar_status = Command::new("ar")
        .arg("rcs")
        .arg(&lib_path)
        .arg(&obj_path)
        .status()
        .expect("failed to invoke ar");
    if !ar_status.success() {
        panic!("archiving libpoppler_shim.a failed");
    }

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=poppler_shim");

    if let Ok(libs_out) = Command::new("pkg-config")
        .args(["--libs", "poppler-glib", "cairo", "glib-2.0", "gobject-2.0"])
        .output()
    {
        if libs_out.status.success() {
            let libs_str = String::from_utf8_lossy(&libs_out.stdout);
            for tok in libs_str.split_whitespace() {
                if let Some(p) = tok.strip_prefix("-L") {
                    println!("cargo:rustc-link-search=native={}", p);
                } else if let Some(l) = tok.strip_prefix("-l") {
                    println!("cargo:rustc-link-lib={}", l);
                }
            }
            return;
        }
    }
    println!("cargo:rustc-link-lib=poppler-glib");
    println!("cargo:rustc-link-lib=cairo");
    println!("cargo:rustc-link-lib=glib-2.0");
    println!("cargo:rustc-link-lib=gobject-2.0");
}
`;

export const RUST_POPPLER_SHIM_C = `#include <cairo.h>
#include <glib.h>
#include <math.h>
#include <poppler.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    PopplerDocument *doc;
} MmrPopplerDoc;

typedef void (*MmrLinkCb)(double x0, double y0, double x1, double y1, int dest_page, const char *uri, void *ud);
typedef void (*MmrOutlineCb)(int level, const char *title, int page_idx, void *ud);

MmrPopplerDoc *mmr_poppler_open(const char *path_utf8, const char *password_utf8, char *err_buf, int err_len) {
    if (!path_utf8) return NULL;
    GError *err = NULL;
    gchar *uri = g_filename_to_uri(path_utf8, NULL, &err);
    if (!uri) {
        if (err_buf && err_len > 0) {
            g_strlcpy(err_buf, err ? err->message : "Invalid PDF path", (gsize)err_len);
        }
        if (err) g_error_free(err);
        return NULL;
    }
    const char *pw = (password_utf8 && password_utf8[0] != '\\0') ? password_utf8 : NULL;
    PopplerDocument *doc = poppler_document_new_from_file(uri, pw, &err);
    g_free(uri);
    if (!doc) {
        if (err_buf && err_len > 0) {
            g_strlcpy(err_buf, err ? err->message : "Failed to open PDF", (gsize)err_len);
        }
        if (err) g_error_free(err);
        return NULL;
    }
    MmrPopplerDoc *wrap = (MmrPopplerDoc *)g_malloc0(sizeof(MmrPopplerDoc));
    wrap->doc = doc;
    return wrap;
}

void mmr_poppler_free(MmrPopplerDoc *wrap) {
    if (!wrap) return;
    if (wrap->doc) g_object_unref(wrap->doc);
    g_free(wrap);
}

int mmr_poppler_n_pages(MmrPopplerDoc *wrap) {
    if (!wrap || !wrap->doc) return 0;
    return poppler_document_get_n_pages(wrap->doc);
}

char *mmr_poppler_title(MmrPopplerDoc *wrap) {
    if (!wrap || !wrap->doc) return NULL;
    return poppler_document_get_title(wrap->doc);
}

char *mmr_poppler_author(MmrPopplerDoc *wrap) {
    if (!wrap || !wrap->doc) return NULL;
    return poppler_document_get_author(wrap->doc);
}

int mmr_poppler_page_size(MmrPopplerDoc *wrap, int page_idx, double *w_out, double *h_out) {
    if (!wrap || !wrap->doc || page_idx < 0) return 0;
    PopplerPage *page = poppler_document_get_page(wrap->doc, page_idx);
    if (!page) return 0;
    double w = 612.0, h = 792.0;
    poppler_page_get_size(page, &w, &h);
    g_object_unref(page);
    if (w_out) *w_out = (w > 1.0) ? w : 612.0;
    if (h_out) *h_out = (h > 1.0) ? h : 792.0;
    return 1;
}

int mmr_poppler_render_rgba(
    MmrPopplerDoc *wrap,
    int page_idx,
    int out_w,
    int out_h,
    double scale,
    double offset_x,
    double offset_y,
    unsigned char *buf,
    int stride
) {
    if (!wrap || !wrap->doc || !buf || out_w <= 0 || out_h <= 0 || stride <= 0) return 0;
    PopplerPage *page = poppler_document_get_page(wrap->doc, page_idx);
    if (!page) return 0;

    cairo_surface_t *surface = cairo_image_surface_create_for_data(buf, CAIRO_FORMAT_ARGB32, out_w, out_h, stride);
    if (cairo_surface_status(surface) != CAIRO_STATUS_SUCCESS) {
        cairo_surface_destroy(surface);
        g_object_unref(page);
        return 0;
    }
    cairo_t *cr = cairo_create(surface);
    cairo_set_source_rgb(cr, 1.0, 1.0, 1.0);
    cairo_paint(cr);
    cairo_translate(cr, -offset_x, -offset_y);
    cairo_scale(cr, scale, scale);
    poppler_page_render(page, cr);
    cairo_destroy(cr);
    cairo_surface_flush(surface);
    cairo_surface_destroy(surface);
    g_object_unref(page);
    return 1;
}

char *mmr_poppler_page_text(MmrPopplerDoc *wrap, int page_idx) {
    if (!wrap || !wrap->doc || page_idx < 0) return NULL;
    PopplerPage *page = poppler_document_get_page(wrap->doc, page_idx);
    if (!page) return NULL;
    char *txt = poppler_page_get_text(page);
    g_object_unref(page);
    return txt;
}

char *mmr_poppler_selected_text(MmrPopplerDoc *wrap, int page_idx, double x1, double y1, double x2, double y2) {
    if (!wrap || !wrap->doc || page_idx < 0) return NULL;
    PopplerPage *page = poppler_document_get_page(wrap->doc, page_idx);
    if (!page) return NULL;
    PopplerRectangle rect;
    rect.x1 = (x1 < x2) ? x1 : x2;
    rect.y1 = (y1 < y2) ? y1 : y2;
    rect.x2 = (x1 < x2) ? x2 : x1;
    rect.y2 = (y1 < y2) ? y2 : y1;
    char *txt = poppler_page_get_selected_text(page, POPPLER_SELECTION_GLYPH, &rect);
    g_object_unref(page);
    return txt;
}

int mmr_poppler_find_text(MmrPopplerDoc *wrap, int page_idx, const char *needle, double *out_rects, int max_rects) {
    if (!wrap || !wrap->doc || !needle || needle[0] == '\\0' || !out_rects || max_rects <= 0) return 0;
    PopplerPage *page = poppler_document_get_page(wrap->doc, page_idx);
    if (!page) return 0;
    double w = 612.0, h = 792.0;
    poppler_page_get_size(page, &w, &h);
    if (w < 1.0) w = 612.0;
    if (h < 1.0) h = 792.0;

    GList *list = poppler_page_find_text(page, needle);
    int count = 0;
    for (GList *l = list; l != NULL; l = l->next) {
        PopplerRectangle *r = (PopplerRectangle *)l->data;
        if (r && count < max_rects) {
            out_rects[count * 4 + 0] = r->x1 / w;
            out_rects[count * 4 + 1] = (h - r->y2) / h;
            out_rects[count * 4 + 2] = r->x2 / w;
            out_rects[count * 4 + 3] = (h - r->y1) / h;
            count++;
        }
        if (r) poppler_rectangle_free(r);
    }
    if (list) g_list_free(list);
    g_object_unref(page);
    return count;
}

static int resolve_dest_page(PopplerDocument *doc, PopplerDest *dest) {
    if (!dest) return -1;
    if (dest->type == POPPLER_DEST_NAMED && dest->named_dest) {
        PopplerDest *resolved = poppler_document_find_dest(doc, dest->named_dest);
        int pg = -1;
        if (resolved) {
            pg = (resolved->page_num > 0) ? (resolved->page_num - 1) : -1;
            poppler_dest_free(resolved);
        }
        return pg;
    }
    return (dest->page_num > 0) ? (dest->page_num - 1) : -1;
}

void mmr_poppler_page_links(MmrPopplerDoc *wrap, int page_idx, MmrLinkCb cb, void *ud) {
    if (!wrap || !wrap->doc || !cb || page_idx < 0) return;
    PopplerPage *page = poppler_document_get_page(wrap->doc, page_idx);
    if (!page) return;
    double w = 612.0, h = 792.0;
    poppler_page_get_size(page, &w, &h);
    if (w < 1.0) w = 612.0;
    if (h < 1.0) h = 792.0;

    GList *mapping = poppler_page_get_link_mapping(page);
    for (GList *l = mapping; l != NULL; l = l->next) {
        PopplerLinkMapping *lm = (PopplerLinkMapping *)l->data;
        if (!lm || !lm->action) continue;
        double x0 = lm->area.x1 / w;
        double y0 = (h - lm->area.y2) / h;
        double x1 = lm->area.x2 / w;
        double y1 = (h - lm->area.y1) / h;
        if (lm->action->type == POPPLER_ACTION_GOTO_DEST) {
            PopplerActionGotoDest *gd = (PopplerActionGotoDest *)lm->action;
            int pg = resolve_dest_page(wrap->doc, gd->dest);
            if (pg >= 0) cb(x0, y0, x1, y1, pg, NULL, ud);
        } else if (lm->action->type == POPPLER_ACTION_URI) {
            PopplerActionUri *ua = (PopplerActionUri *)lm->action;
            if (ua->uri && ua->uri[0] != '\\0') cb(x0, y0, x1, y1, -1, ua->uri, ud);
        }
    }
    if (mapping) poppler_page_free_link_mapping(mapping);
    g_object_unref(page);
}

static void walk_outline(PopplerDocument *doc, PopplerIndexIter *iter, int level, int *count, MmrOutlineCb cb, void *ud) {
    if (!iter || level > 6 || *count >= 1500) return;
    do {
        if (*count >= 1500) break;
        PopplerAction *act = poppler_index_iter_get_action(iter);
        if (act) {
            if (act->type == POPPLER_ACTION_GOTO_DEST) {
                PopplerActionGotoDest *gd = (PopplerActionGotoDest *)act;
                int pg = resolve_dest_page(doc, gd->dest);
                if (pg >= 0 && gd->title && gd->title[0] != '\\0') {
                    cb(level, gd->title, pg, ud);
                    (*count)++;
                }
            }
            poppler_action_free(act);
        }
        PopplerIndexIter *child = poppler_index_iter_get_child(iter);
        if (child) {
            walk_outline(doc, child, level + 1, count, cb, ud);
            poppler_index_iter_free(child);
        }
    } while (poppler_index_iter_next(iter));
}

void mmr_poppler_outline(MmrPopplerDoc *wrap, MmrOutlineCb cb, void *ud) {
    if (!wrap || !wrap->doc || !cb) return;
    PopplerIndexIter *iter = poppler_index_iter_new(wrap->doc);
    if (!iter) return;
    int count = 0;
    walk_outline(wrap->doc, iter, 0, &count, cb, ud);
    poppler_index_iter_free(iter);
}

void mmr_poppler_free_str(char *ptr) {
    if (ptr) g_free(ptr);
}
`;

export const RUST_NATIVE_PDF_RS = `use gdk::EventMask;
use gtk::cairo::{Context, Format, ImageSurface};
use gtk::prelude::*;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_double, c_int, c_uchar, c_void};
use std::path::Path;
use std::rc::Rc;
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

use crate::formats::TocEntry;
use crate::library::{apply_eye_care_hex, resolve_theme_rgb, Highlight, InkStroke, PdfShape, ReaderSettings};

type LinkCb = extern "C" fn(c_double, c_double, c_double, c_double, c_int, *const c_char, *mut c_void);
type OutlineCb = extern "C" fn(c_int, *const c_char, c_int, *mut c_void);

#[repr(C)]
struct MmrPopplerDoc {
    _priv: [u8; 0],
}

extern "C" {
    fn mmr_poppler_open(path_utf8: *const c_char, password_utf8: *const c_char, err_buf: *mut c_char, err_len: c_int) -> *mut MmrPopplerDoc;
    fn mmr_poppler_free(wrap: *mut MmrPopplerDoc);
    fn mmr_poppler_n_pages(wrap: *mut MmrPopplerDoc) -> c_int;
    fn mmr_poppler_title(wrap: *mut MmrPopplerDoc) -> *mut c_char;
    fn mmr_poppler_author(wrap: *mut MmrPopplerDoc) -> *mut c_char;
    fn mmr_poppler_page_size(wrap: *mut MmrPopplerDoc, page_idx: c_int, w_out: *mut c_double, h_out: *mut c_double) -> c_int;
    fn mmr_poppler_render_rgba(
        wrap: *mut MmrPopplerDoc, page_idx: c_int, out_w: c_int, out_h: c_int,
        scale: c_double, offset_x: c_double, offset_y: c_double, buf: *mut c_uchar, stride: c_int,
    ) -> c_int;
    fn mmr_poppler_page_text(wrap: *mut MmrPopplerDoc, page_idx: c_int) -> *mut c_char;
    fn mmr_poppler_selected_text(
        wrap: *mut MmrPopplerDoc, page_idx: c_int, x1: c_double, y1: c_double, x2: c_double, y2: c_double,
    ) -> *mut c_char;
    fn mmr_poppler_find_text(wrap: *mut MmrPopplerDoc, page_idx: c_int, needle: *const c_char, out_rects: *mut c_double, max_rects: c_int) -> c_int;
    fn mmr_poppler_page_links(wrap: *mut MmrPopplerDoc, page_idx: c_int, cb: LinkCb, ud: *mut c_void);
    fn mmr_poppler_outline(wrap: *mut MmrPopplerDoc, cb: OutlineCb, ud: *mut c_void);
    fn mmr_poppler_free_str(ptr: *mut c_char);
}

#[derive(Clone)]
pub struct NativePdfLink {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
    pub dest_page: Option<usize>,
    pub uri: Option<String>,
}

struct CachedPage {
    page_idx: usize,
    scale_bucket: i32,
    tile_x: i32,
    tile_y: i32,
    width: i32,
    height: i32,
    stride: i32,
    scale_used: f64,
    offset_x: f64,
    offset_y: f64,
    crop_box: (f64, f64, f64, f64),
    surface: ImageSurface,
    bytes: usize,
    last_used: u64,
}

enum WorkerReq {
    Open { path: String, password: String },
    Render {
        gen: u64,
        page_idx: usize,
        scale_bucket: i32,
        tile_x: i32,
        tile_y: i32,
        out_w: i32,
        out_h: i32,
        scale: f64,
        offset_x: f64,
        offset_y: f64,
        need_links: bool,
    },
    SelectText { gen: u64, page_idx: usize, x1: f64, y1: f64, x2: f64, y2: f64, norm: (f64, f64, f64, f64) },
    Search { gen: u64, needle: String, start_page: usize },
    ExtractPageText { page_idx: usize, slot: Arc<Mutex<Option<String>>> },
    Close,
}

enum WorkerResp {
    Opened(Result<(String, String, Vec<(f64, f64)>, Vec<TocEntry>), String>),
    Rendered {
        gen: u64,
        page_idx: usize,
        scale_bucket: i32,
        tile_x: i32,
        tile_y: i32,
        out_w: i32,
        out_h: i32,
        stride: i32,
        scale: f64,
        offset_x: f64,
        offset_y: f64,
        rgba: Vec<u8>,
        crop_box: (f64, f64, f64, f64),
        links: Option<Vec<NativePdfLink>>,
    },
    Selected { gen: u64, page_idx: usize, text: String, norm: (f64, f64, f64, f64) },
    SearchDone { gen: u64, needle: String, page_idx: Option<usize>, rects: Vec<(f64, f64, f64, f64)> },
}

extern "C" fn collect_link_cb(x0: c_double, y0: c_double, x1: c_double, y1: c_double, dest_page: c_int, uri: *const c_char, ud: *mut c_void) {
    let out = unsafe { &mut *(ud as *mut Vec<NativePdfLink>) };
    let uri_opt = if !uri.is_null() {
        let s = unsafe { CStr::from_ptr(uri) }.to_string_lossy().to_string();
        if s.is_empty() { None } else { Some(s) }
    } else { None };
    out.push(NativePdfLink {
        x0, y0, x1, y1,
        dest_page: if dest_page >= 0 { Some(dest_page as usize) } else { None },
        uri: uri_opt,
    });
}

extern "C" fn collect_outline_cb(level: c_int, title: *const c_char, page_idx: c_int, ud: *mut c_void) {
    let out = unsafe { &mut *(ud as *mut Vec<TocEntry>) };
    if title.is_null() || page_idx < 0 { return; }
    let t = unsafe { CStr::from_ptr(title) }.to_string_lossy().trim().to_string();
    if t.is_empty() { return; }
    out.push(TocEntry {
        title: t,
        level: level.max(0) as usize,
        chapter_idx: page_idx as usize,
        anchor: String::new(),
    });
}

fn c_str_take(ptr: *mut c_char) -> String {
    if ptr.is_null() { return String::new(); }
    let s = unsafe { CStr::from_ptr(ptr) }.to_string_lossy().trim().to_string();
    unsafe { mmr_poppler_free_str(ptr) };
    s
}

fn estimate_crop_box(rgba: &[u8], w: i32, h: i32, stride: i32) -> (f64, f64, f64, f64) {
    if w < 16 || h < 16 { return (0.0, 0.0, 1.0, 1.0); }
    let step_x = (w / 120).max(1);
    let step_y = (h / 160).max(1);
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (w, h, 0, 0);
    let mut found = false;
    let mut y = 2;
    while y < h - 2 {
        let row = (y * stride) as usize;
        let mut x = 2;
        while x < w - 2 {
            let off = row + (x * 4) as usize;
            if off + 2 < rgba.len() {
                let b = rgba[off] as u16;
                let g = rgba[off + 1] as u16;
                let r = rgba[off + 2] as u16;
                if r + g + b < 710 {
                    if x < min_x { min_x = x; }
                    if x > max_x { max_x = x; }
                    if y < min_y { min_y = y; }
                    if y > max_y { max_y = y; }
                    found = true;
                }
            }
            x += step_x;
        }
        y += step_y;
    }
    if !found || max_x <= min_x || max_y <= min_y {
        return (0.0, 0.0, 1.0, 1.0);
    }
    let pad = 0.025;
    (
        ((min_x as f64 / w as f64) - pad).clamp(0.0, 0.35),
        ((min_y as f64 / h as f64) - pad).clamp(0.0, 0.35),
        ((max_x as f64 / w as f64) + pad).clamp(0.65, 1.0),
        ((max_y as f64 / h as f64) + pad).clamp(0.65, 1.0),
    )
}

fn spawn_poppler_worker(queue: Arc<Mutex<VecDeque<WorkerResp>>>) -> mpsc::Sender<WorkerReq> {
    let (tx, rx) = mpsc::channel::<WorkerReq>();
    thread::spawn(move || {
        let mut doc: *mut MmrPopplerDoc = std::ptr::null_mut();
        let mut n_pages: usize = 0;

        while let Ok(req) = rx.recv() {
            match req {
                WorkerReq::Close => {
                    if !doc.is_null() {
                        unsafe { mmr_poppler_free(doc) };
                        doc = std::ptr::null_mut();
                    }
                    break;
                }
                WorkerReq::Open { path, password } => {
                    if !doc.is_null() {
                        unsafe { mmr_poppler_free(doc) };
                        doc = std::ptr::null_mut();
                    }
                    let c_path = CString::new(path.as_str()).unwrap_or_else(|_| CString::new("").unwrap());
                    let c_pw = CString::new(password.as_str()).unwrap_or_else(|_| CString::new("").unwrap());
                    let mut err_buf = vec![0i8; 256];
                    let opened = unsafe { mmr_poppler_open(c_path.as_ptr(), c_pw.as_ptr(), err_buf.as_mut_ptr(), 256) };
                    if opened.is_null() {
                        let msg = unsafe { CStr::from_ptr(err_buf.as_ptr()) }.to_string_lossy().to_string();
                        queue.lock().unwrap().push_back(WorkerResp::Opened(Err(if msg.is_empty() { "Could not open PDF".to_string() } else { msg })));
                        continue;
                    }
                    doc = opened;
                    n_pages = unsafe { mmr_poppler_n_pages(doc) }.max(0) as usize;
                    let title = c_str_take(unsafe { mmr_poppler_title(doc) });
                    let author = c_str_take(unsafe { mmr_poppler_author(doc) });
                    let mut sizes = Vec::with_capacity(n_pages);
                    for i in 0..n_pages {
                        let (mut w, mut h) = (612.0f64, 792.0f64);
                        unsafe { mmr_poppler_page_size(doc, i as c_int, &mut w, &mut h) };
                        sizes.push((w, h));
                    }
                    let mut toc: Vec<TocEntry> = Vec::new();
                    unsafe { mmr_poppler_outline(doc, collect_outline_cb, &mut toc as *mut _ as *mut c_void) };
                    queue.lock().unwrap().push_back(WorkerResp::Opened(Ok((title, author, sizes, toc))));
                }
                WorkerReq::Render { gen, page_idx, scale_bucket, tile_x, tile_y, out_w, out_h, scale, offset_x, offset_y, need_links } => {
                    if doc.is_null() || page_idx >= n_pages || out_w <= 0 || out_h <= 0 { continue; }
                    let stride = Format::ARgb32.stride_for_width(out_w as u32).unwrap_or(out_w * 4);
                    let mut rgba = vec![0u8; (stride as usize) * (out_h as usize)];
                    let ok = unsafe {
                        mmr_poppler_render_rgba(doc, page_idx as c_int, out_w, out_h, scale, offset_x, offset_y, rgba.as_mut_ptr(), stride)
                    };
                    if ok == 0 { continue; }
                    let crop_box = if tile_x == 0 && tile_y == 0 && offset_x.abs() < 1.0 && offset_y.abs() < 1.0 {
                        estimate_crop_box(&rgba, out_w, out_h, stride)
                    } else {
                        (0.0, 0.0, 1.0, 1.0)
                    };
                    let links = if need_links {
                        let mut lv: Vec<NativePdfLink> = Vec::new();
                        unsafe { mmr_poppler_page_links(doc, page_idx as c_int, collect_link_cb, &mut lv as *mut _ as *mut c_void) };
                        Some(lv)
                    } else { None };
                    queue.lock().unwrap().push_back(WorkerResp::Rendered {
                        gen, page_idx, scale_bucket, tile_x, tile_y, out_w, out_h, stride, scale, offset_x, offset_y, rgba, crop_box, links,
                    });
                }
                WorkerReq::SelectText { gen, page_idx, x1, y1, x2, y2, norm } => {
                    if doc.is_null() || page_idx >= n_pages { continue; }
                    let txt = c_str_take(unsafe { mmr_poppler_selected_text(doc, page_idx as c_int, x1, y1, x2, y2) });
                    if !txt.is_empty() {
                        queue.lock().unwrap().push_back(WorkerResp::Selected { gen, page_idx, text: txt, norm });
                    }
                }
                WorkerReq::Search { gen, needle, start_page } => {
                    if doc.is_null() || n_pages == 0 || needle.is_empty() {
                        queue.lock().unwrap().push_back(WorkerResp::SearchDone { gen, needle, page_idx: None, rects: Vec::new() });
                        continue;
                    }
                    let c_q = CString::new(needle.as_str()).unwrap_or_else(|_| CString::new("").unwrap());
                    let mut buf = vec![0f64; 64 * 4];
                    let mut found_page = None;
                    let mut found_rects = Vec::new();
                    for step in 0..n_pages {
                        let idx = (start_page + step) % n_pages;
                        let cnt = unsafe { mmr_poppler_find_text(doc, idx as c_int, c_q.as_ptr(), buf.as_mut_ptr(), 64) };
                        if cnt > 0 {
                            found_page = Some(idx);
                            for i in 0..(cnt as usize) {
                                found_rects.push((buf[i * 4], buf[i * 4 + 1], buf[i * 4 + 2], buf[i * 4 + 3]));
                            }
                            break;
                        }
                    }
                    queue.lock().unwrap().push_back(WorkerResp::SearchDone { gen, needle, page_idx: found_page, rects: found_rects });
                }
                WorkerReq::ExtractPageText { page_idx, slot } => {
                    let txt = if !doc.is_null() && page_idx < n_pages {
                        c_str_take(unsafe { mmr_poppler_page_text(doc, page_idx as c_int) })
                    } else { String::new() };
                    *slot.lock().unwrap() = Some(txt);
                }
            }
        }
        if !doc.is_null() {
            unsafe { mmr_poppler_free(doc) };
        }
    });
    tx
}

const MAX_SURFACE_CACHE_BYTES: usize = 24 * 1024 * 1024;
const PAGE_GAP: f64 = 14.0;

struct PdfInner {
    tx: Option<mpsc::Sender<WorkerReq>>,
    resp_queue: Arc<Mutex<VecDeque<WorkerResp>>>,
    poll_source: Option<glib::SourceId>,
    opening: bool,
    render_gen: u64,
    cache: Vec<CachedPage>,
    cache_bytes: usize,
    use_tick: u64,
    in_flight: std::collections::HashSet<(usize, i32, i32, i32)>,
    links_cache: std::collections::HashMap<usize, Vec<NativePdfLink>>,
    page_sizes: Vec<(f64, f64)>,
    page_tops: Vec<f64>,
    total_height: f64,
    last_layout_w: f64,
    last_layout_zoom: f64,
    scroll_y: f64,
    scroll_x: f64,
    current_page: usize,
    zoom: f64,
    pending_zoom_timer: Option<glib::SourceId>,
    paginated: bool,
    auto_crop: bool,
    article_cols: i32,
    article_col_idx: i32,
    bg_hex: String,
    fg_hex: String,
    dark_invert: bool,
    brightness: i32,
    blue_light: i32,
    active_tool: String,
    draw_color: String,
    highlights: Vec<Highlight>,
    inks: Vec<InkStroke>,
    shapes: Vec<PdfShape>,
    search_page: Option<usize>,
    search_rects: Vec<(f64, f64, f64, f64)>,
    drag_start: Option<(f64, f64)>,
    drag_cur: Option<(f64, f64)>,
    drag_page: Option<usize>,
    active_pts: Vec<(f64, f64)>,
    pressed_xy: Option<(f64, f64)>,
    dragging: bool,
    last_metrics_page: usize,
    metrics_timer: Option<glib::SourceId>,
    on_opened: Option<Box<dyn Fn(Result<(usize, String, String, Vec<TocEntry>), String>)>>,
    on_metrics: Option<Box<dyn Fn(usize, usize)>>,
    last_sel_anchor: Option<(f64, f64)>,
    on_selection: Option<Box<dyn Fn(usize, String, (f64, f64, f64, f64), (f64, f64))>>,
    on_tap_zone: Option<Box<dyn Fn(usize)>>,
    on_open_uri: Option<Box<dyn Fn(String)>>,
    on_ink_add: Option<Box<dyn Fn(InkStroke)>>,
    on_shape_add: Option<Box<dyn Fn(PdfShape)>>,
    on_shape_prompt: Option<Box<dyn Fn(usize, String, String, (f64, f64, f64, f64))>>,
    on_jump_from: Option<Box<dyn Fn(usize)>>,
    on_search_result: Option<Box<dyn Fn(Option<usize>)>>,
    area: gtk::DrawingArea,
}

#[derive(Clone)]
pub struct NativePdfView {
    pub widget: gtk::DrawingArea,
    inner: Rc<RefCell<PdfInner>>,
}

fn parse_hex_rgb(hex: &str) -> (f64, f64, f64) {
    let h = hex.trim().trim_start_matches('#');
    if h.len() == 6 {
        let r = u8::from_str_radix(&h[0..2], 16).unwrap_or(240) as f64 / 255.0;
        let g = u8::from_str_radix(&h[2..4], 16).unwrap_or(240) as f64 / 255.0;
        let b = u8::from_str_radix(&h[4..6], 16).unwrap_or(240) as f64 / 255.0;
        (r, g, b)
    } else {
        (0.95, 0.92, 0.85)
    }
}

fn parse_css_rgba(s: &str) -> (f64, f64, f64, f64) {
    let t = s.trim();
    if let Some(rest) = t.strip_prefix("rgba(").and_then(|x| x.strip_suffix(')')) {
        let p: Vec<&str> = rest.split(',').map(|x| x.trim()).collect();
        if p.len() == 4 {
            return (
                p[0].parse::<f64>().unwrap_or(220.0) / 255.0,
                p[1].parse::<f64>().unwrap_or(38.0) / 255.0,
                p[2].parse::<f64>().unwrap_or(38.0) / 255.0,
                p[3].parse::<f64>().unwrap_or(0.6).clamp(0.1, 1.0),
            );
        }
    }
    let (r, g, b) = parse_hex_rgb(t);
    (r, g, b, 0.92)
}

fn highlight_rgba(color: &str) -> (f64, f64, f64, f64) {
    match color {
        "green" => (0.52, 0.93, 0.67, 0.42),
        "blue" => (0.57, 0.77, 0.99, 0.42),
        "pink" => (0.97, 0.65, 0.83, 0.42),
        "purple" => (0.84, 0.70, 0.99, 0.42),
        _ => (0.99, 0.87, 0.27, 0.46),
    }
}

impl NativePdfView {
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

        let inner = Rc::new(RefCell::new(PdfInner {
            tx: None,
            resp_queue: Arc::new(Mutex::new(VecDeque::new())),
            poll_source: None,
            opening: false,
            render_gen: 1,
            cache: Vec::new(),
            cache_bytes: 0,
            use_tick: 1,
            in_flight: std::collections::HashSet::new(),
            links_cache: std::collections::HashMap::new(),
            page_sizes: Vec::new(),
            page_tops: Vec::new(),
            total_height: 0.0,
            last_layout_w: 0.0,
            last_layout_zoom: 1.0,
            scroll_y: 0.0,
            scroll_x: 0.0,
            current_page: 0,
            zoom: 1.0,
            pending_zoom_timer: None,
            paginated: false,
            auto_crop: false,
            article_cols: 0,
            article_col_idx: 0,
            bg_hex: "#f4ecd8".to_string(),
            fg_hex: "#3b2f21".to_string(),
            dark_invert: false,
            brightness: 100,
            blue_light: 0,
            active_tool: "select".to_string(),
            draw_color: "#dc2626".to_string(),
            highlights: Vec::new(),
            inks: Vec::new(),
            shapes: Vec::new(),
            search_page: None,
            search_rects: Vec::new(),
            drag_start: None,
            drag_cur: None,
            drag_page: None,
            active_pts: Vec::new(),
            pressed_xy: None,
            dragging: false,
            last_metrics_page: usize::MAX,
            metrics_timer: None,
            on_opened: None,
            on_metrics: None,
            last_sel_anchor: None,
            on_selection: None,
            on_tap_zone: None,
            on_open_uri: None,
            on_ink_add: None,
            on_shape_add: None,
            on_shape_prompt: None,
            on_jump_from: None,
            on_search_result: None,
            area: area.clone(),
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
                v.handle_press(da, ev);
                glib::Propagation::Stop
            });
        }
        {
            let v = view.clone();
            area.connect_motion_notify_event(move |da, ev| {
                v.handle_motion(da, ev);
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
        on_opened: Box<dyn Fn(Result<(usize, String, String, Vec<TocEntry>), String>)>,
        on_metrics: Box<dyn Fn(usize, usize)>,
        on_selection: Box<dyn Fn(usize, String, (f64, f64, f64, f64), (f64, f64))>,
        on_tap_zone: Box<dyn Fn(usize)>,
        on_open_uri: Box<dyn Fn(String)>,
        on_ink_add: Box<dyn Fn(InkStroke)>,
        on_shape_add: Box<dyn Fn(PdfShape)>,
        on_shape_prompt: Box<dyn Fn(usize, String, String, (f64, f64, f64, f64))>,
        on_jump_from: Box<dyn Fn(usize)>,
        on_search_result: Box<dyn Fn(Option<usize>)>,
    ) {
        let mut s = self.inner.borrow_mut();
        s.on_opened = Some(on_opened);
        s.on_metrics = Some(on_metrics);
        s.on_selection = Some(on_selection);
        s.on_tap_zone = Some(on_tap_zone);
        s.on_open_uri = Some(on_open_uri);
        s.on_ink_add = Some(on_ink_add);
        s.on_shape_add = Some(on_shape_add);
        s.on_shape_prompt = Some(on_shape_prompt);
        s.on_jump_from = Some(on_jump_from);
        s.on_search_result = Some(on_search_result);
    }

    pub fn open(&self, path: &Path, password: &str, initial_page: usize) {
        self.close();
        let tx = {
            let mut s = self.inner.borrow_mut();
            let q = Arc::clone(&s.resp_queue);
            let tx = spawn_poppler_worker(q);
            s.tx = Some(tx.clone());
            s.opening = true;
            s.current_page = initial_page;
            s.scroll_x = 0.0;
            s.scroll_y = 0.0;
            s.search_page = None;
            s.search_rects.clear();
            tx
        };
        let _ = tx.send(WorkerReq::Open {
            path: path.to_string_lossy().to_string(),
            password: password.to_string(),
        });
        self.ensure_polling();
    }

    pub fn close(&self) {
        let mut s = self.inner.borrow_mut();
        if let Some(id) = s.poll_source.take() { id.remove(); }
        if let Some(id) = s.pending_zoom_timer.take() { id.remove(); }
        if let Some(id) = s.metrics_timer.take() { id.remove(); }
        if let Some(tx) = s.tx.take() { let _ = tx.send(WorkerReq::Close); }
        s.opening = false;
        s.resp_queue.lock().unwrap().clear();
        s.cache.clear();
        s.cache.shrink_to_fit();
        s.cache_bytes = 0;
        s.in_flight.clear();
        s.links_cache.clear();
        s.page_sizes.clear();
        s.page_tops.clear();
        s.highlights.clear();
        s.inks.clear();
        s.shapes.clear();
        s.search_rects.clear();
        s.search_page = None;
        s.last_sel_anchor = None;
    }

    pub fn apply_settings(&self, settings: &ReaderSettings, zoom: f64, tool: &str, color: &str) {
        let mut s = self.inner.borrow_mut();
        let (raw_bg, raw_fg) = resolve_theme_rgb(settings);
        s.bg_hex = apply_eye_care_hex(raw_bg, settings.brightness, settings.blue_light_filter);
        s.fg_hex = apply_eye_care_hex(raw_fg, settings.brightness, settings.blue_light_filter);
        let fl = s.fg_hex.to_ascii_lowercase();
        s.dark_invert = fl.starts_with("#e") || fl.starts_with("#f") || fl.starts_with("#b");
        s.brightness = settings.brightness;
        s.blue_light = settings.blue_light_filter;
        s.paginated = settings.paginated;
        s.auto_crop = settings.pdf_auto_crop;
        let next_cols = if settings.pdf_article_cols == 2 || settings.pdf_article_cols == 3 { settings.pdf_article_cols } else { 0 };
        if s.article_cols != next_cols {
            s.article_cols = next_cols;
            s.article_col_idx = 0;
            s.scroll_x = 0.0;
            s.render_gen = s.render_gen.wrapping_add(1);
            s.in_flight.clear();
        }
        s.active_tool = tool.to_string();
        s.draw_color = color.to_string();
        if (s.zoom - zoom).abs() > 0.001 {
            s.zoom = zoom.clamp(0.45, 4.0);
            s.render_gen = s.render_gen.wrapping_add(1);
            s.in_flight.clear();
        }
        s.last_layout_w = 0.0;
        s.area.queue_draw();
    }

    pub fn set_article_cols(&self, cols: i32) {
        let mut s = self.inner.borrow_mut();
        let next = if cols == 2 || cols == 3 { cols } else { 0 };
        s.article_cols = next;
        s.article_col_idx = 0;
        s.scroll_x = 0.0;
        s.last_layout_w = 0.0;
        s.render_gen = s.render_gen.wrapping_add(1);
        s.in_flight.clear();
        s.area.queue_draw();
    }

    pub fn set_overlays(&self, highlights: Vec<Highlight>, inks: Vec<InkStroke>, shapes: Vec<PdfShape>) {
        let mut s = self.inner.borrow_mut();
        s.highlights = highlights;
        s.inks = inks;
        s.shapes = shapes;
        s.area.queue_draw();
    }

    pub fn goto_page(&self, idx: usize) {
        {
            let mut s = self.inner.borrow_mut();
            if s.page_sizes.is_empty() { return; }
            let clamped = idx.min(s.page_sizes.len() - 1);
            s.current_page = clamped;
            if let Some(&top) = s.page_tops.get(clamped) {
                s.scroll_y = top;
            }
            s.scroll_x = 0.0;
            s.last_sel_anchor = None;
            s.area.queue_draw();
        }
        self.schedule_metrics();
    }

    pub fn step_page(&self, delta: i32) {
        let view_h = self.widget.allocated_height().max(200) as f64;
        {
            let mut s = self.inner.borrow_mut();
            if s.page_sizes.is_empty() { return; }
            if s.article_cols >= 2 {
                let next_col = s.article_col_idx + delta;
                if next_col >= 0 && next_col < s.article_cols {
                    s.article_col_idx = next_col;
                    s.last_sel_anchor = None;
                    s.area.queue_draw();
                    return;
                } else if delta > 0 && s.current_page + 1 < s.page_sizes.len() {
                    s.current_page += 1;
                    s.article_col_idx = 0;
                    if let Some(&top) = s.page_tops.get(s.current_page) { s.scroll_y = top; }
                } else if delta < 0 && s.current_page > 0 {
                    s.current_page -= 1;
                    s.article_col_idx = s.article_cols - 1;
                    if let Some(&top) = s.page_tops.get(s.current_page) { s.scroll_y = top; }
                }
            } else if s.paginated {
                let next = (s.current_page as i32 + delta).clamp(0, s.page_sizes.len() as i32 - 1) as usize;
                s.current_page = next;
                if let Some(&top) = s.page_tops.get(next) { s.scroll_y = top; }
                s.scroll_x = 0.0;
            } else {
                let max_y = (s.total_height - view_h).max(0.0);
                s.scroll_y = (s.scroll_y + delta as f64 * view_h * 0.88).clamp(0.0, max_y);
            }
            s.last_sel_anchor = None;
            s.area.queue_draw();
        }
        self.schedule_metrics();
    }

    pub fn adjust_zoom(&self, delta: f64) {
        let mut s = self.inner.borrow_mut();
        s.zoom = (s.zoom + delta).clamp(0.45, 4.0);
        s.last_layout_w = 0.0;
        s.area.queue_draw();
        if let Some(id) = s.pending_zoom_timer.take() { id.remove(); }
        let inner_c = Rc::clone(&self.inner);
        let id = glib::timeout_add_local(std::time::Duration::from_millis(65), move || {
            let mut si = inner_c.borrow_mut();
            si.pending_zoom_timer = None;
            si.render_gen = si.render_gen.wrapping_add(1);
            si.in_flight.clear();
            si.area.queue_draw();
            glib::ControlFlow::Break
        });
        s.pending_zoom_timer = Some(id);
    }

    pub fn get_zoom(&self) -> f64 { self.inner.borrow().zoom }
    pub fn current_page(&self) -> usize { self.inner.borrow().current_page }
    pub fn total_pages(&self) -> usize { self.inner.borrow().page_sizes.len() }
    pub fn is_open(&self) -> bool { !self.inner.borrow().page_sizes.is_empty() }

    pub fn scroll_step(&self, px: f64) {
        let vh = self.widget.allocated_height().max(200) as f64;
        let mut s = self.inner.borrow_mut();
        if s.page_sizes.is_empty() || s.paginated { return; }
        let max_y = (s.total_height - vh).max(0.0);
        s.scroll_y = (s.scroll_y + px).clamp(0.0, max_y);
        s.area.queue_draw();
    }

    pub fn search(&self, needle: &str, from_next: bool) {
        let (tx, gen, start) = {
            let mut s = self.inner.borrow_mut();
            s.render_gen = s.render_gen.wrapping_add(1);
            let n = s.page_sizes.len();
            let start = if from_next && n > 0 { (s.current_page + 1) % n } else { s.current_page };
            (s.tx.clone(), s.render_gen, start)
        };
        if let Some(t) = tx {
            let _ = t.send(WorkerReq::Search { gen, needle: needle.to_string(), start_page: start });
            self.ensure_polling();
        }
    }

    pub fn clear_search(&self) {
        let mut s = self.inner.borrow_mut();
        s.search_page = None;
        s.search_rects.clear();
        s.area.queue_draw();
    }

    pub fn extract_current_page_text(&self) -> String {
        let (tx, idx) = { let s = self.inner.borrow(); (s.tx.clone(), s.current_page) };
        let Some(t) = tx else { return String::new(); };
        let slot = Arc::new(Mutex::new(None::<String>));
        let _ = t.send(WorkerReq::ExtractPageText { page_idx: idx, slot: Arc::clone(&slot) });
        for _ in 0..80 {
            if let Some(txt) = slot.lock().unwrap().take() { return txt; }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        String::new()
    }

    fn ensure_polling(&self) {
        let mut s = self.inner.borrow_mut();
        if s.poll_source.is_some() { return; }
        let inner_c = Rc::clone(&self.inner);
        let id = glib::timeout_add_local(std::time::Duration::from_millis(28), move || {
            let items: Vec<WorkerResp> = {
                let s = inner_c.borrow();
                let drained = s.resp_queue.lock().unwrap().drain(..).collect();
                drained
            };
            let mut need_draw = false;
            let mut open_cb_payload = None;
            let mut sel_cb_payload = None;
            let mut search_cb_payload = None;
            let mut jump_page = None;
            for item in items {
                match item {
                    WorkerResp::Opened(res) => {
                        let mut s = inner_c.borrow_mut();
                        s.opening = false;
                        match res {
                            Ok((title, author, sizes, toc)) => {
                                let n = sizes.len();
                                s.page_sizes = sizes;
                                s.current_page = s.current_page.min(n.saturating_sub(1));
                                s.last_layout_w = 0.0;
                                need_draw = true;
                                open_cb_payload = Some(Ok((n, title, author, toc)));
                            }
                            Err(e) => open_cb_payload = Some(Err(e)),
                        }
                    }
                    WorkerResp::Rendered { gen, page_idx, scale_bucket, tile_x, tile_y, out_w, out_h, stride, scale, offset_x, offset_y, rgba, crop_box, links } => {
                        let mut s = inner_c.borrow_mut();
                        s.in_flight.remove(&(page_idx, scale_bucket, tile_x, tile_y));
                        if let Some(lv) = links { s.links_cache.insert(page_idx, lv); }
                        if gen + 2 < s.render_gen { continue; }
                        let bytes = rgba.len();
                        if let Ok(surf) = ImageSurface::create_for_data(rgba, Format::ARgb32, out_w, out_h, stride) {
                            s.use_tick = s.use_tick.wrapping_add(1);
                            let tick = s.use_tick;
                            s.cache.retain(|c| !(c.page_idx == page_idx && c.scale_bucket == scale_bucket && c.tile_x == tile_x && c.tile_y == tile_y));
                            s.cache.push(CachedPage {
                                page_idx, scale_bucket, tile_x, tile_y, width: out_w, height: out_h, stride,
                                scale_used: scale, offset_x, offset_y, crop_box, surface: surf, bytes, last_used: tick,
                            });
                            s.cache_bytes = s.cache.iter().map(|c| c.bytes).sum();
                            while s.cache_bytes > MAX_SURFACE_CACHE_BYTES && s.cache.len() > 2 {
                                if let Some((pos, _)) = s.cache.iter().enumerate().min_by_key(|(_, c)| c.last_used) {
                                    s.cache.remove(pos);
                                    s.cache_bytes = s.cache.iter().map(|c| c.bytes).sum();
                                } else { break; }
                            }
                            need_draw = true;
                        }
                    }
                    WorkerResp::Selected { gen: _, page_idx, text, norm } => {
                        let s = inner_c.borrow();
                        if !s.opening && s.tx.is_some() && page_idx < s.page_sizes.len() {
                            sel_cb_payload = Some((page_idx, text, norm));
                        }
                    }
                    WorkerResp::SearchDone { gen: _, needle: _, page_idx, rects } => {
                        let mut s = inner_c.borrow_mut();
                        s.search_page = page_idx;
                        s.search_rects = rects;
                        if let Some(pg) = page_idx {
                            s.current_page = pg;
                            jump_page = Some(pg);
                        }
                        search_cb_payload = Some(page_idx);
                        need_draw = true;
                    }
                }
            }
            if let Some(payload) = open_cb_payload {
                let mut s = inner_c.borrow_mut();
                if let Some(cb) = s.on_opened.take() {
                    drop(s);
                    cb(payload);
                    inner_c.borrow_mut().on_opened = Some(cb);
                }
            }
            if let Some((pg, txt, norm)) = sel_cb_payload {
                let mut s = inner_c.borrow_mut();
                let anchor = s.last_sel_anchor.take().unwrap_or_else(|| {
                    let vw = s.area.allocated_width().max(1) as f64;
                    let vh = s.area.allocated_height().max(1) as f64;
                    (vw * 0.5, vh * 0.35)
                });
                if let Some(cb) = s.on_selection.take() {
                    drop(s);
                    cb(pg, txt, norm, anchor);
                    inner_c.borrow_mut().on_selection = Some(cb);
                }
            }
            if let Some(pg_opt) = search_cb_payload {
                let mut s = inner_c.borrow_mut();
                if let Some(cb) = s.on_search_result.take() {
                    drop(s);
                    cb(pg_opt);
                    inner_c.borrow_mut().on_search_result = Some(cb);
                }
            }
            if let Some(pg) = jump_page {
                let mut s = inner_c.borrow_mut();
                if let Some(&top) = s.page_tops.get(pg) { s.scroll_y = top; }
            }
            if need_draw {
                inner_c.borrow().area.queue_draw();
            }
            let keep_polling = {
                let s = inner_c.borrow();
                !s.in_flight.is_empty() || !s.resp_queue.lock().unwrap().is_empty() || s.tx.is_some()
            };
            if !keep_polling {
                inner_c.borrow_mut().poll_source = None;
                return glib::ControlFlow::Break;
            }
            // Go quiet if nothing in flight and queue empty (worker stays alive, next request restarts polling)
            let idle = {
                let s = inner_c.borrow();
                !s.opening && s.in_flight.is_empty() && s.resp_queue.lock().unwrap().is_empty()
            };
            if idle && !need_draw {
                inner_c.borrow_mut().poll_source = None;
                return glib::ControlFlow::Break;
            }
            glib::ControlFlow::Continue
        });
        s.poll_source = Some(id);
    }

    fn ensure_layout(&self, s: &mut PdfInner, view_w: f64) {
        if (s.last_layout_w - view_w).abs() < 1.0 && (s.last_layout_zoom - s.zoom).abs() < 0.001 && s.page_tops.len() == s.page_sizes.len() {
            return;
        }
        let base_w = (view_w - 32.0).clamp(240.0, 1200.0) * s.zoom;
        let mut y = 16.0;
        s.page_tops.clear();
        for &(pw, ph) in &s.page_sizes {
            s.page_tops.push(y);
            let sc = base_w / pw.max(1.0);
            y += ph * sc + PAGE_GAP;
        }
        s.total_height = y + 24.0;
        s.last_layout_w = view_w;
        s.last_layout_zoom = s.zoom;
        if s.paginated {
            if let Some(&top) = s.page_tops.get(s.current_page) { s.scroll_y = top; }
        } else {
            s.scroll_y = s.scroll_y.clamp(0.0, s.total_height.max(0.0));
        }
    }

    fn page_rect_on_screen(&self, s: &PdfInner, idx: usize, view_w: f64, view_h: f64) -> (f64, f64, f64, f64, f64) {
        let (pw, ph) = s.page_sizes[idx];
        if s.article_cols >= 2 {
            let cols = s.article_cols as f64;
            let col_fit_w = (view_w - 40.0).max(240.0);
            let draw_w = col_fit_w * cols * s.zoom;
            let sc = draw_w / pw.max(1.0);
            let draw_h = ph * sc;
            let col_w = draw_w / cols;
            let col_idx = s.article_col_idx.clamp(0, s.article_cols - 1) as f64;
            let x = 20.0 - col_idx * col_w + (col_fit_w - col_w) * 0.5;
            let y = if s.paginated { 18.0 } else { s.page_tops[idx] - s.scroll_y };
            return (x, y, draw_w, draw_h, sc);
        }
        let draw_w = if s.paginated {
            let fit_w = (view_w - 32.0).max(200.0);
            let fit_h = (view_h - 32.0).max(200.0);
            let fit_sc = (fit_w / pw.max(1.0)).min(fit_h / ph.max(1.0));
            pw * fit_sc * s.zoom
        } else {
            (view_w - 32.0).clamp(240.0, 1200.0) * s.zoom
        };
        let sc = draw_w / pw.max(1.0);
        let draw_h = ph * sc;
        let x = ((view_w - draw_w) * 0.5).max(16.0) - s.scroll_x;
        let y = if s.paginated {
            ((view_h - draw_h) * 0.5).max(16.0)
        } else {
            s.page_tops[idx] - s.scroll_y
        };
        (x, y, draw_w, draw_h, sc)
    }

    fn draw(&self, da: &gtk::DrawingArea, cr: &Context) {
        let view_w = da.allocated_width().max(1) as f64;
        let view_h = da.allocated_height().max(1) as f64;
        let mut to_request: Vec<WorkerReq> = Vec::new();
        {
            let mut s = self.inner.borrow_mut();
            let (br, bg, bb) = parse_hex_rgb(&s.bg_hex);
            cr.set_source_rgb(br, bg, bb);
            let _ = cr.paint();
            if s.page_sizes.is_empty() { return; }

            self.ensure_layout(&mut s, view_w);
            let n = s.page_sizes.len();
            let (start_i, end_i) = if s.paginated {
                (s.current_page, (s.current_page + 1).min(n))
            } else {
                let first = s.page_tops.partition_point(|&t| t < s.scroll_y - 900.0).saturating_sub(1);
                let mut last = first;
                while last < n && s.page_tops[last] < s.scroll_y + view_h + 600.0 { last += 1; }
                (first, last)
            };

            let mut visible_center = s.current_page;
            let mut best_dist = f64::MAX;

            for i in start_i..end_i {
                let (px, py, dw, dh, sc) = self.page_rect_on_screen(&s, i, view_w, view_h);
                if py + dh < -300.0 || py > view_h + 300.0 { continue; }
                let dist = ((py + dh * 0.5) - view_h * 0.5).abs();
                if dist < best_dist { best_dist = dist; visible_center = i; }

                // Drop shadow + white page frame
                cr.set_source_rgba(0.0, 0.0, 0.0, 0.22);
                cr.rectangle(px + 3.0, py + 4.0, dw, dh);
                let _ = cr.fill();
                cr.set_source_rgb(1.0, 1.0, 1.0);
                cr.rectangle(px, py, dw, dh);
                let _ = cr.fill();

                let scale_bucket = (sc * 20.0).round() as i32;
                let use_tiling = dw > 1600.0 || dh > 2200.0;
                let (req_off_x, req_off_y, req_w, req_h, tx_key, ty_key) = if use_tiling {
                    let vx0 = (-px).max(0.0);
                    let vy0 = (-py).max(0.0);
                    let vx1 = (view_w - px).min(dw);
                    let vy1 = (view_h - py).min(dh);
                    let rw = (vx1 - vx0).ceil().max(1.0).min(view_w + 16.0) as i32;
                    let rh = (vy1 - vy0).ceil().max(1.0).min(view_h + 16.0) as i32;
                    (vx0, vy0, rw, rh, (vx0 / 64.0).floor() as i32, (vy0 / 64.0).floor() as i32)
                } else {
                    (0.0, 0.0, dw.ceil().max(1.0) as i32, dh.ceil().max(1.0) as i32, 0, 0)
                };

                // Look for exact surface or best preview surface
                s.use_tick = s.use_tick.wrapping_add(1);
                let tick = s.use_tick;
                let exact_pos = s.cache.iter().position(|c| {
                    c.page_idx == i && c.scale_bucket == scale_bucket && c.tile_x == tx_key && c.tile_y == ty_key
                });
                let draw_surf_pos = exact_pos.or_else(|| {
                    s.cache.iter().enumerate()
                        .filter(|(_, c)| c.page_idx == i && c.tile_x == 0 && c.tile_y == 0)
                        .min_by_key(|(_, c)| (c.scale_bucket - scale_bucket).abs())
                        .map(|(p, _)| p)
                });

                if let Some(pos) = draw_surf_pos {
                    let (sw, sh, ox, oy, sc_used) = {
                        let c = &mut s.cache[pos];
                        c.last_used = tick;
                        (c.width, c.height, c.offset_x, c.offset_y, c.scale_used)
                    };
                    let surf = s.cache[pos].surface.clone();
                    let _ = cr.save();
                    cr.rectangle(px, py, dw, dh);
                    cr.clip();
                    if use_tiling && exact_pos.is_some() {
                        cr.translate(px + ox, py + oy);
                        let _ = cr.set_source_surface(&surf, 0.0, 0.0);
                        let _ = cr.paint();
                    } else {
                        let rx = sc / sc_used.max(0.01);
                        cr.translate(px, py);
                        cr.scale(rx, rx);
                        let _ = cr.set_source_surface(&surf, 0.0, 0.0);
                        let _ = cr.paint();
                        let _ = (sw, sh);
                    }
                    let _ = cr.restore();
                } else {
                    cr.set_source_rgb(0.42, 0.46, 0.52);
                    cr.move_to(px + dw * 0.45, py + dh * 0.48);
                    let _ = cr.show_text(&format!("Page {}", i + 1));
                }

                // Request crisp render if missing
                if exact_pos.is_none() && py + dh >= -60.0 && py <= view_h + 60.0 {
                    let key = (i, scale_bucket, tx_key, ty_key);
                    if !s.in_flight.contains(&key) {
                        s.in_flight.insert(key);
                        let need_links = !s.links_cache.contains_key(&i);
                        to_request.push(WorkerReq::Render {
                            gen: s.render_gen, page_idx: i, scale_bucket, tile_x: tx_key, tile_y: ty_key,
                            out_w: req_w, out_h: req_h, scale: sc, offset_x: req_off_x, offset_y: req_off_y, need_links,
                        });
                    }
                }

                // Search highlights
                if s.search_page == Some(i) {
                    cr.set_source_rgba(0.98, 0.80, 0.08, 0.48);
                    for &(x0, y0, x1, y1) in &s.search_rects {
                        cr.rectangle(px + x0 * dw, py + y0 * dh, (x1 - x0) * dw, (y1 - y0) * dh);
                        let _ = cr.fill();
                    }
                }

                // User highlights (supports highlight / underline / wavy / strike)
                for h in s.highlights.iter().filter(|h| h.chapter == i) {
                    if let Some((x0, y0, x1, y1)) = h.pdf_rect {
                        let (hr, hg, hb, ha) = highlight_rgba(&h.color);
                        let hx = px + x0 * dw;
                        let hy = py + y0 * dh;
                        let hw = (x1 - x0) * dw;
                        let hh = (y1 - y0) * dh;
                        match h.style.as_str() {
                            "underline" => {
                                cr.set_source_rgba(hr, hg, hb, 0.92);
                                cr.set_line_width(2.0);
                                cr.move_to(hx, hy + hh);
                                cr.line_to(hx + hw, hy + hh);
                                let _ = cr.stroke();
                            }
                            "wavy" => {
                                cr.set_source_rgba(hr, hg, hb, 0.92);
                                cr.set_line_width(1.6);
                                let wy = hy + hh;
                                let mut wx = hx;
                                cr.move_to(wx, wy);
                                let mut up = true;
                                while wx < hx + hw {
                                    wx = (wx + 4.0).min(hx + hw);
                                    cr.line_to(wx, if up { wy - 2.0 } else { wy + 1.5 });
                                    up = !up;
                                }
                                let _ = cr.stroke();
                            }
                            "strike" => {
                                cr.set_source_rgba(hr, hg, hb, 0.92);
                                cr.set_line_width(2.0);
                                cr.move_to(hx, hy + hh * 0.5);
                                cr.line_to(hx + hw, hy + hh * 0.5);
                                let _ = cr.stroke();
                            }
                            _ => {
                                cr.set_source_rgba(hr, hg, hb, ha);
                                cr.rectangle(hx, hy, hw, hh);
                                let _ = cr.fill();
                            }
                        }
                    }
                }

                // Ink strokes
                for st in s.inks.iter().filter(|k| k.page == i && k.points.len() > 1) {
                    let (ir, ig, ib, ia) = parse_css_rgba(&st.color);
                    cr.set_source_rgba(ir, ig, ib, ia);
                    cr.set_line_width(st.width * (dw / 820.0).max(0.6));
                    cr.move_to(px + st.points[0].0 * dw, py + st.points[0].1 * dh);
                    for pt in &st.points[1..] { cr.line_to(px + pt.0 * dw, py + pt.1 * dh); }
                    let _ = cr.stroke();
                }

                // Shapes & notes
                for sh in s.shapes.iter().filter(|k| k.page == i) {
                    let (sr, sg, sb, sa) = parse_css_rgba(&sh.color);
                    let sx = px + sh.rect.0 * dw;
                    let sy = py + sh.rect.1 * dh;
                    let sw = (sh.rect.2 - sh.rect.0) * dw;
                    let shh = (sh.rect.3 - sh.rect.1) * dh;
                    cr.set_source_rgba(sr, sg, sb, sa);
                    cr.set_line_width(sh.width.max(1.5));
                    match sh.kind.as_str() {
                        "circle" => {
                            let _ = cr.save();
                            cr.translate(sx + sw * 0.5, sy + shh * 0.5);
                            cr.scale((sw * 0.5).max(1.0), (shh * 0.5).max(1.0));
                            cr.arc(0.0, 0.0, 1.0, 0.0, std::f64::consts::TAU);
                            let _ = cr.restore();
                            let _ = cr.stroke();
                        }
                        "line" | "arrow" => {
                            cr.move_to(sx, sy);
                            cr.line_to(sx + sw, sy + shh);
                            let _ = cr.stroke();
                        }
                        "note" => {
                            cr.set_source_rgba(0.99, 0.94, 0.54, 0.92);
                            cr.rectangle(sx, sy, sw.max(24.0), shh.max(24.0));
                            let _ = cr.fill();
                            cr.set_source_rgb(0.2, 0.16, 0.06);
                            cr.move_to(sx + 4.0, sy + 16.0);
                            let _ = cr.show_text(&sh.label.chars().take(18).collect::<String>());
                        }
                        "stamp" => {
                            cr.rectangle(sx, sy, sw.max(70.0), shh.max(28.0));
                            let _ = cr.stroke();
                            cr.move_to(sx + 6.0, sy + 19.0);
                            let _ = cr.show_text(&sh.label);
                        }
                        _ => {
                            cr.rectangle(sx, sy, sw, shh);
                            let _ = cr.stroke();
                        }
                    }
                }

                // Active drag preview
                if s.drag_page == Some(i) {
                    if let (Some(a), Some(b)) = (s.drag_start, s.drag_cur) {
                        if s.active_tool == "select" {
                            cr.set_source_rgba(0.22, 0.74, 0.97, 0.28);
                            cr.rectangle(px + a.0.min(b.0) * dw, py + a.1.min(b.1) * dh, (b.0 - a.0).abs() * dw, (b.1 - a.1).abs() * dh);
                            let _ = cr.fill();
                        } else if matches!(s.active_tool.as_str(), "pen" | "highlighter") && s.active_pts.len() > 1 {
                            let (ir, ig, ib, ia) = parse_css_rgba(&s.draw_color);
                            cr.set_source_rgba(ir, ig, ib, ia);
                            cr.set_line_width(if s.active_tool == "highlighter" { 14.0 } else { 2.5 });
                            cr.move_to(px + s.active_pts[0].0 * dw, py + s.active_pts[0].1 * dh);
                            for pt in &s.active_pts[1..] { cr.line_to(px + pt.0 * dw, py + pt.1 * dh); }
                            let _ = cr.stroke();
                        }
                    }
                }

                // Subtle night/eye-care dimming overlay in Cairo (zero re-render!)
                if s.dark_invert {
                    cr.set_source_rgba(0.06, 0.08, 0.11, 0.26);
                    cr.rectangle(px, py, dw, dh);
                    let _ = cr.fill();
                }
                if s.blue_light > 0 {
                    cr.set_source_rgba(0.95, 0.62, 0.12, (s.blue_light as f64 / 100.0) * 0.22);
                    cr.rectangle(px, py, dw, dh);
                    let _ = cr.fill();
                }
                if s.brightness < 100 {
                    cr.set_source_rgba(0.0, 0.0, 0.0, ((100 - s.brightness) as f64 / 100.0) * 0.62);
                    cr.rectangle(px, py, dw, dh);
                    let _ = cr.fill();
                }
            }

            if !s.paginated && visible_center != s.current_page {
                s.current_page = visible_center;
                drop(s);
                self.schedule_metrics();
            }
        }

        if !to_request.is_empty() {
            if let Some(ref tx) = self.inner.borrow().tx {
                for r in to_request { let _ = tx.send(r); }
            }
            self.ensure_polling();
        }
    }

    fn hit_page(&self, s: &PdfInner, x: f64, y: f64, view_w: f64, view_h: f64) -> Option<(usize, f64, f64, f64, f64, f64)> {
        for i in 0..s.page_sizes.len() {
            let (px, py, dw, dh, sc) = self.page_rect_on_screen(s, i, view_w, view_h);
            if x >= px && x <= px + dw && y >= py && y <= py + dh {
                return Some((i, (x - px) / dw, (y - py) / dh, dw, dh, sc));
            }
        }
        None
    }

    fn handle_scroll(&self, da: &gtk::DrawingArea, ev: &gdk::EventScroll) {
        let state = ev.state();
        let ctrl = state.contains(gdk::ModifierType::CONTROL_MASK);
        let dy = match ev.direction() {
            gdk::ScrollDirection::Up => -1.0,
            gdk::ScrollDirection::Down => 1.0,
            gdk::ScrollDirection::Smooth => ev.scroll_deltas().map(|(_, y)| y).unwrap_or(0.0),
            _ => 0.0,
        };
        if dy == 0.0 { return; }
        if ctrl {
            self.adjust_zoom(if dy < 0.0 { 0.16 } else { -0.16 });
            return;
        }
        let view_h = da.allocated_height().max(200) as f64;
        let is_paginated = self.inner.borrow().paginated;
        if is_paginated {
            self.step_page(if dy > 0.0 { 1 } else { -1 });
        } else {
            let mut s = self.inner.borrow_mut();
            let max_y = (s.total_height - view_h).max(0.0);
            s.scroll_y = (s.scroll_y + dy * 72.0).clamp(0.0, max_y);
            da.queue_draw();
        }
    }

    fn handle_press(&self, da: &gtk::DrawingArea, ev: &gdk::EventButton) {
        da.grab_focus();
        if ev.button() != 1 { return; }
        let (x, y) = ev.position();
        let vw = da.allocated_width().max(1) as f64;
        let vh = da.allocated_height().max(1) as f64;
        let mut s = self.inner.borrow_mut();
        s.pressed_xy = Some((x, y));
        s.dragging = false;
        if let Some((i, nx, ny, _, _, _)) = self.hit_page(&s, x, y, vw, vh) {
            s.drag_page = Some(i);
            s.drag_start = Some((nx, ny));
            s.drag_cur = Some((nx, ny));
            if matches!(s.active_tool.as_str(), "pen" | "highlighter") {
                s.active_pts = vec![(nx, ny)];
            }
        }
    }

    fn handle_motion(&self, da: &gtk::DrawingArea, ev: &gdk::EventMotion) {
        let (x, y) = ev.position();
        let vw = da.allocated_width().max(1) as f64;
        let vh = da.allocated_height().max(1) as f64;
        let mut s = self.inner.borrow_mut();
        let Some(p0) = s.pressed_xy else { return; };
        if (x - p0.0).hypot(y - p0.1) > 6.0 { s.dragging = true; }
        if !s.dragging { return; }
        if let Some(i) = s.drag_page {
            if i < s.page_sizes.len() {
                let (px, py, dw, dh, _) = self.page_rect_on_screen(&s, i, vw, vh);
                let nx = ((x - px) / dw).clamp(0.0, 1.0);
                let ny = ((y - py) / dh).clamp(0.0, 1.0);
                s.drag_cur = Some((nx, ny));
                if matches!(s.active_tool.as_str(), "pen" | "highlighter") {
                    s.active_pts.push((nx, ny));
                }
                da.queue_draw();
            }
        }
    }

    fn handle_release(&self, da: &gtk::DrawingArea, ev: &gdk::EventButton) {
        if ev.button() != 1 { return; }
        let (x, y) = ev.position();
        let vw = da.allocated_width().max(1) as f64;
        let vh = da.allocated_height().max(1) as f64;
        let mut jump_target = None;
        let mut uri_target = None;
        let mut tap_zone_idx: Option<usize> = None;
        let mut ink_out = None;
        let mut shape_out = None;
        let mut prompt_out = None;
        let mut sel_req = None;
        let mut cur_for_jump = 0;

        {
            let mut s = self.inner.borrow_mut();
            let was_drag = s.dragging;
            let page_opt = s.drag_page.take();
            let a_opt = s.drag_start.take();
            let b_opt = s.drag_cur.take();
            let pts = std::mem::take(&mut s.active_pts);
            s.pressed_xy = None;
            s.dragging = false;

            if !was_drag {
                if let Some((i, nx, ny, _, _, _)) = self.hit_page(&s, x, y, vw, vh) {
                    if let Some(links) = s.links_cache.get(&i) {
                        if let Some(lk) = links.iter().find(|l| nx >= l.x0 && nx <= l.x1 && ny >= l.y0 && ny <= l.y1) {
                            if let Some(dp) = lk.dest_page {
                                cur_for_jump = s.current_page;
                                jump_target = Some(dp);
                            } else if let Some(ref u) = lk.uri {
                                uri_target = Some(u.clone());
                            }
                        }
                    }
                }
                if jump_target.is_none() && uri_target.is_none() {
                    let col = ((x / vw.max(1.0)) * 3.0).floor().clamp(0.0, 2.0) as usize;
                    let row = ((y / vh.max(1.0)) * 3.0).floor().clamp(0.0, 2.0) as usize;
                    tap_zone_idx = Some(row * 3 + col);
                }
            } else if let (Some(i), Some(a), Some(b)) = (page_opt, a_opt, b_opt) {
                match s.active_tool.as_str() {
                    "select" => {
                        let (pw, ph) = s.page_sizes[i];
                        let norm = (a.0.min(b.0), a.1.min(b.1), a.0.max(b.0), a.1.max(b.1));
                        let (px, py, dw, dh, _) = self.page_rect_on_screen(&s, i, vw, vh);
                        let ax = (px + ((norm.0 + norm.2) * 0.5) * dw).clamp(24.0, (vw - 24.0).max(24.0));
                        let ay = (py + norm.1 * dh).clamp(16.0, (vh - 24.0).max(16.0));
                        s.last_sel_anchor = Some((ax, ay));
                        sel_req = Some((i, norm.0 * pw, norm.1 * ph, norm.2 * pw, norm.3 * ph, norm));
                    }
                    "pen" | "highlighter" => {
                        if pts.len() > 1 {
                            let w = if s.active_tool == "highlighter" { 14.0 } else { 2.5 };
                            let k = InkStroke { page: i, color: s.draw_color.clone(), width: w, points: pts };
                            s.inks.push(k.clone());
                            ink_out = Some(k);
                        }
                    }
                    "stamp" | "note" => {
                        let norm = (a.0.min(b.0), a.1.min(b.1), a.0.max(b.0).max(a.0.min(b.0) + 0.08), a.1.max(b.1).max(a.1.min(b.1) + 0.05));
                        prompt_out = Some((i, s.active_tool.clone(), s.draw_color.clone(), norm));
                    }
                    kind => {
                        let norm = (a.0.min(b.0), a.1.min(b.1), a.0.max(b.0), a.1.max(b.1));
                        let sh = PdfShape { page: i, kind: kind.to_string(), color: s.draw_color.clone(), width: 2.5, label: String::new(), rect: norm };
                        s.shapes.push(sh.clone());
                        shape_out = Some(sh);
                    }
                }
            }
            da.queue_draw();
        }

        if let Some(dp) = jump_target {
            if let Some(cb) = self.inner.borrow_mut().on_jump_from.take() {
                cb(cur_for_jump);
                self.inner.borrow_mut().on_jump_from = Some(cb);
            }
            self.goto_page(dp);
        } else if let Some(u) = uri_target {
            if let Some(cb) = self.inner.borrow_mut().on_open_uri.take() {
                cb(u);
                self.inner.borrow_mut().on_open_uri = Some(cb);
            }
        } else if let Some(zone) = tap_zone_idx {
            if let Some(cb) = self.inner.borrow_mut().on_tap_zone.take() {
                cb(zone);
                self.inner.borrow_mut().on_tap_zone = Some(cb);
            }
        }
        if let Some(k) = ink_out {
            if let Some(cb) = self.inner.borrow_mut().on_ink_add.take() {
                cb(k);
                self.inner.borrow_mut().on_ink_add = Some(cb);
            }
        }
        if let Some(sh) = shape_out {
            if let Some(cb) = self.inner.borrow_mut().on_shape_add.take() {
                cb(sh);
                self.inner.borrow_mut().on_shape_add = Some(cb);
            }
        }
        if let Some((pg, kind, col, rect)) = prompt_out {
            if let Some(cb) = self.inner.borrow_mut().on_shape_prompt.take() {
                cb(pg, kind, col, rect);
                self.inner.borrow_mut().on_shape_prompt = Some(cb);
            }
        }
        if let Some((i, x1, y1, x2, y2, norm)) = sel_req {
            let (tx, gen) = { let s = self.inner.borrow(); (s.tx.clone(), s.render_gen) };
            if let Some(t) = tx {
                let _ = t.send(WorkerReq::SelectText { gen, page_idx: i, x1, y1, x2, y2, norm });
                self.ensure_polling();
            }
        }
    }

    fn schedule_metrics(&self) {
        let mut s = self.inner.borrow_mut();
        if s.metrics_timer.is_some() { return; }
        let inner_c = Rc::clone(&self.inner);
        let id = glib::timeout_add_local(std::time::Duration::from_millis(120), move || {
            let (pg, tot, changed) = {
                let mut si = inner_c.borrow_mut();
                si.metrics_timer = None;
                let changed = si.current_page != si.last_metrics_page;
                si.last_metrics_page = si.current_page;
                (si.current_page, si.page_sizes.len().max(1), changed)
            };
            if changed {
                if let Some(cb) = inner_c.borrow_mut().on_metrics.take() {
                    cb(pg, tot);
                    inner_c.borrow_mut().on_metrics = Some(cb);
                }
            }
            glib::ControlFlow::Break
        });
        s.metrics_timer = Some(id);
    }
}
`;
