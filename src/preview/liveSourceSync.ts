// One-way live parser: reads visual definitions from the actual app's DebProject source files
// (src/main.rs & src/library.rs) so edits in the app immediately appear in App Preview.
// The real app never imports anything from src/preview/.

import type { DebProject } from '../lib/debBuilder';
import {
  DEFAULT_PREVIEW_SETTINGS,
  DEFAULT_TAP_ZONES,
  FONT_OPTIONS,
  PREVIEW_THEMES,
  TAP_ZONE_OPTIONS,
  TEXTURE_OPTIONS,
  type PageAnimation,
  type PageTexture,
  type PreviewSettings,
  type PreviewTheme,
  type ShelfStyle,
  type TapZoneAction,
  type TextAlignMode,
} from './previewData';

export interface LiveShelfStyleColors {
  canvasBg: string;
  canvasBgImage: string;
  cardBg: string;
  cardFg: string;
  cardBorder: string;
  cardRadius: string;
  cardShadow: string;
}

export interface LiveGtkCssColors {
  headerBg: string;
  headerFg: string;
  drawerBg: string;
  drawerFg: string;
  drawerBorder: string;
  drawerButtonFg: string;
  drawerHoverBg: string;
  dockBg: string;
  dockFg: string;
  dockBorder: string;
  dockRadius: string;
  dockShadow: string;
  dockButtonBg: string;
  dockButtonFg: string;
  dockButtonHoverBg: string;
  undoJumpBg: string;
  undoJumpFg: string;
  toastBg: string;
  toastFg: string;
  toastBorder: string;
  selPopoverBg: string;
  selPopoverFg: string;
  selPopoverBorder: string;
  selPopoverRadius: string;
  selPopoverShadow: string;
  infoPopoverBg: string;
  infoPopoverFg: string;
  infoPopoverBorder: string;
  infoPopoverRadius: string;
  infoPopoverShadow: string;
  shelfStyles: Record<string, LiveShelfStyleColors>;
}

export interface LiveDockLabels {
  undoJump: string;
  backShelf: string;
  toc: string;
  aa: string;
  mode: string;
  night: string;
  autoScroll: string;
  tts: string;
}

export interface LivePreviewSpec {
  appTitle: string;
  shelfSubtitle: string;
  desktopName: string;
  version: string;
  themes: PreviewTheme[];
  shelfStyles: string[];
  textures: string[];
  fonts: Array<{ id: string; label: string; css: string }>;
  animations: string[];
  css: LiveGtkCssColors;
  dockLabels: LiveDockLabels;
  defaultSettings: PreviewSettings;
  defaultShelfGrid: boolean;
  showStatusBar: boolean;
  sourceFilesRead: string[];
  signature: string;
}

