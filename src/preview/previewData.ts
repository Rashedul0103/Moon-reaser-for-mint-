// Standalone preview data mirroring Mint Moon Reader's exact GTK3 theme palettes and features.
// Intentionally isolated from src/data/* so the preview never mixes with the real .deb / Rust payload.

export interface PreviewTheme {
  name: string;
  bg: [number, number, number];
  fg: [number, number, number];
  isNight: boolean;
}

export const PREVIEW_THEMES: PreviewTheme[] = [
  { name: 'Day Paper', bg: [255, 255, 255], fg: [30, 41, 59], isNight: false },
  { name: 'Warm Sepia', bg: [244, 236, 216], fg: [59, 47, 33], isNight: false },
  { name: 'Parchment', bg: [239, 224, 185], fg: [66, 48, 28], isNight: false },
  { name: 'Cream Linen', bg: [250, 246, 238], fg: [45, 42, 38], isNight: false },
  { name: 'Soft Mint', bg: [234, 244, 236], fg: [20, 51, 34], isNight: false },
  { name: 'Sage Green', bg: [199, 218, 200], fg: [24, 42, 28], isNight: false },
  { name: 'Ocean Mist', bg: [224, 238, 246], fg: [20, 42, 64], isNight: false },
  { name: 'Nordic Slate', bg: [46, 52, 64], fg: [229, 233, 240], isNight: true },
  { name: 'Twilight', bg: [30, 41, 59], fg: [226, 232, 240], isNight: true },
  { name: 'Chocolate', bg: [38, 28, 24], fg: [224, 205, 184], isNight: true },
  { name: 'AMOLED Night', bg: [0, 0, 0], fg: [184, 196, 212], isNight: true },
  { name: 'High Contrast', bg: [10, 10, 10], fg: [250, 250, 210], isNight: true },
  { name: 'Custom', bg: [244, 236, 216], fg: [59, 47, 33], isNight: false },
];

export type ShelfStyle = 'Wooden' | 'Clean Light' | 'Dark Slate';
export type PageTexture =
  | 'None'
  | 'Old Parchment'
  | 'Warm Leather'
  | 'Light Wood Grain'
  | 'Starry Night';
export type PageAnimation = 'Slide' | 'Fade' | 'Instant';
export type TextAlignMode = 'justify' | 'left' | 'center';
export type PdfTool =
  | 'select'
  | 'pen'
  | 'highlighter'
  | 'rect'
  | 'circle'
  | 'line'
  | 'arrow'
  | 'stamp'
  | 'note';

export type TapZoneAction =
  | 'prev_page'
  | 'next_page'
  | 'toggle_hud'
  | 'bookmark'
  | 'toggle_night'
  | 'toggle_tts'
  | 'open_toc'
  | 'open_aa'
  | 'none';

export const DEFAULT_TAP_ZONES: TapZoneAction[] = [
  'prev_page', 'toggle_hud', 'next_page',
  'prev_page', 'toggle_hud', 'next_page',
  'prev_page', 'open_aa',    'next_page',
];

export const TAP_ZONE_OPTIONS: Array<{ id: TapZoneAction; label: string; short: string }> = [
  { id: 'prev_page', label: 'Previous Page', short: 'Prev' },
  { id: 'next_page', label: 'Next Page', short: 'Next' },
  { id: 'toggle_hud', label: 'Show/Hide Toolbar', short: 'Toolbar' },
  { id: 'bookmark', label: 'Add Bookmark', short: 'Mark' },
  { id: 'toggle_night', label: 'Day / Night', short: 'Night' },
  { id: 'toggle_tts', label: 'Start/Stop TTS', short: 'TTS' },
  { id: 'open_toc', label: 'Toggle TOC', short: 'TOC' },
  { id: 'open_aa', label: 'Open Aa Options', short: 'Aa' },
  { id: 'none', label: 'Disabled', short: 'Off' },
];

export const TAP_ZONE_LABELS = [
  'Top Left', 'Top Center', 'Top Right',
  'Mid Left', 'Center', 'Mid Right',
  'Bottom Left', 'Bottom Center', 'Bottom Right',
];

