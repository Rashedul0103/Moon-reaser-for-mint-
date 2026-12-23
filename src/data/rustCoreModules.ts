export const RUST_CARGO_TOML = `[package]
name = "mint-moon-reader-rs"
version = "4.0.0"
edition = "2021"
description = "Pure native Moon+ Reader Pro desktop suite for Linux Mint (zero WebKit): GTK3 + Poppler/Pango/Cairo, PDF annotations/reflow, multi-column zoom, DOCX, WebDAV PROPFIND, Android .po/.mrexpt/.mrpro sync, Wi-Fi transfer, StarDict & Multi-API AI Dictionary"

[dependencies]
gtk = "0.18"
gdk = "0.18"
gdk-pixbuf = "0.18"
gio = "0.18"
glib = "0.18"
pango = "0.18"
pangocairo = "0.18"
serde = { version = "1.0", features = ["derive"] }
serde_json = "1.0"
zip = { version = "0.6", default-features = false, features = ["deflate"] }
quick-xml = "0.31"
regex = "1.10"
async-channel = "2"

[profile.release]
opt-level = 3
lto = "thin"
strip = true
`;

export const RUST_LIBRARY_RS = `use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplaceRule {
    pub find: String,
    pub replace: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TtsRegexRule {
    pub pattern: String,
    pub replacement: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AiProviderConfig {
    pub id: String,
    pub name: String,
    pub kind: String, // "gemini" | "openai" | "anthropic" | "ollama" | "custom"
    pub api_url: String,
    pub model: String,
    pub api_key: String,
    pub system_prompt: String,
}

impl Default for AiProviderConfig {
    fn default() -> Self {
        Self {
            id: "ollama-local".to_string(),
            name: "Local Ollama (Private)".to_string(),
            kind: "ollama".to_string(),
            api_url: "http://127.0.0.1:11434/api/chat".to_string(),
            model: "llama3.2".to_string(),
            api_key: String::new(),
            system_prompt: "You are a concise literary & language dictionary assistant. Explain the word or passage clearly with definition, etymology/nuance in context, and a simple example.".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InkStroke {
    pub page: usize,
    pub color: String,
    pub width: f64,
    pub points: Vec<(f64, f64)>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PdfShape {
    pub page: usize,
    pub kind: String, // "rect" | "circle" | "line" | "arrow" | "stamp" | "note"
    pub color: String,
    pub width: f64,
    pub label: String,
    pub rect: (f64, f64, f64, f64), // normalized (x0, y0, x1, y1)
}

impl Default for PdfShape {
    fn default() -> Self {
        Self {
            page: 0,
            kind: "rect".to_string(),
            color: "#dc2626".to_string(),
            width: 2.5,
            label: String::new(),
            rect: (0.1, 0.1, 0.3, 0.2),
        }
    }
}

pub fn default_tap_zones() -> Vec<String> {
    vec![
        "prev_page", "toggle_hud", "next_page",
        "prev_page", "toggle_hud", "next_page",
        "prev_page", "open_aa",    "next_page",
    ]
    .into_iter()
    .map(|s| s.to_string())
    .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ReaderSettings {
    pub theme: String,
    pub custom_bg: String,
    pub custom_fg: String,
    pub bg_texture: String,
    pub custom_bg_image: String,
    pub texture_opacity: i32,
    pub shelf_style: String,
    pub shelf_view: String,
    pub font_family: String,
    pub use_publisher_fonts: bool,
    pub custom_font_path: String,
    pub font_size: i32,
    pub line_spacing: i32,
    pub paragraph_spacing: i32,
    pub margin_px: i32,
    pub justify: String,
    pub first_line_indent: bool,
    pub drop_caps: bool,
    pub dual_page: bool,
    pub page_anim: String,
    pub brightness: i32,
    pub blue_light_filter: i32,
    pub paginated: bool,
    pub show_status_bar: bool,
    pub status_show_title: bool,
    pub status_show_chapter: bool,
    pub status_show_page: bool,
    pub status_show_pct: bool,
    pub status_show_time: bool,
    pub status_show_battery: bool,
    pub status_show_eta: bool,
    pub reading_ruler: bool,
    pub pdf_reflow: bool,
    pub pdf_dehyphenate: bool,
    pub pdf_auto_crop: bool,
    pub pdf_article_cols: i32,
    pub auto_scroll_speed: i32,
    pub tts_rate: i32,
    pub tts_pitch: i32,
    pub tts_sleep_mins: i32,
    pub rest_reminder_mins: i32,
    pub sync_remote: String,
    pub sync_folder: String,
    pub webdav_url: String,
    pub webdav_user: String,
    pub webdav_pass: String,
    pub use_keyring: bool,
    pub auto_sync_prompt: bool,
    pub android_po_dir: String,
    pub stardict_dir: String,
    pub translate_lang: String,
    pub enable_translate: bool,
    pub enable_ai: bool,
    pub active_ai_provider_id: String,
    pub ai_providers: Vec<AiProviderConfig>,
    pub tap_zones: Vec<String>,
}

impl Default for ReaderSettings {
    fn default() -> Self {
        Self {
            theme: "Warm Sepia".to_string(),
            custom_bg: "#f4ecd8".to_string(),
            custom_fg: "#3b2f21".to_string(),
            bg_texture: "None".to_string(),
            custom_bg_image: String::new(),
            texture_opacity: 22,
            shelf_style: "Wooden".to_string(),
            shelf_view: "Grid".to_string(),
            font_family: "Serif".to_string(),
            use_publisher_fonts: true,
            custom_font_path: String::new(),
            font_size: 17,
            line_spacing: 6,
            paragraph_spacing: 12,
            margin_px: 52,
            justify: "justify".to_string(),
            first_line_indent: true,
            drop_caps: false,
            dual_page: false,
            page_anim: "Slide".to_string(),
            brightness: 100,
            blue_light_filter: 0,
            paginated: true,
            show_status_bar: true,
            status_show_title: false,
            status_show_chapter: true,
            status_show_page: true,
            status_show_pct: true,
            status_show_time: true,
            status_show_battery: true,
            status_show_eta: true,
            reading_ruler: false,
            pdf_reflow: false,
            pdf_dehyphenate: true,
            pdf_auto_crop: false,
            pdf_article_cols: 0,
            auto_scroll_speed: 3,
            tts_rate: 0,
            tts_pitch: 0,
            tts_sleep_mins: 0,
            rest_reminder_mins: 0,
            sync_remote: String::new(),
            sync_folder: String::new(),
            webdav_url: String::new(),
            webdav_user: String::new(),
            webdav_pass: String::new(),
            use_keyring: true,
            auto_sync_prompt: true,
            android_po_dir: "Apps/Books/.Moon+/Cache".to_string(),
            stardict_dir: "/usr/share/stardict/dic".to_string(),
            translate_lang: "en".to_string(),
            enable_translate: false,
            enable_ai: false,
            active_ai_provider_id: "ollama-local".to_string(),
            ai_providers: vec![AiProviderConfig::default()],
            tap_zones: default_tap_zones(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Bookmark {
    pub chapter: usize,
    pub page: usize,
    pub char_offset: usize,
    pub dom_anchor: String,
    pub label: String,
    pub created: u64,
}

impl Default for Bookmark {
    fn default() -> Self {
        Self {
            chapter: 0,
            page: 1,
            char_offset: 0,
            dom_anchor: String::new(),
            label: String::new(),
            created: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Highlight {
    pub chapter: usize,
    pub chapter_title: String,
    pub start_char: i32,
    pub end_char: i32,
    pub text: String,
    pub color: String, // "yellow" | "green" | "blue" | "pink" | "purple"
    pub style: String, // "highlight" | "underline" | "wavy" | "strike"
    pub note: String,
    pub created: u64,
    pub pdf_rect: Option<(f64, f64, f64, f64)>,
}

impl Default for Highlight {
    fn default() -> Self {
        Self {
            chapter: 0,
            chapter_title: String::new(),
            start_char: 0,
            end_char: 0,
            text: String::new(),
            color: "yellow".to_string(),
            style: "highlight".to_string(),
            note: String::new(),
            created: 0,
            pdf_rect: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct BookEntry {
    pub id: String,
    pub content_hash: String,
    pub android_filename: String,
    pub path: String,
    pub title: String,
    pub author: String,
    pub format: String,
    pub cover_path: Option<String>,
    pub chapter: usize,
    pub page: usize,
    pub char_offset: usize,
    pub dom_anchor: String,
    pub progress_pct: u8,
    pub favorite: bool,
    pub last_opened: u64,
    pub last_opened_ms: u64,
    pub bookmarks: Vec<Bookmark>,
    pub highlights: Vec<Highlight>,
    pub ink_strokes: Vec<InkStroke>,
    pub pdf_shapes: Vec<PdfShape>,
}

impl Default for BookEntry {
    fn default() -> Self {
        Self {
            id: String::new(),
            content_hash: String::new(),
            android_filename: String::new(),
            path: String::new(),
            title: String::new(),
            author: String::new(),
            format: String::new(),
            cover_path: None,
            chapter: 0,
            page: 0,
            char_offset: 0,
            dom_anchor: String::new(),
            progress_pct: 0,
            favorite: false,
            last_opened: 0,
            last_opened_ms: 0,
            bookmarks: Vec::new(),
            highlights: Vec::new(),
            ink_strokes: Vec::new(),
            pdf_shapes: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct LibraryStore {
    pub settings: ReaderSettings,
    pub books: HashMap<String, BookEntry>,
    pub replace_rules: Vec<ReplaceRule>,
    pub tts_regex_rules: Vec<TtsRegexRule>,
    pub reading_seconds: u64,
    pub pages_turned: u64,
    pub words_read_est: u64,
}

pub fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn data_dir() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    PathBuf::from(home).join(".local/share/mint-moon-reader-rs")
}

pub fn books_download_dir() -> PathBuf {
    data_dir().join("downloads")
}

pub fn cache_dir() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    PathBuf::from(home).join(".cache/mint-moon-reader-rs")
}

pub fn covers_dir() -> PathBuf {
    cache_dir().join("covers")
}

pub fn quotes_dir() -> PathBuf {
    data_dir().join("quote_cards")
}

pub fn book_id_for_path(path: &Path) -> String {
    let canon = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let s = canon.to_string_lossy();
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{:016x}", hash)
}

// Filename-independent content fingerprint (size + first 64KB + last 64KB)
pub fn content_fingerprint(path: &Path) -> String {
    let Ok(mut f) = File::open(path) else {
        return String::new();
    };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let mut buf = vec![0u8; 65536];
    let n1 = f.read(&mut buf).unwrap_or(0);
    let mut h1: u64 = 0xcbf29ce484222325 ^ len;
    for &b in &buf[..n1] {
        h1 ^= b as u64;
        h1 = h1.wrapping_mul(0x100000001b3);
    }
    if len > 65536 && f.seek(SeekFrom::End(-65536)).is_ok() {
        let n2 = f.read(&mut buf).unwrap_or(0);
        for &b in &buf[..n2] {
            h1 ^= b as u64;
            h1 = h1.wrapping_mul(0x100000001b3);
        }
    }
    format!("{:016x}-{:x}", h1, len)
}

// Secret-tool / libsecret GNOME/Mint keyring helpers.
// Never silently falls back to writing plaintext secrets to library.json.
pub fn secret_service_running() -> bool {
    let has_tool = Command::new("which")
        .arg("secret-tool")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !has_tool {
        return false;
    }
    if let Ok(out) = Command::new("dbus-send")
        .args([
            "--session",
            "--print-reply",
            "--dest=org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus.NameHasOwner",
            "string:org.freedesktop.secrets",
        ])
        .output()
    {
        if out.status.success() {
            return String::from_utf8_lossy(&out.stdout).contains("boolean true");
        }
    }
    // Fallback probe if dbus-send is not installed: assume unavailable unless D-Bus session is live.
    std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some()
}

pub fn keyring_available() -> bool {
    secret_service_running()
}

fn secret_cache() -> &'static Mutex<HashMap<String, String>> {
    static CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn store_secret_in_keyring(key_name: &str, value: &str) -> Result<(), String> {
    if value.is_empty() {
        return Ok(());
    }
    if !secret_service_running() {
        return Err("No Secret Service keyring is running (install libsecret-tools and start gnome-keyring-daemon). Secret was NOT saved to disk.".to_string());
    }
    if let Ok(cache) = secret_cache().lock() {
        if cache.get(key_name).map(|v| v.as_str()) == Some(value) {
            return Ok(());
        }
    }
    let mut child = Command::new("secret-tool")
        .args(["store", "--label", "Mint Moon Reader Credential", "service", "mint-moon-reader", "key", key_name])
        .stdin(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to launch secret-tool: {}", e))?;
    if let Some(mut stdin) = child.stdin.take() {
        use std::io::Write;
        let _ = stdin.write_all(value.as_bytes());
    }
    let out = child.wait_with_output().map_err(|e| format!("Keyring store failed: {}", e))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "Secret Service rejected the credential. Secret was NOT saved to disk.".to_string()
        } else {
            format!("Keyring error: {}. Secret was NOT saved to disk.", err)
        });
    }
    if let Ok(mut cache) = secret_cache().lock() {
        cache.insert(key_name.to_string(), value.to_string());
    }
    Ok(())
}

pub fn load_secret_from_keyring(key_name: &str) -> Option<String> {
    if !secret_service_running() {
        return None;
    }
    let out = Command::new("secret-tool")
        .args(["lookup", "service", "mint-moon-reader", "key", key_name])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        if let Ok(mut cache) = secret_cache().lock() {
            cache.insert(key_name.to_string(), s.clone());
        }
        Some(s)
    }
}

pub fn clear_secret_in_keyring(key_name: &str) {
    if let Ok(mut cache) = secret_cache().lock() {
        cache.remove(key_name);
    }
    if !secret_service_running() {
        return;
    }
    let _ = Command::new("secret-tool")
        .args(["clear", "service", "mint-moon-reader", "key", key_name])
        .output();
}

pub fn ai_provider_endpoint_label(provider: &AiProviderConfig) -> String {
    let custom = provider.api_url.trim();
    if !custom.is_empty() {
        return custom.to_string();
    }
    match provider.kind.as_str() {
        "gemini" => "https://generativelanguage.googleapis.com/v1beta/models".to_string(),
        "anthropic" => "https://api.anthropic.com/v1/messages".to_string(),
        "ollama" => "http://127.0.0.1:11434/api/chat".to_string(),
        _ => "https://api.openai.com/v1/chat/completions".to_string(),
    }
}

pub fn validate_ai_endpoint(provider: &AiProviderConfig) -> Result<String, String> {
    let url = ai_provider_endpoint_label(provider);
    let lo = url.to_ascii_lowercase();
    if lo.starts_with("https://") {
        return Ok(url);
    }
    let is_loopback_http = lo.starts_with("http://127.0.0.1:")
        || lo.starts_with("http://127.0.0.1/")
        || lo == "http://127.0.0.1"
        || lo.starts_with("http://localhost:")
        || lo.starts_with("http://localhost/")
        || lo == "http://localhost"
        || lo.starts_with("http://[::1]:")
        || lo.starts_with("http://[::1]/");
    if provider.kind == "ollama" && is_loopback_http {
        return Ok(url);
    }
    Err(format!(
        "Refusing insecure non-HTTPS endpoint: {}. Use https:// (or loopback http://127.0.0.1 for local Ollama).",
        url
    ))
}

fn dir_size_bytes(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else { return 0; };
    let mut total = 0u64;
    for ent in entries.flatten() {
        let p = ent.path();
        if let Ok(md) = ent.metadata() {
            if md.is_dir() {
                total += dir_size_bytes(&p);
            } else {
                total += md.len();
            }
        }
    }
    total
}

pub fn prune_old_cache(max_bytes: u64, skip_book_id: Option<&str>) {
    let root = cache_dir();
    let Ok(entries) = fs::read_dir(&root) else { return; };
    let mut dirs: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
    let mut total = 0u64;
    for ent in entries.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        let p = ent.path();
        let Ok(md) = ent.metadata() else { continue; };
        if !md.is_dir() {
            total += md.len();
            continue;
        }
        let sz = dir_size_bytes(&p);
        total += sz;
        if name == "covers" || skip_book_id == Some(name.as_str()) {
            continue;
        }
        let mtime = md.modified().unwrap_or(UNIX_EPOCH);
        dirs.push((mtime, sz, p));
    }
    if total <= max_bytes { return; }
    dirs.sort_by_key(|(t, _, _)| *t);
    for (_, sz, p) in dirs {
        if total <= max_bytes { break; }
        let _ = fs::remove_dir_all(&p);
        total = total.saturating_sub(sz);
    }
}

impl LibraryStore {
    pub fn load() -> Self {
        let path = data_dir().join("library.json");
        let mut store = if let Ok(raw) = fs::read_to_string(&path) {
            serde_json::from_str::<LibraryStore>(&raw).unwrap_or_default()
        } else {
            Self::default()
        };
        if store.settings.ai_providers.is_empty() {
            store.settings.ai_providers.push(AiProviderConfig::default());
        }
        if store.settings.use_keyring {
            if store.settings.webdav_pass.is_empty() {
                if let Some(pw) = load_secret_from_keyring("webdav_pass") {
                    store.settings.webdav_pass = pw;
                }
            }
            for prov in &mut store.settings.ai_providers {
                if prov.api_key.is_empty() {
                    if let Some(k) = load_secret_from_keyring(&format!("ai_{}", prov.id)) {
                        prov.api_key = k;
                    }
                }
            }
        }
        store
    }

    pub fn save(&self) {
        let dir = data_dir();
        let _ = fs::create_dir_all(&dir);
        let target = dir.join("library.json");
        let tmp = dir.join("library.json.tmp");

        // Always scrub secrets from library.json on disk; never silently fall back to plaintext.
        let mut disk_copy = self.clone();
        if self.settings.use_keyring && secret_service_running() {
            if !self.settings.webdav_pass.is_empty() {
                let _ = store_secret_in_keyring("webdav_pass", &self.settings.webdav_pass);
            }
            for prov in &disk_copy.settings.ai_providers {
                if !prov.api_key.is_empty() {
                    let _ = store_secret_in_keyring(&format!("ai_{}", prov.id), &prov.api_key);
                }
            }
        }
        disk_copy.settings.webdav_pass.clear();
        for prov in &mut disk_copy.settings.ai_providers {
            prov.api_key.clear();
        }

        if let Ok(json) = serde_json::to_string(&disk_copy) {
            if fs::write(&tmp, json).is_ok() {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
                }
                let _ = fs::rename(tmp, target);
            }
        }
    }

    // Filename-independent matching across devices (content hash -> title+author -> bid)
    pub fn find_matching_book_id_mut(&mut self, remote_book: &BookEntry) -> Option<String> {
        if self.books.contains_key(&remote_book.id) {
            return Some(remote_book.id.clone());
        }
        if !remote_book.content_hash.is_empty() {
            if let Some((bid, _)) = self
                .books
                .iter()
                .find(|(_, b)| !b.content_hash.is_empty() && b.content_hash == remote_book.content_hash)
            {
                return Some(bid.clone());
            }
        }
        let r_title = remote_book.title.trim().to_ascii_lowercase();
        let r_fmt = remote_book.format.trim().to_ascii_lowercase();
        if !r_title.is_empty() {
            if let Some((bid, _)) = self.books.iter().find(|(_, b)| {
                b.title.trim().to_ascii_lowercase() == r_title
                    && b.format.trim().to_ascii_lowercase() == r_fmt
            }) {
                return Some(bid.clone());
            }
        }
        None
    }

    pub fn merge_from(&mut self, other: &LibraryStore) {
        self.reading_seconds = self.reading_seconds.max(other.reading_seconds);
        self.pages_turned = self.pages_turned.max(other.pages_turned);
        self.words_read_est = self.words_read_est.max(other.words_read_est);

        for remote_book in other.books.values() {
            if let Some(matched_id) = self.find_matching_book_id_mut(remote_book) {
                if let Some(local_book) = self.books.get_mut(&matched_id) {
                    let r_ms = remote_book.last_opened_ms.max(remote_book.last_opened * 1000);
                    let l_ms = local_book.last_opened_ms.max(local_book.last_opened * 1000);
                    if r_ms > l_ms {
                        local_book.chapter = remote_book.chapter;
                        local_book.page = remote_book.page;
                        local_book.char_offset = remote_book.char_offset;
                        local_book.dom_anchor = remote_book.dom_anchor.clone();
                        local_book.progress_pct = remote_book.progress_pct;
                        local_book.last_opened = remote_book.last_opened;
                        local_book.last_opened_ms = r_ms;
                    }
                    if local_book.android_filename.is_empty() && !remote_book.android_filename.is_empty() {
                        local_book.android_filename = remote_book.android_filename.clone();
                    }
                    local_book.favorite = local_book.favorite || remote_book.favorite;

                    let mut seen_bm: HashSet<u64> = local_book.bookmarks.iter().map(|b| b.created).collect();
                    for bm in &remote_book.bookmarks {
                        if seen_bm.insert(bm.created) {
                            local_book.bookmarks.push(bm.clone());
                        }
                    }

                    let mut seen_hl: HashSet<u64> = local_book.highlights.iter().map(|h| h.created).collect();
                    for hl in &remote_book.highlights {
                        if seen_hl.insert(hl.created) {
                            local_book.highlights.push(hl.clone());
                        }
                    }

                    for remote_st in &remote_book.ink_strokes {
                        let dup = local_book.ink_strokes.iter().any(|l| {
                            l.page == remote_st.page
                                && l.color == remote_st.color
                                && l.points.len() == remote_st.points.len()
                                && l.points.first() == remote_st.points.first()
                        });
                        if !dup {
                            local_book.ink_strokes.push(remote_st.clone());
                        }
                    }
                    for remote_sh in &remote_book.pdf_shapes {
                        let dup = local_book.pdf_shapes.iter().any(|l| {
                            l.page == remote_sh.page
                                && l.kind == remote_sh.kind
                                && l.label == remote_sh.label
                                && (l.rect.0 - remote_sh.rect.0).abs() < 0.001
                                && (l.rect.1 - remote_sh.rect.1).abs() < 0.001
                        });
                        if !dup {
                            local_book.pdf_shapes.push(remote_sh.clone());
                        }
                    }
                }
            } else {
                self.books.insert(remote_book.id.clone(), remote_book.clone());
            }
        }
    }
}

pub struct ThemePalette {
    pub name: &'static str,
    pub bg: (u8, u8, u8),
    pub fg: (u8, u8, u8),
}

pub const THEMES: &[ThemePalette] = &[
    ThemePalette { name: "Day Paper", bg: (255, 255, 255), fg: (30, 41, 59) },
    ThemePalette { name: "Warm Sepia", bg: (244, 236, 216), fg: (59, 47, 33) },
    ThemePalette { name: "Parchment", bg: (239, 224, 185), fg: (66, 48, 28) },
    ThemePalette { name: "Cream Linen", bg: (250, 246, 238), fg: (45, 42, 38) },
    ThemePalette { name: "Soft Mint", bg: (234, 244, 236), fg: (20, 51, 34) },
    ThemePalette { name: "Sage Green", bg: (199, 218, 200), fg: (24, 42, 28) },
    ThemePalette { name: "Ocean Mist", bg: (224, 238, 246), fg: (20, 42, 64) },
    ThemePalette { name: "Nordic Slate", bg: (46, 52, 64), fg: (229, 233, 240) },
    ThemePalette { name: "Twilight", bg: (30, 41, 59), fg: (226, 232, 240) },
    ThemePalette { name: "Chocolate", bg: (38, 28, 24), fg: (224, 205, 184) },
    ThemePalette { name: "AMOLED Night", bg: (0, 0, 0), fg: (184, 196, 212) },
    ThemePalette { name: "High Contrast", bg: (10, 10, 10), fg: (250, 250, 210) },
    ThemePalette { name: "Custom", bg: (244, 236, 216), fg: (59, 47, 33) },
];

pub fn parse_hex_rgb(color: &str, fallback: (u8, u8, u8)) -> (u8, u8, u8) {
    let trimmed = color.trim();
    let lower = trimmed.to_ascii_lowercase();
    if let Some(inner) = lower
        .strip_prefix("rgba(")
        .or_else(|| lower.strip_prefix("rgb("))
        .and_then(|rest| rest.strip_suffix(')'))
    {
        let parts: Vec<&str> = inner.split(',').collect();
        if parts.len() >= 3 {
            if let (Ok(r), Ok(g), Ok(b)) = (
                parts[0].trim().parse::<u8>(),
                parts[1].trim().parse::<u8>(),
                parts[2].trim().parse::<u8>(),
            ) {
                return (r, g, b);
            }
        }
    }
    let s = trimmed.trim_start_matches('#');
    if s.len() == 6 {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&s[0..2], 16),
            u8::from_str_radix(&s[2..4], 16),
            u8::from_str_radix(&s[4..6], 16),
        ) {
            return (r, g, b);
        }
    } else if s.len() == 3 {
        let ch: Vec<char> = s.chars().collect();
        let hex2 = |c: char| -> Result<u8, std::num::ParseIntError> {
            let mut buf = String::new();
            buf.push(c);
            buf.push(c);
            u8::from_str_radix(&buf, 16)
        };
        if let (Ok(r), Ok(g), Ok(b)) = (hex2(ch[0]), hex2(ch[1]), hex2(ch[2])) {
            return (r, g, b);
        }
    }
    fallback
}

pub fn parse_rgba_alpha(color: &str) -> f64 {
    let lower = color.trim().to_ascii_lowercase();
    if let Some(inner) = lower.strip_prefix("rgba(").and_then(|r| r.strip_suffix(')')) {
        let parts: Vec<&str> = inner.split(',').collect();
        if parts.len() == 4 {
            if let Ok(a) = parts[3].trim().parse::<f64>() {
                return a.clamp(0.1, 1.0);
            }
        }
    }
    1.0
}

pub fn resolve_theme_rgb(settings: &ReaderSettings) -> ((u8, u8, u8), (u8, u8, u8)) {
    if settings.theme == "Custom" {
        return (
            parse_hex_rgb(&settings.custom_bg, (244, 236, 216)),
            parse_hex_rgb(&settings.custom_fg, (59, 47, 33)),
        );
    }
    let pal = THEMES
        .iter()
        .find(|t| t.name == settings.theme)
        .unwrap_or(&THEMES[1]);
    (pal.bg, pal.fg)
}

pub fn apply_eye_care_hex(rgb: (u8, u8, u8), brightness_pct: i32, blue_filter_pct: i32) -> String {
    let bf = (brightness_pct.clamp(35, 100) as f32) / 100.0;
    let bl = (blue_filter_pct.clamp(0, 75) as f32) / 100.0;

    let r = ((rgb.0 as f32) * bf).round().clamp(0.0, 255.0) as u8;
    let g = ((rgb.1 as f32) * bf * (1.0 - 0.22 * bl)).round().clamp(0.0, 255.0) as u8;
    let b = ((rgb.2 as f32) * bf * (1.0 - 0.62 * bl)).round().clamp(0.0, 255.0) as u8;
    format!("#{:02x}{:02x}{:02x}", r, g, b)
}

pub fn read_system_battery_label() -> Option<String> {
    static BAT_CACHE: OnceLock<Mutex<(u64, Option<String>)>> = OnceLock::new();
    let now = now_secs();
    let cache = BAT_CACHE.get_or_init(|| Mutex::new((0, None)));
    if let Ok(guard) = cache.lock() {
        if guard.0 > 0 && now.saturating_sub(guard.0) < 60 {
            return guard.1.clone();
        }
    }
    let mut found = None;
    if let Ok(entries) = fs::read_dir("/sys/class/power_supply") {
        for ent in entries.flatten() {
            let p = ent.path();
            let name = ent.file_name().to_string_lossy().to_string();
            if name.starts_with("BAT") {
                if let Ok(cap) = fs::read_to_string(p.join("capacity")) {
                    let st = fs::read_to_string(p.join("status")).unwrap_or_default();
                    let icon = if st.trim() == "Charging" { "⚡" } else { "🔋" };
                    found = Some(format!("{}{}%", icon, cap.trim()));
                    break;
                }
            }
        }
    }
    if let Ok(mut guard) = cache.lock() {
        *guard = (now, found.clone());
    }
    found
}
`;

