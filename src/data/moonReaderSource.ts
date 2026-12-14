export const MOON_READER_PYTHON_SOURCE = `#!/usr/bin/env python3
"""
Mint Moon Reader — Native Linux Mint E-Book Reader
Inspired by Moon+ Reader. Supports EPUB, PDF, FB2, CBZ, HTML, Markdown, and TXT.
"""

import hashlib
import html
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import time
import urllib.parse
import xml.etree.ElementTree as ET
import zipfile

import cairo
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
for _wk_ver in ("4.1", "4.0"):
    try:
        gi.require_version("WebKit2", _wk_ver)
        break
    except ValueError:
        continue

try:
    gi.require_version("Poppler", "0.18")
    from gi.repository import Poppler
    HAS_POPPLER = True
except Exception:
    Poppler = None
    HAS_POPPLER = False

from gi.repository import Gdk, GLib, Gtk, Pango, WebKit2

APP_ID = "mint-moon-reader"
DATA_DIR = os.path.expanduser(f"~/.local/share/{APP_ID}")
CACHE_DIR = os.path.expanduser(f"~/.cache/{APP_ID}")
LIBRARY_FILE = os.path.join(DATA_DIR, "library.json")

SUPPORTED_EXTS = {".epub", ".pdf", ".fb2", ".cbz", ".txt", ".md", ".html", ".htm"}

THEMES = {
    "Day": {"bg": "#ffffff", "fg": "#1e293b", "link": "#15803d"},
    "Sepia": {"bg": "#f4ecd8", "fg": "#3b2f21", "link": "#92400e"},
    "Mint Soft": {"bg": "#eef6f0", "fg": "#143322", "link": "#15803d"},
    "Twilight": {"bg": "#1e293b", "fg": "#e2e8f0", "link": "#38bdf8"},
    "AMOLED Night": {"bg": "#000000", "fg": "#cbd5e1", "link": "#4ade80"},
}

DEFAULT_SETTINGS = {
    "theme": "Sepia",
    "font_family": "Serif",
    "font_size": 18,
    "line_height": 1.65,
    "paragraph_spacing": 0.85,
    "margin_x": 56,
    "text_align": "justify",
    "brightness": 100,
    "reading_mode": "paginated",  # "paginated" or "scroll"
    "show_status_bar": True,
    "auto_scroll_speed": 3,
}


def now_ts():
    return int(time.time())


def file_hash(filepath):
    st = os.stat(filepath)
    raw = f"{os.path.abspath(filepath)}:{st.st_size}".encode("utf-8")
    return hashlib.sha1(raw).hexdigest()[:16]


def ensure_dirs():
    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(CACHE_DIR, exist_ok=True)


def load_library():
    ensure_dirs()
    if os.path.exists(LIBRARY_FILE):
        try:
            with open(LIBRARY_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                data.setdefault("settings", dict(DEFAULT_SETTINGS))
                data.setdefault("books", {})
                data.setdefault("stats", {"reading_seconds": 0})
                return data
        except Exception:
            pass
    return {
        "settings": dict(DEFAULT_SETTINGS),
        "books": {},
        "stats": {"reading_seconds": 0},
    }


def save_library(data):
    ensure_dirs()
    tmp = LIBRARY_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, LIBRARY_FILE)


def strip_html_tags(raw_html):
    text = re.sub(r"<(script|style)[^>]*>.*?</\\1>", " ", raw_html, flags=re.I | re.S)
    text = re.sub(r"<[^>]+>", " ", text)
    return html.unescape(" ".join(text.split()))


def extract_epub_book(filepath):
    bhash = file_hash(filepath)
    book_cache = os.path.join(CACHE_DIR, bhash)
    if not os.path.exists(os.path.join(book_cache, ".extracted")):
        os.makedirs(book_cache, exist_ok=True)
        with zipfile.ZipFile(filepath, "r") as zf:
            for member in zf.infolist():
                if member.is_dir():
                    continue
                safe_rel = posixpath.normpath(member.filename).lstrip("/")
                if safe_rel.startswith(".."):
                    continue
                target = os.path.join(book_cache, safe_rel)
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with zf.open(member) as src, open(target, "wb") as dst:
                    shutil.copyfileobj(src, dst)
        with open(os.path.join(book_cache, ".extracted"), "w", encoding="utf-8") as f:
            f.write("1")

    opf_path = ""
    container_file = os.path.join(book_cache, "META-INF", "container.xml")
    if os.path.exists(container_file):
        croot = ET.parse(container_file).getroot()
        for el in croot.iter():
            if el.tag.endswith("rootfile") and "full-path" in el.attrib:
                opf_path = el.attrib["full-path"]
                break

    if not opf_path:
        for root_dir, _dirs, files in os.walk(book_cache):
            for fname in files:
                if fname.lower().endswith(".opf"):
                    opf_path = os.path.relpath(os.path.join(root_dir, fname), book_cache)
                    break
            if opf_path:
                break

    title = os.path.splitext(os.path.basename(filepath))[0]
    author = "Unknown Author"
    chapters = []

    if opf_path and os.path.exists(os.path.join(book_cache, opf_path)):
        opf_full = os.path.join(book_cache, opf_path)
        opf_dir = os.path.dirname(opf_full)
        opf_root = ET.parse(opf_full).getroot()
        manifest = {}
        spine_ids = []
        ncx_href = None
        nav_href = None

        for el in opf_root.iter():
            tag = el.tag.split("}")[-1].lower()
            if tag == "title" and el.text and el.text.strip():
                title = el.text.strip()
            elif tag == "creator" and el.text and el.text.strip():
                author = el.text.strip()
            elif tag == "item" and "id" in el.attrib and "href" in el.attrib:
                item_id = el.attrib["id"]
                href = el.attrib["href"]
                manifest[item_id] = href
                props = el.attrib.get("properties", "")
                mtype = el.attrib.get("media-type", "")
                if "nav" in props.split():
                    nav_href = href
                if mtype == "application/x-dtbncx+xml" or href.lower().endswith(".ncx"):
                    ncx_href = href
            elif tag == "itemref" and "idref" in el.attrib:
                spine_ids.append(el.attrib["idref"])

        toc_titles = {}
        if ncx_href:
            ncx_path = os.path.normpath(os.path.join(opf_dir, urllib.parse.unquote(ncx_href)))
            if os.path.exists(ncx_path):
                try:
                    ncx_root = ET.parse(ncx_path).getroot()
                    for np in ncx_root.iter():
                        if np.tag.split("}")[-1].lower() == "navpoint":
                            lbl_text = ""
                            src_href = ""
                            for child in np.iter():
                                ctag = child.tag.split("}")[-1].lower()
                                if ctag == "text" and child.text and not lbl_text:
                                    lbl_text = child.text.strip()
                                elif ctag == "content" and "src" in child.attrib:
                                    src_href = urllib.parse.unquote(child.attrib["src"].split("#")[0])
                            if src_href and lbl_text:
                                full_target = os.path.normpath(os.path.join(os.path.dirname(ncx_path), src_href))
                                toc_titles.setdefault(full_target, lbl_text)
                except Exception:
                    pass

        for idx, sid in enumerate(spine_ids, start=1):
            href = manifest.get(sid)
            if not href:
                continue
            rel_href = urllib.parse.unquote(href.split("#")[0])
            chap_path = os.path.normpath(os.path.join(opf_dir, rel_href))
            if not os.path.exists(chap_path):
                continue
            chap_title = toc_titles.get(chap_path, "")
            if not chap_title:
                try:
                    with open(chap_path, "r", encoding="utf-8", errors="replace") as f:
                        snippet = f.read(16384)
                    m = re.search(r"<(h1|h2|h3|title)[^>]*>(.*?)</\\1>", snippet, flags=re.I | re.S)
                    if m:
                        chap_title = strip_html_tags(m.group(2))
                except Exception:
                    pass
            chapters.append({
                "title": (chap_title or f"Section {idx}")[:80],
                "file": chap_path,
            })

    return {
        "title": title,
        "author": author,
        "format": "EPUB",
        "chapters": chapters,
    }


def extract_fb2_book(filepath):
    bhash = file_hash(filepath)
    book_cache = os.path.join(CACHE_DIR, bhash)
    os.makedirs(book_cache, exist_ok=True)
    tree = ET.parse(filepath)
    root = tree.getroot()

    title = os.path.splitext(os.path.basename(filepath))[0]
    author = "Unknown Author"
    for el in root.iter():
        tag = el.tag.split("}")[-1].lower()
        if tag == "book-title" and el.text and el.text.strip():
            title = el.text.strip()
        elif tag == "author":
            parts = [c.text.strip() for c in el if c.text and c.text.strip()]
            if parts:
                author = " ".join(parts)

    chapters = []
    sections = [el for el in root.iter() if el.tag.split("}")[-1].lower() == "section"]
    if not sections:
        sections = [el for el in root.iter() if el.tag.split("}")[-1].lower() == "body"]

    for idx, sec in enumerate(sections, start=1):
        sec_title = f"Chapter {idx}"
        html_parts = []
        for child in sec:
            ctag = child.tag.split("}")[-1].lower()
            txt = "".join(child.itertext()).strip()
            if not txt:
                continue
            if ctag == "title":
                sec_title = txt[:80]
                html_parts.append(f"<h2>{html.escape(txt)}</h2>")
            elif ctag == "subtitle":
                html_parts.append(f"<h3>{html.escape(txt)}</h3>")
            elif ctag == "epigraph":
                html_parts.append(f"<blockquote>{html.escape(txt)}</blockquote>")
            else:
                html_parts.append(f"<p>{html.escape(txt)}</p>")
        if html_parts:
            out_file = os.path.join(book_cache, f"fb2_sec_{idx}.html")
            with open(out_file, "w", encoding="utf-8") as f:
                f.write("<html><body>" + "\\n".join(html_parts) + "</body></html>")
            chapters.append({"title": sec_title, "file": out_file})

    return {"title": title, "author": author, "format": "FB2", "chapters": chapters}


def extract_cbz_book(filepath):
    bhash = file_hash(filepath)
    book_cache = os.path.join(CACHE_DIR, bhash)
    os.makedirs(book_cache, exist_ok=True)
    img_exts = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
    images = []
    with zipfile.ZipFile(filepath, "r") as zf:
        for member in sorted(zf.namelist()):
            ext = os.path.splitext(member)[1].lower()
            if ext in img_exts:
                safe_name = os.path.basename(member)
                out_img = os.path.join(book_cache, f"{len(images):04d}_{safe_name}")
                if not os.path.exists(out_img):
                    with zf.open(member) as src, open(out_img, "wb") as dst:
                        shutil.copyfileobj(src, dst)
                images.append(out_img)

    chapters = []
    for idx, img_path in enumerate(images, start=1):
        html_path = os.path.join(book_cache, f"page_{idx:04d}.html")
        uri = "file://" + urllib.parse.quote(img_path)
        with open(html_path, "w", encoding="utf-8") as f:
            f.write(
                f'<html><body style="margin:0;padding:0;text-align:center;">'
                f'<img src="{uri}" style="max-width:100%;max-height:96vh;object-fit:contain;" />'
                f"</body></html>"
            )
        chapters.append({"title": f"Page {idx}", "file": html_path})

    return {
        "title": os.path.splitext(os.path.basename(filepath))[0],
        "author": "Comic / Image Archive",
        "format": "CBZ",
        "chapters": chapters,
    }


def extract_text_or_html_book(filepath):
    ext = os.path.splitext(filepath)[1].lower()
    bhash = file_hash(filepath)
    book_cache = os.path.join(CACHE_DIR, bhash)
    os.makedirs(book_cache, exist_ok=True)
    title = os.path.splitext(os.path.basename(filepath))[0]

    if ext in (".html", ".htm"):
        return {
            "title": title,
            "author": "HTML Document",
            "format": "HTML",
            "chapters": [{"title": title, "file": os.path.abspath(filepath)}],
        }

    with open(filepath, "r", encoding="utf-8", errors="replace") as f:
        raw = f.read()

    if ext == ".md":
        # Split on markdown headings into chapters
        sections = re.split(r"(?m)^(#{1,2}\\s+.+)$", raw)
        chapters = []
        if len(sections) <= 1:
            sections = ["", f"# {title}", raw]
        idx = 1
        i = 1
        if sections[0].strip():
            p_html = "".join(f"<p>{html.escape(p)}</p>" for p in sections[0].strip().split("\\n\\n"))
            out = os.path.join(book_cache, "sec_0.html")
            with open(out, "w", encoding="utf-8") as f:
                f.write(f"<html><body>{p_html}</body></html>")
            chapters.append({"title": "Introduction", "file": out})
        while i < len(sections):
            heading = sections[i].lstrip("#").strip()
            body = sections[i + 1] if i + 1 < len(sections) else ""
            paras = "".join(f"<p>{html.escape(p.strip())}</p>" for p in body.strip().split("\\n\\n") if p.strip())
            out = os.path.join(book_cache, f"sec_{idx}.html")
            with open(out, "w", encoding="utf-8") as f:
                f.write(f"<html><body><h1>{html.escape(heading)}</h1>{paras}</body></html>")
            chapters.append({"title": heading[:80], "file": out})
            idx += 1
            i += 2
        return {"title": title, "author": "Markdown", "format": "MD", "chapters": chapters}

    # Plain TXT: split into ~18,000-char sections for smooth reading
    paras = [p.strip() for p in re.split(r"\\n\\s*\\n", raw) if p.strip()]
    if not paras:
        paras = [raw]
    chapters = []
    chunk = []
    chunk_len = 0
    sec_idx = 1
    for p in paras:
        chunk.append(f"<p>{html.escape(p)}</p>")
        chunk_len += len(p)
        if chunk_len >= 16000:
            out = os.path.join(book_cache, f"txt_{sec_idx}.html")
            with open(out, "w", encoding="utf-8") as f:
                f.write("<html><body>" + "\\n".join(chunk) + "</body></html>")
            chapters.append({"title": f"Part {sec_idx}", "file": out})
            chunk = []
            chunk_len = 0
            sec_idx += 1
    if chunk:
        out = os.path.join(book_cache, f"txt_{sec_idx}.html")
        with open(out, "w", encoding="utf-8") as f:
            f.write("<html><body>" + "\\n".join(chunk) + "</body></html>")
        chapters.append({"title": f"Part {sec_idx}", "file": out})

    return {"title": title, "author": "Plain Text", "format": "TXT", "chapters": chapters}


READER_INJECT_JS = r"""
(function() {
  if (window.__moonInjected) return;
  window.__moonInjected = true;

  function notify(payload) {
    try {
      window.webkit.messageHandlers.moon.postMessage(JSON.stringify(payload));
    } catch (e) {}
  }

  window.__moonState = {
    mode: "paginated",
    page: 0,
    totalPages: 1
  };

  window.__moonApplyStyle = function(cfg) {
    var styleEl = document.getElementById("moon-dynamic-style");
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = "moon-dynamic-style";
      document.head.appendChild(styleEl);
    }

    window.__moonState.mode = cfg.reading_mode || "paginated";
    var isPaged = window.__moonState.mode === "paginated";
    var vw = Math.max(320, window.innerWidth);
    var vh = Math.max(320, window.innerHeight);
    var mx = Math.max(16, Math.min(140, cfg.margin_x || 56));
    var colWidth = Math.max(240, vw - mx * 2);

    var css = [
      "html, body {",
      "  background-color: " + cfg.bg + " !important;",
      "  color: " + cfg.fg + " !important;",
      "  font-family: " + cfg.font_family + ", serif !important;",
      "  font-size: " + cfg.font_size + "px !important;",
      "  line-height: " + cfg.line_height + " !important;",
      "  filter: brightness(" + (cfg.brightness / 100) + ");",
      "  margin: 0 !important;",
      "  padding: 0 !important;",
      "}",
      "body, p, div, span, li, blockquote {",
      "  color: " + cfg.fg + " !important;",
      "  text-align: " + cfg.text_align + ";",
      "}",
      "a { color: " + cfg.link + " !important; }",
      "p { margin-top: 0; margin-bottom: " + cfg.paragraph_spacing + "em !important; }",
      "img, svg { max-width: 100% !important; max-height: " + (vh - 80) + "px !important; height: auto !important; }",
      "mark.moon-hl-yellow { background: rgba(250, 204, 21, 0.45); color: inherit; border-radius: 2px; padding: 0 2px; }",
      "mark.moon-hl-green { background: rgba(74, 222, 128, 0.40); color: inherit; border-radius: 2px; padding: 0 2px; }",
      "mark.moon-hl-blue { background: rgba(96, 165, 250, 0.40); color: inherit; border-radius: 2px; padding: 0 2px; }",
      "mark.moon-hl-pink { background: rgba(244, 114, 182, 0.40); color: inherit; border-radius: 2px; padding: 0 2px; }"
    ];

    if (isPaged) {
      css.push(
        "html { height: " + vh + "px !important; overflow: hidden !important; }",
        "body { height: " + (vh - 56) + "px !important; width: auto !important; padding: 28px " + mx + "px !important; " +
        "box-sizing: border-box !important; column-width: " + colWidth + "px !important; " +
        "column-gap: " + (mx * 2) + "px !important; column-fill: auto !important; }"
      );
    } else {
      css.push(
        "html { height: auto !important; overflow-y: auto !important; overflow-x: hidden !important; }",
        "body { max-width: 820px; margin: 0 auto !important; padding: 32px " + mx + "px 64px " + mx + "px !important; }"
      );
    }

    styleEl.textContent = css.join("\\n");
    setTimeout(window.__moonRecalcPages, 40);
  };

  window.__moonRecalcPages = function() {
    if (window.__moonState.mode === "paginated") {
      var step = Math.max(1, window.innerWidth);
      var total = Math.max(1, Math.round(document.documentElement.scrollWidth / step));
      window.__moonState.totalPages = total;
      if (window.__moonState.page >= total) {
        window.__moonState.page = total - 1;
      }
      window.scrollTo(window.__moonState.page * step, 0);
      notify({
        type: "progress",
        page: window.__moonState.page + 1,
        totalPages: total,
        pct: Math.round(((window.__moonState.page + 1) / total) * 100)
      });
    } else {
      var maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      var pct = Math.min(100, Math.max(0, Math.round((window.scrollY / maxScroll) * 100)));
      notify({ type: "progress", page: 1, totalPages: 1, pct: pct });
    }
  };

  window.__moonGoPage = function(targetPageZeroBased) {
    if (window.__moonState.mode !== "paginated") return;
    var total = window.__moonState.totalPages || 1;
    if (targetPageZeroBased < 0) {
      notify({ type: "chapter_step", delta: -1, edge: "end" });
      return;
    }
    if (targetPageZeroBased >= total) {
      notify({ type: "chapter_step", delta: 1, edge: "start" });
      return;
    }
    window.__moonState.page = targetPageZeroBased;
    window.scrollTo(window.__moonState.page * window.innerWidth, 0);
    window.__moonRecalcPages();
  };

  window.__moonStepPage = function(delta) {
    if (window.__moonState.mode === "paginated") {
      window.__moonGoPage(window.__moonState.page + delta);
    } else {
      window.scrollBy({ top: delta * Math.round(window.innerHeight * 0.85), behavior: "smooth" });
    }
  };

  window.__moonJumpEdge = function(edge) {
    setTimeout(function() {
      window.__moonRecalcPages();
      if (edge === "end" && window.__moonState.mode === "paginated") {
        window.__moonGoPage((window.__moonState.totalPages || 1) - 1);
      } else {
        window.__moonGoPage(0);
      }
    }, 60);
  };

  window.__moonApplyHighlights = function(list) {
    if (!Array.isArray(list)) return;
    list.forEach(function(item) {
      if (!item || !item.text) return;
      try {
        window.getSelection().removeAllRanges();
        if (window.find(item.text, false, false, true, false, false, false)) {
          var sel = window.getSelection();
          if (sel.rangeCount > 0) {
            var range = sel.getRangeAt(0);
            var mark = document.createElement("mark");
            mark.className = "moon-hl-" + (item.color || "yellow");
            mark.title = item.note || "";
            try {
              range.surroundContents(mark);
            } catch (e) {}
            sel.removeAllRanges();
          }
        }
      } catch (e) {}
    });
  };

  window.__moonHighlightSelection = function(color, note) {
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    var text = sel.toString().trim();
    if (!text) return;
    var range = sel.getRangeAt(0);
    var mark = document.createElement("mark");
    mark.className = "moon-hl-" + (color || "yellow");
    if (note) mark.title = note;
    try {
      range.surroundContents(mark);
    } catch (e) {}
    sel.removeAllRanges();
    notify({ type: "highlight_saved", text: text, color: color || "yellow", note: note || "" });
  };

  window.__moonExtractPlainText = function() {
    var txt = (document.body && document.body.innerText) ? document.body.innerText : "";
    notify({ type: "tts_text", text: txt });
  };

  document.addEventListener("mouseup", function(ev) {
    var sel = window.getSelection();
    var selectedText = sel ? sel.toString().trim() : "";
    if (selectedText.length > 0) {
      notify({ type: "selection", text: selectedText });
      return;
    }
    notify({ type: "selection", text: "" });
    if (window.__moonState.mode === "paginated") {
      var ratio = ev.clientX / Math.max(1, window.innerWidth);
      if (ratio < 0.22) {
        window.__moonStepPage(-1);
      } else if (ratio > 0.78) {
        window.__moonStepPage(1);
      }
    }
  });

  window.addEventListener("scroll", function() {
    if (window.__moonState.mode === "scroll") {
      window.__moonRecalcPages();
    }
  });

  window.addEventListener("resize", function() {
    window.__moonRecalcPages();
  });
})();
"""


class MoonReaderApp(Gtk.Window):
    def __init__(self, initial_file=None):
        super().__init__(title="Mint Moon Reader")
        self.set_default_size(1160, 760)
        self.library = load_library()
        self.settings = self.library["settings"]

        self.current_book_id = None
        self.current_book_meta = None
        self.chapters = []
        self.current_chapter = 0
        self.current_selection = ""
        self.is_fullscreen = False
        self.auto_scroll_id = None
        self.tts_proc = None
        self.session_start_ts = now_ts()

        # PDF state
        self.pdf_doc = None
        self.pdf_page_index = 0
        self.pdf_zoom = 1.35
        self.pdf_night_mode = "Day"

        self.build_ui()
        self.refresh_shelf()

        GLib.timeout_add_seconds(30, self.on_tick_stats_and_clock)

        if initial_file and os.path.exists(initial_file):
            self.open_book_file(initial_file)

    def build_ui(self):
        self.header = Gtk.HeaderBar(title="Mint Moon Reader")
        self.header.set_subtitle("Bookshelf & E-Book Reader")
        self.header.set_show_close_button(True)
        self.set_titlebar(self.header)

        self.shelf_btn = Gtk.Button(label="My Shelf")
        self.shelf_btn.connect("clicked", lambda _w: self.show_shelf_view())
        self.header.pack_start(self.shelf_btn)

        self.open_btn = Gtk.Button(label="Add Book")
        self.open_btn.connect("clicked", self.on_add_book_clicked)
        self.header.pack_start(self.open_btn)

        self.toc_toggle = Gtk.ToggleButton(label="Sidebar")
        self.toc_toggle.set_active(True)
        self.toc_toggle.connect("toggled", self.on_sidebar_toggled)
        self.header.pack_start(self.toc_toggle)

        # Right Header Controls
        self.fullscreen_btn = Gtk.Button(label="Fullscreen")
        self.fullscreen_btn.connect("clicked", lambda _w: self.toggle_fullscreen())
        self.header.pack_end(self.fullscreen_btn)

        self.options_btn = Gtk.MenuButton(label="Visual Options")
        self.options_popover = self.build_visual_options_popover()
        self.options_btn.set_popover(self.options_popover)
        self.header.pack_end(self.options_btn)

        self.bookmark_btn = Gtk.Button(label="Bookmark")
        self.bookmark_btn.connect("clicked", self.on_toggle_bookmark)
        self.header.pack_end(self.bookmark_btn)

        self.search_toggle = Gtk.ToggleButton(label="Find")
        self.search_toggle.connect("toggled", self.on_search_toggled)
        self.header.pack_end(self.search_toggle)

        self.tts_btn = Gtk.Button(label="Read Aloud")
        self.tts_btn.connect("clicked", self.on_toggle_tts)
        self.header.pack_end(self.tts_btn)

        self.autoscroll_btn = Gtk.ToggleButton(label="Auto-Scroll")
        self.autoscroll_btn.connect("toggled", self.on_toggle_autoscroll)
        self.header.pack_end(self.autoscroll_btn)

        # Root Stack: Shelf vs Reader
        self.root_stack = Gtk.Stack()
        self.root_stack.set_transition_type(Gtk.StackTransitionType.CROSSFADE)
        self.add(self.root_stack)

        self.build_shelf_page()
        self.build_reader_page()

        self.connect("key-press-event", self.on_key_press)
        self.connect("destroy", self.on_app_quit)

    def build_shelf_page(self):
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        box.set_border_width(20)

        top_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
        self.shelf_search = Gtk.SearchEntry()
        self.shelf_search.set_placeholder_text("Search shelf by title, author, or format...")
        self.shelf_search.set_hexpand(True)
        self.shelf_search.connect("search-changed", lambda _w: self.refresh_shelf())
        top_row.pack_start(self.shelf_search, True, True, 0)

        self.shelf_filter = Gtk.ComboBoxText()
        for item in ("All Books", "Favorites", "Recently Read"):
            self.shelf_filter.append_text(item)
        self.shelf_filter.set_active(0)
        self.shelf_filter.connect("changed", lambda _w: self.refresh_shelf())
        top_row.pack_start(self.shelf_filter, False, False, 0)

        import_folder_btn = Gtk.Button(label="Import Folder")
        import_folder_btn.connect("clicked", self.on_import_folder_clicked)
        top_row.pack_start(import_folder_btn, False, False, 0)

        stats_btn = Gtk.Button(label="Reading Stats")
        stats_btn.connect("clicked", self.on_show_stats)
        top_row.pack_start(stats_btn, False, False, 0)

        box.pack_start(top_row, False, False, 0)

        scroll = Gtk.ScrolledWindow()
        scroll.set_hexpand(True)
        scroll.set_vexpand(True)

        self.shelf_flow = Gtk.FlowBox()
        self.shelf_flow.set_valign(Gtk.Align.START)
        self.shelf_flow.set_max_children_per_line(4)
        self.shelf_flow.set_min_children_per_line(1)
        self.shelf_flow.set_column_spacing(14)
        self.shelf_flow.set_row_spacing(14)
        self.shelf_flow.set_selection_mode(Gtk.SelectionMode.NONE)
        scroll.add(self.shelf_flow)

        box.pack_start(scroll, True, True, 0)
        self.root_stack.add_named(box, "shelf")

    def build_reader_page(self):
        outer = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=0)

        # Find Bar (hidden by default)
        self.find_bar = Gtk.SearchBar()
        find_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        self.find_entry = Gtk.SearchEntry()
        self.find_entry.set_placeholder_text("Find text in chapter...")
        self.find_entry.connect("activate", lambda _w: self.find_in_view(True))
        find_prev = Gtk.Button(label="Prev")
        find_prev.connect("clicked", lambda _w: self.find_in_view(False))
        find_next = Gtk.Button(label="Next")
        find_next.connect("clicked", lambda _w: self.find_in_view(True))
        find_box.pack_start(self.find_entry, True, True, 0)
        find_box.pack_start(find_prev, False, False, 0)
        find_box.pack_start(find_next, False, False, 0)
        self.find_bar.add(find_box)
        outer.pack_start(self.find_bar, False, False, 0)

        # Selection Highlight Bar (appears when user selects text)
        self.hl_bar = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        self.hl_bar.set_border_width(6)
        self.hl_label = Gtk.Label(label="Selection:")
        self.hl_bar.pack_start(self.hl_label, False, False, 4)
        for color_name in ("yellow", "green", "blue", "pink"):
            b = Gtk.Button(label=f"Highlight {color_name.title()}")
            b.connect("clicked", lambda _w, c=color_name: self.create_highlight(c, False))
            self.hl_bar.pack_start(b, False, False, 0)
        note_btn = Gtk.Button(label="Highlight + Note")
        note_btn.connect("clicked", lambda _w: self.create_highlight("yellow", True))
        self.hl_bar.pack_start(note_btn, False, False, 0)
        outer.pack_start(self.hl_bar, False, False, 0)

        # Main Paned Layout
        self.paned = Gtk.Paned(orientation=Gtk.Orientation.HORIZONTAL)
        self.paned.set_position(260)

        # Left Notebook (TOC / Bookmarks / Highlights)
        self.sidebar_nb = Gtk.Notebook()
        self.sidebar_nb.set_size_request(240, -1)

        self.toc_list = Gtk.ListBox()
        self.toc_list.connect("row-selected", self.on_toc_selected)
        toc_scroll = Gtk.ScrolledWindow()
        toc_scroll.add(self.toc_list)
        self.sidebar_nb.append_page(toc_scroll, Gtk.Label(label="Contents"))

        self.bm_list = Gtk.ListBox()
        self.bm_list.connect("row-selected", self.on_bookmark_selected)
        bm_scroll = Gtk.ScrolledWindow()
        bm_scroll.add(self.bm_list)
        self.sidebar_nb.append_page(bm_scroll, Gtk.Label(label="Bookmarks"))

        hl_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        self.hl_list = Gtk.ListBox()
        self.hl_list.connect("row-selected", self.on_highlight_selected)
        hl_scroll = Gtk.ScrolledWindow()
        hl_scroll.add(self.hl_list)
        export_notes_btn = Gtk.Button(label="Export Notes (.md)")
        export_notes_btn.connect("clicked", self.on_export_notes)
        hl_box.pack_start(hl_scroll, True, True, 0)
        hl_box.pack_start(export_notes_btn, False, False, 4)
        self.sidebar_nb.append_page(hl_box, Gtk.Label(label="Notes"))

        self.paned.pack1(self.sidebar_nb, False, False)

        # Content Stack: WebKit2 (EPUB/FB2/CBZ/TXT) vs Cairo Poppler (PDF)
        self.content_stack = Gtk.Stack()

        ucm = WebKit2.UserContentManager()
        ucm.register_script_message_handler("moon")
        ucm.connect("script-message-received::moon", self.on_js_message)
        self.webview = WebKit2.WebView.new_with_user_content_manager(ucm)
        self.webview.connect("load-changed", self.on_webview_load_changed)
        self.content_stack.add_named(self.webview, "web")

        # PDF Canvas Area
        pdf_vbox = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=0)
        pdf_toolbar = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        pdf_toolbar.set_border_width(6)
        zoom_out = Gtk.Button(label="Zoom -")
        zoom_out.connect("clicked", lambda _w: self.change_pdf_zoom(-0.2))
        zoom_in = Gtk.Button(label="Zoom +")
        zoom_in.connect("clicked", lambda _w: self.change_pdf_zoom(0.2))
        self.pdf_page_spin = Gtk.SpinButton.new_with_range(1, 1, 1)
        self.pdf_page_spin.connect("value-changed", self.on_pdf_spin_changed)
        self.pdf_total_lbl = Gtk.Label(label="/ 1")
        pdf_toolbar.pack_start(zoom_out, False, False, 0)
        pdf_toolbar.pack_start(zoom_in, False, False, 0)
        pdf_toolbar.pack_end(self.pdf_total_lbl, False, False, 4)
        pdf_toolbar.pack_end(self.pdf_page_spin, False, False, 0)
        pdf_toolbar.pack_end(Gtk.Label(label="Page:"), False, False, 4)
        pdf_vbox.pack_start(pdf_toolbar, False, False, 0)

        self.pdf_scroll = Gtk.ScrolledWindow()
        self.pdf_area = Gtk.DrawingArea()
        self.pdf_area.connect("draw", self.on_pdf_draw)
        self.pdf_scroll.add(self.pdf_area)
        pdf_vbox.pack_start(self.pdf_scroll, True, True, 0)
        self.content_stack.add_named(pdf_vbox, "pdf")

        self.paned.pack2(self.content_stack, True, False)
        outer.pack_start(self.paned, True, True, 0)

        # Mini Status Bar + Page Navigation
        self.status_bar = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
        self.status_bar.set_border_width(6)

        self.prev_page_btn = Gtk.Button(label="Prev Page")
        self.prev_page_btn.connect("clicked", lambda _w: self.step_reading(-1))
        self.next_page_btn = Gtk.Button(label="Next Page")
        self.next_page_btn.connect("clicked", lambda _w: self.step_reading(1))

        self.status_info_lbl = Gtk.Label(label="Ready")
        self.status_info_lbl.set_ellipsize(Pango.EllipsizeMode.END)
        self.status_info_lbl.set_xalign(0.0)
        self.status_info_lbl.set_hexpand(True)

        self.clock_lbl = Gtk.Label(label=time.strftime("%H:%M"))

        self.status_bar.pack_start(self.prev_page_btn, False, False, 0)
        self.status_bar.pack_start(self.status_info_lbl, True, True, 6)
        self.status_bar.pack_start(self.clock_lbl, False, False, 6)
        self.status_bar.pack_end(self.next_page_btn, False, False, 0)
        outer.pack_start(self.status_bar, False, False, 0)

        self.root_stack.add_named(outer, "reader")
        self.hl_bar.set_no_show_all(True)
        self.hl_bar.hide()

    def build_visual_options_popover(self):
        pop = Gtk.Popover()
        grid = Gtk.Grid(column_spacing=12, row_spacing=10)
        grid.set_border_width(14)

        row = 0
        grid.attach(Gtk.Label(label="Reading Mode", xalign=0), 0, row, 1, 1)
        mode_combo = Gtk.ComboBoxText()
        mode_combo.append("paginated", "Paginated (Page Flip)")
        mode_combo.append("scroll", "Continuous Scroll")
        mode_combo.set_active_id(self.settings.get("reading_mode", "paginated"))
        mode_combo.connect("changed", self.on_mode_changed)
        grid.attach(mode_combo, 1, row, 1, 1)

        row += 1
        grid.attach(Gtk.Label(label="Theme", xalign=0), 0, row, 1, 1)
        theme_combo = Gtk.ComboBoxText()
        for tname in THEMES:
            theme_combo.append(tname, tname)
        theme_combo.set_active_id(self.settings.get("theme", "Sepia"))
        theme_combo.connect("changed", self.on_theme_changed)
        grid.attach(theme_combo, 1, row, 1, 1)

        row += 1
        grid.attach(Gtk.Label(label="Font Family", xalign=0), 0, row, 1, 1)
        font_combo = Gtk.ComboBoxText()
        for f in ("Serif", "Sans-serif", "Georgia", "Liberation Serif", "Ubuntu", "Monospace"):
            font_combo.append(f, f)
        font_combo.set_active_id(self.settings.get("font_family", "Serif"))
        font_combo.connect("changed", self.on_font_family_changed)
        grid.attach(font_combo, 1, row, 1, 1)

        row += 1
        grid.attach(Gtk.Label(label="Font Size", xalign=0), 0, row, 1, 1)
        fsize_spin = Gtk.SpinButton.new_with_range(12, 34, 1)
        fsize_spin.set_value(self.settings.get("font_size", 18))
        fsize_spin.connect("value-changed", lambda w: self.update_setting("font_size", int(w.get_value())))
        grid.attach(fsize_spin, 1, row, 1, 1)

        row += 1
        grid.attach(Gtk.Label(label="Line Spacing", xalign=0), 0, row, 1, 1)
        lh_spin = Gtk.SpinButton.new_with_range(1.2, 2.4, 0.1)
        lh_spin.set_digits(2)
        lh_spin.set_value(self.settings.get("line_height", 1.65))
        lh_spin.connect("value-changed", lambda w: self.update_setting("line_height", round(w.get_value(), 2)))
        grid.attach(lh_spin, 1, row, 1, 1)

        row += 1
        grid.attach(Gtk.Label(label="Page Margins", xalign=0), 0, row, 1, 1)
        margin_spin = Gtk.SpinButton.new_with_range(16, 130, 4)
        margin_spin.set_value(self.settings.get("margin_x", 56))
        margin_spin.connect("value-changed", lambda w: self.update_setting("margin_x", int(w.get_value())))
        grid.attach(margin_spin, 1, row, 1, 1)

        row += 1
        grid.attach(Gtk.Label(label="Brightness %", xalign=0), 0, row, 1, 1)
        bright_spin = Gtk.SpinButton.new_with_range(35, 100, 5)
        bright_spin.set_value(self.settings.get("brightness", 100))
        bright_spin.connect("value-changed", lambda w: self.update_setting("brightness", int(w.get_value())))
        grid.attach(bright_spin, 1, row, 1, 1)

        row += 1
        grid.attach(Gtk.Label(label="Text Alignment", xalign=0), 0, row, 1, 1)
        align_combo = Gtk.ComboBoxText()
        align_combo.append("justify", "Justified")
        align_combo.append("left", "Left Aligned")
        align_combo.set_active_id(self.settings.get("text_align", "justify"))
        align_combo.connect("changed", lambda w: self.update_setting("text_align", w.get_active_id()))
        grid.attach(align_combo, 1, row, 1, 1)

        row += 1
        grid.attach(Gtk.Label(label="Auto-Scroll Speed", xalign=0), 0, row, 1, 1)
        as_spin = Gtk.SpinButton.new_with_range(1, 10, 1)
        as_spin.set_value(self.settings.get("auto_scroll_speed", 3))
        as_spin.connect("value-changed", lambda w: self.update_setting("auto_scroll_speed", int(w.get_value())))
        grid.attach(as_spin, 1, row, 1, 1)

        row += 1
        sb_check = Gtk.CheckButton(label="Show Mini Status Bar")
        sb_check.set_active(self.settings.get("show_status_bar", True))
        sb_check.connect("toggled", self.on_toggle_status_bar)
        grid.attach(sb_check, 0, row, 2, 1)

        grid.show_all()
        pop.add(grid)
        return pop

    def update_setting(self, key, value):
        self.settings[key] = value
        save_library(self.library)
        self.apply_reader_theme_js()
        if self.pdf_doc is not None:
            self.pdf_area.queue_draw()

    def on_mode_changed(self, combo):
        self.update_setting("reading_mode", combo.get_active_id() or "paginated")

    def on_theme_changed(self, combo):
        self.update_setting("theme", combo.get_active_id() or "Sepia")

    def on_font_family_changed(self, combo):
        self.update_setting("font_family", combo.get_active_id() or "Serif")

    def on_toggle_status_bar(self, btn):
        active = btn.get_active()
        self.settings["show_status_bar"] = active
        save_library(self.library)
        self.status_bar.set_visible(active)

    def show_shelf_view(self):
        self.stop_tts()
        self.stop_autoscroll()
        self.header.set_title("Mint Moon Reader")
        self.header.set_subtitle("Bookshelf & E-Book Reader")
        self.refresh_shelf()
        self.root_stack.set_visible_child_name("shelf")

    def refresh_shelf(self):
        for child in self.shelf_flow.get_children():
            self.shelf_flow.remove(child)

        query = self.shelf_search.get_text().strip().lower()
        filt = self.shelf_filter.get_active_text() or "All Books"

        items = list(self.library["books"].items())
        items.sort(key=lambda kv: kv[1].get("last_opened", 0), reverse=True)

        visible_count = 0
        for bid, meta in items:
            title = meta.get("title", "Untitled")
            author = meta.get("author", "Unknown")
            fmt = meta.get("format", "BOOK")
            if query and query not in title.lower() and query not in author.lower() and query not in fmt.lower():
                continue
            if filt == "Favorites" and not meta.get("favorite", False):
                continue

            card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
            card.set_size_request(240, -1)
            frame = Gtk.Frame()
            frame.add(card)
            card.set_border_width(12)

            fmt_lbl = Gtk.Label(label=f"{fmt}  ·  {meta.get('progress_pct', 0)}%")
            fmt_lbl.set_xalign(0.0)
            card.pack_start(fmt_lbl, False, False, 0)

            t_lbl = Gtk.Label()
            t_lbl.set_markup(f"<b>{GLib.markup_escape_text(title)}</b>")
            t_lbl.set_xalign(0.0)
            t_lbl.set_line_wrap(True)
            t_lbl.set_max_width_chars(24)
            card.pack_start(t_lbl, False, False, 0)

            a_lbl = Gtk.Label(label=author)
            a_lbl.set_xalign(0.0)
            a_lbl.set_ellipsize(Pango.EllipsizeMode.END)
            card.pack_start(a_lbl, False, False, 0)

            btn_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
            open_b = Gtk.Button(label="Read")
            open_b.connect("clicked", lambda _w, p=meta["path"]: self.open_book_file(p))
            fav_b = Gtk.Button(label="★" if meta.get("favorite") else "☆")
            fav_b.connect("clicked", lambda _w, k=bid: self.toggle_favorite(k))
            del_b = Gtk.Button(label="Remove")
            del_b.connect("clicked", lambda _w, k=bid: self.remove_book_from_shelf(k))

            btn_row.pack_start(open_b, True, True, 0)
            btn_row.pack_start(fav_b, False, False, 0)
            btn_row.pack_start(del_b, False, False, 0)
            card.pack_end(btn_row, False, False, 4)

            self.shelf_flow.add(frame)
            visible_count += 1

        if visible_count == 0:
            empty = Gtk.Label(label="Your shelf is empty. Click 'Add Book' or 'Import Folder' to load EPUB, PDF, FB2, CBZ, or TXT books.")
            empty.set_margin_top(40)
            self.shelf_flow.add(empty)

        self.shelf_flow.show_all()

    def toggle_favorite(self, book_id):
        meta = self.library["books"].get(book_id)
        if meta:
            meta["favorite"] = not meta.get("favorite", False)
            save_library(self.library)
            self.refresh_shelf()

    def remove_book_from_shelf(self, book_id):
        if book_id in self.library["books"]:
            del self.library["books"][book_id]
            save_library(self.library)
            self.refresh_shelf()

    def on_add_book_clicked(self, _btn):
        dialog = Gtk.FileChooserDialog(
            title="Open E-Book",
            parent=self,
            action=Gtk.FileChooserAction.OPEN,
        )
        dialog.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL, Gtk.STOCK_OPEN, Gtk.ResponseType.OK)
        flt = Gtk.FileFilter()
        flt.set_name("E-Books (EPUB, PDF, FB2, CBZ, TXT, MD, HTML)")
        for ext in SUPPORTED_EXTS:
            flt.add_pattern(f"*{ext}")
        dialog.add_filter(flt)
        if dialog.run() == Gtk.ResponseType.OK:
            path = dialog.get_filename()
            dialog.destroy()
            self.open_book_file(path)
        else:
            dialog.destroy()

    def on_import_folder_clicked(self, _btn):
        dialog = Gtk.FileChooserDialog(
            title="Import Books from Folder",
            parent=self,
            action=Gtk.FileChooserAction.SELECT_FOLDER,
        )
        dialog.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL, "Import", Gtk.ResponseType.OK)
        if dialog.run() == Gtk.ResponseType.OK:
            folder = dialog.get_filename()
            added = 0
            for root_dir, _dirs, files in os.walk(folder):
                for fname in files:
                    ext = os.path.splitext(fname)[1].lower()
                    if ext in SUPPORTED_EXTS:
                        full = os.path.join(root_dir, fname)
                        self.register_book_metadata(full)
                        added += 1
            save_library(self.library)
            self.refresh_shelf()
            self.status_info_lbl.set_text(f"Imported {added} books from folder.")
        dialog.destroy()

    def register_book_metadata(self, filepath):
        abs_path = os.path.abspath(filepath)
        bid = file_hash(abs_path)
        if bid not in self.library["books"]:
            ext = os.path.splitext(abs_path)[1].lower().lstrip(".").upper()
            self.library["books"][bid] = {
                "path": abs_path,
                "title": os.path.splitext(os.path.basename(abs_path))[0],
                "author": "Unknown Author",
                "format": ext,
                "chapter": 0,
                "page": 0,
                "progress_pct": 0,
                "favorite": False,
                "last_opened": now_ts(),
                "bookmarks": [],
                "highlights": [],
            }
        return bid

    def open_book_file(self, filepath):
        if not os.path.exists(filepath):
            self.status_info_lbl.set_text(f"File not found: {filepath}")
            return

        self.stop_tts()
        self.stop_autoscroll()
        ext = os.path.splitext(filepath)[1].lower()
        bid = self.register_book_metadata(filepath)
        meta = self.library["books"][bid]
        meta["last_opened"] = now_ts()
        self.current_book_id = bid
        self.current_book_meta = meta

        if ext == ".pdf":
            if not HAS_POPPLER:
                self.status_info_lbl.set_text("Poppler PDF library is not installed.")
                return
            self.open_pdf_book(filepath, meta)
            return

        self.pdf_doc = None
        try:
            if ext == ".epub":
                parsed = extract_epub_book(filepath)
            elif ext == ".fb2":
                parsed = extract_fb2_book(filepath)
            elif ext == ".cbz":
                parsed = extract_cbz_book(filepath)
            else:
                parsed = extract_text_or_html_book(filepath)
        except Exception as exc:
            self.status_info_lbl.set_text(f"Failed to parse book: {exc}")
            return

        meta["title"] = parsed["title"]
        meta["author"] = parsed["author"]
        meta["format"] = parsed["format"]
        self.chapters = parsed["chapters"]
        save_library(self.library)

        self.header.set_title(meta["title"])
        self.header.set_subtitle(meta["author"])
        self.content_stack.set_visible_child_name("web")
        self.root_stack.set_visible_child_name("reader")

        self.populate_toc_sidebar([c["title"] for c in self.chapters])
        self.refresh_bookmarks_sidebar()
        self.refresh_highlights_sidebar()

        saved_chap = min(int(meta.get("chapter", 0)), max(0, len(self.chapters) - 1))
        self.load_chapter(saved_chap)

    def open_pdf_book(self, filepath, meta):
        uri = "file://" + urllib.parse.quote(os.path.abspath(filepath))
        self.pdf_doc = Poppler.Document.new_from_file(uri, None)
        n_pages = self.pdf_doc.get_n_pages()
        title = self.pdf_doc.get_title() or os.path.splitext(os.path.basename(filepath))[0]
        author = self.pdf_doc.get_author() or "PDF Document"

        meta["title"] = title
        meta["author"] = author
        meta["format"] = "PDF"
        save_library(self.library)

        self.header.set_title(title)
        self.header.set_subtitle(f"{author} · {n_pages} pages")
        self.content_stack.set_visible_child_name("pdf")
        self.root_stack.set_visible_child_name("reader")

        self.pdf_page_spin.set_range(1, max(1, n_pages))
        self.pdf_total_lbl.set_text(f"/ {n_pages}")

        # Build outline TOC
        outline = []
        try:
            it = Poppler.IndexIter(self.pdf_doc)
            if it:
                self._walk_pdf_outline(it, outline)
        except Exception:
            pass
        if not outline:
            outline = [(f"Page {i + 1}", i) for i in range(n_pages)]

        self.chapters = [{"title": t, "pdf_page": p} for t, p in outline]
        self.populate_toc_sidebar([c["title"] for c in self.chapters])
        self.refresh_bookmarks_sidebar()
        self.refresh_highlights_sidebar()

        saved_page = min(int(meta.get("page", 0)), max(0, n_pages - 1))
        self.show_pdf_page(saved_page)

    def _walk_pdf_outline(self, it, out_list):
        while True:
            action = it.get_action()
            if action and action.type == Poppler.ActionType.GOTO_DEST:
                title = action.any.title or "Section"
                dest = action.goto_dest.dest
                if dest.type == Poppler.DestType.NAMED:
                    dest = self.pdf_doc.find_dest(dest.named_dest)
                page_num = max(0, dest.page_num - 1) if dest else 0
                out_list.append((title, page_num))
            child = it.get_child()
            if child:
                self._walk_pdf_outline(child, out_list)
            if not it.next():
                break

    def show_pdf_page(self, page_idx):
        if not self.pdf_doc:
            return
        n_pages = self.pdf_doc.get_n_pages()
        self.pdf_page_index = max(0, min(n_pages - 1, page_idx))
        page = self.pdf_doc.get_page(self.pdf_page_index)
        pw, ph = page.get_size()
        self.pdf_area.set_size_request(int(pw * self.pdf_zoom), int(ph * self.pdf_zoom))
        self.pdf_area.queue_draw()
        self.pdf_page_spin.set_value(self.pdf_page_index + 1)

        pct = int(round(((self.pdf_page_index + 1) / max(1, n_pages)) * 100))
        self.status_info_lbl.set_text(f"PDF Page {self.pdf_page_index + 1} / {n_pages} ({pct}%)")
        if self.current_book_meta:
            self.current_book_meta["page"] = self.pdf_page_index
            self.current_book_meta["progress_pct"] = pct
            save_library(self.library)

    def on_pdf_spin_changed(self, spin):
        if self.pdf_doc:
            target = int(spin.get_value()) - 1
            if target != self.pdf_page_index:
                self.show_pdf_page(target)

    def change_pdf_zoom(self, delta):
        self.pdf_zoom = max(0.5, min(3.5, round(self.pdf_zoom + delta, 2)))
        self.show_pdf_page(self.pdf_page_index)

    def on_pdf_draw(self, _widget, cr):
        if not self.pdf_doc:
            return
        page = self.pdf_doc.get_page(self.pdf_page_index)
        pw, ph = page.get_size()
        w = pw * self.pdf_zoom
        h = ph * self.pdf_zoom

        cr.set_source_rgb(1, 1, 1)
        cr.rectangle(0, 0, w, h)
        cr.fill()

        cr.save()
        cr.scale(self.pdf_zoom, self.pdf_zoom)
        page.render(cr)
        cr.restore()

        theme = self.settings.get("theme", "Sepia")
        if theme in ("Twilight", "AMOLED Night"):
            cr.set_operator(cairo.Operator.DIFFERENCE)
            cr.set_source_rgb(1, 1, 1)
            cr.rectangle(0, 0, w, h)
            cr.fill()
            cr.set_operator(cairo.Operator.OVER)
        elif theme == "Sepia":
            cr.set_operator(cairo.Operator.MULTIPLY)
            cr.set_source_rgb(0.96, 0.92, 0.84)
            cr.rectangle(0, 0, w, h)
            cr.fill()
            cr.set_operator(cairo.Operator.OVER)

        bright = self.settings.get("brightness", 100) / 100.0
        if bright < 0.99:
            cr.set_source_rgba(0, 0, 0, 1.0 - bright)
            cr.rectangle(0, 0, w, h)
            cr.fill()

    def populate_toc_sidebar(self, titles):
        for c in self.toc_list.get_children():
            self.toc_list.remove(c)
        for idx, t in enumerate(titles):
            lbl = Gtk.Label(label=f"{idx + 1}. {t}")
            lbl.set_xalign(0.0)
            lbl.set_ellipsize(Pango.EllipsizeMode.END)
            lbl.set_margin_start(8)
            lbl.set_margin_end(8)
            lbl.set_margin_top(6)
            lbl.set_margin_bottom(6)
            row = Gtk.ListBoxRow()
            row.add(lbl)
            self.toc_list.add(row)
        self.toc_list.show_all()

    def on_toc_selected(self, _listbox, row):
        if row is None:
            return
        idx = row.get_index()
        if self.pdf_doc is not None:
            if 0 <= idx < len(self.chapters):
                self.show_pdf_page(self.chapters[idx]["pdf_page"])
        else:
            if idx != self.current_chapter:
                self.load_chapter(idx)

    def load_chapter(self, idx, edge="start"):
        if not self.chapters:
            return
        self.current_chapter = max(0, min(len(self.chapters) - 1, idx))
        chap = self.chapters[self.current_chapter]
        chap_file = chap["file"]
        with open(chap_file, "r", encoding="utf-8", errors="replace") as f:
            raw_html = f.read()

        if "</body>" in raw_html.lower():
            injected = re.sub(
                r"</body>",
                f"<script>{READER_INJECT_JS}</script></body>",
                raw_html,
                count=1,
                flags=re.I,
            )
        else:
            injected = f"<html><body>{raw_html}<script>{READER_INJECT_JS}</script></body></html>"

        base_uri = "file://" + urllib.parse.quote(os.path.dirname(os.path.abspath(chap_file)) + "/")
        self._pending_edge = edge
        self.webview.load_html(injected, base_uri)

        row = self.toc_list.get_row_at_index(self.current_chapter)
        if row and self.toc_list.get_selected_row() != row:
            self.toc_list.select_row(row)

        if self.current_book_meta:
            self.current_book_meta["chapter"] = self.current_chapter
            save_library(self.library)

    def on_webview_load_changed(self, _wv, event):
        if event == WebKit2.LoadEvent.FINISHED:
            self.apply_reader_theme_js()
            if self.current_book_meta:
                hls = [
                    h for h in self.current_book_meta.get("highlights", [])
                    if h.get("chapter") == self.current_chapter
                ]
                if hls:
                    self.webview.run_javascript(
                        f"window.__moonApplyHighlights({json.dumps(hls)});",
                        None,
                        None,
                        None,
                    )
            edge = getattr(self, "_pending_edge", "start")
            self.webview.run_javascript(f"window.__moonJumpEdge({json.dumps(edge)});", None, None, None)

    def apply_reader_theme_js(self):
        if self.pdf_doc is not None:
            return
        theme = THEMES.get(self.settings.get("theme", "Sepia"), THEMES["Sepia"])
        cfg = {
            "bg": theme["bg"],
            "fg": theme["fg"],
            "link": theme["link"],
            "font_family": self.settings.get("font_family", "Serif"),
            "font_size": self.settings.get("font_size", 18),
            "line_height": self.settings.get("line_height", 1.65),
            "paragraph_spacing": self.settings.get("paragraph_spacing", 0.85),
            "margin_x": self.settings.get("margin_x", 56),
            "text_align": self.settings.get("text_align", "justify"),
            "brightness": self.settings.get("brightness", 100),
            "reading_mode": self.settings.get("reading_mode", "paginated"),
        }
        self.webview.run_javascript(f"window.__moonApplyStyle({json.dumps(cfg)});", None, None, None)

    def on_js_message(self, _manager, js_result):
        try:
            val = js_result.get_js_value() if hasattr(js_result, "get_js_value") else js_result
            data = json.loads(val.to_string())
        except Exception:
            return

        mtype = data.get("type")
        if mtype == "progress":
            chap_total = max(1, len(self.chapters))
            chap_title = self.chapters[self.current_chapter]["title"] if self.chapters else ""
            page = data.get("page", 1)
            total_p = data.get("totalPages", 1)
            chap_pct = data.get("pct", 0)
            overall = int(round(((self.current_chapter + (chap_pct / 100.0)) / chap_total) * 100))
            self.status_info_lbl.set_text(
                f"{chap_title}  ·  Page {page}/{total_p}  ·  Book {overall}%"
            )
            if self.current_book_meta:
                self.current_book_meta["progress_pct"] = overall
                save_library(self.library)
        elif mtype == "chapter_step":
            delta = int(data.get("delta", 0))
            target = self.current_chapter + delta
            if 0 <= target < len(self.chapters):
                self.load_chapter(target, edge=data.get("edge", "start"))
        elif mtype == "selection":
            txt = data.get("text", "").strip()
            self.current_selection = txt
            if txt:
                self.hl_bar.show_all()
            else:
                self.hl_bar.hide()
        elif mtype == "highlight_saved":
            if self.current_book_meta:
                hls = self.current_book_meta.setdefault("highlights", [])
                hls.append({
                    "chapter": self.current_chapter,
                    "chapter_title": self.chapters[self.current_chapter]["title"] if self.chapters else "",
                    "text": data.get("text", ""),
                    "color": data.get("color", "yellow"),
                    "note": data.get("note", ""),
                    "created": now_ts(),
                })
                save_library(self.library)
                self.refresh_highlights_sidebar()
        elif mtype == "tts_text":
            self.speak_text_async(data.get("text", ""))

    def create_highlight(self, color, ask_note):
        if not self.current_selection:
            return
        note_text = ""
        if ask_note:
            dlg = Gtk.Dialog(title="Add Reading Note", parent=self, flags=0)
            dlg.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL, Gtk.STOCK_OK, Gtk.ResponseType.OK)
            box = dlg.get_content_area()
            entry = Gtk.Entry()
            entry.set_placeholder_text("Write your note for this passage...")
            entry.set_width_chars(44)
            box.set_border_width(12)
            box.pack_start(entry, True, True, 0)
            dlg.show_all()
            if dlg.run() == Gtk.ResponseType.OK:
                note_text = entry.get_text().strip()
            dlg.destroy()

        self.webview.run_javascript(
            f"window.__moonHighlightSelection({json.dumps(color)}, {json.dumps(note_text)});",
            None,
            None,
            None,
        )
        self.hl_bar.hide()

    def on_toggle_bookmark(self, _btn):
        if not self.current_book_meta:
            return
        bms = self.current_book_meta.setdefault("bookmarks", [])
        if self.pdf_doc is not None:
            label = f"PDF Page {self.pdf_page_index + 1}"
            bms.append({"chapter": 0, "pdf_page": self.pdf_page_index, "label": label, "created": now_ts()})
        else:
            chap_title = self.chapters[self.current_chapter]["title"] if self.chapters else f"Section {self.current_chapter + 1}"
            bms.append({"chapter": self.current_chapter, "label": chap_title, "created": now_ts()})
        save_library(self.library)
        self.refresh_bookmarks_sidebar()
        self.status_info_lbl.set_text("Bookmark saved.")

    def refresh_bookmarks_sidebar(self):
        for c in self.bm_list.get_children():
            self.bm_list.remove(c)
        if not self.current_book_meta:
            return
        for idx, bm in enumerate(self.current_book_meta.get("bookmarks", [])):
            row_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
            row_box.set_border_width(6)
            lbl = Gtk.Label(label=bm.get("label", "Bookmark"))
            lbl.set_xalign(0.0)
            lbl.set_ellipsize(Pango.EllipsizeMode.END)
            del_b = Gtk.Button(label="×")
            del_b.connect("clicked", lambda _w, i=idx: self.delete_bookmark(i))
            row_box.pack_start(lbl, True, True, 0)
            row_box.pack_end(del_b, False, False, 0)
            row = Gtk.ListBoxRow()
            row.add(row_box)
            self.bm_list.add(row)
        self.bm_list.show_all()

    def delete_bookmark(self, idx):
        bms = self.current_book_meta.get("bookmarks", [])
        if 0 <= idx < len(bms):
            bms.pop(idx)
            save_library(self.library)
            self.refresh_bookmarks_sidebar()

    def on_bookmark_selected(self, _lb, row):
        if row is None or not self.current_book_meta:
            return
        bms = self.current_book_meta.get("bookmarks", [])
        idx = row.get_index()
        if 0 <= idx < len(bms):
            bm = bms[idx]
            if self.pdf_doc is not None:
                self.show_pdf_page(bm.get("pdf_page", 0))
            else:
                self.load_chapter(bm.get("chapter", 0))

    def refresh_highlights_sidebar(self):
        for c in self.hl_list.get_children():
            self.hl_list.remove(c)
        if not self.current_book_meta:
            return
        for idx, hl in enumerate(self.current_book_meta.get("highlights", [])):
            box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
            box.set_border_width(6)
            excerpt = hl.get("text", "")[:90]
            lbl = Gtk.Label(label=f"[{hl.get('color', 'yellow').upper()}] {excerpt}")
            lbl.set_xalign(0.0)
            lbl.set_line_wrap(True)
            lbl.set_max_width_chars(28)
            box.pack_start(lbl, False, False, 0)
            if hl.get("note"):
                n_lbl = Gtk.Label(label=f"Note: {hl['note']}")
                n_lbl.set_xalign(0.0)
                n_lbl.set_line_wrap(True)
                box.pack_start(n_lbl, False, False, 0)
            row = Gtk.ListBoxRow()
            row.add(box)
            self.hl_list.add(row)
        self.hl_list.show_all()

    def on_highlight_selected(self, _lb, row):
        if row is None or not self.current_book_meta:
            return
        hls = self.current_book_meta.get("highlights", [])
        idx = row.get_index()
        if 0 <= idx < len(hls) and self.pdf_doc is None:
            self.load_chapter(hls[idx].get("chapter", 0))

    def on_export_notes(self, _btn):
        if not self.current_book_meta:
            return
        dlg = Gtk.FileChooserDialog(
            title="Export Highlights & Notes",
            parent=self,
            action=Gtk.FileChooserAction.SAVE,
        )
        dlg.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL, Gtk.STOCK_SAVE, Gtk.ResponseType.OK)
        dlg.set_current_name(f"{self.current_book_meta['title']}_notes.md")
        if dlg.run() == Gtk.ResponseType.OK:
            out_path = dlg.get_filename()
            lines = [f"# {self.current_book_meta['title']} — Reading Notes\\n"]
            for hl in self.current_book_meta.get("highlights", []):
                lines.append(f"## {hl.get('chapter_title', 'Section')} ({hl.get('color', 'yellow')})")
                lines.append(f"> {hl.get('text', '')}")
                if hl.get("note"):
                    lines.append(f"\\n**Note:** {hl['note']}")
                lines.append("")
            with open(out_path, "w", encoding="utf-8") as f:
                f.write("\\n".join(lines))
            self.status_info_lbl.set_text(f"Exported notes to {out_path}")
        dlg.destroy()

    def on_search_toggled(self, btn):
        self.find_bar.set_search_mode(btn.get_active())
        if btn.get_active():
            self.find_entry.grab_focus()

    def find_in_view(self, forward):
        term = self.find_entry.get_text()
        if not term or self.pdf_doc is not None:
            return
        fc = self.webview.get_find_controller()
        opts = WebKit2.FindOptions.CASE_INSENSITIVE | WebKit2.FindOptions.WRAP_AROUND
        if not forward:
            opts |= WebKit2.FindOptions.BACKWARDS
        fc.search(term, opts, 100)

    def step_reading(self, delta):
        if self.pdf_doc is not None:
            self.show_pdf_page(self.pdf_page_index + delta)
        else:
            self.webview.run_javascript(f"window.__moonStepPage({delta});", None, None, None)

    def on_sidebar_toggled(self, btn):
        self.sidebar_nb.set_visible(btn.get_active())

    def toggle_fullscreen(self):
        if self.is_fullscreen:
            self.unfullscreen()
            self.is_fullscreen = False
        else:
            self.fullscreen()
            self.is_fullscreen = True

    def on_toggle_autoscroll(self, btn):
        if btn.get_active():
            self.start_autoscroll()
        else:
            self.stop_autoscroll()

    def start_autoscroll(self):
        self.stop_autoscroll()
        if self.pdf_doc is None and self.settings.get("reading_mode") != "scroll":
            self.update_setting("reading_mode", "scroll")
        self.auto_scroll_id = GLib.timeout_add(60, self._autoscroll_step)

    def stop_autoscroll(self):
        if self.auto_scroll_id is not None:
            GLib.source_remove(self.auto_scroll_id)
            self.auto_scroll_id = None
        if self.autoscroll_btn.get_active():
            self.autoscroll_btn.set_active(False)

    def _autoscroll_step(self):
        speed = max(1, int(self.settings.get("auto_scroll_speed", 3)))
        if self.pdf_doc is not None:
            adj = self.pdf_scroll.get_vadjustment()
            adj.set_value(adj.get_value() + speed)
        else:
            self.webview.run_javascript(f"window.scrollBy(0, {speed});", None, None, None)
        return True

    def on_toggle_tts(self, _btn):
        if self.tts_proc is not None and self.tts_proc.poll() is None:
            self.stop_tts()
            return
        if self.pdf_doc is not None:
            page = self.pdf_doc.get_page(self.pdf_page_index)
            self.speak_text_async(page.get_text())
        else:
            self.webview.run_javascript("window.__moonExtractPlainText();", None, None, None)

    def speak_text_async(self, text):
        self.stop_tts()
        cleaned = " ".join(text.split())[:12000]
        if not cleaned:
            return
        cmd = None
        if shutil.which("spd-say"):
            cmd = ["spd-say", "-w", cleaned]
        elif shutil.which("espeak-ng"):
            cmd = ["espeak-ng", cleaned]
        elif shutil.which("espeak"):
            cmd = ["espeak", cleaned]

        if cmd is None:
            self.status_info_lbl.set_text("Install speech-dispatcher (spd-say) or espeak-ng for Read Aloud.")
            return
        self.tts_proc = subprocess.Popen(cmd)
        self.tts_btn.set_label("Stop TTS")

    def stop_tts(self):
        if self.tts_proc is not None:
            try:
                self.tts_proc.terminate()
            except Exception:
                pass
            self.tts_proc = None
        if shutil.which("spd-say"):
            subprocess.Popen(["spd-say", "-C"])
        self.tts_btn.set_label("Read Aloud")

    def on_show_stats(self, _btn):
        books = self.library.get("books", {})
        total_books = len(books)
        finished = sum(1 for b in books.values() if b.get("progress_pct", 0) >= 98)
        total_hls = sum(len(b.get("highlights", [])) for b in books.values())
        total_mins = int(self.library.get("stats", {}).get("reading_seconds", 0) // 60)

        dlg = Gtk.MessageDialog(
            transient_for=self,
            flags=0,
            message_type=Gtk.MessageType.INFO,
            buttons=Gtk.ButtonsType.OK,
            text="Reading Statistics",
        )
        dlg.format_secondary_text(
            f"Books in Shelf: {total_books}\\n"
            f"Completed Books: {finished}\\n"
            f"Saved Highlights & Notes: {total_hls}\\n"
            f"Total Reading Time: {total_mins} minutes"
        )
        dlg.run()
        dlg.destroy()

    def on_tick_stats_and_clock(self):
        self.clock_lbl.set_text(time.strftime("%H:%M"))
        if self.root_stack.get_visible_child_name() == "reader":
            self.library["stats"]["reading_seconds"] = (
                self.library["stats"].get("reading_seconds", 0) + 30
            )
            save_library(self.library)
        return True

    def on_key_press(self, _win, event):
        keyval = event.keyval
        ctrl = bool(event.state & Gdk.ModifierType.CONTROL_MASK)
        if keyval == Gdk.KEY_F11:
            self.toggle_fullscreen()
            return True
        if ctrl and keyval in (Gdk.KEY_f, Gdk.KEY_F):
            self.search_toggle.set_active(not self.search_toggle.get_active())
            return True
        if ctrl and keyval in (Gdk.KEY_d, Gdk.KEY_D):
            self.on_toggle_bookmark(None)
            return True
        if self.root_stack.get_visible_child_name() == "reader" and not self.find_entry.has_focus():
            if keyval in (Gdk.KEY_Right, Gdk.KEY_Page_Down, Gdk.KEY_space):
                self.step_reading(1)
                return True
            if keyval in (Gdk.KEY_Left, Gdk.KEY_Page_Up):
                self.step_reading(-1)
                return True
        return False

    def on_app_quit(self, _win):
        self.stop_tts()
        self.stop_autoscroll()
        save_library(self.library)
        Gtk.main_quit()


def main():
    initial = sys.argv[1] if len(sys.argv) > 1 else None
    win = MoonReaderApp(initial)
    win.show_all()
    if not win.settings.get("show_status_bar", True):
        win.status_bar.hide()
    Gtk.main()


if __name__ == "__main__":
    main()
`;
