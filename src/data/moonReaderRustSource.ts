export { RUST_CARGO_TOML, RUST_LIBRARY_RS, RUST_SYNC_RS } from './rustCoreModules';
export { RUST_FORMATS_RS } from './rustFormatsModule';
export { RUST_TOOLS_RS } from './rustToolsModule';
export { RUST_BUILD_RS, RUST_POPPLER_SHIM_C, RUST_NATIVE_PDF_RS } from './rustPopplerModule';
export { RUST_NATIVE_REFLOW_RS, RUST_NATIVE_IMAGE_RS } from './rustNativeViewsModule';

export const RUST_MAIN_RS = `mod formats;
mod library;
mod native_image;
mod native_pdf;
mod native_reflow;
mod sync;
mod tools;

use gdk::keys::constants as key;
use gdk_pixbuf::Pixbuf;
use gio::prelude::*;
use gtk::prelude::*;
use regex::Regex;
use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use formats::{
    ensure_lazy_image_loaded, ensure_pdf_page_loaded, export_pdf_with_annotations,
    fetch_opds_feed, is_supported_extension, load_book, download_opds_epub,
    search_pdf_streaming, BookChapter, ChapterContent, LazyImageData, LoadedBook,
    OpdsEntry, PdfPageData, SinglePageAnnots, TocEntry,
};
use library::{
    apply_eye_care_hex, book_id_for_path, books_download_dir, cache_dir,
    clear_secret_in_keyring, content_fingerprint, default_tap_zones, keyring_available,
    now_millis, now_secs, prune_old_cache, quotes_dir, read_system_battery_label,
    resolve_theme_rgb, store_secret_in_keyring, validate_ai_endpoint, AiProviderConfig, BookEntry,
    Bookmark, Highlight, LibraryStore, PdfShape, ReplaceRule, TtsRegexRule, THEMES,
};
use native_image::NativeImageView;
use native_pdf::NativePdfView;
use native_reflow::NativeReflowView;
use sync::{
    check_cloud_po_for_book, export_full_backup, import_mrexpt_or_mrpro,
    launch_rclone_oauth_terminal, list_rclone_remotes, restore_full_backup,
    sync_with_local_folder, sync_with_rclone, sync_with_webdav, webdav_propfind,
};
use tools::{
    generate_quote_card_png, lookup_stardict_offline, query_ai_provider,
    start_wifi_transfer_server, translate_inline_online,
};

#[derive(Clone, Copy, PartialEq)]
enum ActiveEngine {
    None,
    NativePdf,
    NativeReflow,
    NativeImage,
}

#[derive(Clone, Default)]
struct PendingSelection {
    text: String,
    start: i32,
    end: i32,
    pdf_rect: Option<(f64, f64, f64, f64)>,
}

#[derive(Default)]
struct TtsWorkerState {
    active: bool,
    paused: bool,
    stop_requested: bool,
    current_sentence: Option<String>,
    sleep_deadline: Option<u64>,
    finished: bool,
}

struct AppState {
    store: LibraryStore,
    active_shelf_mode: String,
    current_book_id: Option<String>,
    current_pdf_password: Option<String>,
    chapters: Vec<BookChapter>,
    toc: Vec<TocEntry>,
    footnotes: HashMap<String, String>,
    current_chapter: usize,
    current_page: usize,
    total_pages: usize,
    current_chapter_chars: usize,
    page_load_seq: u64,
    open_seq: u64,
    image_zoom: f64,
    active_pdf_tool: String,
    active_draw_color: String,
    search_term: String,
    pending_sel: Option<PendingSelection>,
    last_sel_anchor: (f64, f64),
    info_req_gen: u64,
    hud_visible: bool,
    sidebar_was_open: bool,
    updating_scrubber: bool,
    is_fullscreen: bool,
    session_reading_secs: i32,
    session_words_est: u64,
    last_evict_page: usize,
    save_timer: Option<glib::SourceId>,
    cover_cache: HashMap<String, Pixbuf>,
    cover_gen: u64,
    active_engine: ActiveEngine,
    active_pdf_path: Option<PathBuf>,
    jump_back_page: Option<usize>,
    toast_timer: Option<glib::SourceId>,
    auto_scroll_source: Option<glib::SourceId>,
    tts_state: Arc<Mutex<TtsWorkerState>>,
    tts_child: Arc<Mutex<Option<Child>>>,
    tts_poll_source: Option<glib::SourceId>,
    css_provider: gtk::CssProvider,
    opds_entries: Vec<OpdsEntry>,

    window: gtk::ApplicationWindow,
    header: gtk::HeaderBar,
    root_stack: gtk::Stack,
    shelf_drawer: gtk::Box,
    shelf_stack: gtk::Stack,
    shelf_flow: gtk::FlowBox,
    shelf_search: gtk::SearchEntry,
    opds_url_entry: gtk::Entry,
    opds_list: gtk::ListBox,
    sync_remote_entry: gtk::Entry,
    sync_folder_entry: gtk::Entry,
    sync_po_entry: gtk::Entry,
    webdav_url_entry: gtk::Entry,
    webdav_user_entry: gtk::Entry,
    webdav_pass_entry: gtk::Entry,
    webdav_list: gtk::ListBox,
    sync_status_lbl: gtk::Label,

    sidebar_nb: gtk::Notebook,
    toc_store: gtk::TreeStore,
    toc_view: gtk::TreeView,
    bm_list: gtk::ListBox,
    hl_list: gtk::ListBox,
    hl_popover: gtk::Popover,
    hl_style_combo: gtk::ComboBoxText,
    info_popover: gtk::Popover,
    info_title_lbl: gtk::Label,
    info_body_scroll: gtk::ScrolledWindow,
    info_body_lbl: gtk::Label,
    info_note_box: gtk::Box,
    info_note_entry: gtk::Entry,
    info_note_color_combo: gtk::ComboBoxText,
    info_ai_cfg_btn: gtk::Button,
    options_btn: gtk::MenuButton,
    pdf_bar: gtk::Box,
    pdf_tool_combo: gtk::ComboBoxText,
    pdf_article_cols_combo: gtk::ComboBoxText,

    reader_stack: gtk::Stack,
    native_pdf: NativePdfView,
    native_reflow: NativeReflowView,
    native_image: NativeImageView,
    search_bar: gtk::SearchBar,
    find_entry: gtk::SearchEntry,
    toast_lbl: gtk::Label,
    undo_jump_btn: gtk::Button,
    bottom_dock: gtk::Box,
    scrubber: gtk::Scale,
    status_bar: gtk::Box,
    status_label: gtk::Label,
    clock_label: gtk::Label,
    tts_btn: gtk::Button,
    tts_pause_btn: gtk::Button,
    autoscroll_btn: gtk::ToggleButton,
    day_night_btn: gtk::Button,
}

fn main() {
    if std::env::args().skip(1).any(|a| a == "--version" || a == "-V") {
        println!("mint-moon-reader-rs {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    let app = gtk::Application::builder()
        .application_id("org.mint.MoonReaderRs")
        .flags(gio::ApplicationFlags::HANDLES_OPEN)
        .build();

    app.connect_activate(|app| build_and_present(app, None));
    app.connect_open(|app, files, _| {
        let first = files.first().and_then(|f| f.path());
        build_and_present(app, first);
    });
    app.run();
}

fn chapter_plain_text(ch: &BookChapter) -> &str {
    match &ch.content {
        ChapterContent::HtmlFile { plain_text, .. } => plain_text,
        ChapterContent::HtmlInline { plain_text, .. } => plain_text,
        ChapterContent::PdfPage(p) => &p.plain_text,
        ChapterContent::LazyImage(_) => "",
        ChapterContent::ImagePath(_) => "",
    }
}

fn build_and_present(app: &gtk::Application, initial_file: Option<PathBuf>) {
    let store = LibraryStore::load();
    let css_provider = gtk::CssProvider::new();
    if let Some(screen) = gdk::Screen::default() {
        gtk::StyleContext::add_provider_for_screen(&screen, &css_provider, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
    }

    let window = gtk::ApplicationWindow::builder()
        .application(app)
        .title("Moon+ Reader Pro")
        .default_width(1280)
        .default_height(840)
        .build();

    let header = gtk::HeaderBar::builder()
        .title("Moon+ Reader Pro")
        .subtitle("My Shelf")
        .show_close_button(true)
        .build();
    header.set_widget_name("moon-header");
    window.set_titlebar(Some(&header));

    let drawer_toggle = gtk::ToggleButton::with_label("☰");
    drawer_toggle.set_active(true);
    let add_btn = gtk::Button::with_label("+ Add Book");
    let import_folder_btn = gtk::Button::with_label("Scan Folder");
    let wifi_btn = gtk::Button::with_label("Wi-Fi Transfer");
    header.pack_start(&drawer_toggle);
    header.pack_start(&add_btn);
    header.pack_start(&import_folder_btn);
    header.pack_start(&wifi_btn);

    let fullscreen_btn = gtk::Button::with_label("Fullscreen");
    let options_btn = gtk::MenuButton::new();
    options_btn.set_label("Aa Options");
    let ai_cfg_btn = gtk::Button::with_label("AI APIs");
    let replace_btn = gtk::Button::with_label("Rules");
    let view_toggle_btn = gtk::Button::with_label("List/Grid");
    let find_toggle = gtk::ToggleButton::with_label("Find");
    let bookmark_btn = gtk::Button::with_label("Bookmark");
    header.pack_end(&fullscreen_btn);
    header.pack_end(&options_btn);
    header.pack_end(&ai_cfg_btn);
    header.pack_end(&replace_btn);
    header.pack_end(&view_toggle_btn);
    header.pack_end(&find_toggle);
    header.pack_end(&bookmark_btn);

    let root_stack = gtk::Stack::new();
    root_stack.set_transition_type(gtk::StackTransitionType::Crossfade);
    window.add(&root_stack);

    // =========================================================================
    // SHELF WORKSPACE + OPDS + CLOUD/WEBDAV PROPFIND + .MREXPT/.MRPRO SYNC
    // =========================================================================
    let shelf_outer = gtk::Box::new(gtk::Orientation::Horizontal, 0);

    let shelf_drawer = gtk::Box::new(gtk::Orientation::Vertical, 4);
    shelf_drawer.set_widget_name("moon-drawer");
    shelf_drawer.set_size_request(230, -1);
    shelf_drawer.set_border_width(10);

    let brand_lbl = gtk::Label::new(None);
    brand_lbl.set_markup("<b>Moon+ Reader Pro</b>");
    brand_lbl.set_xalign(0.0);
    brand_lbl.set_margin_bottom(8);
    shelf_drawer.pack_start(&brand_lbl, false, false, 4);

    let nav_shelf_btn = gtk::Button::with_label("📚  My Shelf");
    let nav_recent_btn = gtk::Button::with_label("🕒  Recent List");
    let nav_fav_btn = gtk::Button::with_label("★  Favorites");
    let nav_opds_btn = gtk::Button::with_label("🌐  Net Library (OPDS)");
    let nav_sync_btn = gtk::Button::with_label("☁  Cloud, WebDAV & Android");
    let nav_stats_btn = gtk::Button::with_label("📊  Reading Stats");

    for b in [&nav_shelf_btn, &nav_recent_btn, &nav_fav_btn, &nav_opds_btn, &nav_sync_btn, &nav_stats_btn] {
        if let Some(lbl) = b.child().and_then(|w| w.downcast::<gtk::Label>().ok()) { lbl.set_xalign(0.0); }
        shelf_drawer.pack_start(b, false, false, 2);
    }
    shelf_outer.pack_start(&shelf_drawer, false, false, 0);

    let shelf_right = gtk::Box::new(gtk::Orientation::Vertical, 0);
    let shelf_search_bar = gtk::Box::new(gtk::Orientation::Horizontal, 10);
    shelf_search_bar.set_border_width(12);
    let shelf_search = gtk::SearchEntry::new();
    shelf_search.set_placeholder_text(Some("Search My Shelf by title, author, or format (EPUB/PDF/DOCX/MOBI/CBZ)..."));
    shelf_search.set_hexpand(true);
    shelf_search_bar.pack_start(&shelf_search, true, true, 0);
    shelf_right.pack_start(&shelf_search_bar, false, false, 0);

    let shelf_stack = gtk::Stack::new();
    let shelf_scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    shelf_scroll.set_widget_name("moon-shelf-canvas");
    shelf_scroll.set_hexpand(true);
    shelf_scroll.set_vexpand(true);
    let shelf_flow = gtk::FlowBox::new();
    shelf_flow.set_valign(gtk::Align::Start);
    shelf_flow.set_max_children_per_line(5);
    shelf_flow.set_min_children_per_line(1);
    shelf_flow.set_column_spacing(18);
    shelf_flow.set_row_spacing(22);
    shelf_flow.set_border_width(18);
    shelf_flow.set_selection_mode(gtk::SelectionMode::None);
    shelf_scroll.add(&shelf_flow);
    shelf_stack.add_named(&shelf_scroll, "books");

    // OPDS Net Library
    let opds_box = gtk::Box::new(gtk::Orientation::Vertical, 10);
    opds_box.set_border_width(16);
    let opds_bar = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    let opds_url_entry = gtk::Entry::new();
    opds_url_entry.set_text("https://standardebooks.org/feeds/opds/all");
    opds_url_entry.set_hexpand(true);
    let opds_go_btn = gtk::Button::with_label("Load Catalog");
    let opds_gutenberg_btn = gtk::Button::with_label("Gutenberg");
    opds_bar.pack_start(&opds_url_entry, true, true, 0);
    opds_bar.pack_start(&opds_go_btn, false, false, 0);
    opds_bar.pack_start(&opds_gutenberg_btn, false, false, 0);
    opds_box.pack_start(&opds_bar, false, false, 0);
    let opds_scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    let opds_list = gtk::ListBox::new();
    opds_scroll.add(&opds_list);
    opds_box.pack_start(&opds_scroll, true, true, 0);
    shelf_stack.add_named(&opds_box, "opds");

    // Cloud Sync + WebDAV PROPFIND + .mrexpt/.mrpro Android Import
    let sync_scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    let sync_box = gtk::Box::new(gtk::Orientation::Vertical, 10);
    sync_box.set_border_width(20);

    let sync_title = gtk::Label::new(None);
    sync_title.set_markup("<b>Cloud Sync (Google Drive, Dropbox, WebDAV PROPFIND) &amp; Android Moon+ (.po / .mrexpt / .mrpro)</b>");
    sync_title.set_xalign(0.0);
    sync_box.pack_start(&sync_title, false, false, 0);

    let po_row = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    po_row.pack_start(&gtk::Label::new(Some("Android .po Cloud Path:")), false, false, 0);
    let sync_po_entry = gtk::Entry::new();
    sync_po_entry.set_text(&store.settings.android_po_dir);
    sync_po_entry.set_hexpand(true);
    let auto_sync_chk = gtk::CheckButton::with_label("Prompt sync on book open/close");
    auto_sync_chk.set_active(store.settings.auto_sync_prompt);
    let keyring_chk = gtk::CheckButton::with_label("Store passwords in Linux Keyring");
    keyring_chk.set_active(store.settings.use_keyring);
    po_row.pack_start(&sync_po_entry, true, true, 0);
    po_row.pack_start(&auto_sync_chk, false, false, 4);
    po_row.pack_start(&keyring_chk, false, false, 4);
    sync_box.pack_start(&po_row, false, false, 2);

    let oauth_row = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    let connect_gdrive_btn = gtk::Button::with_label("Connect Google Drive");
    let connect_dropbox_btn = gtk::Button::with_label("Connect Dropbox");
    let detect_remotes_btn = gtk::Button::with_label("Detect Remotes");
    let sync_remote_entry = gtk::Entry::new();
    sync_remote_entry.set_text(&store.settings.sync_remote);
    sync_remote_entry.set_placeholder_text(Some("rclone remote (e.g. gdrive)"));
    let sync_now_btn = gtk::Button::with_label("Sync rclone Now");
    oauth_row.pack_start(&connect_gdrive_btn, false, false, 0);
    oauth_row.pack_start(&connect_dropbox_btn, false, false, 0);
    oauth_row.pack_start(&detect_remotes_btn, false, false, 0);
    oauth_row.pack_start(&sync_remote_entry, true, true, 0);
    oauth_row.pack_start(&sync_now_btn, false, false, 0);
    sync_box.pack_start(&oauth_row, false, false, 2);

    let dav_grid = gtk::Grid::new();
    dav_grid.set_column_spacing(8);
    dav_grid.set_row_spacing(6);
    dav_grid.attach(&gtk::Label::new(Some("WebDAV URL:")), 0, 0, 1, 1);
    let webdav_url_entry = gtk::Entry::new();
    webdav_url_entry.set_text(&store.settings.webdav_url);
    webdav_url_entry.set_hexpand(true);
    dav_grid.attach(&webdav_url_entry, 1, 0, 3, 1);
    dav_grid.attach(&gtk::Label::new(Some("Username:")), 0, 1, 1, 1);
    let webdav_user_entry = gtk::Entry::new();
    webdav_user_entry.set_text(&store.settings.webdav_user);
    dav_grid.attach(&webdav_user_entry, 1, 1, 1, 1);
    dav_grid.attach(&gtk::Label::new(Some("Password:")), 2, 1, 1, 1);
    let webdav_pass_entry = gtk::Entry::new();
    webdav_pass_entry.set_visibility(false);
    webdav_pass_entry.set_text(&store.settings.webdav_pass);
    dav_grid.attach(&webdav_pass_entry, 3, 1, 1, 1);
    sync_box.pack_start(&dav_grid, false, false, 0);

    let dav_btns = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    let sync_webdav_btn = gtk::Button::with_label("Sync Direct WebDAV + Android .po");
    let browse_dav_btn = gtk::Button::with_label("Browse WebDAV Folder (PROPFIND)");
    let import_mrexpt_btn = gtk::Button::with_label("Import .mrexpt / .mrpro / mrbooks.db");
    dav_btns.pack_start(&sync_webdav_btn, false, false, 0);
    dav_btns.pack_start(&browse_dav_btn, false, false, 0);
    dav_btns.pack_start(&import_mrexpt_btn, false, false, 0);
    sync_box.pack_start(&dav_btns, false, false, 2);

    let webdav_scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    webdav_scroll.set_min_content_height(130);
    let webdav_list = gtk::ListBox::new();
    webdav_scroll.add(&webdav_list);
    sync_box.pack_start(&webdav_scroll, false, false, 2);

    let folder_row = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    folder_row.pack_start(&gtk::Label::new(Some("Local Sync Folder:")), false, false, 0);
    let sync_folder_entry = gtk::Entry::new();
    sync_folder_entry.set_text(&store.settings.sync_folder);
    sync_folder_entry.set_hexpand(true);
    let browse_sync_folder_btn = gtk::Button::with_label("Browse");
    let sync_folder_btn = gtk::Button::with_label("Sync Folder");
    let export_backup_btn = gtk::Button::with_label("Export .tar.gz");
    let restore_backup_btn = gtk::Button::with_label("Restore .tar.gz");
    folder_row.pack_start(&sync_folder_entry, true, true, 0);
    folder_row.pack_start(&browse_sync_folder_btn, false, false, 0);
    folder_row.pack_start(&sync_folder_btn, false, false, 0);
    folder_row.pack_start(&export_backup_btn, false, false, 0);
    folder_row.pack_start(&restore_backup_btn, false, false, 0);
    sync_box.pack_start(&folder_row, false, false, 2);

    let sync_status_lbl = gtk::Label::new(Some("Ready: filename-independent matching, WebDAV PROPFIND, Keyring & .mrexpt/.mrpro sync enabled."));
    sync_status_lbl.set_xalign(0.0);
    sync_status_lbl.set_line_wrap(true);
    sync_box.pack_start(&sync_status_lbl, false, false, 4);

    sync_scroll.add(&sync_box);
    shelf_stack.add_named(&sync_scroll, "sync");

    shelf_right.pack_start(&shelf_stack, true, true, 0);
    shelf_outer.pack_start(&shelf_right, true, true, 0);
    root_stack.add_named(&shelf_outer, "shelf");

    // =========================================================================
    // READER VIEW (Pure Native GTK3 + Poppler/Pango/Cairo + AI/StarDict)
    // =========================================================================
    let reader_outer = gtk::Box::new(gtk::Orientation::Vertical, 0);

    let search_bar = gtk::SearchBar::new();
    let find_box = gtk::Box::new(gtk::Orientation::Horizontal, 6);
    let find_entry = gtk::SearchEntry::new();
    find_entry.set_placeholder_text(Some("Search full book / PDF..."));
    let find_next_btn = gtk::Button::with_label("Find Next");
    let clear_find_btn = gtk::Button::with_label("Clear");
    find_box.pack_start(&find_entry, true, true, 0);
    find_box.pack_start(&find_next_btn, false, false, 0);
    find_box.pack_start(&clear_find_btn, false, false, 0);
    search_bar.add(&find_box);
    reader_outer.pack_start(&search_bar, false, false, 0);

    // PDF Pro Toolbar (Outlines, Reflow, Auto-Crop, Ink, Shapes, Stamps, Sticky Notes, Export PDF)
    let pdf_bar = gtk::Box::new(gtk::Orientation::Horizontal, 6);
    pdf_bar.set_border_width(6);
    let pdf_crop_chk = gtk::ToggleButton::with_label("Auto-Crop");
    pdf_crop_chk.set_active(store.settings.pdf_auto_crop);
    let pdf_reflow_chk = gtk::ToggleButton::with_label("Page Reflow");
    pdf_reflow_chk.set_active(store.settings.pdf_reflow);
    let zoom_out_btn = gtk::Button::with_label("-");
    let zoom_in_btn = gtk::Button::with_label("+");

    let pdf_tool_combo = gtk::ComboBoxText::new();
    for (id, lbl) in [
        ("select", "Select Text"),
        ("ink", "Ink Pen"),
        ("highlighter", "Free Highlighter"),
        ("rect", "Rectangle"),
        ("circle", "Circle"),
        ("arrow", "Arrow"),
        ("stamp", "Stamp"),
        ("note", "Sticky Note"),
    ] { pdf_tool_combo.append(Some(id), lbl); }
    pdf_tool_combo.set_active_id(Some("select"));

    let ink_color_combo = gtk::ComboBoxText::new();
    ink_color_combo.append(Some("#dc2626"), "Red");
    ink_color_combo.append(Some("#0f172a"), "Black");
    ink_color_combo.append(Some("#2563eb"), "Blue");
    ink_color_combo.append(Some("#16a34a"), "Green");
    ink_color_combo.append(Some("rgba(250,204,21,0.55)"), "Yellow Ink");
    ink_color_combo.set_active_id(Some("#dc2626"));

    let ink_undo_btn = gtk::Button::with_label("Undo");
    let ink_clear_btn = gtk::Button::with_label("Clear Page");
    let pdf_export_btn = gtk::Button::with_label("Embed & Save PDF");

    let pdf_article_cols_combo = gtk::ComboBoxText::new();
    pdf_article_cols_combo.append(Some("0"), "Full Page");
    pdf_article_cols_combo.append(Some("2"), "2-Col Article");
    pdf_article_cols_combo.append(Some("3"), "3-Col Article");
    let init_cols_id = match store.settings.pdf_article_cols { 2 => "2", 3 => "3", _ => "0" };
    pdf_article_cols_combo.set_active_id(Some(init_cols_id));
    pdf_article_cols_combo.set_tooltip_text(Some("Multi-column PDF article zoom"));

    for w in [
        pdf_crop_chk.upcast_ref::<gtk::Widget>(),
        pdf_reflow_chk.upcast_ref(),
        pdf_article_cols_combo.upcast_ref(),
        zoom_out_btn.upcast_ref(),
        zoom_in_btn.upcast_ref(),
        pdf_tool_combo.upcast_ref(),
        ink_color_combo.upcast_ref(),
        ink_undo_btn.upcast_ref(),
        ink_clear_btn.upcast_ref(),
    ] { pdf_bar.pack_start(w, false, false, 0); }
    pdf_bar.pack_end(&pdf_export_btn, false, false, 0);
    reader_outer.pack_start(&pdf_bar, false, false, 0);

    // Cursor-Anchored Android Moon+ Reader Style Selection Popup Toolbar
    let hl_bar = gtk::Box::new(gtk::Orientation::Vertical, 4);
    hl_bar.set_border_width(6);
    let hl_row_colors = gtk::Box::new(gtk::Orientation::Horizontal, 5);
    let hl_style_combo = gtk::ComboBoxText::new();
    for (id, lbl) in [("highlight", "HL"), ("underline", "U"), ("wavy", "~"), ("strike", "S")] {
        hl_style_combo.append(Some(id), lbl);
    }
    hl_style_combo.set_active_id(Some("highlight"));
    hl_style_combo.set_tooltip_text(Some("Highlight Style"));
    let hl_yellow_btn = gtk::Button::with_label("");
    hl_yellow_btn.set_widget_name("moon-dot-yellow");
    hl_yellow_btn.set_size_request(24, 24);
    hl_yellow_btn.set_tooltip_text(Some("Yellow Highlight"));
    let hl_green_btn = gtk::Button::with_label("");
    hl_green_btn.set_widget_name("moon-dot-green");
    hl_green_btn.set_size_request(24, 24);
    hl_green_btn.set_tooltip_text(Some("Green Highlight"));
    let hl_blue_btn = gtk::Button::with_label("");
    hl_blue_btn.set_widget_name("moon-dot-blue");
    hl_blue_btn.set_size_request(24, 24);
    hl_blue_btn.set_tooltip_text(Some("Blue Highlight"));
    let hl_pink_btn = gtk::Button::with_label("");
    hl_pink_btn.set_widget_name("moon-dot-pink");
    hl_pink_btn.set_size_request(24, 24);
    hl_pink_btn.set_tooltip_text(Some("Pink Highlight"));
    let hl_copy_btn = gtk::Button::with_label("Copy");
    let hl_note_btn = gtk::Button::with_label("Note");
    let hl_speak_btn = gtk::Button::with_label("Speak");
    hl_row_colors.pack_start(&hl_yellow_btn, false, false, 0);
    hl_row_colors.pack_start(&hl_green_btn, false, false, 0);
    hl_row_colors.pack_start(&hl_blue_btn, false, false, 0);
    hl_row_colors.pack_start(&hl_pink_btn, false, false, 0);
    hl_row_colors.pack_start(&hl_style_combo, false, false, 2);
    hl_row_colors.pack_end(&hl_speak_btn, false, false, 0);
    hl_row_colors.pack_end(&hl_note_btn, false, false, 0);
    hl_row_colors.pack_end(&hl_copy_btn, false, false, 0);

    let hl_row_actions = gtk::Box::new(gtk::Orientation::Horizontal, 4);
    let quote_card_btn = gtk::Button::with_label("Quote");
    quote_card_btn.set_tooltip_text(Some("Create Quote Card (PNG)"));
    let dict_btn = gtk::Button::with_label("Dict");
    dict_btn.set_tooltip_text(Some("Offline StarDict Lookup"));
    let translate_btn = gtk::Button::with_label("Translate");
    let ai_dict_btn = gtk::Button::with_label("Ask AI");
    let hl_close_btn = gtk::Button::with_label("×");
    hl_close_btn.set_tooltip_text(Some("Dismiss (Esc)"));
    hl_row_actions.pack_start(&dict_btn, false, false, 0);
    hl_row_actions.pack_start(&translate_btn, false, false, 0);
    hl_row_actions.pack_start(&ai_dict_btn, false, false, 0);
    hl_row_actions.pack_end(&hl_close_btn, false, false, 0);
    hl_row_actions.pack_end(&quote_card_btn, false, false, 0);
    hl_bar.pack_start(&hl_row_colors, false, false, 0);
    hl_bar.pack_start(&hl_row_actions, false, false, 0);
    hl_bar.show_all();

    let hl_popover = gtk::Popover::new(None::<&gtk::Widget>);
    hl_popover.set_widget_name("moon-sel-popover");
    hl_popover.set_modal(false);
    hl_popover.set_constrain_to(gtk::PopoverConstraint::Window);
    hl_popover.set_position(gtk::PositionType::Top);
    hl_popover.set_no_show_all(true);
    hl_popover.add(&hl_bar);

    // Floating inline bubble card for Dict / Translate / Ask AI / Inline Note beside selected word
    let info_box = gtk::Box::new(gtk::Orientation::Vertical, 6);
    info_box.set_border_width(8);
    info_box.set_size_request(290, -1);
    let info_hdr = gtk::Box::new(gtk::Orientation::Horizontal, 6);
    let info_title_lbl = gtk::Label::new(Some("Lookup"));
    info_title_lbl.set_xalign(0.0);
    info_title_lbl.set_ellipsize(pango::EllipsizeMode::End);
    let info_close_btn = gtk::Button::with_label("×");
    info_close_btn.set_relief(gtk::ReliefStyle::None);
    info_hdr.pack_start(&info_title_lbl, true, true, 0);
    info_hdr.pack_end(&info_close_btn, false, false, 0);

    let info_body_lbl = gtk::Label::new(None);
    info_body_lbl.set_xalign(0.0);
    info_body_lbl.set_yalign(0.0);
    info_body_lbl.set_line_wrap(true);
    info_body_lbl.set_max_width_chars(38);
    info_body_lbl.set_selectable(true);
    let info_body_scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    info_body_scroll.set_policy(gtk::PolicyType::Never, gtk::PolicyType::Automatic);
    info_body_scroll.set_max_content_height(190);
    info_body_scroll.set_propagate_natural_height(true);
    info_body_scroll.add(&info_body_lbl);

    let info_note_box = gtk::Box::new(gtk::Orientation::Vertical, 5);
    let info_note_entry = gtk::Entry::new();
    info_note_entry.set_placeholder_text(Some("Write reading note..."));
    info_note_entry.set_width_chars(30);
    let info_note_actions = gtk::Box::new(gtk::Orientation::Horizontal, 6);
    let info_note_color_combo = gtk::ComboBoxText::new();
    for (cid, clbl) in [("yellow", "Yellow"), ("green", "Green"), ("blue", "Blue"), ("pink", "Pink")] {
        info_note_color_combo.append(Some(cid), clbl);
    }
    info_note_color_combo.set_active_id(Some("yellow"));
    let info_note_cancel_btn = gtk::Button::with_label("Cancel");
    let info_note_save_btn = gtk::Button::with_label("Save Note");
    info_note_actions.pack_start(&info_note_color_combo, false, false, 0);
    info_note_actions.pack_end(&info_note_save_btn, false, false, 0);
    info_note_actions.pack_end(&info_note_cancel_btn, false, false, 0);
    info_note_box.pack_start(&info_note_entry, false, false, 0);
    info_note_box.pack_start(&info_note_actions, false, false, 0);

    let info_ai_cfg_btn = gtk::Button::with_label("Configure AI APIs…");
    info_ai_cfg_btn.set_halign(gtk::Align::Start);

    info_box.pack_start(&info_hdr, false, false, 0);
    info_box.pack_start(&info_body_scroll, true, true, 0);
    info_box.pack_start(&info_note_box, false, false, 0);
    info_box.pack_start(&info_ai_cfg_btn, false, false, 0);
    info_box.show_all();
    info_note_box.hide();
    info_ai_cfg_btn.hide();

    let info_popover = gtk::Popover::new(None::<&gtk::Widget>);
    info_popover.set_widget_name("moon-info-popover");
    info_popover.set_modal(false);
    info_popover.set_constrain_to(gtk::PopoverConstraint::Window);
    info_popover.set_position(gtk::PositionType::Bottom);
    info_popover.set_no_show_all(true);
    info_popover.add(&info_box);

    let paned = gtk::Paned::new(gtk::Orientation::Horizontal);
    paned.set_position(260);

    let sidebar_nb = gtk::Notebook::new();
    sidebar_nb.set_size_request(240, -1);

    // Nested TreeView for EPUB nav.xhtml/toc.ncx & PDF Outlines
    let toc_store = gtk::TreeStore::new(&[glib::Type::STRING, glib::Type::U32, glib::Type::STRING]);
    let toc_view = gtk::TreeView::with_model(&toc_store);
    toc_view.set_headers_visible(false);
    let toc_col = gtk::TreeViewColumn::new();
    let toc_cell = gtk::CellRendererText::new();
    gtk::prelude::TreeViewColumnExt::pack_start(&toc_col, &toc_cell, true);
    gtk::prelude::TreeViewColumnExt::add_attribute(&toc_col, &toc_cell, "text", 0);
    toc_view.append_column(&toc_col);
    let toc_scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    toc_scroll.add(&toc_view);
    sidebar_nb.append_page(&toc_scroll, Some(&gtk::Label::new(Some("Contents"))));

    let bm_list = gtk::ListBox::new();
    bm_list.set_selection_mode(gtk::SelectionMode::None);
    let bm_scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    bm_scroll.add(&bm_list);
    sidebar_nb.append_page(&bm_scroll, Some(&gtk::Label::new(Some("Bookmarks"))));

    let hl_box = gtk::Box::new(gtk::Orientation::Vertical, 4);
    let hl_list = gtk::ListBox::new();
    hl_list.set_selection_mode(gtk::SelectionMode::None);
    let hl_scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    hl_scroll.add(&hl_list);
    let export_notes_btn = gtk::Button::with_label("Export Notes (.md)");
    let export_mrexpt_btn = gtk::Button::with_label("Export Android (.mrexpt)");
    hl_box.pack_start(&hl_scroll, true, true, 0);
    hl_box.pack_start(&export_notes_btn, false, false, 2);
    hl_box.pack_start(&export_mrexpt_btn, false, false, 2);
    sidebar_nb.append_page(&hl_box, Some(&gtk::Label::new(Some("Notes"))));
    paned.pack1(&sidebar_nb, false, false);

    let reader_stack = gtk::Stack::new();
    reader_stack.set_hexpand(true);
    reader_stack.set_vexpand(true);
    reader_stack.set_transition_type(gtk::StackTransitionType::None);

    let native_pdf = NativePdfView::new();
    let native_reflow = NativeReflowView::new();
    let native_image = NativeImageView::new();
    reader_stack.add_named(&native_pdf.widget, "native_pdf");
    reader_stack.add_named(&native_reflow.widget, "native_reflow");
    reader_stack.add_named(&native_image.widget, "native_image");
    hl_popover.set_relative_to(Some(&reader_stack));
    info_popover.set_relative_to(Some(&reader_stack));

    paned.pack2(&reader_stack, true, false);

    let reader_overlay = gtk::Overlay::new();
    reader_overlay.set_hexpand(true);
    reader_overlay.set_vexpand(true);
    reader_overlay.add(&paned);

    let toast_lbl = gtk::Label::new(None);
    toast_lbl.set_widget_name("moon-toast");
    toast_lbl.set_halign(gtk::Align::Center);
    toast_lbl.set_valign(gtk::Align::Start);
    toast_lbl.set_margin_top(14);
    toast_lbl.set_no_show_all(true);
    reader_overlay.add_overlay(&toast_lbl);
    reader_overlay.set_overlay_pass_through(&toast_lbl, true);

    let bottom_dock = gtk::Box::new(gtk::Orientation::Vertical, 4);
    bottom_dock.set_widget_name("moon-bottom-dock");
    bottom_dock.set_border_width(8);
    bottom_dock.set_halign(gtk::Align::Fill);
    bottom_dock.set_valign(gtk::Align::End);
    bottom_dock.set_margin_start(16);
    bottom_dock.set_margin_end(16);
    bottom_dock.set_margin_bottom(10);

    let scrubber_row = gtk::Box::new(gtk::Orientation::Horizontal, 6);
    let undo_jump_btn = gtk::Button::with_label("↩ Back");
    undo_jump_btn.set_widget_name("moon-undo-jump");
    undo_jump_btn.set_tooltip_text(Some("Return to page before link jump"));
    undo_jump_btn.set_no_show_all(true);
    let prev_chap_btn = gtk::Button::with_label("⏮");
    let scrubber = gtk::Scale::with_range(gtk::Orientation::Horizontal, 1.0, 100.0, 1.0);
    scrubber.set_draw_value(false);
    scrubber.set_hexpand(true);
    let next_chap_btn = gtk::Button::with_label("⏭");
    scrubber_row.pack_start(&undo_jump_btn, false, false, 0);
    scrubber_row.pack_start(&prev_chap_btn, false, false, 0);
    scrubber_row.pack_start(&scrubber, true, true, 0);
    scrubber_row.pack_start(&next_chap_btn, false, false, 0);
    bottom_dock.pack_start(&scrubber_row, false, false, 0);

    let dock_actions = gtk::Box::new(gtk::Orientation::Horizontal, 4);
    let back_shelf_btn = gtk::Button::with_label("← Shelf");
    let toc_dock_btn = gtk::Button::with_label("☰ TOC");
    let aa_dock_btn = gtk::Button::with_label("Aa");
    aa_dock_btn.set_tooltip_text(Some("Fonts, Themes & Reading Options"));
    let mode_dock_btn = gtk::Button::with_label("◫ Mode");
    mode_dock_btn.set_tooltip_text(Some("Toggle Paginated Flip / Continuous Scroll"));
    let day_night_btn = gtk::Button::with_label("☾ Night");
    let autoscroll_btn = gtk::ToggleButton::with_label("↕ Auto");
    let tts_btn = gtk::Button::with_label("♪ TTS");
    let tts_pause_btn = gtk::Button::with_label("⏸");
    let prev_page_btn = gtk::Button::with_label("◀");
    let next_page_btn = gtk::Button::with_label("▶");
    dock_actions.pack_start(&back_shelf_btn, false, false, 0);
    dock_actions.pack_start(&toc_dock_btn, false, false, 0);
    dock_actions.pack_start(&aa_dock_btn, false, false, 0);
    dock_actions.pack_start(&mode_dock_btn, false, false, 0);
    dock_actions.pack_start(&day_night_btn, false, false, 0);
    dock_actions.pack_start(&autoscroll_btn, false, false, 0);
    dock_actions.pack_start(&tts_btn, false, false, 0);
    dock_actions.pack_start(&tts_pause_btn, false, false, 0);
    dock_actions.pack_end(&next_page_btn, false, false, 0);
    dock_actions.pack_end(&prev_page_btn, false, false, 0);
    bottom_dock.pack_start(&dock_actions, false, false, 0);
    reader_overlay.add_overlay(&bottom_dock);
    reader_outer.pack_start(&reader_overlay, true, true, 0);

    let status_bar = gtk::Box::new(gtk::Orientation::Horizontal, 10);
    status_bar.set_widget_name("moon-status-bar");
    status_bar.set_border_width(5);
    let status_label = gtk::Label::new(Some("Tap left/right to turn page · Tap center to toggle HUD"));
    status_label.set_xalign(0.0);
    status_label.set_hexpand(true);
    let clock_label = gtk::Label::new(Some(&current_clock_string()));
    status_bar.pack_start(&status_label, true, true, 6);
    status_bar.pack_end(&clock_label, false, false, 6);
    reader_outer.pack_start(&status_bar, false, false, 0);

    root_stack.add_named(&reader_outer, "reader");

    let state = Rc::new(RefCell::new(AppState {
        store,
        active_shelf_mode: "All".to_string(),
        current_book_id: None,
        current_pdf_password: None,
        chapters: Vec::new(),
        toc: Vec::new(),
        footnotes: HashMap::new(),
        current_chapter: 0,
        current_page: 1,
        total_pages: 1,
        current_chapter_chars: 0,
        page_load_seq: 0,
        open_seq: 0,
        image_zoom: 1.0,
        active_pdf_tool: "select".to_string(),
        active_draw_color: "#dc2626".to_string(),
        search_term: String::new(),
        pending_sel: None,
        last_sel_anchor: (360.0, 220.0),
        info_req_gen: 0,
        hud_visible: true,
        sidebar_was_open: false,
        updating_scrubber: false,
        is_fullscreen: false,
        session_reading_secs: 0,
        session_words_est: 0,
        last_evict_page: 0,
        save_timer: None,
        cover_cache: HashMap::new(),
        cover_gen: 0,
        active_engine: ActiveEngine::None,
        active_pdf_path: None,
        jump_back_page: None,
        toast_timer: None,
        auto_scroll_source: None,
        tts_state: Arc::new(Mutex::new(TtsWorkerState::default())),
        tts_child: Arc::new(Mutex::new(None)),
        tts_poll_source: None,
        css_provider,
        opds_entries: Vec::new(),
        window: window.clone(),
        header,
        root_stack,
        shelf_drawer,
        shelf_stack,
        shelf_flow,
        shelf_search,
        opds_url_entry,
        opds_list,
        sync_remote_entry,
        sync_folder_entry,
        sync_po_entry,
        webdav_url_entry,
        webdav_user_entry,
        webdav_pass_entry,
        webdav_list,
        sync_status_lbl,
        sidebar_nb,
        toc_store,
        toc_view,
        bm_list,
        hl_list,
        hl_popover,
        hl_style_combo,
        info_popover,
        info_title_lbl,
        info_body_scroll,
        info_body_lbl,
        info_note_box,
        info_note_entry: info_note_entry.clone(),
        info_note_color_combo,
        info_ai_cfg_btn: info_ai_cfg_btn.clone(),
        options_btn: options_btn.clone(),
        pdf_bar,
        pdf_tool_combo: pdf_tool_combo.clone(),
        pdf_article_cols_combo: pdf_article_cols_combo.clone(),
        reader_stack,
        native_pdf: native_pdf.clone(),
        native_reflow: native_reflow.clone(),
        native_image: native_image.clone(),
        search_bar,
        find_entry,
        toast_lbl,
        undo_jump_btn: undo_jump_btn.clone(),
        bottom_dock,
        scrubber,
        status_bar,
        status_label,
        clock_label,
        tts_btn,
        tts_pause_btn,
        autoscroll_btn,
        day_night_btn,
    }));

    let popover = build_visual_options_popover(&state);
    options_btn.set_popover(Some(&popover));

    apply_reader_styles(&state);
    refresh_shelf(&state);

    // Wire Native Poppler PDF View callbacks (zero-WebKit, <100MB RAM)
    {
        let st_open = Rc::clone(&state);
        let st_met = Rc::clone(&state);
        let st_sel = Rc::clone(&state);
        let st_tap = Rc::clone(&state);
        let st_uri = Rc::clone(&state);
        let st_ink = Rc::clone(&state);
        let st_shape = Rc::clone(&state);
        let st_prompt = Rc::clone(&state);
        let st_jump = Rc::clone(&state);
        let st_srch = Rc::clone(&state);

        native_pdf.set_callbacks(
            Box::new(move |res| on_native_pdf_opened(&st_open, res)),
            Box::new(move |page_idx, total| {
                {
                    let mut s = st_met.borrow_mut();
                    let clamped = page_idx.min(total.saturating_sub(1));
                    s.current_chapter = clamped;
                    s.current_page = clamped + 1;
                    s.total_pages = total.max(1);
                    s.updating_scrubber = true;
                    s.scrubber.set_value((clamped + 1) as f64);
                    s.updating_scrubber = false;
                    let pct = (((clamped + 1) as f64 / total.max(1) as f64) * 100.0).round().clamp(0.0, 100.0) as u8;
                    if let Some(ref bid) = s.current_book_id.clone() {
                        if let Some(b) = s.store.books.get_mut(bid) {
                            b.chapter = clamped;
                            b.page = 1;
                            b.progress_pct = pct;
                            b.last_opened = now_secs();
                            b.last_opened_ms = now_millis();
                        }
                    }
                }
                schedule_save(&st_met);
                update_custom_status_bar(&st_met);
            }),
            Box::new(move |page_idx, text, rect, (ax, ay)| {
                if !text.trim().is_empty() {
                    {
                        let mut s = st_sel.borrow_mut();
                        s.current_chapter = page_idx;
                        s.pending_sel = Some(PendingSelection { text, start: 0, end: 0, pdf_rect: Some(rect) });
                    }
                    show_selection_popup(&st_sel, ax, ay);
                }
            }),
            Box::new(move |zone| dispatch_tap_zone(&st_tap, zone)),
            Box::new(move |uri| confirm_and_open_uri(&st_uri, &uri)),
            Box::new(move |stroke| {
                let mut s = st_ink.borrow_mut();
                if let Some(ref bid) = s.current_book_id.clone() {
                    if let Some(b) = s.store.books.get_mut(bid) { b.ink_strokes.push(stroke); }
                }
                drop(s);
                schedule_save(&st_ink);
            }),
            Box::new(move |sh| {
                let mut s = st_shape.borrow_mut();
                if let Some(ref bid) = s.current_book_id.clone() {
                    if let Some(b) = s.store.books.get_mut(bid) { b.pdf_shapes.push(sh); }
                }
                drop(s);
                schedule_save(&st_shape);
            }),
            Box::new(move |pg, kind, col, rect| {
                st_prompt.borrow_mut().current_chapter = pg;
                prompt_and_add_pdf_shape(&st_prompt, &kind, &col, rect);
            }),
            Box::new(move |from_pg| {
                let mut s = st_jump.borrow_mut();
                s.jump_back_page = Some(from_pg);
                s.undo_jump_btn.set_label(&format!("↩ p.{}", from_pg + 1));
                s.undo_jump_btn.show();
            }),
            Box::new(move |pg_opt| {
                if let Some(pg) = pg_opt {
                    show_toast(&st_srch, &format!("Found on page {}", pg + 1));
                    let mut s = st_srch.borrow_mut();
                    s.current_chapter = pg;
                    s.current_page = pg + 1;
                } else {
                    show_toast(&st_srch, "No matches found in PDF");
                }
                update_custom_status_bar(&st_srch);
            }),
        );
    }

    // Wire Native Pango+Cairo Reflow View callbacks (EPUB/MOBI/FB2/DOCX/MD/TXT)
    {
        let st_met = Rc::clone(&state);
        let st_tap = Rc::clone(&state);
        let st_sel = Rc::clone(&state);
        let st_next = Rc::clone(&state);
        let st_prev = Rc::clone(&state);
        native_reflow.set_callbacks(
            Box::new(move |page, total, offset| {
                {
                    let mut s = st_met.borrow_mut();
                    s.current_page = page;
                    s.total_pages = total.max(1);
                    let total_chaps = s.chapters.len().max(1);
                    let pct = (((s.current_chapter as f64 + (page as f64 / total.max(1) as f64)) / total_chaps as f64) * 100.0)
                        .round().clamp(0.0, 100.0) as u8;
                    if let Some(ref bid) = s.current_book_id.clone() {
                        if let Some(b) = s.store.books.get_mut(bid) {
                            b.page = page;
                            b.char_offset = offset;
                            b.progress_pct = pct;
                            b.last_opened = now_secs();
                            b.last_opened_ms = now_millis();
                        }
                    }
                }
                schedule_save(&st_met);
                update_custom_status_bar(&st_met);
            }),
            Box::new(move |zone| dispatch_tap_zone(&st_tap, zone)),
            Box::new(move |text, start, end, (ax, ay)| {
                if !text.trim().is_empty() {
                    {
                        let mut s = st_sel.borrow_mut();
                        s.pending_sel = Some(PendingSelection { text, start, end, pdf_rect: None });
                    }
                    show_selection_popup(&st_sel, ax, ay);
                }
            }),
            Box::new(move || {
                let (cur, tot) = { let s = st_next.borrow(); (s.current_chapter, s.chapters.len()) };
                if cur + 1 < tot { load_chapter(&st_next, cur + 1, false, ""); }
            }),
            Box::new(move || {
                let cur = st_prev.borrow().current_chapter;
                if cur > 0 { load_chapter(&st_prev, cur - 1, false, ""); }
            }),
        );
    }

    // Wire Native Image View callbacks (CBZ/DJVU)
    {
        let st_tap = Rc::clone(&state);
        let st_step = Rc::clone(&state);
        native_image.set_callbacks(
            Box::new(move |zone| dispatch_tap_zone(&st_tap, zone)),
            Box::new(move |delta| step_page(&st_step, delta)),
        );
    }

    // Drawer & Shelf Navigation
    {
        let st = Rc::clone(&state);
        drawer_toggle.connect_toggled(move |btn| {
            let mut s = st.borrow_mut();
            let active = btn.is_active();
            if s.root_stack.visible_child_name().as_deref() == Some("shelf") {
                s.shelf_drawer.set_visible(active);
            } else {
                s.sidebar_was_open = active;
                s.sidebar_nb.set_visible(active);
            }
        });
    }
    { let st = Rc::clone(&state); nav_shelf_btn.connect_clicked(move |_| { { let mut s = st.borrow_mut(); s.active_shelf_mode = "All".to_string(); s.shelf_stack.set_visible_child_name("books"); s.header.set_subtitle(Some("My Shelf")); } refresh_shelf(&st); }); }
    { let st = Rc::clone(&state); nav_recent_btn.connect_clicked(move |_| { { let mut s = st.borrow_mut(); s.active_shelf_mode = "Recent".to_string(); s.shelf_stack.set_visible_child_name("books"); s.header.set_subtitle(Some("Recent List")); } refresh_shelf(&st); }); }
    { let st = Rc::clone(&state); nav_fav_btn.connect_clicked(move |_| { { let mut s = st.borrow_mut(); s.active_shelf_mode = "Favorites".to_string(); s.shelf_stack.set_visible_child_name("books"); s.header.set_subtitle(Some("Favorites")); } refresh_shelf(&st); }); }
    { let st = Rc::clone(&state); nav_opds_btn.connect_clicked(move |_| { let s = st.borrow(); s.shelf_stack.set_visible_child_name("opds"); s.header.set_subtitle(Some("Net Library (OPDS)")); }); }
    { let st = Rc::clone(&state); nav_sync_btn.connect_clicked(move |_| { let s = st.borrow(); s.shelf_stack.set_visible_child_name("sync"); s.header.set_subtitle(Some("Cloud, WebDAV & Android Sync")); }); }
    { let st = Rc::clone(&state); nav_stats_btn.connect_clicked(move |_| show_stats_dialog(&st)); }

    // Wi-Fi Transfer Server + AI API Settings + Rules
    { let st = Rc::clone(&state); wifi_btn.connect_clicked(move |_| show_wifi_transfer_dialog(&st)); }
    { let st = Rc::clone(&state); ai_cfg_btn.connect_clicked(move |_| open_ai_providers_dialog(&st)); }
    { let st = Rc::clone(&state); replace_btn.connect_clicked(move |_| open_rules_dialog(&st)); }

    // Cloud Sync + WebDAV PROPFIND + .mrexpt/.mrpro Handlers
    {
        let st = Rc::clone(&state);
        auto_sync_chk.connect_toggled(move |b| { let mut s = st.borrow_mut(); s.store.settings.auto_sync_prompt = b.is_active(); s.store.save(); });
    }
    {
        let st = Rc::clone(&state);
        keyring_chk.connect_toggled(move |b| { let mut s = st.borrow_mut(); s.store.settings.use_keyring = b.is_active(); s.store.save(); });
    }
    {
        let st = Rc::clone(&state);
        connect_gdrive_btn.connect_clicked(move |_| {
            let msg = match launch_rclone_oauth_terminal("drive", "gdrive") {
                Ok(m) => { st.borrow().sync_remote_entry.set_text("gdrive"); m }
                Err(e) => e,
            };
            st.borrow().sync_status_lbl.set_text(&msg);
        });
    }
    {
        let st = Rc::clone(&state);
        connect_dropbox_btn.connect_clicked(move |_| {
            let msg = match launch_rclone_oauth_terminal("dropbox", "dropbox") {
                Ok(m) => { st.borrow().sync_remote_entry.set_text("dropbox"); m }
                Err(e) => e,
            };
            st.borrow().sync_status_lbl.set_text(&msg);
        });
    }
    {
        let st = Rc::clone(&state);
        detect_remotes_btn.connect_clicked(move |_| {
            let remotes = list_rclone_remotes();
            let s = st.borrow();
            if remotes.is_empty() { s.sync_status_lbl.set_text("No rclone remotes found."); }
            else {
                if s.sync_remote_entry.text().trim().is_empty() { s.sync_remote_entry.set_text(&remotes[0]); }
                s.sync_status_lbl.set_text(&format!("Remotes: {}", remotes.join(", ")));
            }
        });
    }
    {
        let st = Rc::clone(&state);
        sync_now_btn.connect_clicked(move |_| {
            let (remote, po_dir, store_snap) = {
                let mut s = st.borrow_mut();
                let r = s.sync_remote_entry.text().trim().to_string();
                let p = s.sync_po_entry.text().trim().to_string();
                s.store.settings.sync_remote = r.clone();
                if !p.is_empty() { s.store.settings.android_po_dir = p.clone(); }
                s.store.save();
                s.sync_status_lbl.set_text("Syncing rclone remote in background...");
                (r, p, s.store.clone())
            };
            let _ = po_dir;
            let (tx, rx) = async_channel::bounded::<(LibraryStore, Result<String, String>)>(1);
            std::thread::spawn(move || {
                let mut s_mut = store_snap;
                let res = sync_with_rclone(&remote, &mut s_mut);
                let _ = tx.send_blocking((s_mut, res));
            });
            let st_ui = Rc::clone(&st);
            glib::spawn_future_local(async move {
                if let Ok((synced, res)) = rx.recv().await {
                    match res {
                        Ok(m) => {
                            { let mut s = st_ui.borrow_mut(); s.store.merge_from(&synced); s.store.save(); s.sync_status_lbl.set_text(&m); }
                            refresh_shelf(&st_ui);
                        }
                        Err(e) => st_ui.borrow().sync_status_lbl.set_text(&e),
                    }
                }
            });
        });
    }
    {
        let st = Rc::clone(&state);
        sync_webdav_btn.connect_clicked(move |_| {
            let store_snap = {
                let mut s = st.borrow_mut();
                s.store.settings.webdav_url = s.webdav_url_entry.text().trim().to_string();
                s.store.settings.webdav_user = s.webdav_user_entry.text().trim().to_string();
                let pw = s.webdav_pass_entry.text().to_string();
                s.store.settings.webdav_pass = pw.clone();
                let po_dir = s.sync_po_entry.text().trim().to_string();
                if !po_dir.is_empty() { s.store.settings.android_po_dir = po_dir; }
                let kr_warn = if !pw.is_empty() && s.store.settings.use_keyring {
                    store_secret_in_keyring("webdav_pass", &pw).err()
                } else { None };
                s.store.save();
                if let Some(err) = kr_warn {
                    s.sync_status_lbl.set_text(&format!("Syncing WebDAV (session-only password; {})", err));
                } else {
                    s.sync_status_lbl.set_text("Syncing WebDAV in background...");
                }
                s.store.clone()
            };
            let (tx, rx) = async_channel::bounded::<(LibraryStore, Result<String, String>)>(1);
            std::thread::spawn(move || {
                let mut s_mut = store_snap;
                let res = sync_with_webdav(&mut s_mut);
                let _ = tx.send_blocking((s_mut, res));
            });
            let st_ui = Rc::clone(&st);
            glib::spawn_future_local(async move {
                if let Ok((synced, res)) = rx.recv().await {
                    match res {
                        Ok(m) => {
                            { let mut s = st_ui.borrow_mut(); s.store.merge_from(&synced); s.store.save(); s.sync_status_lbl.set_text(&m); }
                            refresh_shelf(&st_ui);
                        }
                        Err(e) => st_ui.borrow().sync_status_lbl.set_text(&e),
                    }
                }
            });
        });
    }
    {
        let st = Rc::clone(&state);
        let browse_btn_self = browse_dav_btn.clone();
        browse_dav_btn.connect_clicked(move |_| {
            let (url, user, pass) = {
                let s = st.borrow();
                s.sync_status_lbl.set_text("Listing WebDAV folder...");
                (s.webdav_url_entry.text().trim().to_string(), s.webdav_user_entry.text().trim().to_string(), s.webdav_pass_entry.text().to_string())
            };
            let (tx, rx) = async_channel::bounded::<Result<Vec<sync::WebDavItem>, String>>(1);
            let url_bg = url.clone();
            std::thread::spawn(move || {
                let _ = tx.send_blocking(webdav_propfind(&url_bg, &user, &pass));
            });
            let st_ui = Rc::clone(&st);
            let browse_ref = browse_btn_self.clone();
            glib::spawn_future_local(async move {
                let Ok(res) = rx.recv().await else { return; };
                let list = st_ui.borrow().webdav_list.clone();
                for c in list.children() { list.remove(&c); }
                match res {
                    Ok(items) => {
                        if items.is_empty() { list.add(&gtk::Label::new(Some("Folder is empty."))); }
                        for it in items {
                            let row_box = gtk::Box::new(gtk::Orientation::Horizontal, 8);
                            row_box.set_margin_start(6); row_box.set_margin_end(6);
                            row_box.set_margin_top(4); row_box.set_margin_bottom(4);
                            let lbl = gtk::Label::new(Some(&format!("{} {}", if it.is_dir { "📁" } else { "📄" }, it.name)));
                            lbl.set_xalign(0.0);
                            row_box.pack_start(&lbl, true, true, 0);
                            if it.is_dir {
                                let open_dir_btn = gtk::Button::with_label("Open");
                                let st_d = Rc::clone(&st_ui);
                                let base_u = url.clone();
                                let href_u = it.href.clone();
                                let name_u = it.name.clone();
                                let browse_again = browse_ref.clone();
                                open_dir_btn.connect_clicked(move |_| {
                                    let next_url = if href_u.starts_with("http://") || href_u.starts_with("https://") {
                                        href_u.clone()
                                    } else if href_u.starts_with('/') {
                                        let scheme_end = base_u.find("://").map(|i| i + 3).unwrap_or(0);
                                        let origin = base_u[scheme_end..].find('/').map(|j| &base_u[..scheme_end + j]).unwrap_or(base_u.as_str());
                                        format!("{}{}", origin, href_u)
                                    } else if !href_u.is_empty() {
                                        format!("{}/{}", base_u.trim_end_matches('/'), href_u.trim_start_matches('/'))
                                    } else {
                                        format!("{}/{}", base_u.trim_end_matches('/'), name_u)
                                    };
                                    st_d.borrow().webdav_url_entry.set_text(&next_url);
                                    browse_again.clicked();
                                });
                                row_box.pack_end(&open_dir_btn, false, false, 0);
                            }
                            list.add(&row_box);
                        }
                        st_ui.borrow().sync_status_lbl.set_text("PROPFIND folder listing loaded.");
                    }
                    Err(e) => { st_ui.borrow().sync_status_lbl.set_text(&e); }
                }
                list.show_all();
            });
        });
    }
    {
        let st = Rc::clone(&state);
        import_mrexpt_btn.connect_clicked(move |_| {
            let win = st.borrow().window.clone();
            let dlg = gtk::FileChooserDialog::with_buttons(
                Some("Import Android Moon+ Highlights (.mrexpt / .mrpro / mrbooks.db)"),
                Some(&win), gtk::FileChooserAction::Open,
                &[("Cancel", gtk::ResponseType::Cancel), ("Import", gtk::ResponseType::Accept)],
            );
            if dlg.run() == gtk::ResponseType::Accept {
                if let Some(p) = dlg.filename() {
                    let msg = match import_mrexpt_or_mrpro(&p, &mut st.borrow_mut().store) {
                        Ok(m) => m, Err(e) => e,
                    };
                    st.borrow().sync_status_lbl.set_text(&msg);
                    refresh_shelf(&st);
                }
            }
            dlg.close();
        });
    }
    {
        let st = Rc::clone(&state);
        browse_sync_folder_btn.connect_clicked(move |_| {
            let win = st.borrow().window.clone();
            let dlg = gtk::FileChooserDialog::with_buttons(
                Some("Select Cloud Sync Folder"), Some(&win), gtk::FileChooserAction::SelectFolder,
                &[("Cancel", gtk::ResponseType::Cancel), ("Select", gtk::ResponseType::Accept)],
            );
            if dlg.run() == gtk::ResponseType::Accept {
                if let Some(p) = dlg.filename() { st.borrow().sync_folder_entry.set_text(&p.to_string_lossy()); }
            }
            dlg.close();
        });
    }
    {
        let st = Rc::clone(&state);
        sync_folder_btn.connect_clicked(move |_| {
            let (folder, store_snap) = {
                let mut s = st.borrow_mut();
                let f = s.sync_folder_entry.text().trim().to_string();
                s.store.settings.sync_folder = f.clone();
                s.store.save();
                s.sync_status_lbl.set_text("Syncing folder in background...");
                (f, s.store.clone())
            };
            let (tx, rx) = async_channel::bounded::<(LibraryStore, Result<String, String>)>(1);
            std::thread::spawn(move || {
                let mut s_mut = store_snap;
                let res = sync_with_local_folder(Path::new(&folder), &mut s_mut);
                let _ = tx.send_blocking((s_mut, res));
            });
            let st_ui = Rc::clone(&st);
            glib::spawn_future_local(async move {
                if let Ok((synced, res)) = rx.recv().await {
                    match res {
                        Ok(m) => {
                            { let mut s = st_ui.borrow_mut(); s.store.merge_from(&synced); s.store.save(); s.sync_status_lbl.set_text(&m); }
                            refresh_shelf(&st_ui);
                        }
                        Err(e) => st_ui.borrow().sync_status_lbl.set_text(&e),
                    }
                }
            });
        });
    }
    {
        let st = Rc::clone(&state);
        export_backup_btn.connect_clicked(move |_| {
            let win = st.borrow().window.clone();
            let dlg = gtk::FileChooserDialog::with_buttons(Some("Export Full Backup"), Some(&win), gtk::FileChooserAction::Save, &[("Cancel", gtk::ResponseType::Cancel), ("Export", gtk::ResponseType::Accept)]);
            dlg.set_current_name("moon-reader-backup.tar.gz");
            if dlg.run() == gtk::ResponseType::Accept {
                if let Some(out) = dlg.filename() { st.borrow().sync_status_lbl.set_text(&export_full_backup(&out).unwrap_or_else(|e| e)); }
            }
            dlg.close();
        });
    }
    {
        let st = Rc::clone(&state);
        restore_backup_btn.connect_clicked(move |_| {
            let win = st.borrow().window.clone();
            let dlg = gtk::FileChooserDialog::with_buttons(Some("Restore Backup"), Some(&win), gtk::FileChooserAction::Open, &[("Cancel", gtk::ResponseType::Cancel), ("Restore", gtk::ResponseType::Accept)]);
            if dlg.run() == gtk::ResponseType::Accept {
                if let Some(inp) = dlg.filename() {
                    match restore_full_backup(&inp) {
                        Ok(msg) => { st.borrow_mut().store = LibraryStore::load(); apply_reader_styles(&st); refresh_shelf(&st); st.borrow().sync_status_lbl.set_text(&msg); }
                        Err(e) => st.borrow().sync_status_lbl.set_text(&e),
                    }
                }
            }
            dlg.close();
        });
    }

    // PDF Toolbar Handlers
    { let st = Rc::clone(&state); pdf_crop_chk.connect_toggled(move |b| { { let mut s = st.borrow_mut(); s.store.settings.pdf_auto_crop = b.is_active(); s.store.save(); } apply_live_settings(&st); }); }
    {
        let st = Rc::clone(&state);
        pdf_reflow_chk.connect_toggled(move |b| {
            let v = b.is_active();
            let pdf_p = { let mut s = st.borrow_mut(); s.store.settings.pdf_reflow = v; s.store.save(); s.active_pdf_path.clone() };
            if let Some(p) = pdf_p {
                let pw = st.borrow().current_pdf_password.clone();
                open_book_with_pw(&st, &p, pw);
            } else {
                reload_active_chapter(&st);
            }
        });
    }
    {
        let st = Rc::clone(&state);
        pdf_article_cols_combo.connect_changed(move |c| {
            let cols = c.active_id().and_then(|s| s.parse::<i32>().ok()).unwrap_or(0);
            {
                let mut s = st.borrow_mut();
                s.store.settings.pdf_article_cols = cols;
                s.store.save();
                s.native_pdf.set_article_cols(cols);
            }
            show_toast(&st, match cols {
                2 => "2-Column Article Zoom (click L/R to step columns)",
                3 => "3-Column Article Zoom (click L/R to step columns)",
                _ => "Full Page PDF View",
            });
        });
    }
    {
        let st = Rc::clone(&state);
        zoom_out_btn.connect_clicked(move |_| {
            let eng = { let mut s = st.borrow_mut(); s.image_zoom = (s.image_zoom - 0.16).clamp(0.45, 4.0); s.active_engine };
            if eng == ActiveEngine::NativePdf { st.borrow().native_pdf.adjust_zoom(-0.16); show_toast(&st, &format!("{}%", (st.borrow().native_pdf.get_zoom() * 100.0).round() as i32)); }
            else if eng == ActiveEngine::NativeImage { apply_live_settings(&st); }
            else { reload_active_chapter(&st); }
        });
    }
    {
        let st = Rc::clone(&state);
        zoom_in_btn.connect_clicked(move |_| {
            let eng = { let mut s = st.borrow_mut(); s.image_zoom = (s.image_zoom + 0.16).clamp(0.45, 4.0); s.active_engine };
            if eng == ActiveEngine::NativePdf { st.borrow().native_pdf.adjust_zoom(0.16); show_toast(&st, &format!("{}%", (st.borrow().native_pdf.get_zoom() * 100.0).round() as i32)); }
            else if eng == ActiveEngine::NativeImage { apply_live_settings(&st); }
            else { reload_active_chapter(&st); }
        });
    }
    {
        let st = Rc::clone(&state);
        pdf_tool_combo.connect_changed(move |c| {
            if let Some(id) = c.active_id() {
                let eng = {
                    let mut s = st.borrow_mut();
                    s.active_pdf_tool = id.to_string();
                    s.active_engine
                };
                if eng == ActiveEngine::NativePdf {
                    apply_live_settings(&st);
                }
            }
        });
    }
    {
        let st = Rc::clone(&state);
        ink_color_combo.connect_changed(move |c| {
            if let Some(id) = c.active_id() {
                let eng = {
                    let mut s = st.borrow_mut();
                    s.active_draw_color = id.to_string();
                    s.active_engine
                };
                if eng == ActiveEngine::NativePdf {
                    apply_live_settings(&st);
                }
            }
        });
    }
    {
        let st = Rc::clone(&state);
        ink_undo_btn.connect_clicked(move |_| {
            {
                let mut s = st.borrow_mut();
                let page = s.current_chapter;
                if let Some(ref bid) = s.current_book_id.clone() {
                    if let Some(b) = s.store.books.get_mut(bid) {
                        if let Some(p1) = b.pdf_shapes.iter().rposition(|k| k.page == page) { b.pdf_shapes.remove(p1); }
                        else if let Some(p2) = b.ink_strokes.iter().rposition(|k| k.page == page) { b.ink_strokes.remove(p2); }
                    }
                    s.store.save();
                }
            }
            refresh_overlays_on_active(&st);
        });
    }
    {
        let st = Rc::clone(&state);
        ink_clear_btn.connect_clicked(move |_| {
            let (win, page, has_any) = {
                let s = st.borrow();
                let pg = s.current_chapter;
                let any = s.current_book_id.as_ref().and_then(|bid| s.store.books.get(bid)).map(|b| {
                    b.ink_strokes.iter().any(|k| k.page == pg) || b.pdf_shapes.iter().any(|k| k.page == pg)
                }).unwrap_or(false);
                (s.window.clone(), pg, any)
            };
            if !has_any { return; }
            let dlg = gtk::MessageDialog::new(
                Some(&win), gtk::DialogFlags::MODAL, gtk::MessageType::Warning, gtk::ButtonsType::YesNo,
                "Clear all ink & shapes on this page?",
            );
            dlg.set_secondary_text(Some("This removes all freehand drawings, rectangles, arrows, stamps, and sticky notes on the current PDF page."));
            let resp = dlg.run();
            dlg.close();
            if resp != gtk::ResponseType::Yes { return; }
            {
                let mut s = st.borrow_mut();
                if let Some(ref bid) = s.current_book_id.clone() {
                    if let Some(b) = s.store.books.get_mut(bid) {
                        b.ink_strokes.retain(|k| k.page != page);
                        b.pdf_shapes.retain(|k| k.page != page);
                    }
                    s.store.save();
                }
            }
            refresh_overlays_on_active(&st);
        });
    }
    { let st = Rc::clone(&state); pdf_export_btn.connect_clicked(move |_| save_embedded_pdf_annotations(&st)); }

    // Reader & Selection Bar Handlers
    { let st = Rc::clone(&state); opds_go_btn.connect_clicked(move |_| load_opds_catalog(&st)); }
    { let st = Rc::clone(&state); opds_gutenberg_btn.connect_clicked(move |_| { st.borrow().opds_url_entry.set_text("https://m.gutenberg.org/ebooks.opds/"); load_opds_catalog(&st); }); }
    {
        let st = Rc::clone(&state);
        view_toggle_btn.connect_clicked(move |_| {
            { let mut s = st.borrow_mut(); s.store.settings.shelf_view = if s.store.settings.shelf_view == "Grid" { "List".to_string() } else { "Grid".to_string() }; s.store.save(); }
            refresh_shelf(&st);
        });
    }
    { let st = Rc::clone(&state); back_shelf_btn.connect_clicked(move |_| show_shelf(&st)); }
    {
        let st = Rc::clone(&state);
        toc_dock_btn.connect_clicked(move |_| {
            let mut s = st.borrow_mut();
            let next = !s.sidebar_nb.is_visible();
            s.sidebar_was_open = next;
            s.sidebar_nb.set_visible(next);
        });
    }
    {
        let st = Rc::clone(&state);
        let ob = options_btn.clone();
        aa_dock_btn.connect_clicked(move |_| {
            st.borrow().header.show();
            ob.set_active(!ob.is_active());
        });
    }
    {
        let st = Rc::clone(&state);
        mode_dock_btn.connect_clicked(move |_| {
            let pag = {
                let mut s = st.borrow_mut();
                s.store.settings.paginated = !s.store.settings.paginated;
                s.store.save();
                s.store.settings.paginated
            };
            apply_live_settings(&st);
            show_toast(&st, if pag { "Paginated Flip Mode" } else { "Continuous Scroll Mode" });
        });
    }
    {
        let st = Rc::clone(&state);
        undo_jump_btn.connect_clicked(move |_| {
            let back = {
                let mut s = st.borrow_mut();
                s.undo_jump_btn.hide();
                s.jump_back_page.take()
            };
            if let Some(pg) = back {
                load_chapter(&st, pg, false, "");
            }
        });
    }
    { let st = Rc::clone(&state); add_btn.connect_clicked(move |_| open_book_dialog(&st)); }
    { let st = Rc::clone(&state); import_folder_btn.connect_clicked(move |_| import_folder_dialog(&st)); }
    { let st = Rc::clone(&state); state.borrow().shelf_search.connect_search_changed(move |_| refresh_shelf(&st)); }
    { let st = Rc::clone(&state); fullscreen_btn.connect_clicked(move |_| toggle_fullscreen(&st)); }
    { let st = Rc::clone(&state); bookmark_btn.connect_clicked(move |_| add_bookmark(&st)); }
    {
        let st = Rc::clone(&state);
        find_toggle.connect_toggled(move |btn| {
            let s = st.borrow(); s.search_bar.set_search_mode(btn.is_active());
            if btn.is_active() { s.find_entry.grab_focus(); }
        });
    }
    { let st = Rc::clone(&state); find_next_btn.connect_clicked(move |_| find_next_in_book(&st)); }
    { let st = Rc::clone(&state); state.borrow().find_entry.connect_activate(move |_| find_next_in_book(&st)); }
    {
        let st = Rc::clone(&state);
        clear_find_btn.connect_clicked(move |_| {
            let mut s = st.borrow_mut();
            s.search_term.clear();
            s.find_entry.set_text("");
            s.native_pdf.clear_search();
            s.native_reflow.set_search_term("");
        });
    }
    { let st = Rc::clone(&state); prev_page_btn.connect_clicked(move |_| step_page(&st, -1)); }
    { let st = Rc::clone(&state); next_page_btn.connect_clicked(move |_| step_page(&st, 1)); }
    { let st = Rc::clone(&state); prev_chap_btn.connect_clicked(move |_| { let cur = st.borrow().current_chapter; if cur > 0 { load_chapter(&st, cur - 1, false, ""); } }); }
    { let st = Rc::clone(&state); next_chap_btn.connect_clicked(move |_| { let (cur, tot) = { let s = st.borrow(); (s.current_chapter, s.chapters.len()) }; if cur + 1 < tot { load_chapter(&st, cur + 1, false, ""); } }); }
    {
        let st = Rc::clone(&state);
        state.borrow().scrubber.connect_value_changed(move |sc| {
            let (updating, tot) = { let s = st.borrow(); (s.updating_scrubber, s.chapters.len()) };
            if updating || tot <= 1 { return; }
            load_chapter(&st, ((sc.value() - 1.0).round() as usize).min(tot - 1), false, "");
        });
    }
    {
        let st = Rc::clone(&state);
        state.borrow().day_night_btn.clone().connect_clicked(move |_| {
            let next_theme = {
                let mut s = st.borrow_mut();
                let is_night = matches!(s.store.settings.theme.as_str(), "Nordic Slate" | "Twilight" | "Chocolate" | "AMOLED Night" | "High Contrast");
                let nt = if is_night { "Warm Sepia" } else { "AMOLED Night" };
                s.store.settings.theme = nt.to_string();
                s.store.save();
                nt.to_string()
            };
            apply_reader_styles(&st);
            apply_live_settings(&st);
            show_toast(&st, &next_theme);
        });
    }

    { let st = Rc::clone(&state); hl_yellow_btn.connect_clicked(move |_| add_highlight(&st, "yellow", false)); }
    { let st = Rc::clone(&state); hl_green_btn.connect_clicked(move |_| add_highlight(&st, "green", false)); }
    { let st = Rc::clone(&state); hl_blue_btn.connect_clicked(move |_| add_highlight(&st, "blue", false)); }
    { let st = Rc::clone(&state); hl_pink_btn.connect_clicked(move |_| add_highlight(&st, "pink", false)); }
    { let st = Rc::clone(&state); hl_copy_btn.connect_clicked(move |_| copy_selection_to_clipboard(&st)); }
    { let st = Rc::clone(&state); hl_note_btn.connect_clicked(move |_| open_inline_note_bubble(&st)); }
    { let st = Rc::clone(&state); info_close_btn.connect_clicked(move |_| st.borrow().info_popover.popdown()); }
    { let st = Rc::clone(&state); info_note_cancel_btn.connect_clicked(move |_| st.borrow().info_popover.popdown()); }
    { let st = Rc::clone(&state); info_note_save_btn.connect_clicked(move |_| save_inline_note_bubble(&st)); }
    { let st = Rc::clone(&state); info_note_entry.connect_activate(move |_| save_inline_note_bubble(&st)); }
    { let st = Rc::clone(&state); info_ai_cfg_btn.connect_clicked(move |_| { st.borrow().info_popover.popdown(); open_ai_providers_dialog(&st); }); }
    { let st = Rc::clone(&state); hl_speak_btn.connect_clicked(move |_| { st.borrow().hl_popover.popdown(); toggle_tts(&st); }); }
    { let st = Rc::clone(&state); quote_card_btn.connect_clicked(move |_| { st.borrow().hl_popover.popdown(); create_quote_card_from_selection(&st); }); }
    { let st = Rc::clone(&state); dict_btn.connect_clicked(move |_| { st.borrow().hl_popover.popdown(); lookup_selected_word(&st); }); }
    { let st = Rc::clone(&state); translate_btn.connect_clicked(move |_| { st.borrow().hl_popover.popdown(); translate_selected_text(&st); }); }
    { let st = Rc::clone(&state); ai_dict_btn.connect_clicked(move |_| { st.borrow().hl_popover.popdown(); ask_ai_on_selection(&st); }); }
    { let st = Rc::clone(&state); hl_close_btn.connect_clicked(move |_| dismiss_selection_popup(&st)); }
    { let st = Rc::clone(&state); export_notes_btn.connect_clicked(move |_| export_notes_dialog(&st)); }
    { let st = Rc::clone(&state); export_mrexpt_btn.connect_clicked(move |_| export_mrexpt_dialog(&st)); }

    {
        let st = Rc::clone(&state);
        state.borrow().toc_view.connect_row_activated(move |tv, path, _| {
            if let Some(model) = tv.model() {
                if let Some(iter) = model.iter(path) {
                    let chap = model.value(&iter, 1).get::<u32>().unwrap_or(0) as usize;
                    let anchor = model.value(&iter, 2).get::<String>().unwrap_or_default();
                    load_chapter(&st, chap, false, &anchor);
                }
            }
        });
    }
    { let st = Rc::clone(&state); state.borrow().bm_list.connect_row_activated(move |_, row| { jump_to_bookmark(&st, row.index() as usize); }); }
    { let st = Rc::clone(&state); state.borrow().hl_list.connect_row_activated(move |_, row| { jump_to_highlight(&st, row.index() as usize); }); }

    { let st = Rc::clone(&state); state.borrow().tts_btn.clone().connect_clicked(move |_| toggle_tts(&st)); }
    { let st = Rc::clone(&state); state.borrow().tts_pause_btn.clone().connect_clicked(move |_| toggle_pause_tts(&st)); }
    { let st = Rc::clone(&state); state.borrow().autoscroll_btn.clone().connect_toggled(move |btn| toggle_autoscroll(&st, btn.is_active())); }
    { let st = Rc::clone(&state); window.connect_key_press_event(move |_, ev| handle_key_press(&st, ev)); }
    {
        let st = Rc::clone(&state);
        window.connect_delete_event(move |_, _| {
            stop_tts(&st);
            stop_autoscroll(&st);
            flush_pending_save(&st);
            st.borrow().store.save();
            glib::Propagation::Proceed
        });
    }

    // Background disk cache prune (80 MB cap, keeps covers intact)
    std::thread::spawn(|| {
        prune_old_cache(80 * 1024 * 1024, None);
    });

    {
        let st = Rc::clone(&state);
        glib::timeout_add_seconds_local(15, move || {
            let (in_reader, show_rest) = {
                let mut s = st.borrow_mut();
                if s.root_stack.visible_child_name().as_deref() == Some("reader") {
                    s.clock_label.set_text(&current_clock_string());
                    s.store.reading_seconds += 15;
                    s.session_reading_secs += 15;
                    let mins = s.store.settings.rest_reminder_mins;
                    (true, mins > 0 && s.session_reading_secs >= mins * 60)
                } else { (false, false) }
            };
            if in_reader {
                schedule_save(&st);
                update_custom_status_bar(&st);
            }
            if show_rest { st.borrow_mut().session_reading_secs = 0; show_rest_reminder(&st); }
            glib::ControlFlow::Continue
        });
    }

    window.show_all();
    state.borrow().hl_popover.popdown();
    state.borrow().pdf_bar.hide();
    if !state.borrow().store.settings.show_status_bar { state.borrow().status_bar.hide(); }

    if let Some(path) = initial_file {
        if path.exists() { open_book_path(&state, &path); }
    }
}

fn schedule_save(state: &Rc<RefCell<AppState>>) {
    let mut s = state.borrow_mut();
    if s.save_timer.is_some() { return; }
    let st = Rc::clone(state);
    let id = glib::timeout_add_local(std::time::Duration::from_millis(2500), move || {
        {
            let mut s_inner = st.borrow_mut();
            s_inner.save_timer = None;
            s_inner.store.save();
        }
        glib::ControlFlow::Break
    });
    s.save_timer = Some(id);
}

fn flush_pending_save(state: &Rc<RefCell<AppState>>) {
    let mut s = state.borrow_mut();
    if let Some(id) = s.save_timer.take() {
        id.remove();
        s.store.save();
    }
}

fn evict_distant_pdf_pages(chapters: &mut [BookChapter], center_idx: usize, keep_radius: usize) {
    for (i, ch) in chapters.iter_mut().enumerate() {
        if i.abs_diff(center_idx) > keep_radius {
            if let ChapterContent::PdfPage(p) = &mut ch.content {
                if p.loaded || p.reflow_loaded {
                    p.loaded = false;
                    p.reflow_loaded = false;
                    p.spans.clear();
                    p.spans.shrink_to_fit();
                    p.links.clear();
                    p.links.shrink_to_fit();
                    p.plain_text.clear();
                    p.plain_text.shrink_to_fit();
                    p.reflow_html.clear();
                    p.reflow_html.shrink_to_fit();
                }
            }
        }
    }
}

fn current_clock_string() -> String {
    glib::DateTime::now_local().and_then(|dt| dt.format("%H:%M")).map(|s| s.to_string()).unwrap_or_else(|_| "00:00".to_string())
}

fn update_custom_status_bar(state: &Rc<RefCell<AppState>>) {
    let s = state.borrow();
    let cfg = &s.store.settings;
    let mut parts: Vec<String> = Vec::new();
    let book_opt = s.current_book_id.as_ref().and_then(|id| s.store.books.get(id));

    if cfg.status_show_title {
        if let Some(b) = book_opt { parts.push(b.title.chars().take(24).collect()); }
    }
    if cfg.status_show_chapter {
        if let Some(c) = s.chapters.get(s.current_chapter) { parts.push(c.title.chars().take(26).collect()); }
    }
    if cfg.status_show_page { parts.push(format!("p.{}/{}", s.current_page, s.total_pages)); }
    if cfg.status_show_pct {
        if let Some(b) = book_opt { parts.push(format!("{}%", b.progress_pct)); }
    }
    if cfg.status_show_eta {
        if let Some(b) = book_opt {
            let rem_pct = (100u8).saturating_sub(b.progress_pct) as f64;
            let mins_done = (s.session_reading_secs as f64 / 60.0).max(1.0);
            let pages_per_min = (s.store.pages_turned.max(1) as f64 / mins_done).clamp(0.4, 4.0);
            let est_mins = ((rem_pct * 0.6) / pages_per_min).round() as u32;
            parts.push(format!("~{}m left", est_mins));
        }
    }
    if cfg.status_show_battery {
        if let Some(bat) = read_system_battery_label() { parts.push(bat); }
    }
    s.status_label.set_text(&parts.join(" · "));
    s.clock_label.set_visible(cfg.status_show_time);
}

fn show_toast(state: &Rc<RefCell<AppState>>, msg: &str) {
    let mut s = state.borrow_mut();
    if let Some(id) = s.toast_timer.take() { id.remove(); }
    s.toast_lbl.set_text(msg);
    s.toast_lbl.show();
    let st = Rc::clone(state);
    let id = glib::timeout_add_local(std::time::Duration::from_millis(2600), move || {
        let mut si = st.borrow_mut();
        si.toast_timer = None;
        si.toast_lbl.hide();
        glib::ControlFlow::Break
    });
    s.toast_timer = Some(id);
}

fn refresh_overlays_on_active(state: &Rc<RefCell<AppState>>) {
    let eng = state.borrow().active_engine;
    if eng == ActiveEngine::NativePdf {
        let s = state.borrow();
        if let Some(ref bid) = s.current_book_id {
            if let Some(b) = s.store.books.get(bid) {
                s.native_pdf.set_overlays(b.highlights.clone(), b.ink_strokes.clone(), b.pdf_shapes.clone());
            }
        }
    } else if eng == ActiveEngine::NativeReflow {
        let s = state.borrow();
        if let Some(ref bid) = s.current_book_id {
            if let Some(b) = s.store.books.get(bid) {
                s.native_reflow.set_highlights(b.highlights.clone());
            }
        }
    }
}

fn apply_live_settings(state: &Rc<RefCell<AppState>>) {
    let s = state.borrow();
    match s.active_engine {
        ActiveEngine::NativePdf => {
            s.native_pdf.apply_settings(&s.store.settings, s.image_zoom, &s.active_pdf_tool, &s.active_draw_color);
        }
        ActiveEngine::NativeReflow => {
            s.native_reflow.apply_settings(&s.store.settings);
        }
        ActiveEngine::NativeImage => {
            s.native_image.apply_settings(&s.store.settings, s.image_zoom);
        }
        ActiveEngine::None => {}
    }
}

fn toggle_reader_hud(state: &Rc<RefCell<AppState>>) {
    let mut s = state.borrow_mut();
    s.hud_visible = !s.hud_visible;
    s.bottom_dock.set_visible(s.hud_visible);
    s.header.set_visible(s.hud_visible);
    if s.hud_visible {
        if s.sidebar_was_open {
            s.sidebar_nb.show();
        }
        if s.active_engine == ActiveEngine::NativePdf || matches!(s.chapters.get(s.current_chapter).map(|c| &c.content), Some(ChapterContent::PdfPage(_))) {
            s.pdf_bar.show();
        }
    } else {
        s.sidebar_was_open = s.sidebar_nb.is_visible();
        s.sidebar_nb.hide();
        s.pdf_bar.hide();
    }
}

fn show_rest_reminder(state: &Rc<RefCell<AppState>>) {
    let win = state.borrow().window.clone();
    let dlg = gtk::MessageDialog::new(Some(&win), gtk::DialogFlags::MODAL, gtk::MessageType::Info, gtk::ButtonsType::Ok, "Eye-Care Rest Reminder");
    dlg.set_secondary_text(Some("Look away at a distant object for 20 seconds to rest your eyes."));
    dlg.run();
    dlg.close();
}

// =========================================================================
// VISUAL OPTIONS POPOVER (THEMES, TEXTURES, CUSTOM FONTS, STATUS BAR WIDGETS)
// =========================================================================
fn build_visual_options_popover(state: &Rc<RefCell<AppState>>) -> gtk::Popover {
    let pop = gtk::Popover::new(gtk::Widget::NONE);
    let scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    scroll.set_min_content_width(380);
    scroll.set_min_content_height(520);

    let grid = gtk::Grid::new();
    grid.set_column_spacing(12); grid.set_row_spacing(8); grid.set_border_width(14);
    let settings = state.borrow().store.settings.clone();
    let mut row = 0;

    grid.attach(&gtk::Label::new(Some("Bookshelf Style")), 0, row, 1, 1);
    let shelf_combo = gtk::ComboBoxText::new();
    for sh in ["Wooden", "Clean Light", "Dark Slate"] { shelf_combo.append(Some(sh), sh); }
    shelf_combo.set_active_id(Some(&settings.shelf_style));
    { let st = Rc::clone(state); shelf_combo.connect_changed(move |c| { if let Some(id) = c.active_id() { { let mut s = st.borrow_mut(); s.store.settings.shelf_style = id.to_string(); s.store.save(); } apply_reader_styles(&st); } }); }
    grid.attach(&shelf_combo, 1, row, 1, 1);

    row += 1;
    grid.attach(&gtk::Label::new(Some("Reader Theme (13 Presets)")), 0, row, 1, 1);
    let theme_combo = gtk::ComboBoxText::new();
    for t in THEMES { theme_combo.append(Some(t.name), t.name); }
    theme_combo.set_active_id(Some(&settings.theme));
    { let st = Rc::clone(state); theme_combo.connect_changed(move |c| { if let Some(id) = c.active_id() { { let mut s = st.borrow_mut(); s.store.settings.theme = id.to_string(); s.store.save(); } apply_reader_styles(&st); apply_live_settings(&st); } }); }
    grid.attach(&theme_combo, 1, row, 1, 1);

    row += 1;
    grid.attach(&gtk::Label::new(Some("Page Background Texture")), 0, row, 1, 1);
    let tex_combo = gtk::ComboBoxText::new();
    for tx in ["None", "Old Parchment", "Warm Leather", "Light Wood Grain", "Starry Night", "Custom Image"] { tex_combo.append(Some(tx), tx); }
    tex_combo.set_active_id(Some(&settings.bg_texture));
    { let st = Rc::clone(state); tex_combo.connect_changed(move |c| { if let Some(id) = c.active_id() { { let mut s = st.borrow_mut(); s.store.settings.bg_texture = id.to_string(); s.store.save(); } apply_live_settings(&st); } }); }
    grid.attach(&tex_combo, 1, row, 1, 1);

    row += 1;
    grid.attach(&gtk::Label::new(Some("Custom Bg Image & Opacity %")), 0, row, 1, 1);
    let tex_row = gtk::Box::new(gtk::Orientation::Horizontal, 4);
    let pick_bg_btn = gtk::Button::with_label("Pick Image");
    {
        let st = Rc::clone(state); let tc = tex_combo.clone();
        pick_bg_btn.connect_clicked(move |_| {
            let win = st.borrow().window.clone();
            let dlg = gtk::FileChooserDialog::with_buttons(Some("Select Background Image"), Some(&win), gtk::FileChooserAction::Open, &[("Cancel", gtk::ResponseType::Cancel), ("Use", gtk::ResponseType::Accept)]);
            if dlg.run() == gtk::ResponseType::Accept {
                if let Some(p) = dlg.filename() {
                    { let mut s = st.borrow_mut(); s.store.settings.custom_bg_image = p.to_string_lossy().to_string(); s.store.settings.bg_texture = "Custom Image".to_string(); s.store.save(); }
                    tc.set_active_id(Some("Custom Image"));
                    apply_live_settings(&st);
                }
            }
            dlg.close();
        });
    }
    let tex_op_sp = gtk::SpinButton::with_range(5.0, 85.0, 5.0);
    tex_op_sp.set_value(settings.texture_opacity as f64);
    { let st = Rc::clone(state); tex_op_sp.connect_value_changed(move |sp| { { let mut s = st.borrow_mut(); s.store.settings.texture_opacity = sp.value() as i32; s.store.save(); } apply_live_settings(&st); }); }
    tex_row.pack_start(&pick_bg_btn, false, false, 0);
    tex_row.pack_start(&tex_op_sp, true, true, 0);
    grid.attach(&tex_row, 1, row, 1, 1);

    row += 1;
    grid.attach(&gtk::Label::new(Some("Custom Bg / Text Hex")), 0, row, 1, 1);
    let custom_box = gtk::Box::new(gtk::Orientation::Horizontal, 4);
    let bg_entry = gtk::Entry::new(); bg_entry.set_width_chars(8); bg_entry.set_text(&settings.custom_bg);
    let fg_entry = gtk::Entry::new(); fg_entry.set_width_chars(8); fg_entry.set_text(&settings.custom_fg);
    let apply_custom_btn = gtk::Button::with_label("Use");
    {
        let st = Rc::clone(state); let bg_e = bg_entry.clone(); let fg_e = fg_entry.clone(); let tc = theme_combo.clone();
        apply_custom_btn.connect_clicked(move |_| {
            { let mut s = st.borrow_mut(); s.store.settings.custom_bg = bg_e.text().trim().to_string(); s.store.settings.custom_fg = fg_e.text().trim().to_string(); s.store.settings.theme = "Custom".to_string(); s.store.save(); }
            tc.set_active_id(Some("Custom")); apply_reader_styles(&st); apply_live_settings(&st);
        });
    }
    custom_box.pack_start(&bg_entry, true, true, 0); custom_box.pack_start(&fg_entry, true, true, 0); custom_box.pack_start(&apply_custom_btn, false, false, 0);
    grid.attach(&custom_box, 1, row, 1, 1);

    row += 1;
    grid.attach(&gtk::Label::new(Some("Blue Light / Brightness %")), 0, row, 1, 1);
    let eye_box = gtk::Box::new(gtk::Orientation::Horizontal, 4);
    let bl_sp = gtk::SpinButton::with_range(0.0, 75.0, 5.0); bl_sp.set_value(settings.blue_light_filter as f64);
    let bright_sp = gtk::SpinButton::with_range(35.0, 100.0, 5.0); bright_sp.set_value(settings.brightness as f64);
    { let st = Rc::clone(state); bl_sp.connect_value_changed(move |sp| { { let mut s = st.borrow_mut(); s.store.settings.blue_light_filter = sp.value() as i32; s.store.save(); } apply_reader_styles(&st); apply_live_settings(&st); }); }
    { let st = Rc::clone(state); bright_sp.connect_value_changed(move |sp| { { let mut s = st.borrow_mut(); s.store.settings.brightness = sp.value() as i32; s.store.save(); } apply_reader_styles(&st); apply_live_settings(&st); }); }
    eye_box.pack_start(&bl_sp, true, true, 0); eye_box.pack_start(&bright_sp, true, true, 0);
    grid.attach(&eye_box, 1, row, 1, 1);

    row += 1;
    grid.attach(&gtk::Label::new(Some("Font Family / Custom .ttf")), 0, row, 1, 1);
    let fbox = gtk::Box::new(gtk::Orientation::Horizontal, 4);
    let font_combo = gtk::ComboBoxText::new();
    for f in ["Serif", "Sans", "Georgia", "Liberation Serif", "Ubuntu", "Monospace"] { font_combo.append(Some(f), f); }
    font_combo.set_active_id(Some(&settings.font_family));
    { let st = Rc::clone(state); font_combo.connect_changed(move |c| { if let Some(id) = c.active_id() { { let mut s = st.borrow_mut(); s.store.settings.font_family = id.to_string(); s.store.settings.custom_font_path.clear(); s.store.save(); } apply_live_settings(&st); } }); }
    let pick_font_btn = gtk::Button::with_label("TTF/OTF");
    {
        let st = Rc::clone(state);
        pick_font_btn.connect_clicked(move |_| {
            let win = st.borrow().window.clone();
            let dlg = gtk::FileChooserDialog::with_buttons(Some("Select TTF/OTF Font"), Some(&win), gtk::FileChooserAction::Open, &[("Reset", gtk::ResponseType::Reject), ("Cancel", gtk::ResponseType::Cancel), ("Use", gtk::ResponseType::Accept)]);
            let r = dlg.run();
            if r == gtk::ResponseType::Accept {
                if let Some(p) = dlg.filename() { { let mut s = st.borrow_mut(); s.store.settings.custom_font_path = p.to_string_lossy().to_string(); s.store.save(); } apply_live_settings(&st); }
            } else if r == gtk::ResponseType::Reject {
                { let mut s = st.borrow_mut(); s.store.settings.custom_font_path.clear(); s.store.save(); } apply_live_settings(&st);
            }
            dlg.close();
        });
    }
    fbox.pack_start(&font_combo, true, true, 0); fbox.pack_start(&pick_font_btn, false, false, 0);
    grid.attach(&fbox, 1, row, 1, 1);

    row += 1;
    grid.attach(&gtk::Label::new(Some("Size / Line Space / Margin")), 0, row, 1, 1);
    let typo_box = gtk::Box::new(gtk::Orientation::Horizontal, 4);
    let fsize = gtk::SpinButton::with_range(12.0, 38.0, 1.0); fsize.set_value(settings.font_size as f64);
    let lspace = gtk::SpinButton::with_range(0.0, 24.0, 2.0); lspace.set_value(settings.line_spacing as f64);
    let margin_sp = gtk::SpinButton::with_range(16.0, 160.0, 4.0); margin_sp.set_value(settings.margin_px as f64);
    { let st = Rc::clone(state); fsize.connect_value_changed(move |sp| { { let mut s = st.borrow_mut(); s.store.settings.font_size = sp.value() as i32; s.store.save(); } apply_live_settings(&st); }); }
    { let st = Rc::clone(state); lspace.connect_value_changed(move |sp| { { let mut s = st.borrow_mut(); s.store.settings.line_spacing = sp.value() as i32; s.store.save(); } apply_live_settings(&st); }); }
    { let st = Rc::clone(state); margin_sp.connect_value_changed(move |sp| { { let mut s = st.borrow_mut(); s.store.settings.margin_px = sp.value() as i32; s.store.save(); } apply_live_settings(&st); }); }
    typo_box.pack_start(&fsize, true, true, 0); typo_box.pack_start(&lspace, true, true, 0); typo_box.pack_start(&margin_sp, true, true, 0);
    grid.attach(&typo_box, 1, row, 1, 1);

    row += 1;
    grid.attach(&gtk::Label::new(Some("Alignment & Animation")), 0, row, 1, 1);
    let aa_box = gtk::Box::new(gtk::Orientation::Horizontal, 4);
    let just_combo = gtk::ComboBoxText::new();
    just_combo.append(Some("justify"), "Justify"); just_combo.append(Some("left"), "Left");
    just_combo.set_active_id(Some(if settings.justify == "left" { "left" } else { "justify" }));
    let anim_combo = gtk::ComboBoxText::new();
    for a in ["Slide", "Fade", "Instant"] { anim_combo.append(Some(a), a); }
    anim_combo.set_active_id(Some(&settings.page_anim));
    { let st = Rc::clone(state); just_combo.connect_changed(move |c| { if let Some(id) = c.active_id() { { let mut s = st.borrow_mut(); s.store.settings.justify = id.to_string(); s.store.save(); } apply_live_settings(&st); } }); }
    { let st = Rc::clone(state); anim_combo.connect_changed(move |c| { if let Some(id) = c.active_id() { { let mut s = st.borrow_mut(); s.store.settings.page_anim = id.to_string(); s.store.save(); } apply_live_settings(&st); } }); }
    aa_box.pack_start(&just_combo, true, true, 0); aa_box.pack_start(&anim_combo, true, true, 0);
    grid.attach(&aa_box, 1, row, 1, 1);

    row += 1;
    grid.attach(&gtk::Label::new(Some("TTS Sleep (mins) / Rate")), 0, row, 1, 1);
    let tts_box = gtk::Box::new(gtk::Orientation::Horizontal, 4);
    let sleep_sp = gtk::SpinButton::with_range(0.0, 180.0, 15.0); sleep_sp.set_value(settings.tts_sleep_mins as f64);
    let tts_r = gtk::SpinButton::with_range(-50.0, 50.0, 10.0); tts_r.set_value(settings.tts_rate as f64);
    { let st = Rc::clone(state); sleep_sp.connect_value_changed(move |sp| { { let mut s = st.borrow_mut(); s.store.settings.tts_sleep_mins = sp.value() as i32; } schedule_save(&st); }); }
    { let st = Rc::clone(state); tts_r.connect_value_changed(move |sp| { { let mut s = st.borrow_mut(); s.store.settings.tts_rate = sp.value() as i32; } schedule_save(&st); }); }
    tts_box.pack_start(&sleep_sp, true, true, 0); tts_box.pack_start(&tts_r, true, true, 0);
    grid.attach(&tts_box, 1, row, 1, 1);

    row += 1;
    grid.attach(&gtk::Label::new(Some("Translate Lang / Rest (m)")), 0, row, 1, 1);
    let tr_box = gtk::Box::new(gtk::Orientation::Horizontal, 4);
    let lang_e = gtk::Entry::new(); lang_e.set_width_chars(5); lang_e.set_text(&settings.translate_lang);
    { let st = Rc::clone(state); lang_e.connect_changed(move |e| { { let mut s = st.borrow_mut(); s.store.settings.translate_lang = e.text().trim().to_string(); } schedule_save(&st); }); }
    let rest_sp = gtk::SpinButton::with_range(0.0, 120.0, 15.0); rest_sp.set_value(settings.rest_reminder_mins as f64);
    { let st = Rc::clone(state); rest_sp.connect_value_changed(move |sp| { { let mut s = st.borrow_mut(); s.store.settings.rest_reminder_mins = sp.value() as i32; } schedule_save(&st); }); }
    tr_box.pack_start(&lang_e, true, true, 0); tr_box.pack_start(&rest_sp, true, true, 0);
    grid.attach(&tr_box, 1, row, 1, 1);

    let add_chk = |row: &mut i32, label: &str, init: bool, on_toggle: Box<dyn Fn(bool) + 'static>| {
        *row += 1;
        let chk = gtk::CheckButton::with_label(label);
        chk.set_active(init);
        chk.connect_toggled(move |b| on_toggle(b.is_active()));
        grid.attach(&chk, 0, *row, 2, 1);
    };

    { let st = Rc::clone(state); add_chk(&mut row, "Use Embedded Publisher CSS Fonts", settings.use_publisher_fonts, Box::new(move |v| { { let mut s = st.borrow_mut(); s.store.settings.use_publisher_fonts = v; s.store.save(); } apply_live_settings(&st); })); }
    { let st = Rc::clone(state); add_chk(&mut row, "Paginated Mode (off = Continuous Scroll)", settings.paginated, Box::new(move |v| { { let mut s = st.borrow_mut(); s.store.settings.paginated = v; s.store.save(); } apply_live_settings(&st); })); }
    { let st = Rc::clone(state); add_chk(&mut row, "Two-Page Open Book Spread", settings.dual_page, Box::new(move |v| { { let mut s = st.borrow_mut(); s.store.settings.dual_page = v; s.store.save(); } apply_live_settings(&st); })); }
    { let st = Rc::clone(state); add_chk(&mut row, "Book Drop-Caps & First-Line Indent", settings.drop_caps, Box::new(move |v| { { let mut s = st.borrow_mut(); s.store.settings.drop_caps = v; s.store.save(); } apply_live_settings(&st); })); }
    { let st = Rc::clone(state); add_chk(&mut row, "Reading Ruler Spotlight", settings.reading_ruler, Box::new(move |v| { { let mut s = st.borrow_mut(); s.store.settings.reading_ruler = v; s.store.save(); } apply_live_settings(&st); })); }
    { let st = Rc::clone(state); add_chk(&mut row, "De-hyphenate PDF Line Ends (Reflow)", settings.pdf_dehyphenate, Box::new(move |v| { { let mut s = st.borrow_mut(); s.store.settings.pdf_dehyphenate = v; s.store.save(); } reload_active_chapter(&st); })); }
    { let st = Rc::clone(state); add_chk(&mut row, "Enable Online Translate (Google Translate API)", settings.enable_translate, Box::new(move |v| { let mut s = st.borrow_mut(); s.store.settings.enable_translate = v; s.store.save(); })); }
    { let st = Rc::clone(state); add_chk(&mut row, "Enable AI Dictionary (Configured Endpoint)", settings.enable_ai, Box::new(move |v| { let mut s = st.borrow_mut(); s.store.settings.enable_ai = v; s.store.save(); })); }
    { let st = Rc::clone(state); add_chk(&mut row, "Status: Show Mini Bar", settings.show_status_bar, Box::new(move |v| { let mut s = st.borrow_mut(); s.status_bar.set_visible(v); s.store.settings.show_status_bar = v; s.store.save(); })); }
    { let st = Rc::clone(state); add_chk(&mut row, "Status Widget: Title + Chapter", settings.status_show_title, Box::new(move |v| { { let mut s = st.borrow_mut(); s.store.settings.status_show_title = v; s.store.save(); } update_custom_status_bar(&st); })); }
    { let st = Rc::clone(state); add_chk(&mut row, "Status Widget: Battery % + ETA", settings.status_show_battery, Box::new(move |v| { { let mut s = st.borrow_mut(); s.store.settings.status_show_battery = v; s.store.settings.status_show_eta = v; s.store.save(); } update_custom_status_bar(&st); })); }

    row += 1;
    let zones_btn = gtk::Button::with_label("Customize 9-Zone Tap Map…");
    {
        let st = Rc::clone(state);
        zones_btn.connect_clicked(move |_| open_tap_zones_dialog(&st));
    }
    grid.attach(&zones_btn, 0, row, 2, 1);

    scroll.add(&grid);
    scroll.show_all();
    pop.add(&scroll);
    pop
}

fn dispatch_tap_zone(state: &Rc<RefCell<AppState>>, zone: usize) {
    let was_pop = {
        let mut s = state.borrow_mut();
        if s.info_popover.is_visible() || s.hl_popover.is_visible() {
            s.info_popover.popdown();
            s.hl_popover.popdown();
            s.pending_sel = None;
            true
        } else {
            false
        }
    };
    if was_pop { return; }
    let action = {
        let s = state.borrow();
        s.store.settings.tap_zones.get(zone).cloned().unwrap_or_else(|| "toggle_hud".to_string())
    };
    match action.as_str() {
        "prev_page" => step_page(state, -1),
        "next_page" => step_page(state, 1),
        "toggle_hud" => toggle_reader_hud(state),
        "bookmark" => add_bookmark(state),
        "toggle_night" => { state.borrow().day_night_btn.clicked(); }
        "toggle_tts" => toggle_tts(state),
        "open_toc" => {
            let mut s = state.borrow_mut();
            let next = !s.sidebar_nb.is_visible();
            s.sidebar_was_open = next;
            s.sidebar_nb.set_visible(next);
            if next { s.sidebar_nb.set_current_page(Some(0)); }
        }
        "open_aa" => {
            let s = state.borrow();
            s.header.show();
            s.options_btn.set_active(true);
        }
        _ => {}
    }
}

fn open_tap_zones_dialog(state: &Rc<RefCell<AppState>>) {
    let (win, init_zones) = {
        let s = state.borrow();
        let mut z = s.store.settings.tap_zones.clone();
        while z.len() < 9 { z.push("toggle_hud".to_string()); }
        (s.window.clone(), z)
    };
    let dlg = gtk::Dialog::with_buttons(
        Some("Customize 9-Zone Tap Actions"),
        Some(&win),
        gtk::DialogFlags::MODAL,
        &[("Reset Default", gtk::ResponseType::Reject), ("Cancel", gtk::ResponseType::Cancel), ("Save", gtk::ResponseType::Ok)],
    );
    dlg.set_default_size(560, 300);
    let area = dlg.content_area();
    area.set_border_width(14);
    let hint = gtk::Label::new(Some("Assign a reader action to each cell of the 3×3 tap grid (Top/Middle/Bottom × Left/Center/Right):"));
    hint.set_xalign(0.0);
    hint.set_line_wrap(true);
    area.pack_start(&hint, false, false, 6);

    let g = gtk::Grid::new();
    g.set_row_spacing(8);
    g.set_column_spacing(8);
    g.set_column_homogeneous(true);
    let options = [
        ("prev_page", "Previous Page"),
        ("next_page", "Next Page"),
        ("toggle_hud", "Show/Hide Toolbar"),
        ("bookmark", "Add Bookmark"),
        ("toggle_night", "Day / Night"),
        ("toggle_tts", "Start/Stop TTS"),
        ("open_toc", "Toggle TOC"),
        ("open_aa", "Open Aa Options"),
        ("none", "Disabled"),
    ];
    let zone_names = [
        "Top Left", "Top Center", "Top Right",
        "Mid Left", "Center", "Mid Right",
        "Bottom Left", "Bottom Center", "Bottom Right",
    ];
    let mut combos = Vec::new();
    for i in 0..9 {
        let cell = gtk::Box::new(gtk::Orientation::Vertical, 3);
        let lbl = gtk::Label::new(Some(zone_names[i]));
        lbl.set_xalign(0.0);
        let cb = gtk::ComboBoxText::new();
        for (id, name) in options { cb.append(Some(id), name); }
        let cur = init_zones.get(i).map(|s| s.as_str()).unwrap_or("toggle_hud");
        cb.set_active_id(Some(cur));
        cell.pack_start(&lbl, false, false, 0);
        cell.pack_start(&cb, false, false, 0);
        g.attach(&cell, (i % 3) as i32, (i / 3) as i32, 1, 1);
        combos.push(cb);
    }
    area.pack_start(&g, true, true, 6);
    dlg.show_all();
    let resp = dlg.run();
    if resp == gtk::ResponseType::Ok {
        let updated: Vec<String> = combos.iter().map(|cb| cb.active_id().map(|x| x.to_string()).unwrap_or_else(|| "none".to_string())).collect();
        {
            let mut s = state.borrow_mut();
            s.store.settings.tap_zones = updated;
            s.store.save();
        }
        show_toast(state, "9-zone tap map saved");
    } else if resp == gtk::ResponseType::Reject {
        {
            let mut s = state.borrow_mut();
            s.store.settings.tap_zones = default_tap_zones();
            s.store.save();
        }
        show_toast(state, "Tap zones reset to default");
    }
    dlg.close();
}

fn apply_reader_styles(state: &Rc<RefCell<AppState>>) {
    let s = state.borrow();
    let cfg = &s.store.settings;
    let (raw_bg, raw_fg) = resolve_theme_rgb(cfg);
    let bg_hex = apply_eye_care_hex(raw_bg, cfg.brightness, cfg.blue_light_filter);
    let fg_hex = apply_eye_care_hex(raw_fg, cfg.brightness, cfg.blue_light_filter);

    let shelf_css = match cfg.shelf_style.as_str() {
        "Wooden" => "#moon-shelf-canvas { background-image: repeating-linear-gradient(to bottom, #e8d5b5 0px, #e3cca6 236px, #8b5a2b 236px, #6e441d 250px); } #moon-book-card { background: #fffdf8; border: 1px solid #d4b996; border-radius: 4px; box-shadow: 0 3px 6px rgba(0,0,0,0.22); }",
        "Dark Slate" => "#moon-shelf-canvas { background-color: #111827; } #moon-book-card { background: #1f2937; color: #f1f5f9; border: 1px solid #374151; border-radius: 6px; }",
        _ => "#moon-shelf-canvas { background-color: #f8fafc; } #moon-book-card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; }",
    };

    let css = format!(
        "#moon-header {{ background-color: #1f6f96; color: #ffffff; }} \
         #moon-header button, #moon-header label {{ color: #ffffff; }} \
         #moon-drawer {{ background-color: #1e293b; color: #f8fafc; border-right: 1px solid #0f172a; }} \
         #moon-drawer button {{ background: transparent; color: #e2e8f0; border: none; padding: 8px 10px; border-radius: 4px; }} \
         #moon-drawer button:hover {{ background-color: #334155; }} \
         #moon-bottom-dock {{ background-color: rgba(15,23,42,0.94); color: #f8fafc; border-radius: 12px; border: 1px solid rgba(148,163,184,0.22); box-shadow: 0 8px 24px rgba(0,0,0,0.34); }} \
         #moon-bottom-dock button {{ color: #e2e8f0; background: #243044; border: none; border-radius: 7px; padding: 5px 10px; font-weight: 500; }} \
         #moon-bottom-dock button:hover {{ background-color: #364761; color: #ffffff; }} \
         #moon-undo-jump {{ background-color: #0284c7; color: #ffffff; border-radius: 6px; padding: 3px 9px; font-size: 11px; }} \
         #moon-toast {{ background-color: rgba(15,23,42,0.92); color: #f8fafc; border-radius: 8px; padding: 5px 14px; font-size: 12px; border: 1px solid rgba(148,163,184,0.28); }} \
         #moon-sel-popover {{ background-color: rgba(15,23,42,0.96); color: #f8fafc; border-radius: 10px; border: 1px solid rgba(148,163,184,0.28); box-shadow: 0 10px 28px rgba(0,0,0,0.42); }} \
         #moon-sel-popover arrow {{ background-color: rgba(15,23,42,0.96); border-color: rgba(148,163,184,0.28); }} \
         #moon-sel-popover button {{ background: #243044; color: #f1f5f9; border: none; border-radius: 6px; padding: 3px 8px; font-size: 11px; font-weight: 500; }} \
         #moon-sel-popover button:hover {{ background-color: #364761; }} \
         #moon-info-popover {{ background-color: rgba(15,23,42,0.97); color: #f1f5f9; border-radius: 10px; border: 1px solid rgba(148,163,184,0.32); box-shadow: 0 12px 30px rgba(0,0,0,0.46); }} \
         #moon-info-popover arrow {{ background-color: rgba(15,23,42,0.97); border-color: rgba(148,163,184,0.32); }} \
         #moon-info-popover label {{ color: #e2e8f0; font-size: 12px; }} \
         #moon-info-popover button {{ background: #243044; color: #f1f5f9; border: none; border-radius: 6px; padding: 4px 9px; font-size: 11px; }} \
         #moon-info-popover button:hover {{ background-color: #364761; }} \
         #moon-dot-yellow {{ background: #facc15; border-radius: 999px; border: 2px solid rgba(255,255,255,0.4); min-width: 22px; min-height: 22px; padding: 0; }} \
         #moon-dot-green {{ background: #4ade80; border-radius: 999px; border: 2px solid rgba(255,255,255,0.4); min-width: 22px; min-height: 22px; padding: 0; }} \
         #moon-dot-blue {{ background: #38bdf8; border-radius: 999px; border: 2px solid rgba(255,255,255,0.4); min-width: 22px; min-height: 22px; padding: 0; }} \
         #moon-dot-pink {{ background: #f472b6; border-radius: 999px; border: 2px solid rgba(255,255,255,0.4); min-width: 22px; min-height: 22px; padding: 0; }} \
         #moon-status-bar {{ background-color: {bg}; color: {fg}; border-top: 1px solid rgba(128,128,128,0.22); font-size: 11px; }} \
         {shelf}",
        bg = bg_hex, fg = fg_hex, shelf = shelf_css
    );
    let _ = s.css_provider.load_from_data(css.as_bytes());
}

// =========================================================================
// WI-FI HTTP LAN TRANSFER SERVER DIALOG (#7)
// =========================================================================
fn show_wifi_transfer_dialog(state: &Rc<RefCell<AppState>>) {
    let win = state.borrow().window.clone();
    let handle = match start_wifi_transfer_server(books_download_dir(), 8844) {
        Ok(h) => h,
        Err(e) => {
            let dlg = gtk::MessageDialog::new(Some(&win), gtk::DialogFlags::MODAL, gtk::MessageType::Error, gtk::ButtonsType::Ok, "Wi-Fi Server Error");
            dlg.set_secondary_text(Some(&e));
            dlg.run(); dlg.close();
            return;
        }
    };

    let dlg = gtk::Dialog::with_buttons(Some("Wi-Fi HTTP Book Transfer"), Some(&win), gtk::DialogFlags::MODAL, &[("Stop Server & Close", gtk::ResponseType::Close)]);
    dlg.set_default_size(460, 260);
    let area = dlg.content_area();
    area.set_border_width(16);

    let info_lbl = gtk::Label::new(None);
    info_lbl.set_markup(&format!(
        "<b>Open on any phone or PC on your Wi-Fi:</b>\\n\\nURL: <tt>{}</tt>\\nPIN: <b><tt>{}</tt></b>",
        handle.url_display, handle.pin
    ));
    info_lbl.set_selectable(true);
    area.pack_start(&info_lbl, false, false, 8);

    let rx_lbl = gtk::Label::new(Some("Waiting for uploads..."));
    rx_lbl.set_line_wrap(true);
    area.pack_start(&rx_lbl, true, true, 8);

    let rx_ref = Arc::clone(&handle.received_files);
    let rx_lbl_c = rx_lbl.clone();
    let st_c = Rc::clone(state);
    let poll_id = glib::timeout_add_local(std::time::Duration::from_millis(500), move || {
        let paths: Vec<PathBuf> = {
            let mut g = rx_ref.lock().unwrap();
            std::mem::take(&mut *g)
        };
        if !paths.is_empty() {
            let names: Vec<String> = paths.iter().filter_map(|p| p.file_name().map(|n| n.to_string_lossy().to_string())).collect();
            rx_lbl_c.set_text(&format!("Received: {}", names.join(", ")));
            let mut s = st_c.borrow_mut();
            for p in paths {
                let bid = book_id_for_path(&p);
                let title = p.file_stem().map(|x| x.to_string_lossy().to_string()).unwrap_or_else(|| "Book".to_string());
                let fmt = p.extension().map(|x| x.to_string_lossy().to_ascii_uppercase()).unwrap_or_else(|| "EPUB".to_string());
                let fhash = content_fingerprint(&p);
                let p_str = p.to_string_lossy().to_string();
                let entry = s.store.books.entry(bid.clone()).or_insert_with(|| BookEntry {
                    id: bid, content_hash: fhash.clone(), path: p_str.clone(),
                    title, author: "Wi-Fi Transfer".to_string(), format: fmt, last_opened: now_secs(), last_opened_ms: now_millis(),
                    ..Default::default()
                });
                entry.content_hash = fhash;
                entry.path = p_str;
                entry.last_opened = now_secs();
                entry.last_opened_ms = now_millis();
            }
            s.store.save();
            drop(s);
            refresh_shelf(&st_c);
        }
        glib::ControlFlow::Continue
    });

    dlg.show_all();
    dlg.run();
    poll_id.remove();
    handle.stop_flag.store(true, std::sync::atomic::Ordering::Relaxed);
    dlg.close();
}

// =========================================================================
// MULTI-API AI DICTIONARY PROVIDERS MANAGER (#13)
// =========================================================================
fn open_ai_providers_dialog(state: &Rc<RefCell<AppState>>) {
    let win = state.borrow().window.clone();
    let dlg = gtk::Dialog::with_buttons(Some("Multi-API AI Dictionary & Explanation Settings"), Some(&win), gtk::DialogFlags::MODAL, &[("Close", gtk::ResponseType::Close)]);
    dlg.set_default_size(560, 440);
    let area = dlg.content_area();
    area.set_border_width(12);

    let (init_ai, init_tr) = {
        let s = state.borrow();
        (s.store.settings.enable_ai, s.store.settings.enable_translate)
    };
    let ai_opt_chk = gtk::CheckButton::with_label("Enable AI Dictionary (sends selected text to active endpoint below)");
    ai_opt_chk.set_active(init_ai);
    {
        let st = Rc::clone(state);
        ai_opt_chk.connect_toggled(move |b| {
            let mut s = st.borrow_mut();
            s.store.settings.enable_ai = b.is_active();
            s.store.save();
        });
    }
    let tr_opt_chk = gtk::CheckButton::with_label("Enable Online Translate (sends selected text to translate.googleapis.com)");
    tr_opt_chk.set_active(init_tr);
    {
        let st = Rc::clone(state);
        tr_opt_chk.connect_toggled(move |b| {
            let mut s = st.borrow_mut();
            s.store.settings.enable_translate = b.is_active();
            s.store.save();
        });
    }
    let kr_msg = if keyring_available() {
        "System Keyring (libsecret): Active — API keys are stored only in the OS keyring (never written to library.json). Non-HTTPS remote endpoints are refused."
    } else {
        "No Secret Service keyring running — API keys will NOT be written to disk. Start gnome-keyring-daemon or install libsecret-tools to persist keys."
    };
    let kr_lbl = gtk::Label::new(Some(kr_msg));
    kr_lbl.set_xalign(0.0);
    kr_lbl.set_line_wrap(true);
    area.pack_start(&ai_opt_chk, false, false, 2);
    area.pack_start(&tr_opt_chk, false, false, 2);
    area.pack_start(&kr_lbl, false, false, 4);

    let list_box = gtk::ListBox::new();
    let sc = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    sc.set_vexpand(true); sc.add(&list_box);
    area.pack_start(&sc, true, true, 6);

    let form = gtk::Grid::new();
    form.set_column_spacing(8); form.set_row_spacing(6);
    let name_e = gtk::Entry::new(); name_e.set_placeholder_text(Some("Profile Name (e.g. My Gemini / GPT-4o / Ollama)"));
    let kind_c = gtk::ComboBoxText::new();
    for (id, lbl) in [("gemini", "Google Gemini"), ("openai", "OpenAI"), ("anthropic", "Anthropic Claude"), ("ollama", "Local Ollama"), ("custom", "Custom OpenAI-Compatible")] {
        kind_c.append(Some(id), lbl);
    }
    kind_c.set_active_id(Some("gemini"));
    let url_e = gtk::Entry::new(); url_e.set_placeholder_text(Some("https:// Endpoint URL (blank = official default)"));
    let model_e = gtk::Entry::new(); model_e.set_text("gemini-2.5-flash");
    let key_e = gtk::Entry::new(); key_e.set_visibility(false); key_e.set_placeholder_text(Some(if keyring_available() { "API Key (libsecret keyring only)" } else { "API Key (keyring offline — not saved to disk)" }));
    let add_b = gtk::Button::with_label("Add & Activate API Profile");

    form.attach(&gtk::Label::new(Some("Name:")), 0, 0, 1, 1); form.attach(&name_e, 1, 0, 1, 1);
    form.attach(&gtk::Label::new(Some("Type:")), 2, 0, 1, 1); form.attach(&kind_c, 3, 0, 1, 1);
    form.attach(&gtk::Label::new(Some("Model:")), 0, 1, 1, 1); form.attach(&model_e, 1, 1, 1, 1);
    form.attach(&gtk::Label::new(Some("API Key:")), 2, 1, 1, 1); form.attach(&key_e, 3, 1, 1, 1);
    form.attach(&gtk::Label::new(Some("Endpoint URL:")), 0, 2, 1, 1); form.attach(&url_e, 1, 2, 3, 1);
    form.attach(&add_b, 0, 3, 4, 1);
    area.pack_start(&form, false, false, 6);

    populate_ai_providers_list(&list_box, state);

    {
        let st = Rc::clone(state); let lb = list_box.clone(); let dlg_ref = dlg.clone();
        let ne = name_e.clone(); let kc = kind_c.clone(); let me = model_e.clone(); let ke = key_e.clone(); let ue = url_e.clone();
        add_b.connect_clicked(move |_| {
            let name = ne.text().trim().to_string();
            let kind = kc.active_id().map(|x| x.to_string()).unwrap_or_else(|| "openai".to_string());
            let model = me.text().trim().to_string();
            let api_url = ue.text().trim().to_string();
            let api_key = ke.text().trim().to_string();
            if name.is_empty() || model.is_empty() { return; }
            let pid = format!("ai-{}", now_millis());
            let cfg = AiProviderConfig {
                id: pid.clone(), name, kind, api_url, model, api_key: api_key.clone(), ..Default::default()
            };
            if let Err(url_err) = validate_ai_endpoint(&cfg) {
                let err_dlg = gtk::MessageDialog::new(Some(&dlg_ref), gtk::DialogFlags::MODAL, gtk::MessageType::Error, gtk::ButtonsType::Ok, "Insecure Endpoint Refused");
                err_dlg.set_secondary_text(Some(&url_err));
                err_dlg.run(); err_dlg.close();
                return;
            }
            if !api_key.is_empty() {
                if let Err(kr_err) = store_secret_in_keyring(&format!("ai_{}", pid), &api_key) {
                    let ask = gtk::MessageDialog::new(Some(&dlg_ref), gtk::DialogFlags::MODAL, gtk::MessageType::Warning, gtk::ButtonsType::YesNo, "Keyring Unavailable — Key Not Saved to Disk");
                    ask.set_secondary_text(Some(&format!("{}\\n\\nKeep this key in memory for the current session only?", kr_err)));
                    let resp = ask.run(); ask.close();
                    if resp != gtk::ResponseType::Yes {
                        return;
                    }
                }
            }
            {
                let mut s = st.borrow_mut();
                s.store.settings.ai_providers.push(cfg);
                s.store.settings.active_ai_provider_id = pid;
                s.store.save();
            }
            ne.set_text(""); ke.set_text("");
            populate_ai_providers_list(&lb, &st);
        });
    }

    dlg.show_all();
    dlg.run();
    dlg.close();
}

fn populate_ai_providers_list(lb: &gtk::ListBox, state: &Rc<RefCell<AppState>>) {
    for c in lb.children() { lb.remove(&c); }
    let (provs, active_id) = {
        let s = state.borrow();
        (s.store.settings.ai_providers.clone(), s.store.settings.active_ai_provider_id.clone())
    };
    for p in provs {
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 8);
        row.set_border_width(6);
        let mark = if p.id == active_id { "★ [ACTIVE] " } else { "" };
        let lbl = gtk::Label::new(Some(&format!("{}{} ({} · {})", mark, p.name, p.kind, p.model)));
        lbl.set_xalign(0.0);
        let use_b = gtk::Button::with_label("Activate");
        {
            let st2 = Rc::clone(state); let lb2 = lb.clone(); let pid = p.id.clone();
            use_b.connect_clicked(move |_| {
                { let mut s = st2.borrow_mut(); s.store.settings.active_ai_provider_id = pid.clone(); s.store.save(); }
                populate_ai_providers_list(&lb2, &st2);
            });
        }
        let del_b = gtk::Button::with_label("×");
        {
            let st2 = Rc::clone(state); let lb2 = lb.clone(); let pid = p.id.clone();
            del_b.connect_clicked(move |_| {
                clear_secret_in_keyring(&format!("ai_{}", pid));
                { let mut s = st2.borrow_mut(); if s.store.settings.ai_providers.len() > 1 { s.store.settings.ai_providers.retain(|x| x.id != pid); } s.store.save(); }
                populate_ai_providers_list(&lb2, &st2);
            });
        }
        row.pack_start(&lbl, true, true, 0);
        row.pack_end(&del_b, false, false, 0);
        row.pack_end(&use_b, false, false, 0);
        lb.add(&row);
    }
    lb.show_all();
}

// =========================================================================
// TEXT REPLACEMENT + TTS REGEX SKIP RULES DIALOG (#15)
// =========================================================================
fn open_rules_dialog(state: &Rc<RefCell<AppState>>) {
    let win = state.borrow().window.clone();
    let dlg = gtk::Dialog::with_buttons(Some("Text Rules & TTS Regex Skip Rules"), Some(&win), gtk::DialogFlags::MODAL, &[("Close", gtk::ResponseType::Close)]);
    dlg.set_default_size(500, 380);
    let area = dlg.content_area(); area.set_border_width(12);

    let nb = gtk::Notebook::new();

    // Tab 1: Text Replace Rules
    let tb1 = gtk::Box::new(gtk::Orientation::Vertical, 6);
    let lb1 = gtk::ListBox::new();
    let sc1 = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE); sc1.set_vexpand(true); sc1.add(&lb1);
    let r1 = gtk::Box::new(gtk::Orientation::Horizontal, 6);
    let f1 = gtk::Entry::new(); f1.set_placeholder_text(Some("Find text..."));
    let p1 = gtk::Entry::new(); p1.set_placeholder_text(Some("Replace with..."));
    let b1 = gtk::Button::with_label("Add");
    r1.pack_start(&f1, true, true, 0); r1.pack_start(&p1, true, true, 0); r1.pack_start(&b1, false, false, 0);
    tb1.pack_start(&sc1, true, true, 0); tb1.pack_start(&r1, false, false, 0);
    nb.append_page(&tb1, Some(&gtk::Label::new(Some("Text Replacement"))));

    // Tab 2: TTS Regex Skip / Pronunciation Rules
    let tb2 = gtk::Box::new(gtk::Orientation::Vertical, 6);
    let lb2 = gtk::ListBox::new();
    let sc2 = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE); sc2.set_vexpand(true); sc2.add(&lb2);
    let r2 = gtk::Box::new(gtk::Orientation::Horizontal, 6);
    let f2 = gtk::Entry::new(); f2.set_placeholder_text(Some("Regex (e.g. \\\\[[0-9]+\\\\] to skip [1])"));
    let p2 = gtk::Entry::new(); p2.set_placeholder_text(Some("Speak as (blank = skip)"));
    let b2 = gtk::Button::with_label("Add Regex");
    r2.pack_start(&f2, true, true, 0); r2.pack_start(&p2, true, true, 0); r2.pack_start(&b2, false, false, 0);
    tb2.pack_start(&sc2, true, true, 0); tb2.pack_start(&r2, false, false, 0);
    nb.append_page(&tb2, Some(&gtk::Label::new(Some("TTS Regex Rules"))));

    area.pack_start(&nb, true, true, 0);
    populate_rules_lists(&lb1, &lb2, state);

    {
        let st = Rc::clone(state); let fe = f1.clone(); let re = p1.clone(); let l1 = lb1.clone(); let l2 = lb2.clone();
        b1.connect_clicked(move |_| {
            let f = fe.text().to_string(); let r = re.text().to_string();
            if f.is_empty() { return; }
            { let mut s = st.borrow_mut(); s.store.replace_rules.push(ReplaceRule { find: f, replace: r, enabled: true }); s.store.save(); }
            fe.set_text(""); re.set_text(""); populate_rules_lists(&l1, &l2, &st);
        });
    }
    {
        let st = Rc::clone(state); let fe = f2.clone(); let re = p2.clone(); let l1 = lb1.clone(); let l2 = lb2.clone();
        b2.connect_clicked(move |_| {
            let pat = fe.text().to_string(); let rep = re.text().to_string();
            if pat.is_empty() || Regex::new(&pat).is_err() { return; }
            { let mut s = st.borrow_mut(); s.store.tts_regex_rules.push(TtsRegexRule { pattern: pat, replacement: rep, enabled: true }); s.store.save(); }
            fe.set_text(""); re.set_text(""); populate_rules_lists(&l1, &l2, &st);
        });
    }

    dlg.show_all();
    dlg.run();
    dlg.close();
    reload_active_chapter(state);
}

fn populate_rules_lists(lb1: &gtk::ListBox, lb2: &gtk::ListBox, state: &Rc<RefCell<AppState>>) {
    for c in lb1.children() { lb1.remove(&c); }
    for c in lb2.children() { lb2.remove(&c); }
    let (rr, tr) = { let s = state.borrow(); (s.store.replace_rules.clone(), s.store.tts_regex_rules.clone()) };
    for (idx, r) in rr.iter().enumerate() {
        let bx = gtk::Box::new(gtk::Orientation::Horizontal, 6);
        bx.pack_start(&gtk::Label::new(Some(&format!("\\"{}\\" → \\"{}\\"", r.find, r.replace))), true, true, 0);
        let del = gtk::Button::with_label("×");
        let st2 = Rc::clone(state); let l1 = lb1.clone(); let l2 = lb2.clone();
        del.connect_clicked(move |_| {
            { let mut s = st2.borrow_mut(); if idx < s.store.replace_rules.len() { s.store.replace_rules.remove(idx); s.store.save(); } }
            populate_rules_lists(&l1, &l2, &st2);
        });
        bx.pack_end(&del, false, false, 0); lb1.add(&bx);
    }
    for (idx, r) in tr.iter().enumerate() {
        let bx = gtk::Box::new(gtk::Orientation::Horizontal, 6);
        bx.pack_start(&gtk::Label::new(Some(&format!("/{}/ → \\"{}\\"", r.pattern, r.replacement))), true, true, 0);
        let del = gtk::Button::with_label("×");
        let st2 = Rc::clone(state); let l1 = lb1.clone(); let l2 = lb2.clone();
        del.connect_clicked(move |_| {
            { let mut s = st2.borrow_mut(); if idx < s.store.tts_regex_rules.len() { s.store.tts_regex_rules.remove(idx); s.store.save(); } }
            populate_rules_lists(&l1, &l2, &st2);
        });
        bx.pack_end(&del, false, false, 0); lb2.add(&bx);
    }
    lb1.show_all(); lb2.show_all();
}

// =========================================================================
// SHELF & OPDS ACTIONS
// =========================================================================
fn show_shelf(state: &Rc<RefCell<AppState>>) {
    stop_tts(state);
    stop_autoscroll(state);
    flush_pending_save(state);
    let book_opt = {
        let mut s = state.borrow_mut();
        s.header.show();
        s.header.set_title(Some("Moon+ Reader Pro"));
        s.header.set_subtitle(Some("My Shelf"));
        s.pdf_bar.hide(); s.pending_sel = None; s.hl_popover.popdown(); s.info_popover.popdown(); s.undo_jump_btn.hide();
        s.root_stack.set_visible_child_name("shelf");
        // Release active book resources immediately on shelf return
        s.active_engine = ActiveEngine::None;
        s.active_pdf_path = None;
        s.jump_back_page = None;
        s.native_pdf.close();
        s.native_reflow.clear();
        s.native_image.clear();
        s.chapters.clear();
        s.chapters.shrink_to_fit();
        s.toc.clear();
        s.toc.shrink_to_fit();
        s.footnotes.clear();
        s.footnotes.shrink_to_fit();
        s.toc_store.clear();
        if s.store.settings.auto_sync_prompt {
            s.current_book_id.as_ref().and_then(|id| s.store.books.get(id)).cloned()
        } else { None }
    };
    if let Some(book) = book_opt {
        trigger_async_close_sync_hint(state, book);
    }
    refresh_shelf(state);
}

fn trigger_async_close_sync_hint(state: &Rc<RefCell<AppState>>, book: BookEntry) {
    let store_snap = state.borrow().store.clone();
    if store_snap.settings.webdav_url.trim().is_empty() && store_snap.settings.sync_folder.trim().is_empty() {
        return;
    }
    let (tx, rx) = async_channel::bounded::<Result<String, String>>(1);
    std::thread::spawn(move || {
        let mut s_mut = store_snap;
        let res = if !s_mut.settings.webdav_url.trim().is_empty() {
            sync_with_webdav(&mut s_mut)
        } else {
            let folder = PathBuf::from(s_mut.settings.sync_folder.trim());
            sync_with_local_folder(&folder, &mut s_mut)
        };
        let _ = book;
        let _ = tx.send_blocking(res);
    });
    let st = Rc::clone(state);
    glib::spawn_future_local(async move {
        if let Ok(res) = rx.recv().await {
            let txt = match res {
                Ok(m) => format!("Auto-sync on close: {}", m),
                Err(e) => format!("Auto-sync on close failed: {}", e),
            };
            st.borrow().sync_status_lbl.set_text(&txt);
        }
    });
}

fn refresh_shelf(state: &Rc<RefCell<AppState>>) {
    let (flow, query, mode, is_list, mut books, my_gen) = {
        let mut s = state.borrow_mut();
        s.cover_gen = s.cover_gen.wrapping_add(1);
        (s.shelf_flow.clone(), s.shelf_search.text().trim().to_ascii_lowercase(), s.active_shelf_mode.clone(), s.store.settings.shelf_view == "List", s.store.books.values().cloned().collect::<Vec<_>>(), s.cover_gen)
    };
    for child in flow.children() { flow.remove(&child); }
    flow.set_max_children_per_line(if is_list { 1 } else { 5 });
    books.sort_by(|a, b| b.last_opened.cmp(&a.last_opened));
    let mut count = 0;
    let mut pending_covers: Vec<(String, String, i32, i32, gtk::Image)> = Vec::new();

    for book in books {
        if !query.is_empty() && !book.title.to_ascii_lowercase().contains(&query) && !book.author.to_ascii_lowercase().contains(&query) && !book.format.to_ascii_lowercase().contains(&query) { continue; }
        if mode == "Favorites" && !book.favorite { continue; }

        let card = gtk::Box::new(if is_list { gtk::Orientation::Horizontal } else { gtk::Orientation::Vertical }, 8);
        card.set_widget_name("moon-book-card"); card.set_border_width(10);
        if !is_list { card.set_size_request(175, 232); }

        let cw = if is_list { 48 } else { 116 };
        let ch = if is_list { 68 } else { 140 };
        if let Some(ref cp) = book.cover_path {
            let cache_key = format!("{}:{}", cp, if is_list { "L" } else { "G" });
            let cached = state.borrow().cover_cache.get(&cache_key).cloned();
            if let Some(pb) = cached {
                card.pack_start(&gtk::Image::from_pixbuf(Some(&pb)), false, false, 0);
            } else {
                let img = gtk::Image::new();
                img.set_size_request(cw, ch);
                card.pack_start(&img, false, false, 0);
                pending_covers.push((cache_key, cp.clone(), cw, ch, img));
            }
        }

        let info_box = gtk::Box::new(gtk::Orientation::Vertical, 4);
        let title_lbl = gtk::Label::new(None);
        title_lbl.set_markup(&format!("<b>{}</b>", glib::markup_escape_text(&book.title)));
        title_lbl.set_xalign(0.0); title_lbl.set_line_wrap(true); title_lbl.set_max_width_chars(if is_list { 54 } else { 18 });
        info_box.pack_start(&title_lbl, false, false, 0);

        let sub_lbl = gtk::Label::new(Some(&format!("{} · {} · {}%", book.format, book.author, book.progress_pct)));
        sub_lbl.set_xalign(0.0); sub_lbl.set_ellipsize(pango::EllipsizeMode::End);
        info_box.pack_start(&sub_lbl, false, false, 0);

        let prog = gtk::ProgressBar::new(); prog.set_fraction((book.progress_pct as f64) / 100.0);
        info_box.pack_start(&prog, false, false, 2);
        card.pack_start(&info_box, true, true, 0);

        let row = gtk::Box::new(gtk::Orientation::Horizontal, 4);
        let read_btn = gtk::Button::with_label("Read");
        { let st = Rc::clone(state); let p = PathBuf::from(&book.path); read_btn.connect_clicked(move |_| open_book_path(&st, &p)); }
        let alias_btn = gtk::Button::with_label("⇄");
        alias_btn.set_tooltip_text(Some("Set Android Filename Alias for .po Sync"));
        { let st = Rc::clone(state); let bid = book.id.clone(); alias_btn.connect_clicked(move |_| set_android_alias_dialog(&st, &bid)); }
        let fav_btn = gtk::Button::with_label(if book.favorite { "★" } else { "☆" });
        { let st = Rc::clone(state); let bid = book.id.clone(); fav_btn.connect_clicked(move |_| { { let mut s = st.borrow_mut(); if let Some(b) = s.store.books.get_mut(&bid) { b.favorite = !b.favorite; } s.store.save(); } refresh_shelf(&st); }); }
        let rm_btn = gtk::Button::with_label("×");
        rm_btn.set_tooltip_text(Some("Remove from Shelf"));
        {
            let st = Rc::clone(state);
            let bid = book.id.clone();
            let btitle = book.title.clone();
            rm_btn.connect_clicked(move |_| {
                let win = st.borrow().window.clone();
                let dlg = gtk::MessageDialog::new(
                    Some(&win),
                    gtk::DialogFlags::MODAL,
                    gtk::MessageType::Question,
                    gtk::ButtonsType::None,
                    &format!("Remove \\"{}\\" from your shelf?", btitle),
                );
                dlg.set_secondary_text(Some("Your local ebook file will not be deleted, but saved progress and highlights for this entry will be removed."));
                dlg.add_buttons(&[("Cancel", gtk::ResponseType::Cancel), ("Remove", gtk::ResponseType::Yes)]);
                let resp = dlg.run();
                dlg.close();
                if resp == gtk::ResponseType::Yes {
                    { let mut s = st.borrow_mut(); s.store.books.remove(&bid); s.store.save(); }
                    refresh_shelf(&st);
                    show_toast(&st, "Removed book from shelf");
                }
            });
        }
        row.pack_start(&read_btn, true, true, 0); row.pack_start(&alias_btn, false, false, 0); row.pack_start(&fav_btn, false, false, 0); row.pack_start(&rm_btn, false, false, 0);
        card.pack_end(&row, false, false, 0);

        flow.add(&card);
        count += 1;
    }

    if count == 0 {
        let lbl = gtk::Label::new(Some("My Shelf is empty. Click '+ Add Book', 'Scan Folder', or 'Wi-Fi Transfer'."));
        lbl.set_margin_top(40); flow.add(&lbl);
    }
    flow.show_all();

    // Decode uncached shelf covers one per idle tick so spinning HDDs never freeze UI
    if !pending_covers.is_empty() {
        let st_cov = Rc::clone(state);
        let idx = Rc::new(RefCell::new(0usize));
        glib::idle_add_local(move || {
            if st_cov.borrow().cover_gen != my_gen { return glib::ControlFlow::Break; }
            let cur = *idx.borrow();
            if cur >= pending_covers.len() { return glib::ControlFlow::Break; }
            *idx.borrow_mut() = cur + 1;
            let (ref key, ref path, w, h, ref img) = pending_covers[cur];
            if let Ok(pb) = Pixbuf::from_file_at_scale(path, w, h, true) {
                img.set_from_pixbuf(Some(&pb));
                let mut s = st_cov.borrow_mut();
                if s.cover_cache.len() > 80 { s.cover_cache.clear(); }
                s.cover_cache.insert(key.clone(), pb);
            }
            glib::ControlFlow::Continue
        });
    }
}

fn set_android_alias_dialog(state: &Rc<RefCell<AppState>>, bid: &str) {
    let (win, cur) = {
        let s = state.borrow();
        (s.window.clone(), s.store.books.get(bid).map(|b| b.android_filename.clone()).unwrap_or_default())
    };
    let dlg = gtk::Dialog::with_buttons(Some("Android Filename Alias (.po Match)"), Some(&win), gtk::DialogFlags::MODAL, &[("Cancel", gtk::ResponseType::Cancel), ("Save", gtk::ResponseType::Ok)]);
    let area = dlg.content_area(); area.set_border_width(12);
    let e = gtk::Entry::new(); e.set_width_chars(38); e.set_text(&cur); e.set_placeholder_text(Some("Exact filename on your Android phone (e.g. Dune.epub)"));
    area.pack_start(&e, true, true, 0);
    dlg.show_all();
    if dlg.run() == gtk::ResponseType::Ok {
        let mut s = state.borrow_mut();
        if let Some(b) = s.store.books.get_mut(bid) { b.android_filename = e.text().trim().to_string(); }
        s.store.save();
    }
    dlg.close();
}

fn load_opds_catalog(state: &Rc<RefCell<AppState>>) {
    let url = state.borrow().opds_url_entry.text().trim().to_string();
    if url.is_empty() { return; }
    {
        let list_box = state.borrow().opds_list.clone();
        for c in list_box.children() { list_box.remove(&c); }
        list_box.add(&gtk::Label::new(Some("Fetching OPDS catalog...")));
        list_box.show_all();
    }
    let (tx, rx) = async_channel::bounded::<Result<Vec<OpdsEntry>, String>>(1);
    std::thread::spawn(move || {
        let _ = tx.send_blocking(fetch_opds_feed(&url));
    });
    let st_ui = Rc::clone(state);
    glib::spawn_future_local(async move {
        let Ok(res) = rx.recv().await else { return; };
        let list_box = st_ui.borrow().opds_list.clone();
        for c in list_box.children() { list_box.remove(&c); }
        let entries = match res {
            Ok(list) => list,
            Err(err) => {
                list_box.add(&gtk::Label::new(Some(&err)));
                list_box.show_all();
                return;
            }
        };
        st_ui.borrow_mut().opds_entries = entries.clone();
        for entry in entries {
            let row_box = gtk::Box::new(gtk::Orientation::Horizontal, 10); row_box.set_border_width(8);
            let text_col = gtk::Box::new(gtk::Orientation::Vertical, 2);
            let t = gtk::Label::new(None);
            t.set_markup(&format!("<b>{}</b>  —  {}", glib::markup_escape_text(&entry.title), glib::markup_escape_text(&entry.author)));
            t.set_xalign(0.0); t.set_ellipsize(pango::EllipsizeMode::End); text_col.pack_start(&t, false, false, 0);
            row_box.pack_start(&text_col, true, true, 0);
            let action_btn = gtk::Button::with_label(if entry.is_acquisition { "Download & Read" } else { "Open Feed" });
            let st = Rc::clone(&st_ui); let link = entry.link_url.clone(); let title = entry.title.clone(); let is_acq = entry.is_acquisition;
            action_btn.connect_clicked(move |btn| {
                if is_acq {
                    btn.set_sensitive(false);
                    btn.set_label("Downloading...");
                    let (dl_tx, dl_rx) = async_channel::bounded::<Result<PathBuf, String>>(1);
                    let link_c = link.clone();
                    let title_c = title.clone();
                    std::thread::spawn(move || {
                        let _ = dl_tx.send_blocking(download_opds_epub(&link_c, &title_c, &books_download_dir()));
                    });
                    let st_dl = Rc::clone(&st);
                    let btn_c = btn.clone();
                    glib::spawn_future_local(async move {
                        if let Ok(res) = dl_rx.recv().await {
                            btn_c.set_sensitive(true);
                            btn_c.set_label("Download & Read");
                            if let Ok(local_epub) = res { open_book_path(&st_dl, &local_epub); }
                        }
                    });
                } else {
                    st.borrow().opds_url_entry.set_text(&link);
                    load_opds_catalog(&st);
                }
            });
            row_box.pack_end(&action_btn, false, false, 0); list_box.add(&row_box);
        }
        list_box.show_all();
    });
}

fn open_book_dialog(state: &Rc<RefCell<AppState>>) {
    let win = state.borrow().window.clone();
    let dlg = gtk::FileChooserDialog::with_buttons(Some("Open E-Book"), Some(&win), gtk::FileChooserAction::Open, &[("Cancel", gtk::ResponseType::Cancel), ("Open", gtk::ResponseType::Accept)]);
    let flt = gtk::FileFilter::new();
    flt.set_name(Some("E-Books (EPUB, PDF, DOCX, MOBI, DJVU, CHM, FB2, CBZ, TXT, MD, HTML)"));
    for pat in ["*.epub", "*.pdf", "*.docx", "*.mobi", "*.prc", "*.azw", "*.djvu", "*.chm", "*.fb2", "*.cbz", "*.txt", "*.md", "*.html", "*.htm"] { flt.add_pattern(pat); }
    dlg.add_filter(flt);
    if dlg.run() == gtk::ResponseType::Accept {
        if let Some(p) = dlg.filename() { dlg.close(); open_book_path(state, &p); return; }
    }
    dlg.close();
}

fn import_folder_dialog(state: &Rc<RefCell<AppState>>) {
    let win = state.borrow().window.clone();
    let dlg = gtk::FileChooserDialog::with_buttons(Some("Scan Folder for Books"), Some(&win), gtk::FileChooserAction::SelectFolder, &[("Cancel", gtk::ResponseType::Cancel), ("Import", gtk::ResponseType::Accept)]);
    if dlg.run() == gtk::ResponseType::Accept {
        if let Some(folder) = dlg.filename() {
            let mut paths = Vec::new();
            collect_books_recursive(&folder, &mut paths);
            {
                let mut s = state.borrow_mut();
                for p in paths {
                    let bid = book_id_for_path(&p);
                    if !s.store.books.contains_key(&bid) {
                        let title = p.file_stem().map(|x| x.to_string_lossy().to_string()).unwrap_or_else(|| "Book".to_string());
                        let fmt = p.extension().map(|x| x.to_string_lossy().to_ascii_uppercase()).unwrap_or_else(|| "BOOK".to_string());
                        s.store.books.insert(bid.clone(), BookEntry {
                            id: bid, content_hash: content_fingerprint(&p), path: p.to_string_lossy().to_string(),
                            title, author: "Unknown Author".to_string(), format: fmt, last_opened: now_secs(), last_opened_ms: now_millis(), ..Default::default()
                        });
                    }
                }
                s.store.save();
            }
            refresh_shelf(state);
        }
    }
    dlg.close();
}

fn collect_books_recursive(dir: &Path, out: &mut Vec<PathBuf>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() { collect_books_recursive(&p, out); }
            else if is_supported_extension(&p) { out.push(p); }
        }
    }
}

fn open_book_path(state: &Rc<RefCell<AppState>>, path: &Path) {
    open_book_with_pw(state, path, None);
}

fn open_book_with_pw(state: &Rc<RefCell<AppState>>, path: &Path, pw_opt: Option<String>) {
    stop_tts(state);
    stop_autoscroll(state);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let use_native_pdf = {
        let s = state.borrow();
        ext == "pdf" && !s.store.settings.pdf_reflow
    };
    if use_native_pdf {
        let bid = book_id_for_path(path);
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "PDF".to_string());
        let saved_page = {
            let mut s = state.borrow_mut();
            s.active_pdf_path = Some(path.to_path_buf());
            s.current_pdf_password = pw_opt.clone();
            s.current_book_id = Some(bid.clone());
            s.header.set_subtitle(Some(&format!("Opening {}...", name)));
            s.status_label.set_text("Opening native vector PDF engine...");
            s.store.books.get(&bid).map(|b| b.chapter).unwrap_or(0)
        };
        let pw_str = pw_opt.unwrap_or_default();
        state.borrow().native_pdf.open(path, &pw_str, saved_page);
        return;
    }

    let my_open_seq = {
        let mut s = state.borrow_mut();
        s.open_seq = s.open_seq.wrapping_add(1);
        s.info_req_gen = s.info_req_gen.wrapping_add(1);
        s.active_pdf_path = if ext == "pdf" { Some(path.to_path_buf()) } else { None };
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "Book".to_string());
        s.header.set_subtitle(Some(&format!("Opening {}...", name)));
        s.status_label.set_text("Preparing book layout & pages...");
        s.open_seq
    };

    let path_bg = path.to_path_buf();
    let pw_bg = pw_opt.clone();
    let (tx, rx) = async_channel::bounded::<Result<LoadedBook, String>>(1);
    std::thread::spawn(move || {
        let _ = tx.send_blocking(load_book(&path_bg, pw_bg.as_deref()));
    });

    let st = Rc::clone(state);
    let path_ui = path.to_path_buf();
    let pw_ui = pw_opt;
    glib::spawn_future_local(async move {
        if let Ok(res) = rx.recv().await {
            if st.borrow().open_seq == my_open_seq {
                finish_open_book(&st, &path_ui, pw_ui, res);
            }
        }
    });
}

fn on_native_pdf_opened(state: &Rc<RefCell<AppState>>, res: Result<(usize, String, String, Vec<TocEntry>), String>) {
    let path_opt = state.borrow().active_pdf_path.clone();
    let Some(path) = path_opt else { return; };
    let (n_pages, raw_title, raw_author, toc) = match res {
        Ok(ok) => ok,
        Err(err) => {
            let lo = err.to_ascii_lowercase();
            if lo.contains("password") || lo.contains("encrypt") {
                let win = state.borrow().window.clone();
                let dlg = gtk::Dialog::with_buttons(Some("Password-Protected PDF"), Some(&win), gtk::DialogFlags::MODAL, &[("Cancel", gtk::ResponseType::Cancel), ("Unlock", gtk::ResponseType::Ok)]);
                let area = dlg.content_area(); area.set_border_width(12);
                let e = gtk::Entry::new(); e.set_visibility(false); e.set_placeholder_text(Some("Enter PDF password..."));
                area.pack_start(&e, true, true, 0); dlg.show_all();
                let resp = dlg.run();
                let pw = e.text().to_string();
                dlg.close();
                if resp == gtk::ResponseType::Ok {
                    open_book_with_pw(state, &path, Some(pw));
                } else {
                    state.borrow().header.set_subtitle(Some("My Shelf"));
                }
            } else {
                let msg = format!("Could not open PDF: {}", err);
                state.borrow().header.set_subtitle(Some("My Shelf"));
                state.borrow().status_label.set_text(&msg);
                show_toast(state, "Failed to open PDF file");
            }
            return;
        }
    };

    let title = if raw_title.trim().is_empty() {
        path.file_stem().map(|x| x.to_string_lossy().to_string()).unwrap_or_else(|| "Untitled PDF".to_string())
    } else { raw_title };
    let author = if raw_author.trim().is_empty() { "PDF Document".to_string() } else { raw_author };
    let bid = book_id_for_path(&path);
    let fhash = content_fingerprint(&path);
    let cdir = cache_dir().join(&bid).join("mupdf");

    let (saved_chap, book_snapshot, hls, inks, shapes) = {
        let mut s = state.borrow_mut();
        let entry = s.store.books.entry(bid.clone()).or_insert_with(|| BookEntry {
            id: bid.clone(), content_hash: fhash.clone(), path: path.to_string_lossy().to_string(),
            title: title.clone(), author: author.clone(), format: "PDF".to_string(),
            cover_path: None, last_opened: now_secs(), last_opened_ms: now_millis(), ..Default::default()
        });
        if entry.content_hash.is_empty() { entry.content_hash = fhash; }
        entry.title = title.clone();
        entry.author = author.clone();
        entry.format = "PDF".to_string();
        entry.last_opened = now_secs();
        entry.last_opened_ms = now_millis();
        let chap = entry.chapter.min(n_pages.saturating_sub(1));
        let snap = entry.clone();
        let h = entry.highlights.clone();
        let k = entry.ink_strokes.clone();
        let sh = entry.pdf_shapes.clone();

        s.current_book_id = Some(bid);
        s.active_engine = ActiveEngine::NativePdf;
        s.jump_back_page = None;
        s.undo_jump_btn.hide();
        s.chapters = (0..n_pages).map(|i| BookChapter {
            title: format!("Page {}", i + 1),
            href_name: format!("page_{}.pdf", i + 1),
            content: ChapterContent::PdfPage(PdfPageData {
                page_num: i + 1,
                image_path: cdir.join(format!("p_{}.png", i + 1)),
                pdf_path: path.clone(),
                cache_dir: cdir.clone(),
                loaded: false,
                reflow_loaded: false,
                use_mutool: true,
                crop_box: (0.0, 0.0, 1.0, 1.0),
                spans: Vec::new(),
                links: Vec::new(),
                plain_text: String::new(),
                reflow_html: String::new(),
            }),
        }).collect();
        s.toc = toc;
        s.footnotes.clear();
        s.current_chapter = chap;
        s.current_page = chap + 1;
        s.total_pages = n_pages.max(1);
        s.active_pdf_tool = "select".to_string();
        s.pdf_tool_combo.set_active_id(Some("select"));
        s.pdf_bar.show();
        s.hl_popover.popdown();
        s.header.set_title(Some(&title));
        s.header.set_subtitle(Some(&author));
        s.reader_stack.set_visible_child_name("native_pdf");
        s.root_stack.set_visible_child_name("reader");
        s.updating_scrubber = true;
        s.scrubber.set_range(1.0, (n_pages.max(2)) as f64);
        s.scrubber.set_value((chap + 1) as f64);
        s.updating_scrubber = false;
        s.native_pdf.apply_settings(&s.store.settings, s.image_zoom, &s.active_pdf_tool, &s.active_draw_color);
        s.native_pdf.set_overlays(h.clone(), k.clone(), sh.clone());
        s.store.save();
        (chap, snap, h, k, sh)
    };
    let _ = (hls, inks, shapes);

    populate_nested_toc(state);
    refresh_bookmarks(state);
    refresh_highlights(state);
    state.borrow().native_pdf.goto_page(saved_chap);
    update_custom_status_bar(state);
    show_toast(state, &format!("Native PDF ready · {} pages", n_pages));

    if state.borrow().store.settings.auto_sync_prompt {
        check_open_cloud_prompt(state, book_snapshot);
    }
}

fn finish_open_book(state: &Rc<RefCell<AppState>>, path: &Path, pw_used: Option<String>, res: Result<LoadedBook, String>) {
    let loaded = match res {
        Ok(b) => b,
        Err(ref err) if err == "PASSWORD_REQUIRED" => {
            let win = state.borrow().window.clone();
            let dlg = gtk::Dialog::with_buttons(Some("Password-Protected PDF"), Some(&win), gtk::DialogFlags::MODAL, &[("Cancel", gtk::ResponseType::Cancel), ("Unlock", gtk::ResponseType::Ok)]);
            let area = dlg.content_area(); area.set_border_width(12);
            let e = gtk::Entry::new(); e.set_visibility(false); e.set_placeholder_text(Some("Enter PDF password..."));
            area.pack_start(&e, true, true, 0); dlg.show_all();
            let resp = dlg.run();
            let pw = e.text().to_string();
            dlg.close();
            if resp == gtk::ResponseType::Ok {
                open_book_with_pw(state, path, Some(pw));
            } else {
                state.borrow().header.set_subtitle(Some("My Shelf"));
            }
            return;
        }
        Err(err) => {
            let win = state.borrow().window.clone();
            state.borrow().header.set_subtitle(Some("My Shelf"));
            let dlg = gtk::MessageDialog::new(Some(&win), gtk::DialogFlags::MODAL, gtk::MessageType::Error, gtk::ButtonsType::Ok, "Cannot Open Book");
            dlg.set_secondary_text(Some(&err)); dlg.run(); dlg.close();
            return;
        }
    };

    let bid = book_id_for_path(path);
    let fhash = content_fingerprint(path);
    let is_pdf = loaded.format == "PDF";
    let (saved_chap, book_snapshot) = {
        let mut s = state.borrow_mut();
        let cover_str = loaded.cover_path.as_ref().map(|p| p.to_string_lossy().to_string());
        let entry = s.store.books.entry(bid.clone()).or_insert_with(|| BookEntry {
            id: bid.clone(), content_hash: fhash.clone(), path: path.to_string_lossy().to_string(),
            title: loaded.title.clone(), author: loaded.author.clone(), format: loaded.format.clone(),
            cover_path: cover_str.clone(), last_opened: now_secs(), last_opened_ms: now_millis(), ..Default::default()
        });
        if entry.content_hash.is_empty() { entry.content_hash = fhash; }
        entry.title = loaded.title.clone(); entry.author = loaded.author.clone(); entry.format = loaded.format.clone();
        if cover_str.is_some() { entry.cover_path = cover_str; }
        for h in loaded.imported_highlights {
            if !entry.highlights.iter().any(|x| x.chapter == h.chapter && x.pdf_rect == h.pdf_rect && x.text == h.text) {
                entry.highlights.push(h);
            }
        }
        if entry.ink_strokes.is_empty() { entry.ink_strokes = loaded.imported_strokes; }
        if entry.pdf_shapes.is_empty() { entry.pdf_shapes = loaded.imported_shapes; }
        entry.last_opened = now_secs(); entry.last_opened_ms = now_millis();
        let chap = entry.chapter;
        let snap = entry.clone();

        s.current_book_id = Some(bid);
        s.current_pdf_password = pw_used;
        s.page_load_seq = s.page_load_seq.wrapping_add(1);
        s.chapters = loaded.chapters;
        s.toc = loaded.toc;
        s.footnotes = loaded.footnotes;
        s.active_pdf_tool = "select".to_string();
        s.pdf_tool_combo.set_active_id(Some("select"));
        s.pdf_bar.set_visible(is_pdf);
        s.hl_popover.popdown();
        s.header.set_title(Some(&loaded.title));
        s.header.set_subtitle(Some(&loaded.author));
        s.root_stack.set_visible_child_name("reader");
        s.updating_scrubber = true;
        s.scrubber.set_range(1.0, (s.chapters.len().max(2)) as f64);
        s.updating_scrubber = false;
        s.store.save();
        (chap, snap)
    };

    populate_nested_toc(state);
    refresh_bookmarks(state);
    refresh_highlights(state);

    let total = state.borrow().chapters.len();
    load_chapter(state, saved_chap.min(total.saturating_sub(1)), true, "");

    if state.borrow().store.settings.auto_sync_prompt {
        check_open_cloud_prompt(state, book_snapshot);
    }
}

fn check_open_cloud_prompt(state: &Rc<RefCell<AppState>>, book: BookEntry) {
    let store_snap = state.borrow().store.clone();
    if store_snap.settings.webdav_url.trim().is_empty() && store_snap.settings.sync_folder.trim().is_empty() {
        return;
    }
    let book_id = book.id.clone();
    let (tx, rx) = async_channel::bounded::<Option<(u64, usize, usize, Option<u8>, String)>>(1);
    std::thread::spawn(move || {
        let _ = tx.send_blocking(check_cloud_po_for_book(&store_snap, &book));
    });
    let st = Rc::clone(state);
    glib::spawn_future_local(async move {
        let Ok(found_opt) = rx.recv().await else { return; };
        if st.borrow().current_book_id.as_deref() != Some(book_id.as_str()) {
            return;
        }
        if let Some((r_ms, r_chap, r_off, r_pct, src)) = found_opt {
            let win = st.borrow().window.clone();
            let dlg = gtk::MessageDialog::new(Some(&win), gtk::DialogFlags::MODAL, gtk::MessageType::Question, gtk::ButtonsType::YesNo, "Newer Cloud Position Found");
            dlg.set_secondary_text(Some(&format!(
                "Found a newer reading position on {} (Chapter {}, {}%). Jump to it now?",
                src, r_chap + 1, r_pct.unwrap_or(0)
            )));
            let resp = dlg.run(); dlg.close();
            if resp == gtk::ResponseType::Yes {
                {
                    let mut s = st.borrow_mut();
                    if let Some(ref bid) = s.current_book_id.clone() {
                        if let Some(b) = s.store.books.get_mut(bid) {
                            b.chapter = r_chap; b.char_offset = r_off; b.dom_anchor.clear();
                            if let Some(p) = r_pct { b.progress_pct = p; }
                            b.last_opened_ms = r_ms; b.last_opened = r_ms / 1000;
                        }
                        s.store.save();
                    }
                }
                load_chapter(&st, r_chap, true, "");
            }
        }
    });
}

fn populate_nested_toc(state: &Rc<RefCell<AppState>>) {
    let s = state.borrow();
    s.toc_store.clear();
    let mut parents: Vec<Option<gtk::TreeIter>> = vec![None; 6];
    for item in &s.toc {
        let lvl = item.level.min(4);
        let parent_ref = if lvl > 0 { parents[lvl - 1].as_ref() } else { None };
        let iter = s.toc_store.insert_with_values(
            parent_ref, None,
            &[(0, &item.title), (1, &(item.chapter_idx as u32)), (2, &item.anchor)],
        );
        parents[lvl] = Some(iter);
    }
    s.toc_view.expand_all();
}

fn reload_active_chapter(state: &Rc<RefCell<AppState>>) {
    let (has_ch, cur) = {
        let s = state.borrow();
        (!s.chapters.is_empty(), s.current_chapter)
    };
    if has_ch { load_chapter(state, cur, true, ""); }
}

fn load_chapter(state: &Rc<RefCell<AppState>>, idx: usize, use_saved_anchor: bool, fragment: &str) {
    load_chapter_at(state, idx, None, use_saved_anchor, fragment);
}

fn merge_page_annots(store: &mut LibraryStore, book_id: &Option<String>, annots: SinglePageAnnots) -> bool {
    let Some(ref bid) = book_id else { return false; };
    let Some(b) = store.books.get_mut(bid) else { return false; };
    let mut changed = false;
    for h in annots.highlights {
        if !b.highlights.iter().any(|x| x.chapter == h.chapter && x.pdf_rect == h.pdf_rect && x.text == h.text) {
            b.highlights.push(h);
            changed = true;
        }
    }
    for k in annots.inks {
        if !b.ink_strokes.iter().any(|x| x.page == k.page && x.points == k.points) {
            b.ink_strokes.push(k);
            changed = true;
        }
    }
    for sh in annots.shapes {
        if !b.pdf_shapes.iter().any(|x| x.page == sh.page && x.kind == sh.kind && x.rect == sh.rect) {
            b.pdf_shapes.push(sh);
            changed = true;
        }
    }
    changed
}

fn prefetch_adjacent_lazy_image(state: &Rc<RefCell<AppState>>, cur_idx: usize) {
    let (book_id, next_job) = {
        let s = state.borrow();
        let ni = cur_idx + 1;
        let job = if ni < s.chapters.len() {
            match &s.chapters[ni].content {
                ChapterContent::LazyImage(img) if !img.loaded => Some((ni, img.clone())),
                _ => None,
            }
        } else { None };
        (s.current_book_id.clone(), job)
    };
    let Some((ni, mut img)) = next_job else { return; };
    let (tx, rx) = async_channel::bounded::<LazyImageData>(1);
    std::thread::spawn(move || {
        ensure_lazy_image_loaded(&mut img);
        let _ = tx.send_blocking(img);
    });
    let st_ui = Rc::clone(state);
    glib::spawn_future_local(async move {
        if let Ok(loaded) = rx.recv().await {
            let mut s = st_ui.borrow_mut();
            if s.current_book_id == book_id && ni < s.chapters.len() && matches!(s.chapters[ni].content, ChapterContent::LazyImage(_)) {
                s.chapters[ni].content = ChapterContent::LazyImage(loaded);
            }
        }
    });
}

fn plain_text_to_simple_html(txt: &str, dehyphenate: bool) -> String {
    let mut out = String::new();
    let normalized = txt.replace("\\r\\n", "\\n");
    // Conservative PDF line-end de-hyphenation (toggleable via Aa Options).
    // Joins only when the next line starts lowercase and the trailing token isn't a common compound prefix.
    let dehyph = if !dehyphenate {
        normalized
    } else {
        const COMPOUND_PREFIXES: &[&str] = &[
            "well", "self", "non", "pre", "post", "multi", "cross", "co", "re", "ex",
            "anti", "semi", "sub", "over", "under", "high", "low", "long", "short",
            "full", "half", "part", "all", "off", "in", "out", "up", "one", "two",
            "three", "state", "end", "the", "of", "to", "free", "open", "real", "user",
        ];
        let mut buf = String::with_capacity(normalized.len());
        let mut chars = normalized.chars().peekable();
        let mut cur_word = String::new();
        while let Some(ch) = chars.next() {
            if ch == '-' && !cur_word.is_empty() {
                let mut look = chars.clone();
                if look.next() == Some('\\n') {
                    while let Some(&sp) = look.peek() {
                        if sp == ' ' || sp == '\\t' { look.next(); } else { break; }
                    }
                    if let Some(&next_ch) = look.peek() {
                        let lower_word = cur_word.to_ascii_lowercase();
                        let is_compound = COMPOUND_PREFIXES.contains(&lower_word.as_str());
                        if next_ch.is_lowercase() && !is_compound {
                            chars.next();
                            while let Some(&sp) = chars.peek() {
                                if sp == ' ' || sp == '\\t' { chars.next(); } else { break; }
                            }
                            cur_word.clear();
                            continue;
                        }
                    }
                }
            }
            if ch.is_alphabetic() {
                cur_word.push(ch);
            } else {
                cur_word.clear();
            }
            buf.push(ch);
        }
        buf
    };
    for para in dehyph.split("\\n\\n") {
        let joined = para
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        if joined.is_empty() { continue; }
        let esc = joined
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        out.push_str(&format!("<p>{}</p>", esc));
    }
    out
}

fn load_chapter_at(
    state: &Rc<RefCell<AppState>>,
    idx: usize,
    override_pos: Option<(usize, String)>,
    use_saved_anchor: bool,
    _fragment: &str,
) {
    // Fast native path for Poppler PDF (zero WebKit, zero mutool fork)
    let native_pdf_fast = {
        let s = state.borrow();
        s.active_engine == ActiveEngine::NativePdf && !s.store.settings.pdf_reflow
    };
    if native_pdf_fast {
        {
            let mut s = state.borrow_mut();
            if s.chapters.is_empty() || idx >= s.chapters.len() { return; }
            s.current_chapter = idx;
            s.current_page = idx + 1;
            s.updating_scrubber = true;
            s.scrubber.set_value((idx + 1) as f64);
            s.updating_scrubber = false;
            s.hl_popover.popdown();
            s.reader_stack.set_visible_child_name("native_pdf");
            s.native_pdf.goto_page(idx);
        }
        schedule_save(state);
        update_custom_status_bar(state);
        return;
    }

    // Pure native routes: Pango/Cairo Reflow (EPUB/MOBI/FB2/DOCX/MD/TXT + PDF Reflow) & Cairo Images (CBZ/DJVU)
    let pdf_reflow_job = {
        let mut s = state.borrow_mut();
        if s.chapters.is_empty() || idx >= s.chapters.len() { return; }
        s.page_load_seq = s.page_load_seq.wrapping_add(1);
        let seq = s.page_load_seq;
        s.current_chapter = idx;
        s.updating_scrubber = true;
        s.scrubber.set_value((idx + 1) as f64);
        s.updating_scrubber = false;
        s.hl_popover.popdown();
        if let Some(ref bid) = s.current_book_id.clone() {
            if let Some(b) = s.store.books.get_mut(bid) {
                b.chapter = idx;
                b.last_opened = now_secs();
                b.last_opened_ms = now_millis();
            }
        }
        let (hls, init_off) = if let Some(ref bid) = s.current_book_id {
            if let Some(b) = s.store.books.get(bid) {
                let off = override_pos.as_ref().map(|(o, _)| *o).unwrap_or(if use_saved_anchor { b.char_offset } else { 0 });
                (b.highlights.clone(), off)
            } else { (Vec::new(), 0) }
        } else { (Vec::new(), 0) };

        if idx.abs_diff(s.last_evict_page) >= 4 {
            s.last_evict_page = idx;
            evict_distant_pdf_pages(&mut s.chapters, idx, 8);
        }

        let content_snap = s.chapters[idx].content.clone();
        let tot = s.chapters.len();
        match content_snap {
            ChapterContent::HtmlInline { html, .. } => {
                s.current_chapter_chars = html.len();
                s.active_engine = ActiveEngine::NativeReflow;
                s.reader_stack.set_visible_child_name("native_reflow");
                s.native_reflow.load_html(idx, &html, init_off, &s.store.settings, hls, &s.search_term);
                None
            }
            ChapterContent::HtmlFile { path, .. } => {
                let raw = fs::read_to_string(&path).unwrap_or_default();
                s.current_chapter_chars = raw.len();
                s.active_engine = ActiveEngine::NativeReflow;
                s.reader_stack.set_visible_child_name("native_reflow");
                s.native_reflow.load_html(idx, &raw, init_off, &s.store.settings, hls, &s.search_term);
                None
            }
            ChapterContent::ImagePath(p) => {
                s.active_engine = ActiveEngine::NativeImage;
                s.reader_stack.set_visible_child_name("native_image");
                s.native_image.apply_settings(&s.store.settings, s.image_zoom);
                s.native_image.show_path(idx, tot, p);
                s.current_page = idx + 1;
                s.total_pages = tot.max(1);
                None
            }
            ChapterContent::LazyImage(img) if img.loaded => {
                s.active_engine = ActiveEngine::NativeImage;
                s.reader_stack.set_visible_child_name("native_image");
                s.native_image.apply_settings(&s.store.settings, s.image_zoom);
                s.native_image.show_path(idx, tot, img.image_path);
                s.current_page = idx + 1;
                s.total_pages = tot.max(1);
                None
            }
            ChapterContent::LazyImage(img) => {
                let img_c = img.clone();
                let tot = s.chapters.len();
                s.active_engine = ActiveEngine::NativeImage;
                s.reader_stack.set_visible_child_name("native_image");
                s.native_image.apply_settings(&s.store.settings, s.image_zoom);
                s.current_page = idx + 1;
                s.total_pages = tot.max(1);
                let st_ld = Rc::clone(state);
                s.native_image.show_lazy(idx, tot, img_c, Box::new(move |loaded| {
                    let mut si = st_ld.borrow_mut();
                    if idx < si.chapters.len() && matches!(si.chapters[idx].content, ChapterContent::LazyImage(_)) {
                        si.chapters[idx].content = ChapterContent::LazyImage(loaded);
                    }
                }));
                None
            }
            ChapterContent::PdfPage(p) => {
                if p.reflow_loaded {
                    let body = if !p.reflow_html.trim().is_empty() {
                        p.reflow_html.clone()
                    } else {
                        plain_text_to_simple_html(&p.plain_text, s.store.settings.pdf_dehyphenate)
                    };
                    s.current_chapter_chars = p.plain_text.len();
                    s.active_engine = ActiveEngine::NativeReflow;
                    s.reader_stack.set_visible_child_name("native_reflow");
                    s.native_reflow.load_html(idx, &body, init_off, &s.store.settings, hls, &s.search_term);
                    None
                } else {
                    s.status_label.set_text(&format!("Reflowing PDF page {}...", idx + 1));
                    Some((seq, p.clone(), s.current_pdf_password.clone(), init_off, s.search_term.clone()))
                }
            }
        }
    };

    schedule_save(state);

    if let Some((seq, mut page_data, pw_opt, init_off, search_term)) = pdf_reflow_job {
        let (tx, rx) = async_channel::bounded::<(PdfPageData, SinglePageAnnots)>(1);
        std::thread::spawn(move || {
            let annots = ensure_pdf_page_loaded(&mut page_data, pw_opt.as_deref(), true);
            let _ = tx.send_blocking((page_data, annots));
        });
        let st_ui = Rc::clone(state);
        glib::spawn_future_local(async move {
            let Ok((loaded_page, annots)) = rx.recv().await else { return; };
            let added = {
                let mut s = st_ui.borrow_mut();
                let bid = s.current_book_id.clone();
                let added = merge_page_annots(&mut s.store, &bid, annots);
                if added { s.store.save(); }
                let body = if !loaded_page.reflow_html.trim().is_empty() {
                    loaded_page.reflow_html.clone()
                } else {
                    plain_text_to_simple_html(&loaded_page.plain_text, s.store.settings.pdf_dehyphenate)
                };
                let pt_len = loaded_page.plain_text.len();
                if idx < s.chapters.len() && matches!(s.chapters[idx].content, ChapterContent::PdfPage(_)) {
                    s.chapters[idx].content = ChapterContent::PdfPage(loaded_page);
                }
                if s.page_load_seq == seq && idx < s.chapters.len() {
                    let hls = bid.as_ref()
                        .and_then(|id| s.store.books.get(id))
                        .map(|b| b.highlights.clone())
                        .unwrap_or_default();
                    s.current_chapter_chars = pt_len;
                    s.active_engine = ActiveEngine::NativeReflow;
                    s.reader_stack.set_visible_child_name("native_reflow");
                    s.native_reflow.load_html(idx, &body, init_off, &s.store.settings, hls, &search_term);
                }
                added
            };
            if added { refresh_highlights(&st_ui); }
            update_custom_status_bar(&st_ui);
        });
        return;
    }

    let is_lazy_img = {
        let s = state.borrow();
        matches!(s.chapters.get(idx).map(|c| &c.content), Some(ChapterContent::LazyImage(_)))
    };
    if is_lazy_img {
        prefetch_adjacent_lazy_image(state, idx);
    }
    update_custom_status_bar(state);
}

fn prompt_and_add_pdf_shape(state: &Rc<RefCell<AppState>>, kind: &str, color: &str, rect: (f64, f64, f64, f64)) {
    let win = state.borrow().window.clone();
    let title = if kind == "stamp" { "PDF Stamp Text" } else { "PDF Sticky Note Text" };
    let dlg = gtk::Dialog::with_buttons(Some(title), Some(&win), gtk::DialogFlags::MODAL, &[("Cancel", gtk::ResponseType::Cancel), ("Add", gtk::ResponseType::Ok)]);
    let area = dlg.content_area(); area.set_border_width(12);
    let e = gtk::Entry::new();
    e.set_text(if kind == "stamp" { "APPROVED" } else { "Check this section" });
    area.pack_start(&e, true, true, 0); dlg.show_all();
    let resp = dlg.run();
    let lbl = e.text().trim().to_string();
    dlg.close();
    if resp == gtk::ResponseType::Ok && !lbl.is_empty() {
        {
            let mut s = state.borrow_mut();
            let page = s.current_chapter;
            if let Some(ref bid) = s.current_book_id.clone() {
                if let Some(b) = s.store.books.get_mut(bid) {
                    b.pdf_shapes.push(PdfShape { page, kind: kind.to_string(), color: color.to_string(), width: 2.5, label: lbl, rect });
                }
                s.store.save();
            }
        }
        refresh_overlays_on_active(state);
    }
}

fn confirm_and_open_uri(state: &Rc<RefCell<AppState>>, uri: &str) {
    if !uri.starts_with("http://") && !uri.starts_with("https://") { return; }
    let win = state.borrow().window.clone();
    let dlg = gtk::MessageDialog::new(Some(&win), gtk::DialogFlags::MODAL, gtk::MessageType::Question, gtk::ButtonsType::YesNo, "Open PDF External Link?");
    dlg.set_secondary_text(Some(uri));
    let r = dlg.run(); dlg.close();
    if r == gtk::ResponseType::Yes { let _ = Command::new("xdg-open").arg(uri).spawn(); }
}

fn save_embedded_pdf_annotations(state: &Rc<RefCell<AppState>>) {
    let (win, book_opt, pw) = {
        let s = state.borrow();
        (s.window.clone(), s.current_book_id.as_ref().and_then(|id| s.store.books.get(id)).cloned(), s.current_pdf_password.clone())
    };
    let Some(book) = book_opt else { return };
    let src = PathBuf::from(&book.path);
    let dlg = gtk::FileChooserDialog::with_buttons(
        Some("Save PDF with Embedded Annotations & Ink"), Some(&win), gtk::FileChooserAction::Save,
        &[("Cancel", gtk::ResponseType::Cancel), ("Overwrite Original", gtk::ResponseType::Accept), ("Save Copy", gtk::ResponseType::Apply)],
    );
    dlg.set_current_name(&format!("{}_annotated.pdf", book.title));
    let resp = dlg.run();
    let target_opt = if resp == gtk::ResponseType::Accept { Some(src.clone()) }
        else if resp == gtk::ResponseType::Apply { dlg.filename() }
        else { None };
    dlg.close();
    if let Some(out_p) = target_opt {
        let res = export_pdf_with_annotations(&src, &out_p, &book.highlights, &book.ink_strokes, &book.pdf_shapes, pw.as_deref());
        let ok = res.is_ok();
        let msg = res.unwrap_or_else(|e| e);
        if ok && out_p == src {
            let _ = fs::remove_dir_all(cache_dir().join(&book.id).join("mupdf"));
            let new_hash = content_fingerprint(&src);
            let mut s = state.borrow_mut();
            for ch in &mut s.chapters {
                if let ChapterContent::PdfPage(p) = &mut ch.content {
                    p.loaded = false;
                    p.reflow_loaded = false;
                    p.spans.clear();
                    p.plain_text.clear();
                    p.reflow_html.clear();
                }
            }
            if let Some(b) = s.store.books.get_mut(&book.id) {
                b.content_hash = new_hash;
            }
            let reopen = if s.active_engine == ActiveEngine::NativePdf { Some(s.current_chapter) } else { None };
            s.store.save();
            if let Some(pg) = reopen {
                s.native_pdf.open(&src, pw.as_deref().unwrap_or(""), pg);
            }
        }
        state.borrow().status_label.set_text(&msg);
    }
}

fn step_page(state: &Rc<RefCell<AppState>>, delta: i32) {
    let (eng, is_pdf_or_img, cur_chap, tot_chaps) = {
        let mut s = state.borrow_mut();
        s.store.pages_turned += 1;
        let is_img = matches!(s.chapters.get(s.current_chapter).map(|c| &c.content), Some(ChapterContent::PdfPage(_)) if !s.store.settings.pdf_reflow)
            || matches!(s.chapters.get(s.current_chapter).map(|c| &c.content), Some(ChapterContent::LazyImage(_)) | Some(ChapterContent::ImagePath(_)));
        (s.active_engine, is_img, s.current_chapter, s.chapters.len())
    };
    if eng == ActiveEngine::NativePdf {
        state.borrow().native_pdf.step_page(delta);
        return;
    }
    if eng == ActiveEngine::NativeReflow {
        state.borrow().native_reflow.step_page(delta);
        return;
    }
    if is_pdf_or_img {
        let next = (cur_chap as i32) + delta;
        if next >= 0 && (next as usize) < tot_chaps { load_chapter(state, next as usize, false, ""); }
    }
}

fn add_bookmark(state: &Rc<RefCell<AppState>>) {
    {
        let mut s = state.borrow_mut();
        let cur_chap = s.current_chapter;
        let cur_page = s.current_page;
        let title = s.chapters.get(cur_chap).map(|c| c.title.clone()).unwrap_or_else(|| format!("Section {}", cur_chap + 1));
        if let Some(ref bid) = s.current_book_id.clone() {
            if let Some(b) = s.store.books.get_mut(bid) {
                let off = b.char_offset; let anc = b.dom_anchor.clone();
                b.bookmarks.push(Bookmark { chapter: cur_chap, page: cur_page, char_offset: off, dom_anchor: anc, label: format!("{} (p.{})", title, cur_page), created: now_secs() });
            }
            s.store.save();
        }
        s.status_label.set_text("Bookmark added.");
    }
    refresh_bookmarks(state);
}

fn refresh_bookmarks(state: &Rc<RefCell<AppState>>) {
    let s = state.borrow();
    for c in s.bm_list.children() { s.bm_list.remove(&c); }
    if let Some(ref bid) = s.current_book_id {
        if let Some(b) = s.store.books.get(bid) {
            for (idx, bm) in b.bookmarks.iter().enumerate() {
                let hbox = gtk::Box::new(gtk::Orientation::Horizontal, 4);
                hbox.set_margin_start(8); hbox.set_margin_end(4); hbox.set_margin_top(4); hbox.set_margin_bottom(4);
                let lbl = gtk::Label::new(Some(&bm.label));
                lbl.set_xalign(0.0); lbl.set_ellipsize(pango::EllipsizeMode::End);
                let del_btn = gtk::Button::with_label("×");
                del_btn.set_relief(gtk::ReliefStyle::None);
                del_btn.set_tooltip_text(Some("Delete Bookmark"));
                let st_d = Rc::clone(state);
                del_btn.connect_clicked(move |_| {
                    {
                        let mut s_m = st_d.borrow_mut();
                        if let Some(ref bid2) = s_m.current_book_id.clone() {
                            if let Some(b2) = s_m.store.books.get_mut(bid2) {
                                if idx < b2.bookmarks.len() { b2.bookmarks.remove(idx); }
                            }
                            s_m.store.save();
                        }
                    }
                    refresh_bookmarks(&st_d);
                });
                hbox.pack_start(&lbl, true, true, 0);
                hbox.pack_end(&del_btn, false, false, 0);
                let row = gtk::ListBoxRow::new(); row.add(&hbox); s.bm_list.add(&row);
            }
        }
    }
    s.bm_list.show_all();
}

fn jump_to_bookmark(state: &Rc<RefCell<AppState>>, bm_idx: usize) {
    let target = {
        let s = state.borrow();
        s.current_book_id.as_ref()
            .and_then(|bid| s.store.books.get(bid))
            .and_then(|b| b.bookmarks.get(bm_idx))
            .map(|bm| (bm.chapter, bm.char_offset, bm.dom_anchor.clone()))
    };
    if let Some((ch, off, anc)) = target {
        load_chapter_at(state, ch, Some((off, anc)), false, "");
    }
}

fn add_highlight(state: &Rc<RefCell<AppState>>, color: &str, ask_note: bool) {
    let (sel_opt, win, style) = {
        let s = state.borrow();
        (s.pending_sel.clone(), s.window.clone(), s.hl_style_combo.active_id().map(|x| x.to_string()).unwrap_or_else(|| "highlight".to_string()))
    };
    let Some(sel) = sel_opt else { return };
    let mut note_str = String::new();
    if ask_note {
        let dlg = gtk::Dialog::with_buttons(Some("Add Reading Note"), Some(&win), gtk::DialogFlags::MODAL, &[("Cancel", gtk::ResponseType::Cancel), ("Save", gtk::ResponseType::Ok)]);
        let area = dlg.content_area(); area.set_border_width(12);
        let entry = gtk::Entry::new(); entry.set_placeholder_text(Some("Write note...")); entry.set_width_chars(42); area.pack_start(&entry, true, true, 0);
        dlg.show_all();
        let resp = dlg.run();
        if resp == gtk::ResponseType::Ok {
            note_str = entry.text().trim().to_string();
        }
        dlg.close();
        if resp != gtk::ResponseType::Ok { return; }
    }
    {
        let mut s = state.borrow_mut();
        let cur_chap = s.current_chapter;
        let chap_title = s.chapters.get(cur_chap).map(|c| c.title.clone()).unwrap_or_default();
        if let Some(ref bid) = s.current_book_id.clone() {
            if let Some(b) = s.store.books.get_mut(bid) {
                b.highlights.push(Highlight {
                    chapter: cur_chap, chapter_title: chap_title, start_char: sel.start, end_char: sel.end,
                    text: sel.text, color: color.to_string(), style, note: note_str, created: now_secs(), pdf_rect: sel.pdf_rect,
                });
            }
            s.store.save();
        }
        s.pending_sel = None; s.hl_popover.popdown();
    }
    refresh_highlights(state);
    refresh_overlays_on_active(state);
    show_toast(state, "Highlight saved");
}

fn show_info_bubble(state: &Rc<RefCell<AppState>>, title: &str, body: &str, note_mode: bool, show_ai_cfg: bool) {
    let s = state.borrow();
    let (x, y) = s.last_sel_anchor;
    let vw = s.reader_stack.allocated_width().max(1);
    let vh = s.reader_stack.allocated_height().max(1);
    let rx = (x.round() as i32).clamp(24, (vw - 24).max(24));
    let ry = (y.round() as i32).clamp(16, (vh - 24).max(16));
    s.info_title_lbl.set_text(title);
    s.info_body_lbl.set_text(body);
    s.info_body_scroll.set_visible(!note_mode);
    s.info_note_box.set_visible(note_mode);
    s.info_ai_cfg_btn.set_visible(show_ai_cfg);
    s.info_popover.set_pointing_to(&gdk::Rectangle::new(rx, ry, 2, 2));
    s.info_popover.set_position(if ry > vh - 240 { gtk::PositionType::Top } else { gtk::PositionType::Bottom });
    s.info_popover.popup();
    if note_mode {
        s.info_note_entry.grab_focus();
    }
}

fn open_inline_note_bubble(state: &Rc<RefCell<AppState>>) {
    let excerpt = {
        let s = state.borrow();
        let Some(ref sel) = s.pending_sel else { return };
        s.hl_popover.popdown();
        s.info_note_entry.set_text("");
        sel.text.chars().take(42).collect::<String>()
    };
    show_info_bubble(state, &format!("Note · \\"{}\\"", excerpt), "", true, false);
}

fn save_inline_note_bubble(state: &Rc<RefCell<AppState>>) {
    let (sel_opt, style, color, note_str) = {
        let s = state.borrow();
        (
            s.pending_sel.clone(),
            s.hl_style_combo.active_id().map(|x| x.to_string()).unwrap_or_else(|| "highlight".to_string()),
            s.info_note_color_combo.active_id().map(|x| x.to_string()).unwrap_or_else(|| "yellow".to_string()),
            s.info_note_entry.text().trim().to_string(),
        )
    };
    let Some(sel) = sel_opt else {
        state.borrow().info_popover.popdown();
        return;
    };
    {
        let mut s = state.borrow_mut();
        let cur_chap = s.current_chapter;
        let chap_title = s.chapters.get(cur_chap).map(|c| c.title.clone()).unwrap_or_default();
        if let Some(ref bid) = s.current_book_id.clone() {
            if let Some(b) = s.store.books.get_mut(bid) {
                b.highlights.push(Highlight {
                    chapter: cur_chap, chapter_title: chap_title, start_char: sel.start, end_char: sel.end,
                    text: sel.text, color, style, note: note_str, created: now_secs(), pdf_rect: sel.pdf_rect,
                });
            }
            s.store.save();
        }
        s.pending_sel = None;
        s.info_popover.popdown();
        s.hl_popover.popdown();
    }
    refresh_highlights(state);
    refresh_overlays_on_active(state);
    show_toast(state, "Highlight & note saved");
}

fn dismiss_selection_popup(state: &Rc<RefCell<AppState>>) {
    let mut s = state.borrow_mut();
    s.info_req_gen = s.info_req_gen.wrapping_add(1);
    s.pending_sel = None;
    s.hl_popover.popdown();
    s.info_popover.popdown();
}

fn dismiss_selection_or_toggle_hud(state: &Rc<RefCell<AppState>>) {
    let was_open = {
        let mut s = state.borrow_mut();
        if s.hl_popover.is_visible() || s.info_popover.is_visible() {
            s.info_req_gen = s.info_req_gen.wrapping_add(1);
            s.pending_sel = None;
            s.hl_popover.popdown();
            s.info_popover.popdown();
            true
        } else {
            false
        }
    };
    if !was_open { toggle_reader_hud(state); }
}

fn show_selection_popup(state: &Rc<RefCell<AppState>>, x: f64, y: f64) {
    let mut s = state.borrow_mut();
    s.last_sel_anchor = (x, y);
    s.info_popover.popdown();
    let vw = s.reader_stack.allocated_width().max(1);
    let vh = s.reader_stack.allocated_height().max(1);
    let rx = (x.round() as i32).clamp(20, (vw - 20).max(20));
    let ry = (y.round() as i32).clamp(16, (vh - 20).max(16));
    s.hl_popover.set_pointing_to(&gdk::Rectangle::new(rx, ry, 2, 2));
    s.hl_popover.set_position(if ry < 110 { gtk::PositionType::Bottom } else { gtk::PositionType::Top });
    s.hl_popover.popup();
}

fn copy_selection_to_clipboard(state: &Rc<RefCell<AppState>>) {
    let txt = state.borrow().pending_sel.as_ref().map(|p| p.text.clone()).unwrap_or_default();
    if txt.trim().is_empty() { return; }
    let cb = gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD);
    cb.set_text(&txt);
    cb.store();
    state.borrow().hl_popover.popdown();
    show_toast(state, "Copied to clipboard");
}

fn create_quote_card_from_selection(state: &Rc<RefCell<AppState>>) {
    let (sel_opt, book_opt, win) = {
        let s = state.borrow();
        (s.pending_sel.clone(), s.current_book_id.as_ref().and_then(|id| s.store.books.get(id)).cloned(), s.window.clone())
    };
    let (Some(sel), Some(book)) = (sel_opt, book_opt) else { return };
    let hl = Highlight { text: sel.text, ..Default::default() };
    let default_png = quotes_dir().join(format!("{}_{}.png", book.id, now_secs()));
    match generate_quote_card_png(&book.title, &book.author, &hl, &default_png) {
        Ok(p) => {
            let dlg = gtk::MessageDialog::new(Some(&win), gtk::DialogFlags::MODAL, gtk::MessageType::Info, gtk::ButtonsType::Ok, "Visual Quote Card Exported");
            dlg.set_secondary_text(Some(&format!("Saved shareable PNG card to:\\n{}", p.display())));
            dlg.run(); dlg.close();
        }
        Err(e) => {
            let dlg = gtk::MessageDialog::new(Some(&win), gtk::DialogFlags::MODAL, gtk::MessageType::Error, gtk::ButtonsType::Ok, "Quote Card Failed");
            dlg.set_secondary_text(Some(&e)); dlg.run(); dlg.close();
        }
    }
}

fn lookup_selected_word(state: &Rc<RefCell<AppState>>) {
    let (word, sd_dir) = {
        let s = state.borrow();
        let w = s.pending_sel.as_ref().map(|p| p.text.clone()).unwrap_or_default();
        (w, s.store.settings.stardict_dir.clone())
    };
    let first = word.split_whitespace().next().unwrap_or(&word);
    let clean = first.trim_matches(|c: char| !c.is_alphanumeric() && c != '-' && c != '\\'');
    if clean.is_empty() { return; }

    if let Some((dict_name, def)) = lookup_stardict_offline(clean, &sd_dir) {
        let snippet: String = def.chars().take(1200).collect();
        show_info_bubble(state, &format!("{} — {}", clean, dict_name), &snippet, false, false);
        return;
    }
    let fallback_msg = if Command::new("goldendict").arg(clean).spawn().is_ok() {
        format!("No offline StarDict entry found in {}. Opened '{}' in GoldenDict.", sd_dir, clean)
    } else {
        let encoded: String = clean.bytes().map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => (b as char).to_string(),
            _ => format!("%{:02X}", b),
        }).collect();
        let _ = Command::new("xdg-open").arg(&format!("https://en.wiktionary.org/wiki/{}", encoded)).spawn();
        format!("No offline StarDict entry found in {}. Opening Wiktionary for '{}'.", sd_dir, clean)
    };
    show_info_bubble(state, &format!("Dictionary · {}", clean), &fallback_msg, false, false);
}

fn translate_selected_text(state: &Rc<RefCell<AppState>>) {
    let (txt, lang, enabled, req_id) = {
        let mut s = state.borrow_mut();
        s.info_req_gen = s.info_req_gen.wrapping_add(1);
        (
            s.pending_sel.as_ref().map(|p| p.text.clone()).unwrap_or_default(),
            s.store.settings.translate_lang.clone(),
            s.store.settings.enable_translate,
            s.info_req_gen,
        )
    };
    if txt.trim().is_empty() { return; }
    if !enabled {
        show_info_bubble(
            state,
            "Online Translate Disabled (Opt-in)",
            "Online Translate is off by default for privacy. Enable it in Aa Options or AI Settings to send selected text to https://translate.googleapis.com/translate_a/single.",
            false,
            true,
        );
        return;
    }
    state.borrow().status_label.set_text("Translating selection...");
    show_info_bubble(state, &format!("Translate ({})", lang), "Translating selection…", false, false);
    let (tx, rx) = async_channel::bounded::<Result<String, String>>(1);
    let lang_bg = lang.clone();
    std::thread::spawn(move || {
        let _ = tx.send_blocking(translate_inline_online(&txt, &lang_bg));
    });
    let st = Rc::clone(state);
    glib::spawn_future_local(async move {
        if let Ok(res) = rx.recv().await {
            let msg = res.unwrap_or_else(|e| e);
            let s = st.borrow();
            if s.info_req_gen == req_id && s.info_popover.is_visible() {
                s.status_label.set_text("Translation ready.");
                s.info_title_lbl.set_text(&format!("Translate ({})", lang));
                s.info_body_lbl.set_text(&msg);
            }
        }
    });
}

fn ask_ai_on_selection(state: &Rc<RefCell<AppState>>) {
    let (txt, prov_opt, enabled, req_id) = {
        let mut s = state.borrow_mut();
        s.info_req_gen = s.info_req_gen.wrapping_add(1);
        let txt = s.pending_sel.as_ref().map(|p| p.text.clone()).unwrap_or_default();
        let aid = &s.store.settings.active_ai_provider_id;
        let p = s.store.settings.ai_providers.iter().find(|x| &x.id == aid).or_else(|| s.store.settings.ai_providers.first()).cloned();
        (txt, p, s.store.settings.enable_ai, s.info_req_gen)
    };
    let Some(prov) = prov_opt else { return };
    if txt.trim().is_empty() { return; }
    let endpoint = match validate_ai_endpoint(&prov) {
        Ok(u) => u,
        Err(err) => {
            show_info_bubble(state, "Insecure Endpoint Refused", &err, false, true);
            return;
        }
    };
    if !enabled {
        let msg = format!(
            "AI Dictionary is off by default for privacy. Enable it in Aa Options or AI Settings to send selected text to {} ({}). API keys are stored in the libsecret keyring only (never written to plain files).",
            prov.name, endpoint
        );
        show_info_bubble(state, "Ask AI Disabled (Opt-in)", &msg, false, true);
        return;
    }

    state.borrow().status_label.set_text(&format!("Asking {}...", prov.name));
    show_info_bubble(state, &format!("Ask AI · {}", prov.name), &format!("Thinking… ({})", endpoint), false, true);
    let mode = if txt.split_whitespace().count() > 4 { "explain" } else { "define" };
    let prov_bg = prov.clone();
    let (tx, rx) = async_channel::bounded::<Result<String, String>>(1);
    std::thread::spawn(move || {
        let _ = tx.send_blocking(query_ai_provider(&prov_bg, &txt, mode));
    });
    let st = Rc::clone(state);
    glib::spawn_future_local(async move {
        if let Ok(res_raw) = rx.recv().await {
            let res = res_raw.unwrap_or_else(|e| e);
            let s = st.borrow();
            if s.info_req_gen == req_id && s.info_popover.is_visible() {
                s.status_label.set_text("AI response ready.");
                s.info_title_lbl.set_text(&format!("AI · {}", prov.name));
                s.info_body_lbl.set_text(&res);
            }
        }
    });
}

fn refresh_highlights(state: &Rc<RefCell<AppState>>) {
    let s = state.borrow();
    for c in s.hl_list.children() { s.hl_list.remove(&c); }
    if let Some(ref bid) = s.current_book_id {
        if let Some(b) = s.store.books.get(bid) {
            for (idx, hl) in b.highlights.iter().enumerate() {
                let bx = gtk::Box::new(gtk::Orientation::Vertical, 4); bx.set_border_width(6);
                let excerpt: String = hl.text.chars().take(80).collect();
                let lbl = gtk::Label::new(Some(&format!("[{}·{}] {}", hl.style, hl.color.to_uppercase(), excerpt)));
                lbl.set_xalign(0.0); lbl.set_line_wrap(true); lbl.set_max_width_chars(28); bx.pack_start(&lbl, false, false, 0);
                if !hl.note.is_empty() {
                    let n_lbl = gtk::Label::new(Some(&format!("Note: {}", hl.note)));
                    n_lbl.set_xalign(0.0); n_lbl.set_line_wrap(true); bx.pack_start(&n_lbl, false, false, 0);
                }
                let act_row = gtk::Box::new(gtk::Orientation::Horizontal, 4);
                let edit_btn = gtk::Button::with_label("Edit Note");
                edit_btn.set_relief(gtk::ReliefStyle::None);
                let st_e = Rc::clone(state);
                let cur_note = hl.note.clone();
                let bid_owner = bid.clone();
                edit_btn.connect_clicked(move |_| {
                    let win = st_e.borrow().window.clone();
                    let dlg = gtk::Dialog::with_buttons(Some("Edit Reading Note"), Some(&win), gtk::DialogFlags::MODAL, &[("Cancel", gtk::ResponseType::Cancel), ("Save", gtk::ResponseType::Ok)]);
                    let area = dlg.content_area(); area.set_border_width(12);
                    let entry = gtk::Entry::new(); entry.set_width_chars(40); entry.set_text(&cur_note); area.pack_start(&entry, true, true, 0);
                    dlg.show_all();
                    let resp = dlg.run();
                    let new_note = entry.text().trim().to_string();
                    dlg.close();
                    if resp == gtk::ResponseType::Ok {
                        {
                            let mut s_m = st_e.borrow_mut();
                            if s_m.current_book_id.as_deref() == Some(bid_owner.as_str()) {
                                if let Some(b2) = s_m.store.books.get_mut(&bid_owner) {
                                    if let Some(h2) = b2.highlights.get_mut(idx) { h2.note = new_note; }
                                }
                                s_m.store.save();
                            }
                        }
                        refresh_highlights(&st_e);
                        refresh_overlays_on_active(&st_e);
                    }
                });
                let del_btn = gtk::Button::with_label("×");
                del_btn.set_relief(gtk::ReliefStyle::None);
                del_btn.set_tooltip_text(Some("Delete Highlight"));
                let st_d = Rc::clone(state);
                let bid_del = bid.clone();
                del_btn.connect_clicked(move |_| {
                    {
                        let mut s_m = st_d.borrow_mut();
                        if s_m.current_book_id.as_deref() == Some(bid_del.as_str()) {
                            if let Some(b2) = s_m.store.books.get_mut(&bid_del) {
                                if idx < b2.highlights.len() { b2.highlights.remove(idx); }
                            }
                            s_m.store.save();
                        }
                    }
                    refresh_highlights(&st_d);
                    refresh_overlays_on_active(&st_d);
                });
                act_row.pack_start(&edit_btn, false, false, 0);
                act_row.pack_end(&del_btn, false, false, 0);
                bx.pack_start(&act_row, false, false, 0);
                let row = gtk::ListBoxRow::new(); row.add(&bx); s.hl_list.add(&row);
            }
        }
    }
    s.hl_list.show_all();
}

fn jump_to_highlight(state: &Rc<RefCell<AppState>>, hl_idx: usize) {
    let target = {
        let s = state.borrow();
        s.current_book_id.as_ref()
            .and_then(|bid| s.store.books.get(bid))
            .and_then(|b| b.highlights.get(hl_idx))
            .map(|h| (h.chapter, h.start_char.max(0) as usize))
    };
    if let Some((ch, off)) = target {
        load_chapter_at(state, ch, Some((off, String::new())), false, "");
    }
}

fn export_notes_dialog(state: &Rc<RefCell<AppState>>) {
    let (win, book_opt) = { let s = state.borrow(); (s.window.clone(), s.current_book_id.as_ref().and_then(|id| s.store.books.get(id)).cloned()) };
    let Some(book) = book_opt else { return };
    let dlg = gtk::FileChooserDialog::with_buttons(Some("Export Notes to Markdown"), Some(&win), gtk::FileChooserAction::Save, &[("Cancel", gtk::ResponseType::Cancel), ("Save", gtk::ResponseType::Accept)]);
    dlg.set_current_name(&format!("{}_notes.md", book.title));
    if dlg.run() == gtk::ResponseType::Accept {
        if let Some(out) = dlg.filename() {
            let mut md = format!("# {} — Reading Notes\\n\\n", book.title);
            for hl in &book.highlights {
                md.push_str(&format!("## {} ({} / {})\\n> {}\\n\\n", hl.chapter_title, hl.style, hl.color, hl.text));
                if !hl.note.is_empty() { md.push_str(&format!("**Note:** {}\\n\\n", hl.note)); }
            }
            let _ = fs::write(&out, md);
        }
    }
    dlg.close();
}

fn export_mrexpt_dialog(state: &Rc<RefCell<AppState>>) {
    let (win, book_opt) = { let s = state.borrow(); (s.window.clone(), s.current_book_id.as_ref().and_then(|id| s.store.books.get(id)).cloned()) };
    let Some(book) = book_opt else { return };
    let dlg = gtk::FileChooserDialog::with_buttons(Some("Export Android Moon+ (.mrexpt)"), Some(&win), gtk::FileChooserAction::Save, &[("Cancel", gtk::ResponseType::Cancel), ("Save", gtk::ResponseType::Accept)]);
    dlg.set_current_name(&format!("{}.mrexpt", book.title));
    if dlg.run() == gtk::ResponseType::Accept {
        if let Some(out) = dlg.filename() {
            let _ = sync::export_book_mrexpt(&book, &out);
        }
    }
    dlg.close();
}

fn find_next_in_book(state: &Rc<RefCell<AppState>>) {
    let (eng, term, is_fixed_pdf) = {
        let mut s = state.borrow_mut();
        let term = s.find_entry.text().trim().to_string();
        if term.is_empty() { return; }
        s.search_term = term.clone();
        let fixed = matches!(s.chapters.get(s.current_chapter).map(|c| &c.content), Some(ChapterContent::PdfPage(_)) if !s.store.settings.pdf_reflow)
            || matches!(s.chapters.get(s.current_chapter).map(|c| &c.content), Some(ChapterContent::LazyImage(_)) | Some(ChapterContent::ImagePath(_)));
        (s.active_engine, term, fixed)
    };
    if eng == ActiveEngine::NativePdf {
        state.borrow().native_pdf.search(&term, true);
        return;
    }
    if eng == ActiveEngine::NativeReflow {
        state.borrow().native_reflow.set_search_term(&term);
        find_next_chapter_in_book(state);
        return;
    }
    if is_fixed_pdf {
        find_next_chapter_in_book(state);
    }
}

fn find_next_chapter_in_book(state: &Rc<RefCell<AppState>>) {
    let pdf_search_opt = {
        let mut s = state.borrow_mut();
        let term = s.find_entry.text().trim().to_string();
        if term.is_empty() { return; }
        s.search_term = term.clone();
        if let Some(ChapterContent::PdfPage(p)) = s.chapters.first().map(|c| &c.content) {
            s.status_label.set_text("Searching PDF...");
            Some((p.pdf_path.clone(), s.current_pdf_password.clone(), term, s.current_chapter, s.current_book_id.clone()))
        } else {
            None
        }
    };

    if let Some((pdf_path, pw_opt, term, cur_idx, book_id)) = pdf_search_opt {
        let (tx, rx) = async_channel::bounded::<Option<usize>>(1);
        let q_bg = term.clone();
        std::thread::spawn(move || {
            let _ = tx.send_blocking(search_pdf_streaming(&pdf_path, pw_opt.as_deref(), &q_bg, cur_idx));
        });
        let st_ui = Rc::clone(state);
        glib::spawn_future_local(async move {
            let Ok(found_opt) = rx.recv().await else { return; };
            let jump_to = {
                let s = st_ui.borrow();
                if s.current_book_id != book_id || s.search_term != term {
                    None
                } else if let Some(pg) = found_opt {
                    Some(pg)
                } else {
                    s.status_label.set_text("No matches found in PDF.");
                    None
                }
            };
            if let Some(pg) = jump_to {
                load_chapter(&st_ui, pg, false, "");
            }
        });
        return;
    }

    let target_chap = {
        let mut s = state.borrow_mut();
        let term = s.find_entry.text().trim().to_string();
        if term.is_empty() { return; }
        let q = term.to_ascii_lowercase();
        s.search_term = term;
        let tot = s.chapters.len(); if tot == 0 { return; }
        let start = (s.current_chapter + 1) % tot;
        let mut found = None;
        for step in 0..tot {
            let idx = (start + step) % tot;
            let matched = match &s.chapters[idx].content {
                ChapterContent::HtmlFile { path, plain_text } if plain_text.is_empty() => {
                    fs::read_to_string(path).unwrap_or_default().to_ascii_lowercase().contains(&q)
                }
                _ => chapter_plain_text(&s.chapters[idx]).to_ascii_lowercase().contains(&q),
            };
            if matched { found = Some(idx); break; }
        }
        if found.is_none() {
            s.status_label.set_text("No matches found in book.");
        }
        found
    };
    if let Some(ch) = target_chap { load_chapter(state, ch, false, ""); }
}

fn toggle_fullscreen(state: &Rc<RefCell<AppState>>) {
    let mut s = state.borrow_mut();
    if s.is_fullscreen { s.window.unfullscreen(); s.is_fullscreen = false; }
    else { s.window.fullscreen(); s.is_fullscreen = true; }
}

fn toggle_autoscroll(state: &Rc<RefCell<AppState>>, active: bool) {
    if !active { stop_autoscroll(state); return; }
    stop_autoscroll(state);
    let st = Rc::clone(state);
    let id = glib::timeout_add_local(std::time::Duration::from_millis(80), move || {
        let s = st.borrow();
        let spd = s.store.settings.auto_scroll_speed.max(1) as f64;
        match s.active_engine {
            ActiveEngine::NativePdf => s.native_pdf.scroll_step(spd * 1.4),
            ActiveEngine::NativeReflow => s.native_reflow.scroll_step(spd * 1.4),
            _ => {}
        }
        glib::ControlFlow::Continue
    });
    state.borrow_mut().auto_scroll_source = Some(id);
}

fn stop_autoscroll(state: &Rc<RefCell<AppState>>) {
    let btn = {
        let mut s = state.borrow_mut();
        if let Some(src) = s.auto_scroll_source.take() { src.remove(); }
        s.autoscroll_btn.clone()
    };
    if btn.is_active() { btn.set_active(false); }
}

// =========================================================================
// INTERACTIVE SENTENCE-BY-SENTENCE TTS + REGEX RULES + SLEEP TIMER (#15)
// =========================================================================
fn split_sentences_with_regex(raw: &str, rules: &[TtsRegexRule]) -> Vec<String> {
    let mut text = raw.to_string();
    for r in rules {
        if r.enabled && !r.pattern.is_empty() {
            if let Ok(re) = Regex::new(&r.pattern) {
                text = re.replace_all(&text, r.replacement.as_str()).to_string();
            }
        }
    }
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in text.chars() {
        cur.push(ch);
        if (matches!(ch, '.' | '!' | '?') && cur.len() > 28) || ch == '\\n' || cur.len() > 240 {
            let trimmed = cur.split_whitespace().collect::<Vec<_>>().join(" ");
            if trimmed.len() > 1 { out.push(trimmed); }
            cur.clear();
        }
    }
    let tail = cur.split_whitespace().collect::<Vec<_>>().join(" ");
    if tail.len() > 1 { out.push(tail); }
    out
}

fn toggle_tts(state: &Rc<RefCell<AppState>>) {
    let already_active = state.borrow().tts_state.lock().unwrap().active;
    if already_active { stop_tts(state); return; }

    let (sentences, start_idx, rate, pitch, sleep_mins, tts_state_arc, tts_child_arc) = {
        let mut s = state.borrow_mut();
        let native_pdf_txt = if s.active_engine == ActiveEngine::NativePdf {
            s.native_pdf.extract_current_page_text()
        } else {
            String::new()
        };
        let raw = if !native_pdf_txt.is_empty() {
            native_pdf_txt.as_str()
        } else {
            s.chapters.get(s.current_chapter).map(|c| chapter_plain_text(c)).unwrap_or("")
        };
        let sents = split_sentences_with_regex(raw, &s.store.tts_regex_rules);
        if sents.is_empty() { return; }
        if let Some(src) = s.tts_poll_source.take() { src.remove(); }

        let sel_probe: String = s.pending_sel.as_ref().map(|p| p.text.trim().chars().take(28).collect()).unwrap_or_default();
        let saved_off = s.current_book_id.as_ref().and_then(|id| s.store.books.get(id)).map(|b| b.char_offset).unwrap_or(0);
        let mut start_i = 0usize;
        if !sel_probe.is_empty() {
            if let Some(pos) = sents.iter().position(|sent| sent.contains(&sel_probe)) {
                start_i = pos;
            }
        } else if saved_off > 40 {
            let mut acc = 0usize;
            for (i, sent) in sents.iter().enumerate() {
                if acc + sent.len() >= saved_off { start_i = i; break; }
                acc += sent.len() + 1;
            }
        }

        let deadline = if s.store.settings.tts_sleep_mins > 0 {
            Some(now_secs() + (s.store.settings.tts_sleep_mins as u64) * 60)
        } else { None };
        {
            let mut ts = s.tts_state.lock().unwrap();
            ts.active = true; ts.paused = false; ts.stop_requested = false;
            ts.current_sentence = None; ts.sleep_deadline = deadline; ts.finished = false;
        }
        s.tts_btn.set_label("■ TTS");
        s.tts_pause_btn.set_label("⏸");
        (sents, start_i, s.store.settings.tts_rate, s.store.settings.tts_pitch, s.store.settings.tts_sleep_mins, Arc::clone(&s.tts_state), Arc::clone(&s.tts_child))
    };
    let _ = sleep_mins;

    let ts_bg = Arc::clone(&tts_state_arc);
    let ch_bg = Arc::clone(&tts_child_arc);
    std::thread::spawn(move || {
        let mut idx = start_idx;
        while idx < sentences.len() {
            {
                let st = ts_bg.lock().unwrap();
                if st.stop_requested { break; }
                if let Some(dl) = st.sleep_deadline { if now_secs() >= dl { break; } }
                if st.paused {
                    drop(st);
                    std::thread::sleep(std::time::Duration::from_millis(120));
                    continue;
                }
            }
            let sent = &sentences[idx];
            {
                let mut st = ts_bg.lock().unwrap();
                st.current_sentence = Some(sent.clone());
            }
            let spawned = Command::new("spd-say")
                .arg("-r").arg(rate.to_string()).arg("-p").arg(pitch.to_string()).arg("-w").arg(sent).spawn()
                .or_else(|_| Command::new("espeak-ng").arg(sent).spawn())
                .or_else(|_| Command::new("espeak").arg(sent).spawn());
            if let Ok(child) = spawned {
                *ch_bg.lock().unwrap() = Some(child);
                loop {
                    let done = {
                        let mut g = ch_bg.lock().unwrap();
                        if let Some(ref mut c) = *g { c.try_wait().ok().flatten().is_some() } else { true }
                    };
                    if done { break; }
                    let paused_or_stop = {
                        let st = ts_bg.lock().unwrap();
                        st.stop_requested || st.paused
                    };
                    if paused_or_stop {
                        if let Some(mut c) = ch_bg.lock().unwrap().take() { let _ = c.kill(); }
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(60));
                }
                *ch_bg.lock().unwrap() = None;
            } else { break; }

            let was_paused = ts_bg.lock().unwrap().paused;
            if !was_paused { idx += 1; }
        }
        let mut st = ts_bg.lock().unwrap();
        st.active = false;
        st.finished = true;
    });

    let st_ui = Rc::clone(state);
    let poll = glib::timeout_add_local(std::time::Duration::from_millis(140), move || {
        let (sent_opt, finished) = {
            let s = st_ui.borrow();
            let mut ts = s.tts_state.lock().unwrap();
            (ts.current_sentence.take(), ts.finished)
        };
        if let Some(sent) = sent_opt {
            let s = st_ui.borrow();
            if s.active_engine == ActiveEngine::NativeReflow {
                s.native_reflow.set_tts_sentence(&sent);
            }
        }
        if finished {
            {
                let mut s = st_ui.borrow_mut();
                s.tts_poll_source = None;
                s.tts_btn.set_label("♪ TTS");
                s.tts_pause_btn.set_label("⏸");
                s.native_reflow.set_tts_sentence("");
            }
            return glib::ControlFlow::Break;
        }
        glib::ControlFlow::Continue
    });
    state.borrow_mut().tts_poll_source = Some(poll);
}

fn toggle_pause_tts(state: &Rc<RefCell<AppState>>) {
    let s = state.borrow();
    let mut ts = s.tts_state.lock().unwrap();
    if !ts.active { return; }
    ts.paused = !ts.paused;
    let lbl = if ts.paused { "▶" } else { "⏸" };
    s.tts_pause_btn.set_label(lbl);
}

fn stop_tts(state: &Rc<RefCell<AppState>>) {
    let (poll_opt, tts_state_arc, tts_child_arc, tts_btn, tts_pause_btn, reflow) = {
        let mut s = state.borrow_mut();
        (
            s.tts_poll_source.take(),
            Arc::clone(&s.tts_state),
            Arc::clone(&s.tts_child),
            s.tts_btn.clone(),
            s.tts_pause_btn.clone(),
            s.native_reflow.clone(),
        )
    };
    if let Some(src) = poll_opt { src.remove(); }
    {
        let mut ts = tts_state_arc.lock().unwrap();
        ts.stop_requested = true; ts.active = false; ts.paused = false; ts.finished = true;
    }
    if let Some(mut c) = tts_child_arc.lock().unwrap().take() { let _ = c.kill(); }
    let _ = Command::new("spd-say").arg("-C").spawn();
    tts_btn.set_label("♪ TTS");
    tts_pause_btn.set_label("⏸");
    reflow.set_tts_sentence("");
}

fn show_stats_dialog(state: &Rc<RefCell<AppState>>) {
    let s = state.borrow();
    let total = s.store.books.len();
    let finished = s.store.books.values().filter(|b| b.progress_pct >= 98).count();
    let hls: usize = s.store.books.values().map(|b| b.highlights.len()).sum();
    let inks: usize = s.store.books.values().map(|b| b.ink_strokes.len() + b.pdf_shapes.len()).sum();
    let mins = s.store.reading_seconds / 60;
    let pages = s.store.pages_turned;
    let dlg = gtk::MessageDialog::new(Some(&s.window), gtk::DialogFlags::MODAL, gtk::MessageType::Info, gtk::ButtonsType::Ok, "Reading Statistics");
    dlg.set_secondary_text(Some(&format!(
        "Books in My Shelf: {}\\nCompleted Books: {}\\nPages Turned: {}\\nHighlights & Notes: {}\\nPDF Ink & Shapes: {}\\nTotal Reading Time: {} minutes",
        total, finished, pages, hls, inks, mins
    )));
    dlg.run(); dlg.close();
}

fn handle_key_press(state: &Rc<RefCell<AppState>>, ev: &gdk::EventKey) -> glib::Propagation {
    let kv = ev.keyval();
    let ctrl = ev.state().contains(gdk::ModifierType::CONTROL_MASK);
    if kv == key::F11 { toggle_fullscreen(state); return glib::Propagation::Stop; }
    if ctrl && (kv == key::f || kv == key::F) {
        let s = state.borrow(); let active = !s.search_bar.is_search_mode();
        s.search_bar.set_search_mode(active); if active { s.find_entry.grab_focus(); }
        return glib::Propagation::Stop;
    }
    if ctrl && (kv == key::d || kv == key::D) { add_bookmark(state); return glib::Propagation::Stop; }
    if ctrl && (kv == key::plus || kv == key::equal || kv == key::KP_Add) {
        let eng = { let mut s = state.borrow_mut(); s.image_zoom = (s.image_zoom + 0.16).clamp(0.45, 4.0); s.active_engine };
        if eng == ActiveEngine::NativePdf { state.borrow().native_pdf.adjust_zoom(0.16); return glib::Propagation::Stop; }
        if eng == ActiveEngine::NativeImage { apply_live_settings(state); return glib::Propagation::Stop; }
    }
    if ctrl && (kv == key::minus || kv == key::KP_Subtract) {
        let eng = { let mut s = state.borrow_mut(); s.image_zoom = (s.image_zoom - 0.16).clamp(0.45, 4.0); s.active_engine };
        if eng == ActiveEngine::NativePdf { state.borrow().native_pdf.adjust_zoom(-0.16); return glib::Propagation::Stop; }
        if eng == ActiveEngine::NativeImage { apply_live_settings(state); return glib::Propagation::Stop; }
    }
    if ctrl && (kv == key::_0 || kv == key::KP_0) {
        let eng = { let mut s = state.borrow_mut(); s.image_zoom = 1.0; s.active_engine };
        if eng == ActiveEngine::NativePdf {
            let pdf = state.borrow().native_pdf.clone();
            let cur_z = pdf.get_zoom();
            pdf.adjust_zoom(1.0 - cur_z);
            return glib::Propagation::Stop;
        }
        if eng == ActiveEngine::NativeImage { apply_live_settings(state); return glib::Propagation::Stop; }
    }
    let in_reader_not_finding = { let s = state.borrow(); s.root_stack.visible_child_name().as_deref() == Some("reader") && !s.find_entry.has_focus() };
    if in_reader_not_finding {
        if kv == key::Escape {
            if state.borrow().hl_popover.is_visible() || state.borrow().info_popover.is_visible() {
                dismiss_selection_popup(state);
                return glib::Propagation::Stop;
            }
            toggle_reader_hud(state);
            return glib::Propagation::Stop;
        }
        if !ctrl && (kv == key::m || kv == key::M) { toggle_reader_hud(state); return glib::Propagation::Stop; }
        if kv == key::Right || kv == key::Page_Down || kv == key::space { step_page(state, 1); return glib::Propagation::Stop; }
        if kv == key::Left || kv == key::Page_Up { step_page(state, -1); return glib::Propagation::Stop; }
    }
    glib::Propagation::Proceed
}
`;