export interface PreviewSettings {
  shelfStyle: ShelfStyle;
  theme: string;
  customBgHex: string;
  customFgHex: string;
  bgTexture: PageTexture;
  textureOpacity: number;
  brightness: number; // 30..100
  blueLightFilter: number; // 0..60
  fontFamily: string;
  fontSize: number; // 12..32
  lineHeight: number; // 1.2..2.2
  marginX: number; // 12..88
  textAlign: TextAlignMode;
  animation: PageAnimation;
  paginated: boolean;
  dualPageSpread: boolean;
  dropCaps: boolean;
  readingRuler: boolean;
  enableTranslate: boolean;
  enableAi: boolean;
  pdfDehyphenate: boolean;
  pdfArticleCols: 0 | 2 | 3;
  tapZones: TapZoneAction[];
  showTitleInStatus: boolean;
  showPercentInStatus: boolean;
  showEtaInStatus: boolean;
  showBatteryInStatus: boolean;
  showClockInStatus: boolean;
}

export const DEFAULT_PREVIEW_SETTINGS: PreviewSettings = {
  shelfStyle: 'Wooden',
  theme: 'Warm Sepia',
  customBgHex: '#f4ecd8',
  customFgHex: '#3b2f21',
  bgTexture: 'None',
  textureOpacity: 22,
  brightness: 100,
  blueLightFilter: 0,
  fontFamily: 'Serif',
  fontSize: 17,
  lineHeight: 1.62,
  marginX: 44,
  textAlign: 'justify',
  animation: 'Slide',
  paginated: true,
  dualPageSpread: false,
  dropCaps: true,
  readingRuler: false,
  enableTranslate: false,
  enableAi: false,
  pdfDehyphenate: true,
  pdfArticleCols: 0,
  tapZones: [...DEFAULT_TAP_ZONES],
  showTitleInStatus: true,
  showPercentInStatus: true,
  showEtaInStatus: true,
  showBatteryInStatus: true,
  showClockInStatus: true,
};

export const FONT_OPTIONS: Array<{ id: string; label: string; css: string }> = [
  { id: 'Serif', label: 'Serif', css: 'Georgia, "Liberation Serif", Cambria, serif' },
  { id: 'Sans', label: 'Sans', css: '"Plus Jakarta Sans", "Ubuntu", system-ui, sans-serif' },
  { id: 'Georgia', label: 'Georgia', css: 'Georgia, serif' },
  { id: 'Liberation Serif', label: 'Liberation Serif', css: '"Liberation Serif", "Times New Roman", serif' },
  { id: 'Ubuntu', label: 'Ubuntu', css: '"Ubuntu", "Plus Jakarta Sans", system-ui, sans-serif' },
  { id: 'Monospace', label: 'Monospace', css: '"JetBrains Mono", ui-monospace, monospace' },
];

export const TEXTURE_OPTIONS: PageTexture[] = [
  'None',
  'Old Parchment',
  'Warm Leather',
  'Light Wood Grain',
  'Starry Night',
];

export type BookFormat = 'PDF' | 'EPUB' | 'CBZ' | 'DOCX' | 'MOBI';

export interface PreviewBook {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  progress: number; // 0..100
  currentPage: number;
  totalPages: number;
  favorite: boolean;
  lastRead: string;
  sizeLabel: string;
  coverAccent: string;
  coverBg: string;
  coverInk: string;
  subtitle: string;
  hasPassword?: boolean;
  readingMinutes: number;
}

export interface TocItem {
  id: string;
  title: string;
  page: number;
  children?: TocItem[];
}

export interface BookmarkItem {
  id: string;
  bookId: string;
  page: number;
  label: string;
  createdAt: string;
}

export type HighlightStyle = 'highlight' | 'underline' | 'wavy' | 'strike';

export interface HighlightItem {
  id: string;
  bookId: string;
  page: number;
  quote: string;
  color: 'yellow' | 'green' | 'blue' | 'pink';
  style?: HighlightStyle;
  note?: string;
}

export interface PdfSamplePage {
  page: number;
  section: string;
  title: string;
  paragraphs: string[];
  link?: { label: string; targetPage: number };
  callout?: { heading: string; body: string };
  table?: { headers: string[]; rows: string[][] };
  diagramCaption?: string;
}

