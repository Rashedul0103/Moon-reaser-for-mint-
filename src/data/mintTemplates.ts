import type { DebProject } from '../lib/debBuilder';
import { MOON_READER_PYTHON_SOURCE } from './moonReaderSource';
import {
  RUST_CARGO_TOML,
  RUST_FORMATS_RS,
  RUST_LIBRARY_RS,
  RUST_MAIN_RS,
  RUST_RENDERER_RS,
  RUST_SYNC_RS,
  RUST_TOOLS_RS,
} from './moonReaderRustSource';
import {
  RUST_BUILD_RS,
  RUST_NATIVE_PDF_RS,
  RUST_POPPLER_SHIM_C,
} from './rustPopplerModule';
import {
  RUST_NATIVE_IMAGE_RS,
  RUST_NATIVE_REFLOW_RS,
} from './rustNativeViewsModule';

export interface MintTemplateInfo {
  id: string;
  title: string;
  subtitle: string;
  stackLabel: string;
  create: () => DebProject;
}

const DEFAULT_POSTINST = `#!/bin/sh
set -e

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi

if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi

exit 0
`;

const DEFAULT_POSTRM = `#!/bin/sh
set -e

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi

exit 0
`;

export const MINT_TEMPLATES: MintTemplateInfo[] = [
  {
    id: 'moon-reader-rust',
    title: 'Mint Moon Reader (Rust — Pro Engine Edition)',
    subtitle: 'Native Rust + GTK3 + WebKit2GTK + MuPDF v4.0 Pro Suite: embedded PDF annotations export, outlines, links & reflow, EPUB/DOCX/MOBI/CBZ, nested TOC, broad footnotes, page textures, custom status bar, Wi-Fi LAN transfer, WebDAV PROPFIND + Keyring, Android .po/.mrexpt/.mrpro sync, StarDict + Multi-API AI dictionary, quote cards, and interactive sentence TTS.',
    stackLabel: 'Rust · GTK 3 · WebKit2GTK · MuPDF',
    create: () => ({
      templateId: 'moon-reader-rust',
      metadata: {
        packageName: 'mint-moon-reader-rs',
        version: '4.0.0',
        architecture: 'amd64',
        section: 'utils',
        priority: 'optional',
        maintainerName: 'Linux Mint Developer',
        maintainerEmail: 'dev@example.org',
        depends: 'libgtk-3-0, libpoppler-glib8t64 | libpoppler-glib8, libwebkit2gtk-4.1-0 | libwebkit2gtk-4.0-37, librsvg2-common, mupdf-tools, qpdf, sqlite3, libsecret-tools, unzip, poppler-utils, djvulibre-bin, p7zip-full, speech-dispatcher, curl, rclone',
        homepage: '',
        shortDescription: 'Native Rust Moon+ Reader Pro v4 suite with MuPDF, DOCX, WebDAV PROPFIND & Android sync',
        longDescription:
          'Native compiled Rust + GTK3 + WebKit2GTK + MuPDF e-book suite for Linux Mint.\n' +
          'Features full EPUB/DOCX/MOBI/DJVU/CHM/FB2/CBZ reading, nested TOC, broad footnotes, page textures, custom status bar,\n' +
          'MuPDF PDF outlines, clickable links, text selection, reflow, embedded /Annot PDF export (ink, shapes, stamps, sticky notes),\n' +
          'WebDAV PROPFIND + Keyring, Wi-Fi LAN upload server, Android .po/.mrexpt/.mrpro sync, StarDict + Multi-API AI dictionary,\n' +
          'visual PNG quote cards, exact DOM reflow anchors, and interactive sentence-highlighted TTS with regex rules.',
      },
      desktop: {
        enabled: true,
        displayName: 'Mint Moon Reader',
        comment: 'Native Rust Moon+ Reader Pro v4 suite for Linux Mint',
        execCommand: '/usr/bin/mint-moon-reader-rs %f',
        categories: 'Office;Utility;',
        terminal: false,
        startupNotify: true,
        keywords: 'ebook;epub;pdf;docx;mobi;djvu;chm;fb2;cbz;reader;books;moon;rust;',
        mimeTypes:
          'application/epub+zip;application/pdf;application/vnd.openxmlformats-officedocument.wordprocessingml.document;application/x-mobipocket-ebook;image/vnd.djvu;application/vnd.ms-htmlhelp;application/x-fictionbook+xml;application/vnd.comicbook+zip;text/plain;text/markdown;',
      },
      icon: {
        mode: 'preset',
        surfaceColor: '#1e3a8a',
        accentColor: '#0284c7',
        glyph: 'box',
        label: 'MR',
        uploadedDataUrl: null,
      },
      files: [
        {
          id: 'rust-cargo',
          path: 'usr/src/mint-moon-reader-rs/Cargo.toml',
          executable: false,
          content: RUST_CARGO_TOML,
        },
        {
          id: 'rust-main',
          path: 'usr/src/mint-moon-reader-rs/src/main.rs',
          executable: false,
          content: RUST_MAIN_RS,
        },
        {
          id: 'rust-formats',
          path: 'usr/src/mint-moon-reader-rs/src/formats.rs',
          executable: false,
          content: RUST_FORMATS_RS,
        },
        {
          id: 'rust-renderer',
          path: 'usr/src/mint-moon-reader-rs/src/renderer.rs',
          executable: false,
          content: RUST_RENDERER_RS,
        },
        {
          id: 'rust-library',
          path: 'usr/src/mint-moon-reader-rs/src/library.rs',
          executable: false,
          content: RUST_LIBRARY_RS,
        },
        {
          id: 'rust-sync',
          path: 'usr/src/mint-moon-reader-rs/src/sync.rs',
          executable: false,
          content: RUST_SYNC_RS,
        },
        {
          id: 'rust-tools',
          path: 'usr/src/mint-moon-reader-rs/src/tools.rs',
          executable: false,
          content: RUST_TOOLS_RS,
        },
        {
          id: 'rust-build-rs',
          path: 'usr/src/mint-moon-reader-rs/build.rs',
          executable: false,
          content: RUST_BUILD_RS,
        },
        {
          id: 'rust-poppler-shim',
          path: 'usr/src/mint-moon-reader-rs/src/poppler_shim.c',
          executable: false,
          content: RUST_POPPLER_SHIM_C,
        },
        {
          id: 'rust-native-pdf',
          path: 'usr/src/mint-moon-reader-rs/src/native_pdf.rs',
          executable: false,
          content: RUST_NATIVE_PDF_RS,
        },
        {
          id: 'rust-native-reflow',
          path: 'usr/src/mint-moon-reader-rs/src/native_reflow.rs',
          executable: false,
          content: RUST_NATIVE_REFLOW_RS,
        },
        {
          id: 'rust-native-image',
          path: 'usr/src/mint-moon-reader-rs/src/native_image.rs',
          executable: false,
          content: RUST_NATIVE_IMAGE_RS,
        },
      ],
      scripts: {
        usePostinst: true,
        postinst: DEFAULT_POSTINST,
        usePrerm: false,
        prerm: '#!/bin/sh\nset -e\nexit 0\n',
        usePostrm: true,
        postrm: DEFAULT_POSTRM,
      },
    }),
  },
  {
    id: 'moon-reader-gtk',
    title: 'Mint Moon Reader (Full E-Book Suite)',
    subtitle: 'Bookshelf library, EPUB/PDF/FB2/CBZ/MD/TXT, paginated & scroll modes, Sepia/AMOLED themes, brightness dimmer, highlights, notes export, TTS & auto-scroll.',
    stackLabel: 'Python 3 · GTK 3 · WebKit2 · Poppler',
    create: () => ({
      templateId: 'moon-reader-gtk',
      metadata: {
        packageName: 'mint-moon-reader',
        version: '2.0.0',
        architecture: 'all',
        section: 'utils',
        priority: 'optional',
        maintainerName: 'Linux Mint Developer',
        maintainerEmail: 'dev@example.org',
        depends:
          'python3, python3-gi, python3-gi-cairo, gir1.2-gtk-3.0, gir1.2-webkit2-4.1 | gir1.2-webkit2-4.0, gir1.2-poppler-0.18, speech-dispatcher',
        homepage: '',
        shortDescription: 'Full-featured native Moon+ Reader inspired e-book reader for Linux Mint',
        longDescription:
          'Native Linux Mint e-book suite inspired by Moon+ Reader.\n' +
          'Includes My Shelf library manager, EPUB/PDF/FB2/CBZ/Markdown/TXT support,\n' +
          'paginated page-flip & continuous scroll modes, Day/Sepia/Mint/Twilight/AMOLED themes,\n' +
          'typography & margin controls, screen brightness dimmer, highlights & Markdown note export,\n' +
          'bookmarks, chapter TOC, auto-scroll, Read Aloud TTS, and reading statistics.',
      },
      desktop: {
        enabled: true,
        displayName: 'Mint Moon Reader',
        comment: 'Read EPUB, PDF, FB2, CBZ, and TXT e-books on Linux Mint',
        execCommand: '/usr/bin/mint-moon-reader %f',
        categories: 'Office;Utility;',
        terminal: false,
        startupNotify: true,
        keywords: 'ebook;epub;pdf;fb2;cbz;reader;books;moon;',
        mimeTypes:
          'application/epub+zip;application/pdf;application/x-fictionbook+xml;application/vnd.comicbook+zip;text/plain;text/markdown;',
      },
      icon: {
        mode: 'preset',
        surfaceColor: '#1e3a8a',
        accentColor: '#0284c7',
        glyph: 'box',
        label: 'MR',
        uploadedDataUrl: null,
      },
      files: [
        {
          id: 'bin-moon-reader',
          path: 'usr/bin/mint-moon-reader',
          executable: true,
          content: MOON_READER_PYTHON_SOURCE,
        },
        {
          id: 'doc-moon-reader',
          path: 'usr/share/doc/mint-moon-reader/README',
          executable: false,
          content:
            'Mint Moon Reader 2.0.0\n' +
            '======================\n\n' +
            'Supported formats: EPUB, PDF, FB2, CBZ, Markdown, HTML, TXT.\n' +
            'Keyboard shortcuts:\n' +
            '  Left / Right / PageUp / PageDown / Space : Turn pages\n' +
            '  Ctrl+F : Find text in chapter\n' +
            '  Ctrl+D : Add bookmark\n' +
            '  F11    : Toggle fullscreen reading mode\n\n' +
            'Library & notes stored in: ~/.local/share/mint-moon-reader/library.json\n',
        },
      ],
      scripts: {
        usePostinst: true,
        postinst: DEFAULT_POSTINST,
        usePrerm: false,
        prerm: '#!/bin/sh\nset -e\nexit 0\n',
        usePostrm: true,
        postrm: DEFAULT_POSTRM,
      },
    }),
  },
  {
    id: 'gtk3-python',
    title: 'GTK3 Desktop App (Python)',
    subtitle: 'Native Cinnamon window using python3-gi with menu launcher and icon.',
    stackLabel: 'Python 3 · GTK 3 · Desktop GUI',
    create: () => ({
      templateId: 'gtk3-python',
      metadata: {
        packageName: 'mint-quick-notes',
        version: '1.0.0',
        architecture: 'all',
        section: 'utils',
        priority: 'optional',
        maintainerName: 'Linux Mint Developer',
        maintainerEmail: 'dev@example.org',
        depends: 'python3, python3-gi, gir1.2-gtk-3.0',
        homepage: '',
        shortDescription: 'Lightweight GTK3 scratchpad built for Linux Mint',
        longDescription:
          'A fast, distraction-free desktop scratchpad written in Python and GTK3.\n' +
          'Saves notes automatically under ~/.local/share/mint-quick-notes and integrates with the Cinnamon application menu.',
      },
      desktop: {
        enabled: true,
        displayName: 'Quick Notes',
        comment: 'Lightweight GTK3 scratchpad for Linux Mint',
        execCommand: '/usr/bin/mint-quick-notes',
        categories: 'Utility;TextEditor;',
        terminal: false,
        startupNotify: true,
        keywords: 'notes;scratchpad;text;mint;',
      },
      icon: {
        mode: 'preset',
        surfaceColor: '#166534',
        accentColor: '#16a34a',
        glyph: 'mint-leaf',
        label: 'QN',
        uploadedDataUrl: null,
      },
      files: [
        {
          id: 'bin-main',
          path: 'usr/bin/mint-quick-notes',
          executable: true,
          content: `#!/usr/bin/env python3
import os
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gtk

DATA_DIR = os.path.expanduser("~/.local/share/mint-quick-notes")
NOTE_FILE = os.path.join(DATA_DIR, "scratchpad.txt")


class QuickNotesWindow(Gtk.Window):
    def __init__(self):
        super().__init__(title="Quick Notes")
        self.set_default_size(560, 420)
        self.set_border_width(12)

        header = Gtk.HeaderBar(title="Quick Notes")
        header.set_subtitle("Linux Mint Scratchpad")
        header.set_show_close_button(True)
        self.set_titlebar(header)

        save_btn = Gtk.Button(label="Save")
        save_btn.get_style_context().add_class("suggested-action")
        save_btn.connect("clicked", self.on_save_clicked)
        header.pack_end(save_btn)

        scrolled = Gtk.ScrolledWindow()
        scrolled.set_hexpand(True)
        scrolled.set_vexpand(True)

        self.textview = Gtk.TextView()
        self.textview.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        self.textview.set_left_margin(10)
        self.textview.set_right_margin(10)
        self.textview.set_top_margin(10)
        self.textview.set_bottom_margin(10)
        scrolled.add(self.textview)

        self.status_label = Gtk.Label(label="Ready")
        self.status_label.set_xalign(0.0)

        vbox = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        vbox.pack_start(scrolled, True, True, 0)
        vbox.pack_start(self.status_label, False, False, 0)
        self.add(vbox)

        self.load_notes()

    def load_notes(self):
        if os.path.exists(NOTE_FILE):
            with open(NOTE_FILE, "r", encoding="utf-8") as f:
                self.textview.get_buffer().set_text(f.read())
            self.status_label.set_text(f"Loaded {NOTE_FILE}")

    def on_save_clicked(self, _widget):
        os.makedirs(DATA_DIR, exist_ok=True)
        buf = self.textview.get_buffer()
        text = buf.get_text(buf.get_start_iter(), buf.get_end_iter(), True)
        with open(NOTE_FILE, "w", encoding="utf-8") as f:
            f.write(text)
        self.status_label.set_text(f"Saved to {NOTE_FILE}")


def main():
    win = QuickNotesWindow()
    win.connect("destroy", Gtk.main_quit)
    win.show_all()
    Gtk.main()


if __name__ == "__main__":
    main()
`,
        },
        {
          id: 'doc-readme',
          path: 'usr/share/doc/mint-quick-notes/README',
          executable: false,
          content: `mint-quick-notes
================

Installed executable: /usr/bin/mint-quick-notes
Notes location: ~/.local/share/mint-quick-notes/scratchpad.txt
`,
        },
      ],
      scripts: {
        usePostinst: true,
        postinst: DEFAULT_POSTINST,
        usePrerm: false,
        prerm: '#!/bin/sh\nset -e\nexit 0\n',
        usePostrm: true,
        postrm: DEFAULT_POSTRM,
      },
    }),
  },
  {
    id: 'bash-cli',
    title: 'Bash System Utility (CLI + Zenity)',
    subtitle: 'Command-line tool with optional graphical Zenity dialog for Cinnamon.',
    stackLabel: 'Bash · CLI · Zenity Dialog',
    create: () => ({
      templateId: 'bash-cli',
      metadata: {
        packageName: 'mint-sysinfo-check',
        version: '1.0.0',
        architecture: 'all',
        section: 'admin',
        priority: 'optional',
        maintainerName: 'Linux Mint Developer',
        maintainerEmail: 'dev@example.org',
        depends: 'bash, zenity, coreutils',
        homepage: '',
        shortDescription: 'Quick Linux Mint system health & disk summary tool',
        longDescription:
          'Displays kernel, uptime, memory, and root disk usage either in the terminal\n' +
          'or in a graphical Zenity dialog when launched from the Cinnamon menu.',
      },
      desktop: {
        enabled: true,
        displayName: 'Mint System Check',
        comment: 'Inspect uptime, memory, and disk space',
        execCommand: '/usr/bin/mint-sysinfo-check --gui',
        categories: 'System;Utility;',
        terminal: false,
        startupNotify: true,
        keywords: 'system;disk;memory;health;',
      },
      icon: {
        mode: 'preset',
        surfaceColor: '#1e293b',
        accentColor: '#15803d',
        glyph: 'terminal',
        label: 'SC',
        uploadedDataUrl: null,
      },
      files: [
        {
          id: 'bin-cli',
          path: 'usr/bin/mint-sysinfo-check',
          executable: true,
          content: `#!/usr/bin/env bash
set -euo pipefail

summary() {
  echo "Host: $(hostname)"
  echo "Kernel: $(uname -r)"
  echo "Uptime: $(uptime -p)"
  echo ""
  echo "Memory:"
  free -h | awk 'NR==1 || NR==2 {print}'
  echo ""
  echo "Root Disk:"
  df -h / | awk 'NR==1 || NR==2 {print}'
}

if [[ "\${1:-}" == "--gui" ]] && command -v zenity >/dev/null 2>&1; then
  OUTPUT="$(summary)"
  zenity --info --title="Mint System Check" --width=460 --text="$OUTPUT"
else
  summary
fi
`,
        },
      ],
      scripts: {
        usePostinst: true,
        postinst: DEFAULT_POSTINST,
        usePrerm: false,
        prerm: '#!/bin/sh\nset -e\nexit 0\n',
        usePostrm: true,
        postrm: DEFAULT_POSTRM,
      },
    }),
  },
  {
    id: 'webapp-wrapper',
    title: 'Desktop Web App Launcher',
    subtitle: 'Package any web app as an isolated Cinnamon desktop window with its own icon.',
    stackLabel: 'Shell Launcher · Chromium / Firefox',
    create: () => ({
      templateId: 'webapp-wrapper',
      metadata: {
        packageName: 'mint-webapp-launcher',
        version: '1.0.0',
        architecture: 'all',
        section: 'net',
        priority: 'optional',
        maintainerName: 'Linux Mint Developer',
        maintainerEmail: 'dev@example.org',
        depends: 'bash',
        homepage: 'https://example.org',
        shortDescription: 'Standalone desktop launcher for a web application',
        longDescription:
          'Opens a dedicated app-mode browser window with its own Cinnamon launcher entry\n' +
          'and icon theme integration.',
      },
      desktop: {
        enabled: true,
        displayName: 'My Web App',
        comment: 'Launch web application in standalone window',
        execCommand: '/usr/bin/mint-webapp-launcher',
        categories: 'Network;WebBrowser;',
        terminal: false,
        startupNotify: true,
        keywords: 'web;app;browser;',
      },
      icon: {
        mode: 'preset',
        surfaceColor: '#0f172a',
        accentColor: '#0284c7',
        glyph: 'globe',
        label: 'WA',
        uploadedDataUrl: null,
      },
      files: [
        {
          id: 'bin-webapp',
          path: 'usr/bin/mint-webapp-launcher',
          executable: true,
          content: `#!/usr/bin/env bash
set -euo pipefail

TARGET_URL="https://example.org"
PROFILE_DIR="$HOME/.local/share/mint-webapp-launcher"

if command -v chromium >/dev/null 2>&1; then
  exec chromium --app="$TARGET_URL" --user-data-dir="$PROFILE_DIR" --class="mint-webapp-launcher"
elif command -v google-chrome >/dev/null 2>&1; then
  exec google-chrome --app="$TARGET_URL" --user-data-dir="$PROFILE_DIR" --class="mint-webapp-launcher"
elif command -v brave-browser >/dev/null 2>&1; then
  exec brave-browser --app="$TARGET_URL" --user-data-dir="$PROFILE_DIR" --class="mint-webapp-launcher"
else
  exec xdg-open "$TARGET_URL"
fi
`,
        },
      ],
      scripts: {
        usePostinst: true,
        postinst: DEFAULT_POSTINST,
        usePrerm: false,
        prerm: '#!/bin/sh\nset -e\nexit 0\n',
        usePostrm: true,
        postrm: DEFAULT_POSTRM,
      },
    }),
  },
  {
    id: 'systemd-service',
    title: 'Background User Service (systemd)',
    subtitle: 'Install a background script alongside a systemd user unit file.',
    stackLabel: 'Bash · systemd User Unit',
    create: () => ({
      templateId: 'systemd-service',
      metadata: {
        packageName: 'mint-folder-tidy',
        version: '1.0.0',
        architecture: 'all',
        section: 'utils',
        priority: 'optional',
        maintainerName: 'Linux Mint Developer',
        maintainerEmail: 'dev@example.org',
        depends: 'bash, systemd',
        homepage: '',
        shortDescription: 'Periodic Downloads folder tidy user service',
        longDescription:
          'Installs a lightweight shell script and systemd user service/timer under\n' +
          '/usr/lib/systemd/user so users can enable automatic Downloads cleanup.',
      },
      desktop: {
        enabled: false,
        displayName: 'Mint Folder Tidy',
        comment: 'Organize Downloads automatically',
        execCommand: '/usr/bin/mint-folder-tidy',
        categories: 'Utility;',
        terminal: true,
        startupNotify: false,
        keywords: 'tidy;downloads;service;',
      },
      icon: {
        mode: 'preset',
        surfaceColor: '#334155',
        accentColor: '#16a34a',
        glyph: 'gear',
        label: 'FT',
        uploadedDataUrl: null,
      },
      files: [
        {
          id: 'bin-tidy',
          path: 'usr/bin/mint-folder-tidy',
          executable: true,
          content: `#!/usr/bin/env bash
set -euo pipefail

DOWNLOADS="$HOME/Downloads"
ARCHIVE_DIR="$DOWNLOADS/Archive"

mkdir -p "$ARCHIVE_DIR"
find "$DOWNLOADS" -maxdepth 1 -type f -mtime +30 -exec mv -n {} "$ARCHIVE_DIR"/ \\;
echo "Archived files older than 30 days to $ARCHIVE_DIR"
`,
        },
        {
          id: 'unit-service',
          path: 'usr/lib/systemd/user/mint-folder-tidy.service',
          executable: false,
          content: `[Unit]
Description=Mint Folder Tidy Service

[Service]
Type=oneshot
ExecStart=/usr/bin/mint-folder-tidy
`,
        },
        {
          id: 'unit-timer',
          path: 'usr/lib/systemd/user/mint-folder-tidy.timer',
          executable: false,
          content: `[Unit]
Description=Run Mint Folder Tidy daily

[Timer]
OnCalendar=daily
Persistent=true

[Install]
WantedBy=timers.target
`,
        },
      ],
      scripts: {
        usePostinst: true,
        postinst: `#!/bin/sh
set -e
echo "To enable for your user: systemctl --user enable --now mint-folder-tidy.timer"
exit 0
`,
        usePrerm: false,
        prerm: '#!/bin/sh\nset -e\nexit 0\n',
        usePostrm: false,
        postrm: '#!/bin/sh\nset -e\nexit 0\n',
      },
    }),
  },
];