function unescapeRustStr(raw: string): string {
  return raw.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

function extractCssRuleBody(source: string, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Matches both `selector { ... }` and Rust `format!` escaped `selector {{ ... }}`
  const re = new RegExp(`${escaped}\\s*\\{\\{?([^{}]*?)\\}\\}?`, 'm');
  const m = source.match(re);
  return m ? m[1] : null;
}

function extractCssProp(ruleBody: string | null, prop: string, fallback: string): string {
  if (!ruleBody) return fallback;
  const escaped = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[;\\s])${escaped}\\s*:\\s*([^;]+)`, 'i');
  const m = ruleBody.match(re);
  return m ? m[1].trim() : fallback;
}

function parseRustStringField(block: string, field: string): string | null {
  const re = new RegExp(`\\b${field}\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`);
  const m = block.match(re);
  return m ? unescapeRustStr(m[1]) : null;
}

function parseRustIntField(block: string, field: string): number | null {
  const re = new RegExp(`\\b${field}\\s*:\\s*(-?\\d+)`);
  const m = block.match(re);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isNaN(n) ? null : n;
}

function parseRustBoolField(block: string, field: string): boolean | null {
  const re = new RegExp(`\\b${field}\\s*:\\s*(true|false)`);
  const m = block.match(re);
  return m ? m[1] === 'true' : null;
}

function parseArrayOfStrings(source: string, varOrLoopHint: string): string[] | null {
  const re = new RegExp(`for\\s+\\w+\\s+in\\s+\\[([^\\]]+)\\]\\s*\\{\\s*${varOrLoopHint}\\.append`);
  const m = source.match(re);
  if (!m) return null;
  const items: string[] = [];
  const itemRe = /"((?:\\.|[^"\\])*)"/g;
  let im: RegExpExecArray | null;
  while ((im = itemRe.exec(m[1])) !== null) {
    items.push(unescapeRustStr(im[1]));
  }
  return items.length > 0 ? items : null;
}

function parseThemes(source: string): PreviewTheme[] | null {
  const startIdx = source.indexOf('pub const THEMES:');
  if (startIdx === -1) return null;
  const slice = source.slice(startIdx, startIdx + 4000);
  const endIdx = slice.indexOf('];');
  const body = endIdx !== -1 ? slice.slice(0, endIdx) : slice;
  const re =
    /ThemePalette\s*\{\s*name:\s*"([^"]+)",\s*bg:\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\),\s*fg:\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/g;
  const themes: PreviewTheme[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const bg: [number, number, number] = [Number(m[2]), Number(m[3]), Number(m[4])];
    const fg: [number, number, number] = [Number(m[5]), Number(m[6]), Number(m[7])];
    const lum = (0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2]) / 255;
    themes.push({
      name: m[1],
      bg,
      fg,
      isNight: lum < 0.45,
    });
  }
  return themes.length > 0 ? themes : null;
}

function parseButtonLabel(source: string, varName: string, fallback: string): string {
  const re = new RegExp(`let\\s+${varName}\\s*=\\s*gtk::(?:Toggle)?Button::with_label\\("((?:\\\\.|[^"\\\\])*)"\\)`);
  const m = source.match(re);
  return m ? unescapeRustStr(m[1]) : fallback;
}

function mapFontCss(id: string): string {
  const preset = FONT_OPTIONS.find((f) => f.id.toLowerCase() === id.toLowerCase());
  if (preset) return preset.css;
  if (id.toLowerCase().includes('mono')) return '"JetBrains Mono", ui-monospace, monospace';
  if (id.toLowerCase().includes('serif') || id.toLowerCase().includes('georgia')) {
    return `"${id}", Georgia, serif`;
  }
  return `"${id}", "Plus Jakarta Sans", system-ui, sans-serif`;
}

function parseShelfCssBlock(mainRs: string): Record<string, LiveShelfStyleColors> {
  const defaults: Record<string, LiveShelfStyleColors> = {
    Wooden: {
      canvasBg: '#e3cca6',
      canvasBgImage:
        'repeating-linear-gradient(to bottom, #e8d5b5 0px, #e3cca6 236px, #8b5a2b 236px, #6e441d 250px)',
      cardBg: '#fffdf8',
      cardFg: '#0f172a',
      cardBorder: '1px solid #d4b996',
      cardRadius: '4px',
      cardShadow: '0 3px 6px rgba(0,0,0,0.22)',
    },
    'Dark Slate': {
      canvasBg: '#111827',
      canvasBgImage: 'none',
      cardBg: '#1f2937',
      cardFg: '#f1f5f9',
      cardBorder: '1px solid #374151',
      cardRadius: '6px',
      cardShadow: '0 1px 2px rgba(0,0,0,0.18)',
    },
    'Clean Light': {
      canvasBg: '#f8fafc',
      canvasBgImage: 'none',
      cardBg: '#ffffff',
      cardFg: '#0f172a',
      cardBorder: '1px solid #e2e8f0',
      cardRadius: '6px',
      cardShadow: '0 1px 2px rgba(0,0,0,0.06)',
    },
  };

  const matchStart = mainRs.indexOf('let shelf_css = match cfg.shelf_style.as_str()');
  if (matchStart === -1) return defaults;
  const block = mainRs.slice(matchStart, matchStart + 1800);

  const parseVariant = (lineRegex: RegExp, key: string) => {
    const m = block.match(lineRegex);
    if (!m) return;
    const cssText = m[1];
    const canvasBody = extractCssRuleBody(cssText, '#moon-shelf-canvas');
    const cardBody = extractCssRuleBody(cssText, '#moon-book-card');
    const prev = defaults[key];
    const bgImg = extractCssProp(canvasBody, 'background-image', prev.canvasBgImage);
    const bgCol = extractCssProp(canvasBody, 'background-color', prev.canvasBg);
    defaults[key] = {
      canvasBg: bgCol,
      canvasBgImage: bgImg,
      cardBg: extractCssProp(cardBody, 'background', extractCssProp(cardBody, 'background-color', prev.cardBg)),
      cardFg: extractCssProp(cardBody, 'color', prev.cardFg),
      cardBorder: extractCssProp(cardBody, 'border', prev.cardBorder),
      cardRadius: extractCssProp(cardBody, 'border-radius', prev.cardRadius),
      cardShadow: extractCssProp(cardBody, 'box-shadow', prev.cardShadow),
    };
  };

  parseVariant(/"Wooden"\s*=>\s*"((?:\\.|[^"\\])*)"/, 'Wooden');
  parseVariant(/"Dark Slate"\s*=>\s*"((?:\\.|[^"\\])*)"/, 'Dark Slate');
  parseVariant(/_\s*=>\s*"((?:\\.|[^"\\])*)"/, 'Clean Light');

  return defaults;
}