export const INITIAL_BOOKS: PreviewBook[] = [
  {
    id: 'bk-architecture-pdf',
    title: 'Systems Architecture Field Guide',
    author: 'Elena K. Morales',
    format: 'PDF',
    progress: 34,
    currentPage: 2,
    totalPages: 6,
    favorite: true,
    lastRead: '12 min ago',
    sizeLabel: '8.4 MB',
    coverAccent: '#0284c7',
    coverBg: '#0f2942',
    coverInk: '#f8fafc',
    subtitle: 'Vector Graphics & Low-Memory Engines',
    readingMinutes: 86,
  },
  {
    id: 'bk-northern-seas-epub',
    title: 'Letters from the Northern Seas',
    author: 'Henrik Solberg',
    format: 'EPUB',
    progress: 62,
    currentPage: 3,
    totalPages: 5,
    favorite: true,
    lastRead: 'Yesterday',
    sizeLabel: '1.2 MB',
    coverAccent: '#d97706',
    coverBg: '#2c1e16',
    coverInk: '#fef3c7',
    subtitle: 'Illustrated Coastal Journal',
    readingMinutes: 142,
  },
  {
    id: 'bk-mint-handbook-epub',
    title: 'The Quiet Workshop',
    author: 'Maren Lindqvist',
    format: 'EPUB',
    progress: 18,
    currentPage: 1,
    totalPages: 5,
    favorite: false,
    lastRead: '3 days ago',
    sizeLabel: '890 KB',
    coverAccent: '#059669',
    coverBg: '#122b23',
    coverInk: '#ecfdf5',
    subtitle: 'Craft, Focus & Durable Tools',
    readingMinutes: 35,
  },
  {
    id: 'bk-harbor-chronicles-cbz',
    title: 'Harbor Chronicles No. 4',
    author: 'Kenji Takahashi',
    format: 'CBZ',
    progress: 50,
    currentPage: 2,
    totalPages: 4,
    favorite: false,
    lastRead: '5 days ago',
    sizeLabel: '24.6 MB',
    coverAccent: '#dc2626',
    coverBg: '#1f1d2b',
    coverInk: '#fef2f2',
    subtitle: 'Graphic Novel Issue',
    readingMinutes: 28,
  },
  {
    id: 'bk-field-notes-docx',
    title: 'Botanical Survey Notes',
    author: 'Dr. Priya Nair',
    format: 'DOCX',
    progress: 80,
    currentPage: 4,
    totalPages: 5,
    favorite: false,
    lastRead: 'Last week',
    sizeLabel: '640 KB',
    coverAccent: '#65a30d',
    coverBg: '#222b18',
    coverInk: '#f7fee7',
    subtitle: '2026 Alpine Transect Draft',
    readingMinutes: 54,
  },
  {
    id: 'bk-clockmaker-mobi',
    title: 'The Glass Clockmaker',
    author: 'Arthur Bellamy',
    format: 'MOBI',
    progress: 0,
    currentPage: 1,
    totalPages: 5,
    favorite: false,
    lastRead: 'Added today',
    sizeLabel: '1.1 MB',
    coverAccent: '#7c3aed',
    coverBg: '#231936',
    coverInk: '#f5f3ff',
    subtitle: 'Collected Short Fiction',
    readingMinutes: 0,
  },
];