export const RUST_SYNC_RS = `use quick_xml::events::Event;
use quick_xml::Reader;
use std::fs::{self, File};
use std::path::Path;
use std::process::Command;
use zip::ZipArchive;

use crate::library::{books_download_dir, cache_dir, data_dir, now_secs, BookEntry, Bookmark, Highlight, LibraryStore};

#[derive(Debug, Clone)]
pub struct WebDavItem {
    pub name: String,
    pub href: String,
    pub is_dir: bool,
}

fn encode_url_path_segment(seg: &str) -> String {
    let mut out = String::new();
    for b in seg.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.' | b'~') {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn encode_url_rel_path(rel: &str) -> String {
    rel.split('/')
        .filter(|s| !s.is_empty())
        .map(encode_url_path_segment)
        .collect::<Vec<_>>()
        .join("/")
}

fn percent_decode_str(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(v) = u8::from_str_radix(hex, 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

// Android Moon+ Reader Pro .po format:
// "<unix_ms>*<chapter>@0#<char_offset>:<pct>%"
pub fn format_moon_po(timestamp_ms: u64, chapter: usize, char_offset: usize, pct: u8) -> String {
    format!("{}*{}@0#{}:{}.0%", timestamp_ms, chapter, char_offset, pct)
}

pub fn parse_moon_po(raw: &str) -> Option<(u64, usize, usize, Option<u8>)> {
    let line = raw.trim();
    let (ts_str, rest) = line.split_once('*')?;
    let ts_ms = ts_str.trim().parse::<u64>().ok()?;
    let (chap_str, rest2) = rest.split_once('@')?;
    let chapter = chap_str.trim().parse::<usize>().ok()?;
    let (_, after_hash) = rest2.split_once('#')?;
    let (off_str, pct_opt) = match after_hash.split_once(':') {
        Some((o, p)) => {
            let p_clean = p.trim().trim_end_matches('%');
            let p_val = p_clean.parse::<f64>().ok().map(|v| v.round().clamp(0.0, 100.0) as u8);
            (o, p_val)
        }
        None => (after_hash, None),
    };
    let char_offset = off_str.trim().parse::<usize>().ok().unwrap_or(0);
    Some((ts_ms, chapter, char_offset, pct_opt))
}

pub fn candidate_po_names(book: &BookEntry) -> Vec<String> {
    let mut names = Vec::new();
    if !book.android_filename.trim().is_empty() {
        names.push(format!("{}.po", book.android_filename.trim()));
    }
    if let Some(n) = Path::new(&book.path).file_name().map(|x| x.to_string_lossy().to_string()) {
        let candidate = format!("{}.po", n);
        if !names.contains(&candidate) {
            names.push(candidate);
        }
    }
    names
}

// =========================================================================
// ANDROID .mrexpt & .mrpro / mrbooks.db HIGHLIGHTS + BOOKMARKS SYNC
// =========================================================================
pub fn export_book_mrexpt(book: &BookEntry, out_path: &Path) -> Result<String, String> {
    let mut lines = Vec::new();
    lines.push("1#".to_string());
    for (idx, hl) in book.highlights.iter().enumerate() {
        let color_int: i64 = match hl.color.as_str() {
            "green" => -16711936,
            "blue" => -16776961,
            "pink" => -65281,
            "purple" => -8388480,
            _ => -256, // yellow
        };
        let clean_txt = hl.text.replace('\\n', "<br>").replace('#', " ");
        let clean_note = hl.note.replace('\\n', "<br>").replace('#', " ");
        lines.push(format!(
            "{}#{}#{}#{}#{}#{}#{}#{}#{}#{}#{}#0#",
            idx + 1,
            book.title.replace('#', " "),
            Path::new(&book.path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            hl.chapter,
            hl.start_char,
            hl.end_char,
            color_int,
            hl.created * 1000,
            clean_note,
            clean_txt,
            if hl.style == "underline" { 1 } else if hl.style == "strike" { 2 } else { 0 }
        ));
    }
    for (idx, bm) in book.bookmarks.iter().enumerate() {
        lines.push(format!(
            "{}#{}#{}#{}#{}#0#-256#{}#{}##0#1#",
            book.highlights.len() + idx + 1,
            book.title.replace('#', " "),
            Path::new(&book.path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            bm.chapter,
            bm.char_offset,
            bm.created * 1000,
            bm.label.replace('#', " "),
        ));
    }
    fs::write(out_path, lines.join("\\n")).map_err(|e| e.to_string())?;
    Ok(format!("Exported Moon+ .mrexpt to {}", out_path.display()))
}

pub fn import_mrexpt_or_mrpro(path: &Path, store: &mut LibraryStore) -> Result<String, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    if ext == "mrexpt" {
        let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
        let mut count_hl = 0usize;
        let mut count_bm = 0usize;
        for line in raw.lines() {
            let parts: Vec<&str> = line.split('#').collect();
            if parts.len() < 10 {
                continue;
            }
            let title_hint = parts[1].trim().to_ascii_lowercase();
            let raw_fname = parts[2].trim().trim_end_matches(['/', '\\\\']);
            let fname_hint = raw_fname
                .rsplit(['/', '\\\\'])
                .next()
                .unwrap_or(raw_fname)
                .to_ascii_lowercase();
            let chapter = parts[3].trim().parse::<usize>().unwrap_or(0);
            let split_start = parts[4].trim().parse::<i32>().unwrap_or(0);
            let split_end = parts[5].trim().parse::<i32>().unwrap_or(split_start + 12);
            let c_num = parts[6].trim().parse::<i64>().unwrap_or(-256);
            let ts = parts[7].trim().parse::<u64>().unwrap_or_else(|_| now_secs() * 1000);
            let ts_sec = if ts > 10_000_000_000 { ts / 1000 } else { ts };
            let note = parts[8].replace("<br>", "\\n").trim().to_string();
            let text = parts[9].replace("<br>", "\\n").trim().to_string();
            let style = match parts.get(10).map(|s| s.trim()) {
                Some("1") => "underline",
                Some("2") => "strike",
                _ => "highlight",
            };
            let color = if c_num == -16711936 {
                "green"
            } else if c_num == -16776961 {
                "blue"
            } else if c_num == -65281 {
                "pink"
            } else if c_num == -8388480 {
                "purple"
            } else {
                "yellow"
            };

            let target_id = store
                .books
                .iter()
                .find(|(_, b)| {
                    (!fname_hint.is_empty()
                        && (b.path.to_ascii_lowercase().ends_with(&fname_hint)
                            || b.android_filename.to_ascii_lowercase() == fname_hint))
                        || (!title_hint.is_empty() && b.title.to_ascii_lowercase() == title_hint)
                })
                .map(|(k, _)| k.clone());

            if let Some(bid) = target_id {
                if let Some(b) = store.books.get_mut(&bid) {
                    if text.is_empty() && !note.is_empty() {
                        if !b.bookmarks.iter().any(|x| x.created == ts_sec) {
                            b.bookmarks.push(Bookmark {
                                chapter,
                                page: 1,
                                char_offset: split_start.max(0) as usize,
                                dom_anchor: String::new(),
                                label: note,
                                created: ts_sec,
                            });
                            count_bm += 1;
                        }
                    } else if !text.is_empty() && !b.highlights.iter().any(|x| x.text == text && x.chapter == chapter) {
                        b.highlights.push(Highlight {
                            chapter,
                            chapter_title: format!("Chapter {}", chapter + 1),
                            start_char: split_start,
                            end_char: split_end,
                            text,
                            color: color.to_string(),
                            style: style.to_string(),
                            note,
                            created: ts_sec,
                            pdf_rect: None,
                        });
                        count_hl += 1;
                    }
                }
            }
        }
        store.save();
        return Ok(format!("Imported {} highlights and {} bookmarks from .mrexpt", count_hl, count_bm));
    }

    if ext == "mrpro" || ext == "mrstd" || ext == "db" {
        let tmp_dir = cache_dir().join("mrpro_import");
        let _ = fs::create_dir_all(&tmp_dir);
        let db_path = if ext == "db" {
            path.to_path_buf()
        } else {
            let file = File::open(path).map_err(|e| e.to_string())?;
            let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
            let mut found_db = None;
            for i in 0..archive.len() {
                if let Ok(mut ent) = archive.by_index(i) {
                    let n = ent.name().to_string();
                    if n.ends_with(".db") || n.contains("mrbooks") || n.contains("mrpro") {
                        let out = tmp_dir.join("imported.db");
                        let _ = fs::remove_file(&out);
                        if let Ok(mut dst) = File::create(&out) {
                            let _ = std::io::copy(&mut ent, &mut dst);
                            found_db = Some(out);
                            break;
                        }
                    }
                }
            }
            found_db.ok_or_else(|| "No SQLite database (mrbooks.db) found inside .mrpro backup.".to_string())?
        };

        let out = Command::new("sqlite3")
            .arg("-json")
            .arg(&db_path)
            .arg("SELECT * FROM notes LIMIT 2000;")
            .output()
            .map_err(|e| format!("Install sqlite3 for mrpro/mrbooks.db sync: {}", e))?;

        let mut imported = 0usize;
        if out.status.success() {
            if let Ok(rows) = serde_json::from_slice::<Vec<serde_json::Value>>(&out.stdout) {
                for r in rows {
                    let book_hint = r.get("book").or_else(|| r.get("filename")).and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();
                    let orig = r.get("original").or_else(|| r.get("text")).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    let note = r.get("note").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    let chap = r.get("lastChapter").or_else(|| r.get("chapter")).and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                    let start_c = r.get("lastSplitIndex").or_else(|| r.get("splitIndex")).and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                    let ts = r.get("time").and_then(|v| v.as_u64()).unwrap_or_else(|| now_secs() * 1000) / 1000;
                    if orig.is_empty() { continue; }

                    let trimmed_hint = book_hint.trim().trim_end_matches(['/', '\\\\']);
                    let fname_only = trimmed_hint.rsplit(['/', '\\\\']).next().unwrap_or(trimmed_hint).to_string();
                    let target_id = store
                        .books
                        .iter()
                        .find(|(_, b)| {
                            !fname_only.is_empty()
                                && (b.path.to_ascii_lowercase().ends_with(&fname_only)
                                    || b.android_filename.to_ascii_lowercase() == fname_only
                                    || b.title.to_ascii_lowercase().contains(&fname_only))
                        })
                        .map(|(k, _)| k.clone());

                    if let Some(bid) = target_id {
                        if let Some(b) = store.books.get_mut(&bid) {
                            if !b.highlights.iter().any(|h| h.text == orig && h.chapter == chap) {
                                b.highlights.push(Highlight {
                                    chapter: chap,
                                    chapter_title: format!("Chapter {}", chap + 1),
                                    start_char: start_c,
                                    end_char: start_c + orig.len() as i32,
                                    text: orig,
                                    color: "yellow".to_string(),
                                    style: "highlight".to_string(),
                                    note,
                                    created: ts,
                                    pdf_rect: None,
                                });
                                imported += 1;
                            }
                        }
                    }
                }
            }
        }
        store.save();
        return Ok(format!("Imported {} highlights/notes from Moon+ SQLite database", imported));
    }

    Err("Select a .mrexpt, .mrpro, or mrbooks.db file.".to_string())
}

// =========================================================================
// RCLONE (GOOGLE DRIVE / DROPBOX / WEBDAV) + ANDROID .PO & .MREXPT
// =========================================================================
pub fn has_rclone() -> bool {
    Command::new("which").arg("rclone").output().map(|o| o.status.success()).unwrap_or(false)
}

pub fn list_rclone_remotes() -> Vec<String> {
    let Ok(out) = Command::new("rclone").arg("listremotes").output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| l.trim().trim_end_matches(':').to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

pub fn launch_rclone_oauth_terminal(provider: &str, remote_name: &str) -> Result<String, String> {
    if !has_rclone() {
        return Err("rclone is not installed. Run: sudo apt install rclone".to_string());
    }
    let cmd_str = format!(
        "echo 'Connecting Moon+ Reader to {}...'; rclone config create {} {}; echo 'Done! You may close this window.'; read -p 'Press Enter...'",
        provider, remote_name, provider
    );
    let xfce_cmd = format!("bash -lc \\"{}\\"", cmd_str);
    let terminals: [(&str, Vec<&str>); 4] = [
        ("x-terminal-emulator", vec!["-e", "bash", "-lc", &cmd_str]),
        ("gnome-terminal", vec!["--", "bash", "-lc", &cmd_str]),
        ("xfce4-terminal", vec!["-e", &xfce_cmd]),
        ("xterm", vec!["-e", "bash", "-lc", &cmd_str]),
    ];
    for (bin, args) in terminals {
        if Command::new(bin).args(&args).spawn().is_ok() {
            return Ok(format!("Opened terminal setup for remote '{}'.", remote_name));
        }
    }
    Err("Could not open terminal. Run manually: rclone config".to_string())
}

pub fn sync_with_rclone(remote: &str, store: &mut LibraryStore) -> Result<String, String> {
    let remote_clean = remote.trim().trim_end_matches(':');
    if remote_clean.is_empty() {
        return Err("Enter an rclone remote name (e.g., gdrive, dropbox, or webdav).".to_string());
    }
    if !has_rclone() {
        return Err("rclone is not installed. Install with: sudo apt install rclone".to_string());
    }

    let tmp_remote_json = data_dir().join("remote_library_sync.json");
    let remote_lib_path = format!("{}:MoonReader/Sync/library.json", remote_clean);

    if let Ok(st) = Command::new("rclone").arg("copyto").arg(&remote_lib_path).arg(&tmp_remote_json).status() {
        if st.success() {
            if let Ok(raw) = fs::read_to_string(&tmp_remote_json) {
                if let Ok(remote_store) = serde_json::from_str::<LibraryStore>(&raw) {
                    store.merge_from(&remote_store);
                }
            }
        }
    }
    let _ = fs::remove_file(&tmp_remote_json);

    let po_sub = store.settings.android_po_dir.trim().trim_matches('/').to_string();
    let po_rel = if po_sub.is_empty() { "Apps/Books/.Moon+/Cache".to_string() } else { po_sub };
    let local_po_dir = data_dir().join("po_cache");
    let _ = fs::create_dir_all(&local_po_dir);
    let remote_po_root = format!("{}:{}", remote_clean, po_rel);
    let _ = Command::new("rclone").arg("copy").arg(&remote_po_root).arg(&local_po_dir).status();

    let mut pulled = 0usize;
    let mut pushed = 0usize;
    for book in store.books.values_mut() {
        let candidates = candidate_po_names(book);
        let local_ms = book.last_opened_ms.max(book.last_opened * 1000);
        let mut remote_newer = false;
        for po_name in &candidates {
            let local_po = local_po_dir.join(po_name);
            if let Ok(raw_po) = fs::read_to_string(&local_po) {
                if let Some((r_ms, r_chap, r_off, r_pct)) = parse_moon_po(&raw_po) {
                    if r_ms > local_ms {
                        book.chapter = r_chap;
                        book.char_offset = r_off;
                        if let Some(p) = r_pct { book.progress_pct = p; }
                        book.last_opened_ms = r_ms;
                        book.last_opened = r_ms / 1000;
                        remote_newer = true;
                        pulled += 1;
                        break;
                    }
                }
            }
        }
        if !remote_newer && local_ms > 0 {
            if let Some(primary) = candidates.first() {
                let content = format_moon_po(local_ms, book.chapter, book.char_offset, book.progress_pct);
                if fs::write(local_po_dir.join(primary), content).is_ok() {
                    pushed += 1;
                }
                if !book.highlights.is_empty() || !book.bookmarks.is_empty() {
                    let mrexpt_name = primary.trim_end_matches(".po").to_string() + ".mrexpt";
                    let _ = export_book_mrexpt(book, &local_po_dir.join(mrexpt_name));
                }
            }
        }
    }

    let _ = Command::new("rclone").arg("copy").arg(&local_po_dir).arg(&remote_po_root).status();

    store.save();
    let local_lib = data_dir().join("library.json");
    let push_res = Command::new("rclone").arg("copyto").arg(&local_lib).arg(&remote_lib_path).output().map_err(|e| e.to_string())?;
    if !push_res.status.success() {
        return Err(format!("Cloud upload failed: {}", String::from_utf8_lossy(&push_res.stderr).trim()));
    }

    let local_books = books_download_dir();
    let _ = fs::create_dir_all(&local_books);
    let remote_books = format!("{}:MoonReader/Books", remote_clean);
    let _ = Command::new("rclone").arg("copy").arg(&remote_books).arg(&local_books).status();
    let _ = Command::new("rclone").arg("copy").arg(&local_books).arg(&remote_books).status();

    Ok(format!("Synced '{}:MoonReader' + Android .po/.mrexpt ({} pulled, {} pushed).", remote_clean, pulled, pushed))
}

// =========================================================================
// DIRECT WEBDAV PROPFIND FOLDER DISCOVERY + MKCOL/GET/PUT + ANDROID SYNC
// =========================================================================
pub fn webdav_propfind(url: &str, user: &str, pass: &str) -> Result<Vec<WebDavItem>, String> {
    let clean_url = url.trim();
    if clean_url.is_empty() {
        return Err("Enter WebDAV URL first.".to_string());
    }
    let mut cmd = Command::new("curl");
    cmd.arg("-fsSL")
        .arg("--max-time")
        .arg("15")
        .arg("-X")
        .arg("PROPFIND")
        .arg("-H")
        .arg("Depth: 1")
        .arg("-H")
        .arg("Content-Type: application/xml");
    if !user.trim().is_empty() {
        cmd.arg("-u").arg(format!("{}:{}", user.trim(), pass));
    }
    let out = cmd.arg(clean_url).output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!("PROPFIND failed: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }

    let xml = String::from_utf8_lossy(&out.stdout);
    let mut reader = Reader::from_str(&xml);
    let mut buf = Vec::new();
    let mut items = Vec::new();
    let mut in_resp = false;
    let mut cur_href = String::new();
    let mut cur_is_dir = false;
    let mut active_tag = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let raw = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                let short = raw.rsplit(':').next().unwrap_or(&raw).to_string();
                if short == "response" {
                    in_resp = true;
                    cur_href.clear();
                    cur_is_dir = false;
                } else if in_resp {
                    if short == "collection" {
                        cur_is_dir = true;
                    }
                    active_tag = short;
                }
            }
            Ok(Event::Empty(e)) => {
                let raw = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                let short = raw.rsplit(':').next().unwrap_or(&raw).to_string();
                if in_resp && short == "collection" {
                    cur_is_dir = true;
                }
            }
            Ok(Event::Text(t)) => {
                if in_resp && active_tag == "href" {
                    if let Ok(v) = t.unescape() {
                        cur_href.push_str(v.as_ref());
                    }
                }
            }
            Ok(Event::End(e)) => {
                let raw = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                let short = raw.rsplit(':').next().unwrap_or(&raw).to_string();
                if short == "response" && in_resp {
                    let trimmed = cur_href.trim().trim_end_matches('/');
                    let raw_name = trimmed.rsplit('/').next().unwrap_or(trimmed);
                    let name = percent_decode_str(raw_name);
                    let base_tail = percent_decode_str(clean_url.trim_end_matches('/').rsplit('/').next().unwrap_or(""));
                    if !name.is_empty() && name != base_tail {
                        items.push(WebDavItem {
                            name,
                            href: cur_href.trim().to_string(),
                            is_dir: cur_is_dir,
                        });
                    }
                    in_resp = false;
                }
                active_tag.clear();
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    Ok(items)
}

fn webdav_mkcol(base_url: &str, user: &str, pass: &str, rel_path: &str) {
    let base = base_url.trim_end_matches('/');
    let mut accum = String::new();
    for seg in rel_path.split('/').filter(|s| !s.is_empty()) {
        accum.push('/');
        accum.push_str(&encode_url_path_segment(seg));
        let url = format!("{}{}/", base, accum);
        let mut cmd = Command::new("curl");
        cmd.arg("-fsSL").arg("-X").arg("MKCOL");
        if !user.is_empty() {
            cmd.arg("-u").arg(format!("{}:{}", user, pass));
        }
        let _ = cmd.arg(&url).output();
    }
}

pub fn sync_with_webdav(store: &mut LibraryStore) -> Result<String, String> {
    let base_url = store.settings.webdav_url.trim().trim_end_matches('/').to_string();
    if base_url.is_empty() {
        return Err("Enter your WebDAV server URL.".to_string());
    }
    let user = store.settings.webdav_user.trim().to_string();
    let pass = store.settings.webdav_pass.clone();
    let auth = if user.is_empty() { None } else { Some(format!("{}:{}", user, pass)) };

    webdav_mkcol(&base_url, &user, &pass, "Sync");
    webdav_mkcol(&base_url, &user, &pass, "Books");
    let po_sub = store.settings.android_po_dir.trim().trim_matches('/').to_string();
    let po_rel = if po_sub.is_empty() { ".Moon+/Cache".to_string() } else { po_sub };
    webdav_mkcol(&base_url, &user, &pass, &po_rel);
    let po_rel_enc = encode_url_rel_path(&po_rel);

    let lib_url = format!("{}/Sync/library.json", base_url);
    let mut get_lib = Command::new("curl");
    get_lib.arg("-fsSL").arg("--max-time").arg("12");
    if let Some(ref a) = auth { get_lib.arg("-u").arg(a); }
    if let Ok(out) = get_lib.arg(&lib_url).output() {
        if out.status.success() {
            if let Ok(remote_store) = serde_json::from_slice::<LibraryStore>(&out.stdout) {
                store.merge_from(&remote_store);
            }
        }
    }

    let mut pulled = 0usize;
    let mut pushed = 0usize;
    for book in store.books.values_mut() {
        let candidates = candidate_po_names(book);
        let local_ms = book.last_opened_ms.max(book.last_opened * 1000);
        let mut remote_newer = false;

        for po_name in &candidates {
            let po_url = format!("{}/{}/{}", base_url, po_rel_enc, encode_url_path_segment(po_name));
            let mut get_po = Command::new("curl");
            get_po.arg("-fsSL").arg("--max-time").arg("8");
            if let Some(ref a) = auth { get_po.arg("-u").arg(a); }
            if let Ok(out) = get_po.arg(&po_url).output() {
                if out.status.success() {
                    let raw_po = String::from_utf8_lossy(&out.stdout);
                    if let Some((r_ms, r_chap, r_off, r_pct)) = parse_moon_po(&raw_po) {
                        if r_ms > local_ms {
                            book.chapter = r_chap;
                            book.char_offset = r_off;
                            if let Some(p) = r_pct { book.progress_pct = p; }
                            book.last_opened_ms = r_ms;
                            book.last_opened = r_ms / 1000;
                            remote_newer = true;
                            pulled += 1;
                            break;
                        }
                    }
                }
            }
        }

        if !remote_newer && local_ms > 0 {
            if let Some(primary) = candidates.first() {
                let po_url = format!("{}/{}/{}", base_url, po_rel_enc, encode_url_path_segment(primary));
                let tmp_po = data_dir().join("tmp_upload.po");
                let po_txt = format_moon_po(local_ms, book.chapter, book.char_offset, book.progress_pct);
                if fs::write(&tmp_po, po_txt).is_ok() {
                    let mut put_po = Command::new("curl");
                    put_po.arg("-fsSL").arg("-T").arg(&tmp_po);
                    if let Some(ref a) = auth { put_po.arg("-u").arg(a); }
                    if put_po.arg(&po_url).status().map(|s| s.success()).unwrap_or(false) {
                        pushed += 1;
                    }
                    let _ = fs::remove_file(&tmp_po);
                }
                if !book.highlights.is_empty() || !book.bookmarks.is_empty() {
                    let tmp_expt = data_dir().join("tmp_upload.mrexpt");
                    if export_book_mrexpt(book, &tmp_expt).is_ok() {
                        let expt_name = format!("{}.mrexpt", primary.trim_end_matches(".po"));
                        let expt_url = format!("{}/{}/{}", base_url, po_rel_enc, encode_url_path_segment(&expt_name));
                        let mut put_ex = Command::new("curl");
                        put_ex.arg("-fsSL").arg("-T").arg(&tmp_expt);
                        if let Some(ref a) = auth { put_ex.arg("-u").arg(a); }
                        let _ = put_ex.arg(&expt_url).status();
                        let _ = fs::remove_file(&tmp_expt);
                    }
                }
            }
        }
    }

    store.save();
    let local_lib = data_dir().join("library.json");
    let mut put_lib = Command::new("curl");
    put_lib.arg("-fsSL").arg("--max-time").arg("15").arg("-T").arg(&local_lib);
    if let Some(ref a) = auth { put_lib.arg("-u").arg(a); }
    let up_out = put_lib.arg(&lib_url).output().map_err(|e| e.to_string())?;
    if !up_out.status.success() {
        return Err(format!("WebDAV PUT failed: {}", String::from_utf8_lossy(&up_out.stderr).trim()));
    }

    // Upload modified PDFs / local downloads so annotated PDFs sync back to Android
    let local_books = books_download_dir();
    let _ = fs::create_dir_all(&local_books);
    if let Ok(entries) = fs::read_dir(&local_books) {
        for ent in entries.flatten() {
            let p = ent.path();
            if p.is_file() {
                if let Some(name) = p.file_name().map(|n| n.to_string_lossy().to_string()) {
                    let b_url = format!("{}/Books/{}", base_url, encode_url_path_segment(&name));
                    let mut put_b = Command::new("curl");
                    put_b.arg("-fsSL").arg("-T").arg(&p);
                    if let Some(ref a) = auth { put_b.arg("-u").arg(a); }
                    let _ = put_b.arg(&b_url).status();
                }
            }
        }
    }

    Ok(format!("WebDAV synced! Android .po/.mrexpt: {} pulled, {} pushed.", pulled, pushed))
}

pub fn sync_with_local_folder(folder: &Path, store: &mut LibraryStore) -> Result<String, String> {
    if !folder.exists() {
        return Err(format!("Sync folder does not exist: {}", folder.display()));
    }
    let sync_dir = folder.join("Sync");
    let books_dir = folder.join("Books");
    let po_dir = folder.join(".Moon+/Cache");
    let alt_sub = store.settings.android_po_dir.trim().trim_matches('/');
    let alt_po_dir = if alt_sub.is_empty() { None } else { Some(folder.join(alt_sub)) };
    fs::create_dir_all(&sync_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(&books_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(&po_dir).map_err(|e| e.to_string())?;

    let remote_json = sync_dir.join("library.json");
    if remote_json.exists() {
        if let Ok(raw) = fs::read_to_string(&remote_json) {
            if let Ok(remote_store) = serde_json::from_str::<LibraryStore>(&raw) {
                store.merge_from(&remote_store);
            }
        }
    }

    for book in store.books.values_mut() {
        let candidates = candidate_po_names(book);
        let local_ms = book.last_opened_ms.max(book.last_opened * 1000);
        let mut remote_newer = false;
        'po_search: for po_name in &candidates {
            let mut search_dirs = vec![po_dir.clone()];
            if let Some(ref alt) = alt_po_dir { search_dirs.push(alt.clone()); }
            for sd in search_dirs {
                let po_file = sd.join(po_name);
                if let Ok(raw) = fs::read_to_string(&po_file) {
                    if let Some((r_ms, r_chap, r_off, r_pct)) = parse_moon_po(&raw) {
                        if r_ms > local_ms {
                            book.chapter = r_chap;
                            book.char_offset = r_off;
                            if let Some(p) = r_pct { book.progress_pct = p; }
                            book.last_opened_ms = r_ms;
                            book.last_opened = r_ms / 1000;
                            remote_newer = true;
                            break 'po_search;
                        }
                    }
                }
            }
        }
        if !remote_newer && local_ms > 0 {
            if let Some(primary) = candidates.first() {
                let _ = fs::write(po_dir.join(primary), format_moon_po(local_ms, book.chapter, book.char_offset, book.progress_pct));
                if !book.highlights.is_empty() || !book.bookmarks.is_empty() {
                    let expt_name = primary.trim_end_matches(".po").to_string() + ".mrexpt";
                    let _ = export_book_mrexpt(book, &po_dir.join(expt_name));
                }
            }
        }
    }

    store.save();
    let local_json = data_dir().join("library.json");
    fs::copy(&local_json, &remote_json).map_err(|e| e.to_string())?;

    let local_books = books_download_dir();
    let _ = fs::create_dir_all(&local_books);
    for (src_dir, dst_dir) in [(&books_dir, &local_books), (&local_books, &books_dir)] {
        if let Ok(entries) = fs::read_dir(src_dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if p.is_file() {
                    if let Some(name) = p.file_name() {
                        let dst = dst_dir.join(name);
                        if !dst.exists() {
                            let _ = fs::copy(&p, &dst);
                        }
                    }
                }
            }
        }
    }

    Ok(format!("Synced library, books & Android .po/.mrexpt with {}", folder.display()))
}

// Fast non-blocking check to prompt user on book open/close if newer position exists
pub fn check_cloud_po_for_book(store: &LibraryStore, book: &BookEntry) -> Option<(u64, usize, usize, Option<u8>, String)> {
    let local_ms = book.last_opened_ms.max(book.last_opened * 1000);
    let po_sub = store.settings.android_po_dir.trim().trim_matches('/').to_string();
    let po_rel = if po_sub.is_empty() { "Apps/Books/.Moon+/Cache".to_string() } else { po_sub };
    let po_rel_enc = encode_url_rel_path(&po_rel);
    let candidates = candidate_po_names(book);

    if !store.settings.webdav_url.trim().is_empty() {
        let base_url = store.settings.webdav_url.trim().trim_end_matches('/');
        let user = store.settings.webdav_user.trim();
        let pass = &store.settings.webdav_pass;
        for name in &candidates {
            let po_url = format!("{}/{}/{}", base_url, po_rel_enc, encode_url_path_segment(name));
            let mut cmd = Command::new("curl");
            cmd.arg("-fsSL").arg("--max-time").arg("4");
            if !user.is_empty() { cmd.arg("-u").arg(format!("{}:{}", user, pass)); }
            if let Ok(out) = cmd.arg(&po_url).output() {
                if out.status.success() {
                    let raw = String::from_utf8_lossy(&out.stdout);
                    if let Some((r_ms, ch, off, pct)) = parse_moon_po(&raw) {
                        if r_ms > local_ms + 2000 {
                            return Some((r_ms, ch, off, pct, "WebDAV".to_string()));
                        }
                    }
                }
            }
        }
    } else if !store.settings.sync_folder.trim().is_empty() {
        let po_dir = Path::new(store.settings.sync_folder.trim()).join(".Moon+/Cache");
        for name in &candidates {
            if let Ok(raw) = fs::read_to_string(po_dir.join(name)) {
                if let Some((r_ms, ch, off, pct)) = parse_moon_po(&raw) {
                    if r_ms > local_ms + 2000 {
                        return Some((r_ms, ch, off, pct, "Sync Folder".to_string()));
                    }
                }
            }
        }
    }
    None
}

pub fn export_full_backup(target_tar_gz: &Path) -> Result<String, String> {
    let data = data_dir();
    let status = Command::new("tar").arg("-czf").arg(target_tar_gz).arg("-C").arg(&data).arg(".").status().map_err(|e| format!("Backup failed: {}", e))?;
    if !status.success() { return Err("tar failed to create backup archive.".to_string()); }
    Ok(format!("Backup saved to {}", target_tar_gz.display()))
}

pub fn restore_full_backup(archive_path: &Path) -> Result<String, String> {
    let data = data_dir();
    let _ = fs::create_dir_all(&data);
    let status = Command::new("tar").arg("-xzf").arg(archive_path).arg("-C").arg(&data).status().map_err(|e| format!("Restore failed: {}", e))?;
    if !status.success() { return Err("tar failed to extract backup archive.".to_string()); }
    Ok("Backup restored cleanly.".to_string())
}
`;