export function extractLivePreviewSpec(project: DebProject): LivePreviewSpec {
  const mainFile = project.files.find((f) => f.path.endsWith('/src/main.rs'));
  const libFile = project.files.find((f) => f.path.endsWith('/src/library.rs'));
  const mainRs = mainFile?.content ?? '';
  const libRs = libFile?.content ?? '';
  const sourceFilesRead: string[] = [];
  if (mainFile) sourceFilesRead.push('src/main.rs');
  if (libFile) sourceFilesRead.push('src/library.rs');

  // 1. Themes (check library.rs first, fallback to main.rs, then defaults)
  const themes = parseThemes(libRs) ?? parseThemes(mainRs) ?? PREVIEW_THEMES;

  // 2. App Title / Subtitle
  const titleMatch = mainRs.match(/\.header\.set_title\(Some\("((?:\\.|[^"\\])*)"\)\)/);
  const subtitleMatch = mainRs.match(/\.header\.set_subtitle\(Some\("((?:\\.|[^"\\])*)"\)\)/);
  const desktopName = project.desktop.displayName?.trim() || 'Mint Moon Reader';
  const appTitle = titleMatch ? unescapeRustStr(titleMatch[1]) : desktopName;
  const shelfSubtitle = subtitleMatch ? unescapeRustStr(subtitleMatch[1]) : 'My Shelf';

  // 3. Combos / Options
  const shelfStyles = parseArrayOfStrings(mainRs, 'shelf_combo') ?? ['Wooden', 'Clean Light', 'Dark Slate'];
  const rawTextures =
    parseArrayOfStrings(mainRs, 'tex_combo')?.filter((t) => t !== 'Custom Image') ?? TEXTURE_OPTIONS;
  const rawFonts = parseArrayOfStrings(mainRs, 'font_combo');
  const fonts = rawFonts
    ? rawFonts.map((f) => ({ id: f, label: f, css: mapFontCss(f) }))
    : FONT_OPTIONS;
  const animations = parseArrayOfStrings(mainRs, 'anim_combo') ?? ['Slide', 'Fade', 'Instant'];

  // 4. GTK CSS colors (anchor directly on #moon-header so edits anywhere in apply_app_css / apply_live_settings are caught)
  const cssAnchor = mainRs.indexOf('#moon-header');
  const cssBlock =
    cssAnchor !== -1
      ? mainRs.slice(Math.max(0, cssAnchor - 1200), cssAnchor + 4000)
      : mainRs;

  const headerRule = extractCssRuleBody(cssBlock, '#moon-header');
  const drawerRule = extractCssRuleBody(cssBlock, '#moon-drawer');
  const drawerBtnRule = extractCssRuleBody(cssBlock, '#moon-drawer button');
  const drawerHoverRule = extractCssRuleBody(cssBlock, '#moon-drawer button:hover');
  const dockRule = extractCssRuleBody(cssBlock, '#moon-bottom-dock');
  const dockBtnRule = extractCssRuleBody(cssBlock, '#moon-bottom-dock button');
  const dockHoverRule = extractCssRuleBody(cssBlock, '#moon-bottom-dock button:hover');
  const undoRule = extractCssRuleBody(cssBlock, '#moon-undo-jump');
  const toastRule = extractCssRuleBody(cssBlock, '#moon-toast');
  const selPopoverRule = extractCssRuleBody(cssBlock, '#moon-sel-popover');
  const infoPopoverRule = extractCssRuleBody(cssBlock, '#moon-info-popover');

  const css: LiveGtkCssColors = {
    headerBg: extractCssProp(headerRule, 'background-color', '#1f6f96'),
    headerFg: extractCssProp(headerRule, 'color', '#ffffff'),
    drawerBg: extractCssProp(drawerRule, 'background-color', '#1e293b'),
    drawerFg: extractCssProp(drawerRule, 'color', '#f8fafc'),
    drawerBorder: extractCssProp(drawerRule, 'border-right', '1px solid #0f172a'),
    drawerButtonFg: extractCssProp(drawerBtnRule, 'color', '#e2e8f0'),
    drawerHoverBg: extractCssProp(drawerHoverRule, 'background-color', '#334155'),
    dockBg: extractCssProp(dockRule, 'background-color', 'rgba(15,23,42,0.94)'),
    dockFg: extractCssProp(dockRule, 'color', '#f8fafc'),
    dockBorder: extractCssProp(dockRule, 'border', '1px solid rgba(148,163,184,0.22)'),
    dockRadius: extractCssProp(dockRule, 'border-radius', '12px'),
    dockShadow: extractCssProp(dockRule, 'box-shadow', '0 8px 24px rgba(0,0,0,0.34)'),
    dockButtonBg: extractCssProp(dockBtnRule, 'background', '#243044'),
    dockButtonFg: extractCssProp(dockBtnRule, 'color', '#e2e8f0'),
    dockButtonHoverBg: extractCssProp(dockHoverRule, 'background-color', '#364761'),
    undoJumpBg: extractCssProp(undoRule, 'background-color', '#0284c7'),
    undoJumpFg: extractCssProp(undoRule, 'color', '#ffffff'),
    toastBg: extractCssProp(toastRule, 'background-color', 'rgba(15,23,42,0.92)'),
    toastFg: extractCssProp(toastRule, 'color', '#f8fafc'),
    toastBorder: extractCssProp(toastRule, 'border', '1px solid rgba(148,163,184,0.28)'),
    selPopoverBg: extractCssProp(selPopoverRule, 'background-color', 'rgba(15,23,42,0.96)'),
    selPopoverFg: extractCssProp(selPopoverRule, 'color', '#f8fafc'),
    selPopoverBorder: extractCssProp(selPopoverRule, 'border', '1px solid rgba(148,163,184,0.28)'),
    selPopoverRadius: extractCssProp(selPopoverRule, 'border-radius', '10px'),
    selPopoverShadow: extractCssProp(selPopoverRule, 'box-shadow', '0 10px 28px rgba(0,0,0,0.42)'),
    infoPopoverBg: extractCssProp(infoPopoverRule, 'background-color', 'rgba(15,23,42,0.97)'),
    infoPopoverFg: extractCssProp(infoPopoverRule, 'color', '#f1f5f9'),
    infoPopoverBorder: extractCssProp(infoPopoverRule, 'border', '1px solid rgba(148,163,184,0.32)'),
    infoPopoverRadius: extractCssProp(infoPopoverRule, 'border-radius', '10px'),
    infoPopoverShadow: extractCssProp(infoPopoverRule, 'box-shadow', '0 12px 30px rgba(0,0,0,0.46)'),
    shelfStyles: parseShelfCssBlock(mainRs),
  };

  // 5. Moon+ Dock Button Labels
  const dockLabels: LiveDockLabels = {
    undoJump: parseButtonLabel(mainRs, 'undo_jump_btn', '↩ Back'),
    backShelf: parseButtonLabel(mainRs, 'back_shelf_btn', '← Shelf'),
    toc: parseButtonLabel(mainRs, 'toc_dock_btn', '☰ TOC'),
    aa: parseButtonLabel(mainRs, 'aa_dock_btn', 'Aa'),
    mode: parseButtonLabel(mainRs, 'mode_dock_btn', '◫ Mode'),
    night: parseButtonLabel(mainRs, 'day_night_btn', '☾ Night'),
    autoScroll: parseButtonLabel(mainRs, 'autoscroll_btn', '↕ Auto'),
    tts: parseButtonLabel(mainRs, 'tts_btn', '♪ TTS'),
  };

  // 6. Default ReaderSettings parsed from impl Default for ReaderSettings
  const defStart = libRs.indexOf('impl Default for ReaderSettings');
  const defBlock = defStart !== -1 ? libRs.slice(defStart, defStart + 2200) : '';

  const themeStr = parseRustStringField(defBlock, 'theme') ?? DEFAULT_PREVIEW_SETTINGS.theme;
  const customBg = parseRustStringField(defBlock, 'custom_bg') ?? DEFAULT_PREVIEW_SETTINGS.customBgHex;
  const customFg = parseRustStringField(defBlock, 'custom_fg') ?? DEFAULT_PREVIEW_SETTINGS.customFgHex;
  const bgTex = (parseRustStringField(defBlock, 'bg_texture') ?? DEFAULT_PREVIEW_SETTINGS.bgTexture) as PageTexture;
  const texOp = parseRustIntField(defBlock, 'texture_opacity') ?? DEFAULT_PREVIEW_SETTINGS.textureOpacity;
  const shelfStyleStr = (parseRustStringField(defBlock, 'shelf_style') ?? DEFAULT_PREVIEW_SETTINGS.shelfStyle) as ShelfStyle;
  const shelfViewStr = parseRustStringField(defBlock, 'shelf_view') ?? 'Grid';
  const fontFam = parseRustStringField(defBlock, 'font_family') ?? DEFAULT_PREVIEW_SETTINGS.fontFamily;
  const fontSize = parseRustIntField(defBlock, 'font_size') ?? DEFAULT_PREVIEW_SETTINGS.fontSize;
  const lineSpacing = parseRustIntField(defBlock, 'line_spacing');
  const marginPx = parseRustIntField(defBlock, 'margin_px') ?? DEFAULT_PREVIEW_SETTINGS.marginX;
  const justifyStr = parseRustStringField(defBlock, 'justify');
  const dropCaps = parseRustBoolField(defBlock, 'drop_caps') ?? false;
  const dualPage = parseRustBoolField(defBlock, 'dual_page') ?? false;
  const pageAnim = (parseRustStringField(defBlock, 'page_anim') ?? DEFAULT_PREVIEW_SETTINGS.animation) as PageAnimation;
  const brightness = parseRustIntField(defBlock, 'brightness') ?? DEFAULT_PREVIEW_SETTINGS.brightness;
  const blueLight = parseRustIntField(defBlock, 'blue_light_filter') ?? DEFAULT_PREVIEW_SETTINGS.blueLightFilter;
  const paginated = parseRustBoolField(defBlock, 'paginated') ?? DEFAULT_PREVIEW_SETTINGS.paginated;
  const showStatusBar = parseRustBoolField(defBlock, 'show_status_bar') ?? true;
  const statusShowTitle = parseRustBoolField(defBlock, 'status_show_title') ?? false;
  const statusShowPct = parseRustBoolField(defBlock, 'status_show_pct') ?? true;
  const statusShowEta = parseRustBoolField(defBlock, 'status_show_eta') ?? true;
  const statusShowBattery = parseRustBoolField(defBlock, 'status_show_battery') ?? true;
  const statusShowTime = parseRustBoolField(defBlock, 'status_show_time') ?? true;
  const readingRuler = parseRustBoolField(defBlock, 'reading_ruler') ?? false;
  const enableTranslate = parseRustBoolField(defBlock, 'enable_translate') ?? false;
  const enableAi = parseRustBoolField(defBlock, 'enable_ai') ?? false;
  const pdfDehyphenate = parseRustBoolField(defBlock, 'pdf_dehyphenate') ?? true;
  const rawArticleCols = parseRustIntField(defBlock, 'pdf_article_cols') ?? 0;
  const pdfArticleCols: 0 | 2 | 3 = rawArticleCols === 2 || rawArticleCols === 3 ? rawArticleCols : 0;

  let tapZones: TapZoneAction[] = [...DEFAULT_TAP_ZONES];
  const tzFnStart = libRs.indexOf('pub fn default_tap_zones');
  if (tzFnStart !== -1) {
    const tzSlice = libRs.slice(tzFnStart, tzFnStart + 500);
    const vecMatch = tzSlice.match(/vec!\[([\s\S]*?)\]/);
    if (vecMatch) {
      const validIds = new Set(TAP_ZONE_OPTIONS.map((o) => o.id));
      const parsed: TapZoneAction[] = [];
      const qRe = /"([^"]+)"/g;
      let qm: RegExpExecArray | null;
      while ((qm = qRe.exec(vecMatch[1])) !== null && parsed.length < 9) {
        if (validIds.has(qm[1] as TapZoneAction)) {
          parsed.push(qm[1] as TapZoneAction);
        }
      }
      if (parsed.length === 9) tapZones = parsed;
    }
  }

  const lineHeight =
    lineSpacing !== null ? Number(Math.max(1.2, Math.min(2.2, 1.2 + lineSpacing * 0.07)).toFixed(2)) : DEFAULT_PREVIEW_SETTINGS.lineHeight;
  const textAlign: TextAlignMode =
    justifyStr === 'left' || justifyStr === 'center' || justifyStr === 'justify'
      ? justifyStr
      : DEFAULT_PREVIEW_SETTINGS.textAlign;

  const defaultSettings: PreviewSettings = {
    shelfStyle: shelfStyleStr,
    theme: themeStr,
    customBgHex: customBg,
    customFgHex: customFg,
    bgTexture: TEXTURE_OPTIONS.includes(bgTex) ? bgTex : 'None',
    textureOpacity: texOp,
    brightness,
    blueLightFilter: blueLight,
    fontFamily: fontFam,
    fontSize,
    lineHeight,
    marginX: Math.max(16, Math.min(88, marginPx)),
    textAlign,
    animation: animations.includes(pageAnim) ? pageAnim : 'Slide',
    paginated,
    dualPageSpread: dualPage,
    dropCaps,
    readingRuler,
    enableTranslate,
    enableAi,
    pdfDehyphenate,
    pdfArticleCols,
    tapZones,
    showTitleInStatus: statusShowTitle,
    showPercentInStatus: statusShowPct,
    showEtaInStatus: statusShowEta,
    showBatteryInStatus: statusShowBattery,
    showClockInStatus: statusShowTime,
  };

  // Signature changes whenever any parsed visual property in the real app changes
  const signature = JSON.stringify({
    appTitle,
    shelfSubtitle,
    desktopName,
    version: project.metadata.version,
    themes,
    shelfStyles,
    rawTextures,
    rawFonts,
    animations,
    css,
    dockLabels,
    defaultSettings,
    shelfViewStr,
    showStatusBar,
  });

  return {
    appTitle,
    shelfSubtitle,
    desktopName,
    version: project.metadata.version || '1.0.0',
    themes,
    shelfStyles,
    textures: rawTextures,
    fonts,
    animations,
    css,
    dockLabels,
    defaultSettings,
    defaultShelfGrid: shelfViewStr.toLowerCase() !== 'list',
    showStatusBar,
    sourceFilesRead,
    signature,
  };
}