export const PDF_PAGES: PdfSamplePage[] = [
  {
    page: 1,
    section: 'SECTION 1 · OVERVIEW',
    title: 'Low-Memory Rendering on Desktop Linux',
    paragraphs: [
      'A desktop document reader designed for modest 4 GB RAM machines with spinning hard drives cannot afford to keep a full browser engine resident in memory. Instead, native vector libraries such as Poppler-GLib and Cairo decode only the active page directly onto an off-screen surface matched to the display scale factor.',
      'By deferring heavy assets until explicitly requested and capping decoded image caches aggressively, cold startup stays crisp and page turns feel immediate even when several background applications compete for disk bandwidth.',
    ],
    link: { label: 'Jump to Figure 4.2 — Cache Budget Table (p. 4) →', targetPage: 4 },
    callout: {
      heading: 'Key Takeaway',
      body: 'Native Poppler + Cairo renders crisp vector glyphs at any zoom level without writing temporary PNG tiles to the hard drive.',
    },
  },
  {
    page: 2,
    section: 'SECTION 2 · PIPELINE',
    title: 'Incremental Tile & Surface Caching',
    paragraphs: [
      'Rather than pre-rendering an entire hundred-page technical manual on load, the viewport maintains a strict two-page sliding window: the currently visible page and one lightweight look-ahead bitmap at screen resolution.',
      'When the reader zooms from 100% to 185%, Cairo immediately stretches the existing backing surface for a fluid frame, then schedules a crisp vector re-rasterization on the idle loop so text sharpens within milliseconds.',
    ],
    link: { label: 'See Section 5 — Ink & Annotation Persistence (p. 5) →', targetPage: 5 },
    table: {
      headers: ['Engine Path', 'Typical RSS', 'Zoom Fidelity', 'HDD Writes'],
      rows: [
        ['Native Poppler + Cairo', '58–84 MB', 'True Vector', 'Zero'],
        ['Native Pango + Cairo', '42–62 MB', 'True Vector', 'Zero'],
        ['Image / CBZ (Cairo)', '38–64 MB', 'Lanczos Fit', 'Zero'],
      ],
    },
  },
  {
    page: 3,
    section: 'SECTION 3 · TYPOGRAPHY',
    title: 'Subpixel Hinting & Eye-Care Compositing',
    paragraphs: [
      'Warm sepia and twilight reading modes work identically for scanned pages and native vector PDFs when applied as a final compositing pass. Brightness dimming and blue-light attenuation multiply the rendered Cairo surface directly rather than rebuilding font caches.',
      'Try toggling the Moon+ bottom toolbar Night button, adjusting Blue Light inside Aa Options, or picking the Highlighter tool above to draw live directly onto this page.',
    ],
    link: { label: 'Return to Section 1 — Overview (p. 1) →', targetPage: 1 },
    diagramCaption: 'Fig. 3.1 — Single-pass eye-care compositing pipeline (Cairo OVER + multiply blend).',
  },
  {
    page: 4,
    section: 'SECTION 4 · MEMORY BUDGET',
    title: 'Cache Budget for 4 GB RAM + HDD Systems',
    paragraphs: [
      'Shelf covers decode one book at a time on the GTK idle queue so opening a library with hundreds of ebooks never stalls the window or saturates disk seeks. Once decoded, covers are resized to 160×220 px thumbnails before entering the display model.',
      'Returning from Reader view to My Shelf immediately releases active page surfaces, Pango layouts, and chapter buffers so idle desktop footprint stays lightweight (target verified on Linux Mint).',
    ],
    link: { label: 'Proceed to Section 5 — Annotations (p. 5) →', targetPage: 5 },
    table: {
      headers: ['Subsystem', 'Soft Cap', 'Eviction Policy'],
      rows: [
        ['Shelf Cover Pixbufs', '12 MB', 'One-at-a-time idle decode'],
        ['Active PDF Surface', '24 MB', 'Visible page + neighbor only'],
        ['Pango Layout Pool', '8 MB', 'Cleared on chapter change'],
        ['Annotation Strokes', '4 MB', 'Flushed on export / close'],
      ],
    },
  },
  {
    page: 5,
    section: 'SECTION 5 · ANNOTATIONS',
    title: 'Ink, Highlights & Non-Destructive Export',
    paragraphs: [
      'Every freehand pen stroke, translucent highlighter swipe, rectangle, arrow, stamp, and margin note is stored as normalized page coordinates in SQLite. Resizing the window or zooming in keeps strokes locked cleanly onto the underlying line of text.',
      'When exporting an annotated PDF, Mint Moon Reader writes standard PDF annotation objects in place so Adobe Reader, Evince, Okular, and Moon+ Reader Pro on Android display every mark identically.',
    ],
    link: { label: 'Jump to Section 6 — Appendix (p. 6) →', targetPage: 6 },
    callout: {
      heading: 'Try It Now',
      body: 'Click Pen or Highlighter in the PDF toolbar above and drag directly over this document. Hit Undo or Clear to revert.',
    },
  },
  {
    page: 6,
    section: 'SECTION 6 · APPENDIX',
    title: 'Keyboard Shortcuts & Gesture Map',
    paragraphs: [
      'Left and right edge taps flip pages silently. Tapping the center third toggles the HeaderBar and Moon+ bottom quick-action dock for distraction-free reading. Arrow keys, Space, PageUp/PageDown, and mouse wheel follow the same navigation path.',
      'Use Ctrl+F to jump straight to the Find Bar, and click the Undo-Jump pill (↩ p.X) whenever an internal link takes you across chapters.',
    ],
    link: { label: 'Jump back to Cover / Section 1 (p. 1) →', targetPage: 1 },
  },
];

export interface ReflowPage {
  chapter: string;
  heading: string;
  paragraphs: string[];
}

export const REFLOW_PAGES: Record<string, ReflowPage[]> = {
  'bk-northern-seas-epub': [
    {
      chapter: 'Chapter I · The Sounding Line',
      heading: 'First Light Over Skagerrak',
      paragraphs: [
        'At four in the morning the harbor lamps burned steady yellow against a low ceiling of slate cloud. The mail steamer had cast off twenty minutes earlier, leaving only two cedar buoys nodding quietly in her wake and a thin skin of oil near the timber pilings.',
        'We stowed the brass barometer beside the chart tube and checked the compass card one last time before climbing into the wheelhouse. Outside, the tide carried a scent of damp kelp, birch smoke from the bakery chimney, and cold iron.',
        'Old Halvorsen always said a careful logbook mattered more than a fast hull. When the fog rolls down past the outer skerries, you do not steer by courage—you steer by the plain truth written in pencil an hour earlier.',
      ],
    },
    {
      chapter: 'Chapter I · The Sounding Line',
      heading: 'Past the Outer Beacon',
      paragraphs: [
        'By noon the wind veered north-west and cleared the ridges all the way to the snowline. Every farmhouse roof showed briefly like a dark stamp against pale spruce before the clouds folded over the valley again.',
        'In the galley, coffee steamed in enameled tin mugs while we compared soundings from the autumn survey. Two shoals had drifted scarcely a fathom east, enough to reward patience at dead low water.',
        'I turned down the corner of the tide table and stepped back on deck, watching the lighthouse lens catch a sudden wedge of sun ten miles ahead.',
      ],
    },
    {
      chapter: 'Chapter II · Winter Anchorage',
      heading: 'Lanterns in the Salt House',
      paragraphs: [
        'When we dropped anchor beneath the lee of the granite bluff, the harbor sounded almost indoors. Only the steady tap of halyards against aluminum masts marked the swell beyond the breakwater.',
        'Inside the salt house two carpenters were repairing oak ribs by oil lamp. Curled pine shavings lay piled ankle-deep around the sawhorses, filling the damp air with resin and warmth.',
        'We traded news from the mainland—a late ferry timetable, fresh wool shipments, and three crates of library books bound for the island schoolhouse.',
      ],
    },
    {
      chapter: 'Chapter II · Winter Anchorage',
      heading: 'Notes on Quiet Reading',
      paragraphs: [
        'A long anchorage teaches you the pace of good prose. Without the hiss of the bow wave or the rattle of loose rigging, even a single page carries room to pause, re-read a fine sentence, and let it settle.',
        'By nine o’clock I dimmed the cabin brass lamp to warm amber, set a ribbon bookmark at the margin note, and listened to rain begin lightly on the skylight.',
      ],
    },
    {
      chapter: 'Chapter III · Homeward Passage',
      heading: 'The Long Reach South',
      paragraphs: [
        'Morning brought a clean swell and a high sky brushed pale blue toward Denmark. We hoisted the staysail before the town bell struck seven and slipped past the breakwater without waking the gulls.',
        'The logbook closed softly on the chart table, weighted down by the brass divider, already smelling faintly of cedar and salt.',
      ],
    },
  ],
  default: [
    {
      chapter: 'Part I · First Principles',
      heading: 'Tools That Respect Attention',
      paragraphs: [
        'Every durable piece of software begins with restraint. Before adding another toolbar, indicator, or background worker, a careful maker asks whether the person using the tool will actually read more comfortably because of it.',
        'On a quiet desk, good typography feels almost invisible: steady margins, balanced leading, crisp serif curves, and a surface warm enough that an hour passes without eye strain.',
        'Use the Aa Options popover in the top right to try all thirteen reading themes, paper textures, font families, dual-page spread, drop-caps, or the moving reading ruler.',
      ],
    },
    {
      chapter: 'Part I · First Principles',
      heading: 'Speed Without Waste',
      paragraphs: [
        'Fast software does not rely on brute-force hardware. It refuses to hold idle megabytes hostage, decodes thumbnails politely one by one, and reacts to every tap without waiting on a bloated script engine.',
        'With no embedded browser engine linked into the binary, startup stays snappy and every format renders directly through Poppler-GLib, Pango, and Cairo.',
      ],
    },
    {
      chapter: 'Part II · Craft & Habit',
      heading: 'Keeping Notes Close to the Margin',
      paragraphs: [
        'Highlights and margin notes are most valuable when they stay attached to the exact phrase that sparked them. Click the bookmark ribbon, search with Find, or test the TTS button in the Moon+ bottom dock to watch sentence tracking in action.',
        'Every change made here updates instantly right inside this simulated Linux Mint desktop window.',
      ],
    },
    {
      chapter: 'Part II · Craft & Habit',
      heading: 'Consistent Across Devices',
      paragraphs: [
        'Whether you pick up a chapter on your laptop at the kitchen table or export progress through WebDAV and Android .po files, your page offset, bookmarks, and notes follow cleanly without lock-in.',
      ],
    },
    {
      chapter: 'Part III · Epilogue',
      heading: 'Closing the Cover',
      paragraphs: [
        'Tap the center of the page to hide the toolbars for pure fullscreen reading, or tap the left and right edges to step smoothly through the chapter.',
      ],
    },
  ],
};

export const SAMPLE_TOC: Record<string, TocItem[]> = {
  'bk-architecture-pdf': [
    {
      id: 't1',
      title: '1. Overview: Low-Memory Rendering',
      page: 1,
    },
    {
      id: 't2',
      title: '2. Rendering Pipeline',
      page: 2,
      children: [
        { id: 't2a', title: '2.1 Sliding Window Cache', page: 2 },
        { id: 't2b', title: '2.2 Eye-Care Compositing', page: 3 },
      ],
    },
    { id: 't3', title: '4. 4 GB RAM + HDD Budget', page: 4 },
    {
      id: 't4',
      title: '5. Annotations & Export',
      page: 5,
      children: [{ id: 't4a', title: '6. Keyboard & Gesture Map', page: 6 }],
    },
  ],
  default: [
    {
      id: 'c1',
      title: 'Chapter I · Opening',
      page: 1,
      children: [{ id: 'c1b', title: 'Past the Outer Beacon', page: 2 }],
    },
    {
      id: 'c2',
      title: 'Chapter II · Anchorage',
      page: 3,
      children: [{ id: 'c2b', title: 'Notes on Quiet Reading', page: 4 }],
    },
    { id: 'c3', title: 'Chapter III · Homeward', page: 5 },
  ],
};

export const INITIAL_BOOKMARKS: BookmarkItem[] = [
  {
    id: 'bm-1',
    bookId: 'bk-architecture-pdf',
    page: 2,
    label: 'Engine RSS comparison table',
    createdAt: 'Today, 09:14',
  },
  {
    id: 'bm-2',
    bookId: 'bk-northern-seas-epub',
    page: 3,
    label: 'Lanterns in the Salt House',
    createdAt: 'Yesterday',
  },
];

export const INITIAL_HIGHLIGHTS: HighlightItem[] = [
  {
    id: 'hl-1',
    bookId: 'bk-architecture-pdf',
    page: 1,
    quote: 'Native Poppler + Cairo renders crisp vector glyphs at any zoom level without writing temporary PNG tiles.',
    color: 'yellow',
    note: 'Core reason cold zoom stays instant on HDD.',
  },
  {
    id: 'hl-2',
    bookId: 'bk-northern-seas-epub',
    page: 1,
    quote: 'You do not steer by courage—you steer by the plain truth written in pencil an hour earlier.',
    color: 'green',
  },
];

export interface OpdsEntry {
  id: string;
  title: string;
  author: string;
  catalog: string;
  format: BookFormat;
  size: string;
}

export const OPDS_SAMPLE_CATALOG: OpdsEntry[] = [
  { id: 'opds-1', title: 'Walden; or, Life in the Woods', author: 'Henry David Thoreau', catalog: 'Standard Ebooks', format: 'EPUB', size: '540 KB' },
  { id: 'opds-2', title: 'Meditations', author: 'Marcus Aurelius', catalog: 'Standard Ebooks', format: 'EPUB', size: '410 KB' },
  { id: 'opds-3', title: 'The Elements of Typographic Style (Sample)', author: 'Open Typography Archive', catalog: 'Internet Archive', format: 'PDF', size: '4.2 MB' },
  { id: 'opds-4', title: 'The Picture of Dorian Gray', author: 'Oscar Wilde', catalog: 'Project Gutenberg', format: 'EPUB', size: '680 KB' },
];

export function applyEyeCareRgb(
  rgb: [number, number, number],
  brightness: number,
  blueLight: number
): string {
  const bScale = Math.max(0.3, Math.min(1, brightness / 100));
  const bl = Math.max(0, Math.min(60, blueLight)) / 100;
  const r = Math.round(rgb[0] * bScale);
  const g = Math.round(rgb[1] * bScale * (1 - bl * 0.25));
  const b = Math.round(rgb[2] * bScale * (1 - bl * 0.65));
  return `rgb(${r}, ${g}, ${b})`;
}

export function hexToRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const cleaned = hex.replace('#', '').trim();
  if (cleaned.length !== 6) return fallback;
  const n = Number.parseInt(cleaned, 16);
  if (Number.isNaN(n)) return fallback;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function resolveThemeColors(
  settings: PreviewSettings,
  themesList: PreviewTheme[] = PREVIEW_THEMES
): {
  rawBg: [number, number, number];
  rawFg: [number, number, number];
  bg: string;
  fg: string;
  isNight: boolean;
} {
  if (settings.theme === 'Custom') {
    const rawBg = hexToRgb(settings.customBgHex, [244, 236, 216]);
    const rawFg = hexToRgb(settings.customFgHex, [59, 47, 33]);
    const lum = (0.299 * rawBg[0] + 0.587 * rawBg[1] + 0.114 * rawBg[2]) / 255;
    return {
      rawBg,
      rawFg,
      bg: applyEyeCareRgb(rawBg, settings.brightness, settings.blueLightFilter),
      fg: applyEyeCareRgb(rawFg, settings.brightness, settings.blueLightFilter),
      isNight: lum < 0.45,
    };
  }
  const found =
    themesList.find((t) => t.name === settings.theme) ??
    PREVIEW_THEMES.find((t) => t.name === settings.theme) ??
    themesList[0] ??
    PREVIEW_THEMES[1];
  return {
    rawBg: found.bg,
    rawFg: found.fg,
    bg: applyEyeCareRgb(found.bg, settings.brightness, settings.blueLightFilter),
    fg: applyEyeCareRgb(found.fg, settings.brightness, settings.blueLightFilter),
    isNight: found.isNight,
  };
}

export function getTextureBackgroundImage(texture: PageTexture, opacity: number): string {
  const a = Math.max(0.04, Math.min(0.45, opacity / 100));
  switch (texture) {
    case 'Old Parchment':
      return `repeating-linear-gradient(0deg, rgba(120,88,42,${a * 0.35}) 0px, transparent 3px, rgba(160,124,68,${a * 0.2}) 7px), radial-gradient(circle at 20% 25%, rgba(139,98,48,${a * 0.45}), transparent 55%)`;
    case 'Warm Leather':
      return `repeating-radial-gradient(circle at 0 0, rgba(90,52,26,${a * 0.42}) 0px, transparent 4px, rgba(120,74,38,${a * 0.28}) 6px)`;
    case 'Light Wood Grain':
      return `repeating-linear-gradient(90deg, rgba(138,94,48,${a * 0.25}) 0px, transparent 14px, rgba(112,72,32,${a * 0.18}) 26px, transparent 40px)`;
    case 'Starry Night':
      return `radial-gradient(1.5px 1.5px at 18% 22%, rgba(248,250,252,${a * 1.4}), transparent), radial-gradient(1px 1px at 64% 18%, rgba(226,232,240,${a * 1.2}), transparent), radial-gradient(1.5px 1.5px at 82% 58%, rgba(248,250,252,${a * 1.2}), transparent), radial-gradient(1px 1px at 36% 74%, rgba(226,232,240,${a * 1.3}), transparent), radial-gradient(1.5px 1.5px at 52% 42%, rgba(191,219,254,${a}), transparent)`;
    default:
      return 'none';
  }
}
