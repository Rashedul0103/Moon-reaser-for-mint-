import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Copy,
  FolderOpen,
  Globe,
  Grid2x2,
  Languages,
  List,
  Maximize2,
  Menu,
  Minimize2,
  Monitor,
  Moon,
  Pause,
  Play,
  Plus,
  Quote,
  Search,
  Sparkles,
  Star,
  Sun,
  Trash2,
  Type,
  Undo2,
  Volume2,
  Wifi,
  X,
  BarChart3,
  BookMarked,
  StickyNote,
  Crop,
  FileText,
} from 'lucide-react';
import type { DebProject } from '../lib/debBuilder';
import {
  DEFAULT_TAP_ZONES,
  INITIAL_BOOKMARKS,
  INITIAL_BOOKS,
  INITIAL_HIGHLIGHTS,
  OPDS_SAMPLE_CATALOG,
  SAMPLE_TOC,
  TAP_ZONE_LABELS,
  TAP_ZONE_OPTIONS,
  resolveThemeColors,
  type BookmarkItem,
  type HighlightItem,
  type HighlightStyle,
  type PageAnimation,
  type PageTexture,
  type PdfTool,
  type PreviewBook,
  type PreviewSettings,
  type ShelfStyle,
  type TapZoneAction,
  type TextAlignMode,
  type TocItem,
} from './previewData';
import { extractLivePreviewSpec } from './liveSourceSync';
import { ReaderViewport, type SelectionAnchor, type StrokeAnnotation } from './ReaderViewport';

type ShelfMode = 'All' | 'Recent' | 'Favorites' | 'OPDS' | 'Cloud' | 'Stats';
type SidebarTab = 'toc' | 'bookmarks' | 'notes';
type ActiveModal = null | 'wifi' | 'rules' | 'ai';

interface MoonReaderPreviewProps {
  project: DebProject;
  iconPngBytes?: Uint8Array | null;
  onBackToWorkspace?: () => void;
}

function BookCoverArt({ book, compact }: { book: PreviewBook; compact?: boolean }) {
  return (
    <div
      className={`relative overflow-hidden flex flex-col justify-between shrink-0 select-none ${
        compact ? 'w-10 h-14 rounded-sm p-1' : 'w-full h-36 rounded-sm p-3'
      }`}
      style={{
        backgroundColor: book.coverBg,
        color: book.coverInk,
        boxShadow: 'inset 4px 0 8px rgba(0,0,0,0.28)',
      }}
    >
      <div
        className="absolute inset-y-0 left-0 w-1.5"
        style={{ backgroundColor: book.coverAccent }}
      />
      {!compact ? (
        <>
          <div className="pl-2 flex items-center justify-between text-[10px] font-mono opacity-80">
            <span>{book.format}</span>
            <span>{book.sizeLabel}</span>
          </div>
          <div className="pl-2">
            <div className="font-serif font-bold text-sm leading-tight line-clamp-3">
              {book.title}
            </div>
            <div className="text-[10px] opacity-75 mt-1 truncate">{book.author}</div>
          </div>
        </>
      ) : (
        <div className="pl-1 text-[8px] font-mono font-bold leading-none mt-auto opacity-90">
          {book.format}
        </div>
      )}
    </div>
  );
}

function TocBranch({
  items,
  currentPage,
  onJump,
  depth = 0,
}: {
  items: TocItem[];
  currentPage: number;
  onJump: (page: number) => void;
  depth?: number;
}) {
  return (
    <div className="space-y-0.5">
      {items.map((item) => {
        const active = item.page === currentPage;
        return (
          <div key={item.id}>
            <button
              type="button"
              onClick={() => onJump(item.page)}
              className={`w-full flex items-center justify-between gap-2 text-left text-xs rounded px-2 py-1.5 transition-colors cursor-pointer ${
                active
                  ? 'bg-sky-600/20 text-sky-900 font-semibold'
                  : 'text-slate-700 hover:bg-slate-200/70'
              }`}
              style={{ paddingLeft: `${8 + depth * 12}px` }}
            >
              <span className="truncate">{item.title}</span>
              <span className="font-mono text-[10px] opacity-65 shrink-0 tabular-nums">
                {item.page}
              </span>
            </button>
            {item.children && (
              <TocBranch
                items={item.children}
                currentPage={currentPage}
                onJump={onJump}
                depth={depth + 1}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

export const MoonReaderPreview: React.FC<MoonReaderPreviewProps> = ({
  project,
  iconPngBytes,
  onBackToWorkspace,
}) => {
  const liveSpec = useMemo(() => extractLivePreviewSpec(project), [project]);
  const [iconUrl, setIconUrl] = useState<string | null>(null);
  const lastSignatureRef = useRef<string>(liveSpec.signature);

  const [books, setBooks] = useState<PreviewBook[]>(INITIAL_BOOKS);
  const [settings, setSettings] = useState<PreviewSettings>(liveSpec.defaultSettings);
  const [showDesktopFrame, setShowDesktopFrame] = useState(true);
  const [windowMaximized, setWindowMaximized] = useState(false);

  // Navigation state
  const [view, setView] = useState<'shelf' | 'reader'>('reader');
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [shelfMode, setShelfMode] = useState<ShelfMode>('All');
  const [shelfGrid, setShelfGrid] = useState(liveSpec.defaultShelfGrid);
  const [shelfSearch, setShelfSearch] = useState('');

  // Render live PNG icon from project.icon for Cinnamon taskbar
  useEffect(() => {
    if (!iconPngBytes || iconPngBytes.length === 0) {
      setIconUrl(null);
      return;
    }
    const copy = new Uint8Array(iconPngBytes).buffer;
    const url = URL.createObjectURL(new Blob([copy], { type: 'image/png' }));
    setIconUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [iconPngBytes]);

  // Automatically reflect visual edits made to the actual app source files
  useEffect(() => {
    if (lastSignatureRef.current === liveSpec.signature) return;
    lastSignatureRef.current = liveSpec.signature;
    setSettings(liveSpec.defaultSettings);
    setShelfGrid(liveSpec.defaultShelfGrid);
    setToastMsg(`Synced live from ${liveSpec.sourceFilesRead.join(' & ') || 'project settings'}`);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2600);
  }, [liveSpec]);

  // Reader state
  const [activeBookId, setActiveBookId] = useState<string>(INITIAL_BOOKS[0].id);
  const [currentPage, setCurrentPage] = useState<number>(INITIAL_BOOKS[0].currentPage);
  const [undoJumpPage, setUndoJumpPage] = useState<number | null>(null);
  const [hudVisible, setHudVisible] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('toc');
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [aaOpen, setAaOpen] = useState(false);
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);

  // PDF controls
  const [pdfZoom, setPdfZoom] = useState(0.95);
  const [pdfAutoCrop, setPdfAutoCrop] = useState(false);
  const [pdfReflow, setPdfReflow] = useState(false);
  const [pdfArticleColIdx, setPdfArticleColIdx] = useState(0);
  const [pdfTool, setPdfTool] = useState<PdfTool>('select');
  const [pdfColor, setPdfColor] = useState('#eab308');
  const [annotations, setAnnotations] = useState<StrokeAnnotation[]>([]);
  const [showZoneGuide, setShowZoneGuide] = useState(false);

  // Bookmarks, highlights, cursor-anchored selection popover + inline floating info bubble
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>(INITIAL_BOOKMARKS);
  const [highlights, setHighlights] = useState<HighlightItem[]>(INITIAL_HIGHLIGHTS);
  const [selection, setSelection] = useState<SelectionAnchor | null>(null);
  const [infoCard, setInfoCard] = useState<{
    title: string;
    body: string;
    x: number;
    yTop: number;
    yBottom: number;
    containerW: number;
    containerH: number;
    subject?: string;
    showAiCfg?: boolean;
  } | null>(null);
  const [hlStyle, setHlStyle] = useState<HighlightStyle>('highlight');
  const [noteDraftOpen, setNoteDraftOpen] = useState(false);
  const [noteDraftText, setNoteDraftText] = useState('');
  const [noteColor, setNoteColor] = useState<HighlightItem['color']>('yellow');
  const [modalSubject, setModalSubject] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  // Auto-scroll, TTS, clock, toast
  const [autoScroll, setAutoScroll] = useState(false);
  const [ttsActive, setTtsActive] = useState(false);
  const [ttsPaused, setTtsPaused] = useState(false);
  const [ttsSentenceIdx, setTtsSentenceIdx] = useState(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [clockText, setClockText] = useState(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  );

  // WebDAV preview inputs
  const [webdavUrl, setWebdavUrl] = useState('https://cloud.example.org/remote.php/dav/files/alex/Books');
  const [syncPrompt, setSyncPrompt] = useState(true);

  useEffect(() => {
    const t = window.setInterval(() => {
      setClockText(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    }, 30000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!ttsActive || ttsPaused || view !== 'reader') return;
    const t = window.setInterval(() => {
      setTtsSentenceIdx((prev) => prev + 1);
    }, 2200);
    return () => window.clearInterval(t);
  }, [ttsActive, ttsPaused, view]);

  useEffect(() => {
    if (!autoScroll || view !== 'reader') return;
    const t = window.setInterval(() => {
      setCurrentPage((prev) => {
        const bk = books.find((b) => b.id === activeBookId);
        if (!bk) return prev;
        return prev < bk.totalPages ? prev + 1 : 1;
      });
    }, 4500);
    return () => window.clearInterval(t);
  }, [autoScroll, view, books, activeBookId]);

  const dismissSelection = (clearBrowserRange = true) => {
    setSelection(null);
    setInfoCard(null);
    setNoteDraftOpen(false);
    setNoteDraftText('');
    if (clearBrowserRange && typeof window !== 'undefined') {
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // Ignore browser selection clear errors
      }
    }
  };

  useEffect(() => {
    if (view !== 'reader') {
      setSelection(null);
      setInfoCard(null);
      setNoteDraftOpen(false);
      setNoteDraftText('');
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (infoCard) {
        e.preventDefault();
        setInfoCard(null);
        return;
      }
      if (noteDraftOpen) {
        e.preventDefault();
        setNoteDraftOpen(false);
        return;
      }
      if (selection) {
        e.preventDefault();
        dismissSelection(true);
        return;
      }
      if (activeModal) {
        setActiveModal(null);
        setModalSubject(null);
        return;
      }
      if (aaOpen) {
        setAaOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        (e.target as HTMLElement).blur();
        return;
      }
      setHudVisible((v) => !v);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, infoCard, noteDraftOpen, selection, activeModal, aaOpen]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2600);
  };

  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) ?? books[0],
    [books, activeBookId]
  );

  const theme = resolveThemeColors(settings, liveSpec.themes);

  const filteredBooks = useMemo(() => {
    const q = shelfSearch.trim().toLowerCase();
    return books.filter((b) => {
      if (shelfMode === 'Favorites' && !b.favorite) return false;
      if (shelfMode === 'Recent' && b.progress === 0) return false;
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        b.format.toLowerCase().includes(q)
      );
    });
  }, [books, shelfMode, shelfSearch]);

  const bookBookmarks = useMemo(
    () => bookmarks.filter((bm) => bm.bookId === activeBook.id),
    [bookmarks, activeBook.id]
  );

  const bookHighlights = useMemo(
    () => highlights.filter((hl) => hl.bookId === activeBook.id),
    [highlights, activeBook.id]
  );

  const isCurrentPageBookmarked = bookBookmarks.some((bm) => bm.page === currentPage);

  const openBook = (book: PreviewBook) => {
    setActiveBookId(book.id);
    setCurrentPage(book.currentPage);
    setUndoJumpPage(null);
    setPdfReflow(false);
    setPdfArticleColIdx(0);
    setPdfTool('select');
    dismissSelection(true);
    setHudVisible(true);
    setView('reader');
    showToast(
      book.format === 'PDF'
        ? `Opened ${book.title} via Native Poppler + Cairo`
        : book.format === 'CBZ'
        ? `Opened ${book.title} via Native Image View`
        : `Opened ${book.title} via Native Pango + Cairo`
    );
  };

  const updateBookPage = (nextPage: number, recordUndo = false) => {
    const clamped = Math.max(1, Math.min(activeBook.totalPages, nextPage));
    if (recordUndo && clamped !== currentPage) {
      setUndoJumpPage(currentPage);
    }
    dismissSelection(true);
    setCurrentPage(clamped);
    const pct = Math.round((clamped / Math.max(1, activeBook.totalPages)) * 100);
    setBooks((prev) =>
      prev.map((b) =>
        b.id === activeBook.id ? { ...b, currentPage: clamped, progress: pct } : b
      )
    );
  };

  const stepReader = (delta: number) => {
    if (activeBook.format === 'PDF' && !pdfReflow && settings.pdfArticleCols >= 2) {
      const nextCol = pdfArticleColIdx + delta;
      if (nextCol >= 0 && nextCol < settings.pdfArticleCols) {
        setPdfArticleColIdx(nextCol);
        return;
      }
      if (delta > 0 && currentPage < activeBook.totalPages) {
        setPdfArticleColIdx(0);
        updateBookPage(currentPage + 1);
        return;
      }
      if (delta < 0 && currentPage > 1) {
        setPdfArticleColIdx(settings.pdfArticleCols - 1);
        updateBookPage(currentPage - 1);
        return;
      }
      return;
    }
    updateBookPage(currentPage + delta);
  };

  const dispatchTapZone = (zoneIdx: number) => {
    if (selection || infoCard) {
      dismissSelection(true);
      return;
    }
    if (aaOpen) {
      setAaOpen(false);
      return;
    }
    const act = settings.tapZones?.[zoneIdx] ?? 'toggle_hud';
    switch (act) {
      case 'prev_page':
        stepReader(-1);
        break;
      case 'next_page':
        stepReader(1);
        break;
      case 'toggle_hud':
        setHudVisible((v) => !v);
        break;
      case 'bookmark':
        toggleBookmark();
        break;
      case 'toggle_night':
        toggleDayNight();
        break;
      case 'toggle_tts':
        setTtsActive((v) => !v);
        setTtsPaused(false);
        showToast(!ttsActive ? 'TTS read-aloud highlighting started' : 'TTS stopped');
        break;
      case 'open_toc':
        setSidebarOpen((o) => !o);
        setSidebarTab('toc');
        break;
      case 'open_aa':
        setHudVisible(true);
        setAaOpen(true);
        break;
      default:
        break;
    }
  };

  const openInlineInfoCard = (mode: 'dict' | 'translate' | 'ai', sel: SelectionAnchor) => {
    const cleanWord = sel.text.split(/\s+/)[0]?.replace(/^[^a-zA-Z0-9'-]+|[^a-zA-Z0-9'-]+$/g, '') || sel.text;
    const body =
      mode === 'dict'
        ? `Offline StarDict lookup preview for “${cleanWord}”. On Linux Mint this queries /usr/share/stardict/dic directly beside the word and falls back to GoldenDict or Wiktionary.`
        : mode === 'translate'
        ? settings.enableTranslate
          ? `Inline translation preview for “${sel.text.slice(0, 64)}${sel.text.length > 64 ? '…' : ''}”. Sends selected text to https://translate.googleapis.com/translate_a/single and renders beside your passage.`
          : 'Online Translate is off by default for privacy. Enable it in Aa Options to send selected text to https://translate.googleapis.com/translate_a/single.'
        : settings.enableAi
        ? `Contextual explanation preview for “${sel.text.slice(0, 56)}${sel.text.length > 56 ? '…' : ''}”. Sends text to your configured endpoint (API keys stored in libsecret keyring when available).`
        : 'AI Dictionary is off by default for privacy. Enable it in Aa Options to send selected text to your configured endpoint (API keys stored in libsecret keyring when available).';
    const title =
      mode === 'dict'
        ? `Dictionary · ${cleanWord}`
        : mode === 'translate'
        ? settings.enableTranslate
          ? 'Translate (EN)'
          : 'Online Translate Disabled (Opt-in)'
        : settings.enableAi
        ? 'Ask AI'
        : 'Ask AI Disabled (Opt-in)';
    setInfoCard({
      title,
      body,
      x: sel.x,
      yTop: sel.yTop,
      yBottom: sel.yBottom,
      containerW: sel.containerW,
      containerH: sel.containerH,
      subject: sel.text,
      showAiCfg: mode === 'ai' || (mode === 'translate' && !settings.enableTranslate),
    });
    setSelection(null);
    setNoteDraftOpen(false);
    setNoteDraftText('');
  };

  const toggleBookmark = () => {
    if (isCurrentPageBookmarked) {
      setBookmarks((prev) =>
        prev.filter((bm) => !(bm.bookId === activeBook.id && bm.page === currentPage))
      );
      showToast(`Removed bookmark from page ${currentPage}`);
    } else {
      setBookmarks((prev) => [
        {
          id: `bm-${Date.now()}`,
          bookId: activeBook.id,
          page: currentPage,
          label: `Page ${currentPage} — ${activeBook.title}`,
          createdAt: `Today, ${clockText}`,
        },
        ...prev,
      ]);
      showToast(`Bookmarked page ${currentPage}`);
    }
  };

  const toggleDayNight = () => {
    const nextTheme = theme.isNight ? 'Warm Sepia' : 'AMOLED Night';
    setSettings((s) => ({ ...s, theme: nextTheme }));
    showToast(`Theme: ${nextTheme}`);
  };

  const addHighlight = (color: HighlightItem['color'], note?: string) => {
    const quote =
      selection?.text?.trim() ||
      `Selected passage on page ${currentPage} of "${activeBook.title}".`;
    const cleanNote = note?.trim();
    setHighlights((prev) => [
      {
        id: `hl-${Date.now()}`,
        bookId: activeBook.id,
        page: currentPage,
        quote,
        color,
        style: hlStyle,
        note: cleanNote || undefined,
      },
      ...prev,
    ]);
    dismissSelection(true);
    showToast('Highlight saved');
  };

  const copySelectionToClipboard = async () => {
    const text = selection?.text?.trim();
    if (!text) return;
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // Fallback toast still confirms action in restricted iframe contexts
    }
    dismissSelection(true);
    showToast('Copied to clipboard');
  };

  const toggleFavorite = (id: string) => {
    setBooks((prev) =>
      prev.map((b) => (b.id === id ? { ...b, favorite: !b.favorite } : b))
    );
  };

  const removeBook = (id: string) => {
    setBooks((prev) => {
      if (prev.length <= 1) return prev;
      return prev.filter((b) => b.id !== id);
    });
    showToast('Removed book from preview shelf');
  };

  const activeShelfStyleColors =
    liveSpec.css.shelfStyles[settings.shelfStyle] ??
    liveSpec.css.shelfStyles['Clean Light'] ??
    liveSpec.css.shelfStyles.Wooden;

  const shelfBgStyle: React.CSSProperties = {
    backgroundColor: activeShelfStyleColors.canvasBg,
    backgroundImage:
      activeShelfStyleColors.canvasBgImage && activeShelfStyleColors.canvasBgImage !== 'none'
        ? activeShelfStyleColors.canvasBgImage
        : undefined,
  };

  const progressPct = Math.round((currentPage / Math.max(1, activeBook.totalPages)) * 100);
  const etaMinutes = Math.max(1, (activeBook.totalPages - currentPage + 1) * 3);
  const activeToc = SAMPLE_TOC[activeBook.id] ?? SAMPLE_TOC.default;

  return (
    <div className="space-y-4">
      {/* Compact studio bar explaining isolation & live one-way sync */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg px-4 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
            <span>Installed App Visual Preview — {liveSpec.appTitle}</span>
            <span className="text-slate-300">·</span>
            <span className="text-xs font-medium text-emerald-700">
              Live-synced from {liveSpec.sourceFilesRead.join(' & ') || 'project'}
            </span>
          </div>
          <p className="text-xs text-slate-600 mt-0.5">
            Any visual change to your actual app (CSS colors, themes, fonts, shelf styles, dock labels, defaults, title, or icon) reflects here automatically. Still isolated in <code className="font-mono">src/preview/</code> and excluded from the <code className="font-mono">.deb</code>.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setView('shelf')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              view === 'shelf'
                ? 'bg-sky-700 text-white border-sky-700'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            Shelf View
          </button>
          <button
            type="button"
            onClick={() => setView('reader')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              view === 'reader'
                ? 'bg-sky-700 text-white border-sky-700'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            Reader View
          </button>
          <button
            type="button"
            onClick={() => setShowDesktopFrame((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Monitor className="w-3.5 h-3.5" />
            {showDesktopFrame ? 'Hide Mint Frame' : 'Show Mint Frame'}
          </button>
          {onBackToWorkspace && (
            <button
              type="button"
              onClick={onBackToWorkspace}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Workspace
            </button>
          )}
        </div>
      </div>

      {/* Simulated Linux Mint Cinnamon Desktop Wrapper */}
      <div
        className={`relative rounded-xl overflow-hidden border border-slate-300 shadow-xl transition-all ${
          showDesktopFrame ? 'p-4 md:p-6 pb-14' : ''
        }`}
        style={
          showDesktopFrame
            ? {
                background:
                  'linear-gradient(135deg, #273742 0%, #1d3540 48%, #22443b 100%)',
              }
            : undefined
        }
      >
        {/* GTK3 Window */}
        <div
          className={`relative mx-auto flex flex-col overflow-hidden bg-slate-100 border border-slate-900/40 shadow-2xl transition-all ${
            windowMaximized ? 'w-full h-[760px]' : 'w-full h-[700px]'
          } ${showDesktopFrame ? 'rounded-lg' : 'rounded-xl'}`}
        >
          {/* GTK3 HeaderBar (#moon-header live-synced from src/main.rs) */}
          {hudVisible && (
            <div
              className="h-12 px-2.5 flex items-center justify-between gap-2 shrink-0 select-none border-b border-black/15"
              style={{
                backgroundColor: liveSpec.css.headerBg,
                color: liveSpec.css.headerFg,
              }}
            >
              <div className="flex items-center gap-1 min-w-0">
                <button
                  type="button"
                  onClick={() =>
                    view === 'shelf' ? setDrawerOpen((o) => !o) : setSidebarOpen((o) => !o)
                  }
                  title={view === 'shelf' ? 'Toggle Library Drawer' : 'Toggle TOC / Notes'}
                  className="p-1.5 rounded hover:bg-white/15 cursor-pointer shrink-0"
                >
                  <Menu className="w-4 h-4" />
                </button>
                {view === 'shelf' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => showToast('File chooser opens on Linux Mint (PDF, EPUB, CBZ, DOCX, MOBI, DJVU)')}
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded hover:bg-white/15 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Book
                    </button>
                    <button
                      type="button"
                      onClick={() => showToast('Scanning ~/Documents and ~/Books recursively…')}
                      className="hidden sm:inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded hover:bg-white/15 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      Scan Folder
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveModal('wifi')}
                      className="hidden md:inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded hover:bg-white/15 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Wifi className="w-3.5 h-3.5" />
                      Wi-Fi
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setView('shelf')}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded hover:bg-white/15 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Shelf
                  </button>
                )}
              </div>

              {/* Center Window Title */}
              <div className="text-center min-w-0 px-2">
                <div className="text-xs font-bold leading-tight truncate">
                  {view === 'shelf' ? liveSpec.appTitle : activeBook.title}
                </div>
                <div className="text-[10px] opacity-80 leading-tight truncate">
                  {view === 'shelf'
                    ? shelfMode === 'All'
                      ? `${liveSpec.shelfSubtitle} · ${books.length} books`
                      : shelfMode
                    : `${activeBook.author} · ${activeBook.format}`}
                </div>
              </div>

              {/* Right GTK Controls */}
              <div className="flex items-center gap-0.5 shrink-0">
                {view === 'reader' && (
                  <>
                    <button
                      type="button"
                      onClick={toggleBookmark}
                      title="Bookmark current page"
                      className="p-1.5 rounded hover:bg-white/15 cursor-pointer"
                    >
                      <Bookmark
                        className="w-4 h-4"
                        fill={isCurrentPageBookmarked ? 'currentColor' : 'none'}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => setFindOpen((o) => !o)}
                      title="Find in document"
                      className={`p-1.5 rounded cursor-pointer ${
                        findOpen ? 'bg-white/25' : 'hover:bg-white/15'
                      }`}
                    >
                      <Search className="w-4 h-4" />
                    </button>
                  </>
                )}
                {view === 'shelf' && (
                  <button
                    type="button"
                    onClick={() => setShelfGrid((g) => !g)}
                    title="Toggle Grid / List view"
                    className="p-1.5 rounded hover:bg-white/15 cursor-pointer"
                  >
                    {shelfGrid ? <List className="w-4 h-4" /> : <Grid2x2 className="w-4 h-4" />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAaOpen((o) => !o)}
                  title="Aa Options (Themes, Fonts, Textures, Engine)"
                  className={`px-2 py-1 text-xs font-bold rounded cursor-pointer whitespace-nowrap shrink-0 ${
                    aaOpen ? 'bg-white/25' : 'hover:bg-white/15'
                  }`}
                >
                  Aa
                </button>
                <button
                  type="button"
                  onClick={() => setWindowMaximized((m) => !m)}
                  title="Toggle Window Maximize"
                  className="p-1.5 rounded hover:bg-white/15 cursor-pointer hidden sm:inline-flex"
                >
                  {windowMaximized ? (
                    <Minimize2 className="w-3.5 h-3.5" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => showToast('Simulated Mint window close button')}
                  title="Close"
                  className="p-1.5 rounded hover:bg-red-500/80 cursor-pointer ml-0.5 hidden sm:inline-flex"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Collapsible Reader Sub-bars (Find, PDF Tools, Selection/Highlight) */}
          {view === 'reader' && hudVisible && findOpen && (
            <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-100 border-b border-slate-300 text-xs shrink-0">
              <Search className="w-3.5 h-3.5 text-slate-500" />
              <input
                type="text"
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
                placeholder="Find word or phrase in current page (try: Poppler, harbor, Cairo)…"
                className="flex-1 bg-white border border-slate-300 rounded px-2 py-1 text-xs focus:outline-none focus:border-sky-600"
              />
              {findQuery && (
                <button
                  type="button"
                  onClick={() => setFindQuery('')}
                  className="px-2 py-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setFindOpen(false)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {view === 'reader' && hudVisible && activeBook.format === 'PDF' && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-200/85 border-b border-slate-300 text-[11px] shrink-0">
              <div className="flex items-center gap-1 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    setPdfAutoCrop((c) => !c);
                    showToast(!pdfAutoCrop ? 'PDF Auto-Crop enabled' : 'PDF Auto-Crop off');
                  }}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded border cursor-pointer ${
                    pdfAutoCrop
                      ? 'bg-sky-700 text-white border-sky-700'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <Crop className="w-3 h-3" />
                  Auto-Crop
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPdfReflow((r) => !r);
                    showToast(!pdfReflow ? 'Switched to PDF Text Reflow (Pango + Cairo)' : 'Switched back to Native PDF Vector View');
                  }}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded border cursor-pointer ${
                    pdfReflow
                      ? 'bg-sky-700 text-white border-sky-700'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <FileText className="w-3 h-3" />
                  {pdfReflow ? 'Vector PDF' : 'Page Reflow'}
                </button>

                {!pdfReflow && (
                  <>
                    <span className="h-4 w-px bg-slate-400/50 mx-1" />
                    <select
                      value={settings.pdfArticleCols}
                      onChange={(e) => {
                        const cols = Number(e.target.value) as 0 | 2 | 3;
                        setSettings((s) => ({ ...s, pdfArticleCols: cols }));
                        setPdfArticleColIdx(0);
                        showToast(
                          cols >= 2
                            ? `${cols}-Column Article Zoom — tap L/R to step columns`
                            : 'Full Page PDF View'
                        );
                      }}
                      aria-label="PDF article column zoom"
                      className="px-2 py-1 rounded bg-white border border-slate-300 text-slate-800 cursor-pointer"
                    >
                      <option value={0}>Full Page</option>
                      <option value={2}>2-Col Article</option>
                      <option value={3}>3-Col Article</option>
                    </select>
                    {settings.pdfArticleCols >= 2 && (
                      <span className="px-1.5 py-0.5 rounded bg-sky-700 text-white font-mono text-[10px] tabular-nums">
                        {`Col ${pdfArticleColIdx + 1}/${settings.pdfArticleCols}`}
                      </span>
                    )}
                    <span className="h-4 w-px bg-slate-400/50 mx-1" />
                    <button
                      type="button"
                      onClick={() => setPdfZoom((z) => Math.max(0.65, Number((z - 0.1).toFixed(2))))}
                      className="px-2 py-1 rounded bg-white border border-slate-300 hover:bg-slate-50 font-mono cursor-pointer"
                    >
                      −
                    </button>
                    <span className="px-1.5 font-mono tabular-nums text-slate-700">
                      {Math.round(pdfZoom * 100)}%
                    </span>
                    <button
                      type="button"
                      onClick={() => setPdfZoom((z) => Math.min(1.6, Number((z + 0.1).toFixed(2))))}
                      className="px-2 py-1 rounded bg-white border border-slate-300 hover:bg-slate-50 font-mono cursor-pointer"
                    >
                      +
                    </button>

                    <span className="h-4 w-px bg-slate-400/50 mx-1" />
                    <select
                      value={pdfTool}
                      onChange={(e) => setPdfTool(e.target.value as PdfTool)}
                      aria-label="PDF annotation tool"
                      className="px-2 py-1 rounded bg-white border border-slate-300 text-slate-800 cursor-pointer"
                    >
                      <option value="select">Select / Tap</option>
                      <option value="pen">Freehand Pen</option>
                      <option value="highlighter">Highlighter</option>
                      <option value="rect">Rectangle</option>
                      <option value="circle">Circle</option>
                      <option value="line">Line</option>
                      <option value="arrow">Arrow</option>
                      <option value="stamp">Stamp</option>
                      <option value="note">Margin Note</option>
                    </select>
                    <input
                      type="color"
                      value={pdfColor}
                      onChange={(e) => setPdfColor(e.target.value)}
                      title="Stroke color"
                      className="w-6 h-6 rounded border border-slate-300 cursor-pointer bg-white"
                    />
                  </>
                )}
              </div>

              {!pdfReflow && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      setAnnotations((prev) => {
                        const copy = [...prev];
                        for (let i = copy.length - 1; i >= 0; i--) {
                          if (copy[i].page === currentPage) {
                            copy.splice(i, 1);
                            break;
                          }
                        }
                        return copy;
                      })
                    }
                    className="px-2 py-1 rounded bg-white border border-slate-300 hover:bg-slate-50 cursor-pointer"
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAnnotations((prev) => prev.filter((a) => a.page !== currentPage));
                      showToast(`Cleared marks on page ${currentPage}`);
                    }}
                    className="px-2 py-1 rounded bg-white border border-slate-300 hover:bg-slate-50 cursor-pointer"
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      showToast(`Annotated PDF exported (${annotations.length} mark${annotations.length === 1 ? '' : 's'})`)
                    }
                    className="px-2 py-1 rounded bg-emerald-700 text-white hover:bg-emerald-800 cursor-pointer whitespace-nowrap"
                  >
                    Save PDF
                  </button>
                </div>
              )}
            </div>
          )}

          {/* MAIN WORKSPACE AREA */}
          <div className="relative flex-1 flex min-h-0 overflow-hidden">
            {/* SHELF VIEW */}
            {view === 'shelf' && (
              <>
                {drawerOpen && (
                  <aside
                    className="w-52 p-2.5 flex flex-col gap-1 shrink-0 select-none overflow-y-auto"
                    style={{
                      backgroundColor: liveSpec.css.drawerBg,
                      color: liveSpec.css.drawerFg,
                      borderRight: liveSpec.css.drawerBorder,
                    }}
                  >
                    {(
                      [
                        { id: 'All', label: liveSpec.shelfSubtitle || 'My Shelf', icon: BookOpen },
                        { id: 'Recent', label: 'Recent List', icon: BookMarked },
                        { id: 'Favorites', label: 'Favorites', icon: Star },
                        { id: 'OPDS', label: 'Net Library (OPDS)', icon: Globe },
                        { id: 'Cloud', label: 'Cloud & WebDAV', icon: Cloud },
                        { id: 'Stats', label: 'Reading Stats', icon: BarChart3 },
                      ] as const
                    ).map((item) => {
                      const Icon = item.icon;
                      const active = shelfMode === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setShelfMode(item.id)}
                          className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded transition-colors text-left cursor-pointer ${
                            active ? 'text-white' : 'hover:bg-white/10'
                          }`}
                          style={{
                            backgroundColor: active ? liveSpec.css.headerBg : 'transparent',
                            color: active ? liveSpec.css.headerFg : liveSpec.css.drawerButtonFg,
                          }}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </button>
                      );
                    })}

                    <div className="mt-auto pt-3 border-t border-slate-700/70 space-y-1">
                      <button
                        type="button"
                        onClick={() => setActiveModal('rules')}
                        className="w-full text-left px-3 py-1.5 text-[11px] text-slate-300 hover:bg-slate-700/80 rounded cursor-pointer"
                      >
                        Auto-Tag &amp; Folder Rules
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveModal('ai')}
                        className="w-full text-left px-3 py-1.5 text-[11px] text-slate-300 hover:bg-slate-700/80 rounded cursor-pointer"
                      >
                        StarDict &amp; AI Providers
                      </button>
                    </div>
                  </aside>
                )}

                <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
                  {/* Search / Shelf Style Bar */}
                  {(shelfMode === 'All' || shelfMode === 'Recent' || shelfMode === 'Favorites') && (
                    <>
                      <div className="flex items-center justify-between gap-3 px-4 py-2 bg-white border-b border-slate-200 shrink-0">
                        <div className="relative flex-1 max-w-sm">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={shelfSearch}
                            onChange={(e) => setShelfSearch(e.target.value)}
                            placeholder="Filter by title, author, or format…"
                            className="w-full pl-8 pr-3 py-1 text-xs border border-slate-300 rounded focus:outline-none focus:border-sky-600"
                          />
                        </div>
                        <div className="flex items-center gap-2 text-xs shrink-0">
                          <span className="text-slate-500 hidden sm:inline">Shelf:</span>
                          <select
                            value={settings.shelfStyle}
                            onChange={(e) =>
                              setSettings((s) => ({
                                ...s,
                                shelfStyle: e.target.value as ShelfStyle,
                              }))
                            }
                            aria-label="Shelf style"
                            className="border border-slate-300 rounded px-2 py-1 text-xs bg-white cursor-pointer"
                          >
                            {liveSpec.shelfStyles.map((sh) => (
                              <option key={sh} value={sh}>
                                {sh}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div
                        className="flex-1 overflow-auto p-5"
                        style={shelfBgStyle}
                      >
                        {filteredBooks.length === 0 ? (
                          <div className="h-full flex flex-col items-center justify-center text-center py-12 bg-white/80 rounded-lg border border-slate-200">
                            <p className="text-sm font-semibold text-slate-800">
                              No books match this filter
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                setShelfSearch('');
                                setShelfMode('All');
                              }}
                              className="mt-3 px-3 py-1.5 text-xs font-medium bg-sky-700 text-white rounded cursor-pointer"
                            >
                              Show All Books
                            </button>
                          </div>
                        ) : shelfGrid ? (
                          <div className="grid grid-cols-2 md:grid-cols-3 gap-x-5 gap-y-8">
                            {filteredBooks.map((book) => {
                              return (
                                <div
                                  key={book.id}
                                  className="p-2.5 flex flex-col gap-2 transition-transform hover:-translate-y-0.5"
                                  style={{
                                    background: activeShelfStyleColors.cardBg,
                                    color: activeShelfStyleColors.cardFg,
                                    border: activeShelfStyleColors.cardBorder,
                                    borderRadius: activeShelfStyleColors.cardRadius,
                                    boxShadow: activeShelfStyleColors.cardShadow,
                                  }}
                                >
                                  <button
                                    type="button"
                                    onClick={() => openBook(book)}
                                    className="text-left cursor-pointer"
                                  >
                                    <BookCoverArt book={book} />
                                  </button>
                                  <div className="min-w-0">
                                    <div className="text-xs font-semibold truncate">
                                      {book.title}
                                    </div>
                                    <div className="text-[11px] opacity-70 truncate">
                                      {book.format} · {book.progress}% · {book.lastRead}
                                    </div>
                                    <div className="h-1.5 bg-slate-400/30 rounded-full overflow-hidden mt-1.5">
                                      <div
                                        className="h-full bg-[#1f6f96]"
                                        style={{ width: `${book.progress}%` }}
                                      />
                                    </div>
                                  </div>
                                  <div className="flex items-center justify-between gap-1 pt-0.5">
                                    <button
                                      type="button"
                                      onClick={() => openBook(book)}
                                      className="flex-1 py-1 text-[11px] font-semibold rounded bg-[#1f6f96] text-white hover:bg-[#195c7d] cursor-pointer"
                                    >
                                      Read
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => toggleFavorite(book.id)}
                                      title="Favorite"
                                      className="p-1 rounded hover:bg-slate-400/20 cursor-pointer"
                                    >
                                      <Star
                                        className="w-3.5 h-3.5"
                                        fill={book.favorite ? '#eab308' : 'none'}
                                        stroke={book.favorite ? '#eab308' : 'currentColor'}
                                      />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (confirmRemoveId === book.id) {
                                          removeBook(book.id);
                                          setConfirmRemoveId(null);
                                        } else {
                                          setConfirmRemoveId(book.id);
                                          showToast(`Click again to remove “${book.title}”`);
                                        }
                                      }}
                                      title={confirmRemoveId === book.id ? 'Click again to confirm remove' : 'Remove'}
                                      className={`p-1 rounded cursor-pointer ${
                                        confirmRemoveId === book.id
                                          ? 'bg-red-600 text-white'
                                          : 'hover:bg-red-500/20'
                                      }`}
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="bg-white rounded-md border border-slate-200 divide-y divide-slate-200">
                            {filteredBooks.map((book) => (
                              <div
                                key={book.id}
                                className="flex items-center gap-3 px-3 py-2 hover:bg-slate-50"
                              >
                                <BookCoverArt book={book} compact />
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-semibold text-slate-900 truncate">
                                    {book.title}
                                  </div>
                                  <div className="text-[11px] text-slate-500 truncate">
                                    {book.author} · {book.format} · {book.sizeLabel} · {book.lastRead}
                                  </div>
                                </div>
                                <div className="text-xs font-mono tabular-nums text-slate-600 shrink-0">
                                  {book.progress}%
                                </div>
                                <button
                                  type="button"
                                  onClick={() => openBook(book)}
                                  className="px-3 py-1 text-xs font-semibold rounded bg-[#1f6f96] text-white hover:bg-[#195c7d] cursor-pointer"
                                >
                                  Read
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  {shelfMode === 'OPDS' && (
                    <div className="flex-1 overflow-auto p-6 bg-slate-50 space-y-4">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900">Net Library (OPDS Catalogs)</h3>
                        <p className="text-xs text-slate-600">Browse Standard Ebooks, Project Gutenberg, and Internet Archive OPDS feeds.</p>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-md divide-y divide-slate-200">
                        {OPDS_SAMPLE_CATALOG.map((entry) => (
                          <div key={entry.id} className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900 truncate">{entry.title}</div>
                              <div className="text-[11px] text-slate-500">
                                {entry.author} · {entry.catalog} · {entry.format} · {entry.size}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => showToast(`Preview: would download ${entry.title} (${entry.format})`)}
                              className="px-3 py-1 text-xs font-semibold bg-[#1f6f96] text-white rounded hover:bg-[#195c7d] cursor-pointer whitespace-nowrap"
                            >
                              Download
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {shelfMode === 'Cloud' && (
                    <div className="flex-1 overflow-auto p-6 bg-slate-50 space-y-4">
                      <h3 className="text-sm font-bold text-slate-900">
                        Cloud Sync (Google Drive, Dropbox, WebDAV PROPFIND) &amp; Android Moon+ (.po / .mrexpt)
                      </h3>
                      <div className="bg-white border border-slate-200 rounded-md p-4 space-y-3 text-xs">
                        <label className="block space-y-1">
                          <span className="font-medium text-slate-700">WebDAV Folder URL</span>
                          <input
                            type="text"
                            value={webdavUrl}
                            onChange={(e) => setWebdavUrl(e.target.value)}
                            className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono text-[11px]"
                          />
                        </label>
                        <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={syncPrompt}
                            onChange={(e) => setSyncPrompt(e.target.checked)}
                          />
                          Prompt sync on book open/close (Linux Keyring credentials)
                        </label>
                        <div className="flex flex-wrap gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => showToast('WebDAV PROPFIND runs against your configured Nextcloud/WebDAV server')}
                            className="px-3 py-1.5 bg-[#1f6f96] text-white rounded font-medium cursor-pointer"
                          >
                            Browse WebDAV Folder
                          </button>
                          <button
                            type="button"
                            onClick={() => showToast('Imports Moon+ Android .po / .mrexpt / .mrpro backups natively')}
                            className="px-3 py-1.5 border border-slate-300 bg-white rounded font-medium cursor-pointer"
                          >
                            Import .mrexpt / .mrpro
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {shelfMode === 'Stats' && (
                    <div className="flex-1 overflow-auto p-6 bg-slate-50 space-y-5">
                      <h3 className="text-sm font-bold text-slate-900">Reading Statistics (Sample Preview)</h3>
                      <div className="grid grid-cols-3 gap-4">
                        <div className="bg-white border border-slate-200 rounded-md p-4">
                          <div className="text-[11px] text-slate-500">Total Books</div>
                          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                            {books.length}
                          </div>
                        </div>
                        <div className="bg-white border border-slate-200 rounded-md p-4">
                          <div className="text-[11px] text-slate-500">Reading Time</div>
                          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                            {books.reduce((sum, b) => sum + b.readingMinutes, 0)}m
                          </div>
                        </div>
                        <div className="bg-white border border-slate-200 rounded-md p-4">
                          <div className="text-[11px] text-slate-500">Highlights &amp; Marks</div>
                          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                            {highlights.length + annotations.length}
                          </div>
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-md divide-y divide-slate-200 text-xs">
                        {books.map((b) => (
                          <div key={b.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
                            <span className="truncate font-medium text-slate-800">{b.title}</span>
                            <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                              <span className="text-slate-500">{b.readingMinutes}m</span>
                              <span className="w-10 text-right text-slate-900">{b.progress}%</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* READER VIEW */}
            {view === 'reader' && (
              <>
                {sidebarOpen && (
                  <aside className="w-64 bg-slate-50 border-r border-slate-300 flex flex-col shrink-0 min-h-0">
                    <div className="grid grid-cols-3 border-b border-slate-300 text-xs font-medium bg-white shrink-0">
                      {(
                        [
                          { id: 'toc', label: 'Contents' },
                          { id: 'bookmarks', label: `Marks (${bookBookmarks.length})` },
                          { id: 'notes', label: `Notes (${bookHighlights.length})` },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setSidebarTab(tab.id)}
                          className={`py-2 text-center border-b-2 cursor-pointer whitespace-nowrap ${
                            sidebarTab === tab.id
                              ? 'border-sky-700 text-sky-900 font-semibold'
                              : 'border-transparent text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex-1 overflow-auto p-2.5">
                      {sidebarTab === 'toc' && (
                        <TocBranch
                          items={activeToc}
                          currentPage={currentPage}
                          onJump={(p) => updateBookPage(p, true)}
                        />
                      )}
                      {sidebarTab === 'bookmarks' && (
                        <div className="space-y-1.5">
                          {bookBookmarks.length === 0 ? (
                            <p className="text-xs text-slate-500 p-2">
                              No bookmarks yet. Click the ribbon icon in the header bar.
                            </p>
                          ) : (
                            bookBookmarks.map((bm) => (
                              <button
                                key={bm.id}
                                type="button"
                                onClick={() => updateBookPage(bm.page, true)}
                                className="w-full text-left p-2 rounded bg-white border border-slate-200 hover:border-sky-400 cursor-pointer"
                              >
                                <div className="text-xs font-medium text-slate-800 truncate">
                                  {bm.label}
                                </div>
                                <div className="text-[10px] text-slate-500 font-mono mt-0.5 tabular-nums">
                                  p. {bm.page} · {bm.createdAt}
                                </div>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                      {sidebarTab === 'notes' && (
                        <div className="space-y-2">
                          {bookHighlights.length === 0 ? (
                            <p className="text-xs text-slate-500 p-2">
                              Select text inside a book to save a highlight or note.
                            </p>
                          ) : (
                            bookHighlights.map((hl) => (
                              <button
                                key={hl.id}
                                type="button"
                                onClick={() => updateBookPage(hl.page, true)}
                                className="w-full text-left p-2.5 rounded bg-white border border-slate-200 hover:border-sky-400 cursor-pointer"
                              >
                                <div className="flex items-center gap-1.5 mb-1 text-[10px] font-mono text-slate-500">
                                  <span
                                    className="w-2 h-2 rounded-full shrink-0"
                                    style={{
                                      backgroundColor:
                                        hl.color === 'yellow'
                                          ? '#facc15'
                                          : hl.color === 'green'
                                          ? '#4ade80'
                                          : hl.color === 'blue'
                                          ? '#38bdf8'
                                          : '#f472b6',
                                    }}
                                  />
                                  <StickyNote className="w-3 h-3" />
                                  <span>Page {hl.page}</span>
                                  {hl.style && hl.style !== 'highlight' && (
                                    <span className="ml-auto px-1 rounded bg-slate-100 text-slate-600">
                                      {hl.style === 'underline'
                                        ? 'U'
                                        : hl.style === 'wavy'
                                        ? '~'
                                        : 'S'}
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-slate-800 line-clamp-3">“{hl.quote}”</p>
                                {hl.note && (
                                  <p className="text-[11px] text-sky-800 mt-1 italic">{hl.note}</p>
                                )}
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  </aside>
                )}

                <div className="relative flex-1 flex min-w-0 min-h-0">
                  <ReaderViewport
                    book={activeBook}
                    page={currentPage}
                    settings={settings}
                    pdfZoom={pdfZoom}
                    pdfAutoCrop={pdfAutoCrop}
                    pdfReflow={pdfReflow}
                    pdfTool={pdfTool}
                    pdfColor={pdfColor}
                    pdfArticleCols={settings.pdfArticleCols}
                    pdfArticleColIdx={pdfArticleColIdx}
                    annotations={annotations}
                    onAddAnnotation={(ann) => setAnnotations((prev) => [...prev, ann])}
                    searchQuery={findQuery}
                    ttsActive={ttsActive && !ttsPaused}
                    ttsSentenceIdx={ttsSentenceIdx}
                    highlights={bookHighlights}
                    hasSelection={Boolean(selection || infoCard)}
                    onPrevPage={() => stepReader(-1)}
                    onNextPage={() => stepReader(1)}
                    onTapZone={dispatchTapZone}
                    showZoneGuide={showZoneGuide}
                    onToggleHud={() => {
                      if (selection || infoCard) {
                        dismissSelection(true);
                        return;
                      }
                      if (aaOpen) {
                        setAaOpen(false);
                        return;
                      }
                      setHudVisible((v) => !v);
                    }}
                    onInternalJump={(p) => {
                      updateBookPage(p, true);
                      showToast(`Jumped to page ${p} — tap ↩ Back to return`);
                    }}
                    onTextSelected={(sel) => {
                      if (!sel) {
                        setSelection(null);
                        setInfoCard(null);
                      } else {
                        setSelection(sel);
                        setInfoCard(null);
                      }
                      setNoteDraftOpen(false);
                      setNoteDraftText('');
                    }}
                    onToast={showToast}
                    themesList={liveSpec.themes}
                    fontsList={liveSpec.fonts}
                  />

                  {/* Android Moon+ Reader Cursor-Anchored Selection Popover (#moon-sel-popover live-synced) */}
                  {selection && (() => {
                    const popWidth = 352;
                    const halfW = popWidth / 2 + 8;
                    const clampedX = Math.max(
                      halfW,
                      Math.min(Math.max(halfW, selection.containerW - halfW), selection.x)
                    );
                    const arrowDx = Math.max(-152, Math.min(152, selection.x - clampedX));
                    const flipBelow = selection.yTop < (noteDraftOpen ? 162 : 108);
                    const anchorY = flipBelow ? selection.yBottom + 10 : selection.yTop - 10;

                    return (
                      <div
                        onMouseDown={(e) => e.stopPropagation()}
                        onMouseUp={(e) => e.stopPropagation()}
                        onClick={(e) => e.stopPropagation()}
                        className="absolute z-30 select-none"
                        style={{
                          width: `${popWidth}px`,
                          left: `${clampedX}px`,
                          top: `${anchorY}px`,
                          transform: flipBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
                          backgroundColor: liveSpec.css.selPopoverBg,
                          color: liveSpec.css.selPopoverFg,
                          border: liveSpec.css.selPopoverBorder,
                          borderRadius: liveSpec.css.selPopoverRadius,
                          boxShadow: liveSpec.css.selPopoverShadow,
                        }}
                      >
                        {/* Speech-bubble pointer arrow */}
                        <div
                          aria-hidden="true"
                          className="w-2.5 h-2.5 rotate-45 pointer-events-none absolute"
                          style={{
                            left: `calc(50% + ${arrowDx}px - 5px)`,
                            backgroundColor: liveSpec.css.selPopoverBg,
                            ...(flipBelow
                              ? { top: '-6px', borderLeft: liveSpec.css.selPopoverBorder, borderTop: liveSpec.css.selPopoverBorder }
                              : { bottom: '-6px', borderRight: liveSpec.css.selPopoverBorder, borderBottom: liveSpec.css.selPopoverBorder }),
                          }}
                        />

                        <div className="relative p-1.5 space-y-1">
                          {/* Row 1: Color Dots + Style + Copy + Note + Speak */}
                          <div className="flex items-center gap-1">
                            <div className="flex items-center gap-1.5 pr-1">
                              {(
                                [
                                  { id: 'yellow', hex: '#facc15', title: 'Yellow' },
                                  { id: 'green', hex: '#4ade80', title: 'Green' },
                                  { id: 'blue', hex: '#38bdf8', title: 'Blue' },
                                  { id: 'pink', hex: '#f472b6', title: 'Pink' },
                                ] as const
                              ).map((dot) => (
                                <button
                                  key={dot.id}
                                  type="button"
                                  title={`${dot.title} ${hlStyle}`}
                                  onClick={() => addHighlight(dot.id)}
                                  className="w-4 h-4 rounded-full border border-white/60 hover:scale-110 transition-transform cursor-pointer shrink-0"
                                  style={{ backgroundColor: dot.hex }}
                                />
                              ))}
                            </div>

                            <select
                              value={hlStyle}
                              onChange={(e) => setHlStyle(e.target.value as HighlightStyle)}
                              aria-label="Highlight style"
                              title="Style (Highlight / Underline / Wavy / Strike)"
                              className="h-6 px-1 text-[10px] font-semibold rounded bg-white/10 border border-white/15 text-inherit cursor-pointer focus:outline-none"
                            >
                              <option value="highlight" className="text-slate-900">HL</option>
                              <option value="underline" className="text-slate-900">U</option>
                              <option value="wavy" className="text-slate-900">~</option>
                              <option value="strike" className="text-slate-900">S</option>
                            </select>

                            <span className="h-4 w-px bg-white/15 mx-0.5 shrink-0" />

                            <button
                              type="button"
                              onClick={copySelectionToClipboard}
                              className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] rounded hover:bg-white/15 cursor-pointer whitespace-nowrap"
                              title="Copy selection"
                            >
                              <Copy className="w-3 h-3" />
                              Copy
                            </button>
                            <button
                              type="button"
                              onClick={() => setNoteDraftOpen((v) => !v)}
                              className={`inline-flex items-center gap-1 px-1.5 py-1 text-[11px] rounded cursor-pointer whitespace-nowrap ${
                                noteDraftOpen ? 'bg-sky-500/40' : 'hover:bg-white/15'
                              }`}
                              title="Add note"
                            >
                              <StickyNote className="w-3 h-3" />
                              Note
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setTtsActive(true);
                                setTtsPaused(false);
                                dismissSelection(true);
                                showToast('Reading selection aloud (TTS)');
                              }}
                              className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] rounded hover:bg-white/15 cursor-pointer whitespace-nowrap"
                              title="Speak from selection"
                            >
                              <Volume2 className="w-3 h-3" />
                              Speak
                            </button>
                          </div>

                          {/* Row 2: Dict + Translate + Ask AI + Quote + Close */}
                          <div className="flex items-center gap-1 pt-0.5 border-t border-white/10">
                            <button
                              type="button"
                              onClick={() => openInlineInfoCard('dict', selection)}
                              className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] rounded hover:bg-white/15 cursor-pointer whitespace-nowrap"
                            >
                              <BookOpen className="w-3 h-3" />
                              Dict
                            </button>
                            <button
                              type="button"
                              onClick={() => openInlineInfoCard('translate', selection)}
                              className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] rounded hover:bg-white/15 cursor-pointer whitespace-nowrap"
                            >
                              <Languages className="w-3 h-3" />
                              Translate
                            </button>
                            <button
                              type="button"
                              onClick={() => openInlineInfoCard('ai', selection)}
                              className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] rounded bg-sky-600/75 hover:bg-sky-600 cursor-pointer whitespace-nowrap"
                            >
                              <Sparkles className="w-3 h-3" />
                              AI
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                dismissSelection(true);
                                showToast('Quote card PNG ready in real desktop app');
                              }}
                              className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] rounded hover:bg-white/15 cursor-pointer whitespace-nowrap"
                            >
                              <Quote className="w-3 h-3" />
                              Quote
                            </button>
                            <button
                              type="button"
                              onClick={() => dismissSelection(true)}
                              className="ml-auto p-1 rounded opacity-75 hover:opacity-100 hover:bg-white/15 cursor-pointer"
                              title="Dismiss (Esc)"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {/* Optional Inline Note Editor */}
                          {noteDraftOpen && (
                            <div className="space-y-1.5 pt-1 border-t border-white/10">
                              <div className="flex items-center gap-1.5">
                                <span className="text-[10px] opacity-70">Color:</span>
                                {(
                                  [
                                    { id: 'yellow', hex: '#facc15' },
                                    { id: 'green', hex: '#4ade80' },
                                    { id: 'blue', hex: '#38bdf8' },
                                    { id: 'pink', hex: '#f472b6' },
                                  ] as const
                                ).map((dot) => (
                                  <button
                                    key={dot.id}
                                    type="button"
                                    aria-label={`Note color ${dot.id}`}
                                    onClick={() => setNoteColor(dot.id)}
                                    className={`w-3.5 h-3.5 rounded-full cursor-pointer ${
                                      noteColor === dot.id ? 'ring-2 ring-white scale-110' : 'opacity-70 hover:opacity-100'
                                    }`}
                                    style={{ backgroundColor: dot.hex }}
                                  />
                                ))}
                              </div>
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  autoFocus
                                  value={noteDraftText}
                                  onChange={(e) => setNoteDraftText(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      addHighlight(noteColor, noteDraftText);
                                    }
                                  }}
                                  placeholder="Write a quick margin note…"
                                  className="flex-1 min-w-0 px-2 py-1 text-[11px] rounded bg-black/25 border border-white/20 text-white placeholder:text-white/50 focus:outline-none focus:border-sky-400"
                                />
                                <button
                                  type="button"
                                  onClick={() => addHighlight(noteColor, noteDraftText)}
                                  className="px-2 py-1 text-[11px] font-semibold rounded bg-amber-400 text-slate-900 hover:bg-amber-300 cursor-pointer shrink-0"
                                >
                                  Save
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Floating Inline Dict / Translate / AI Bubble (#moon-info-popover live-synced) */}
                  {infoCard && (() => {
                    const cardW = 304;
                    const halfW = cardW / 2 + 10;
                    const clampedX = Math.max(
                      halfW,
                      Math.min(Math.max(halfW, infoCard.containerW - halfW), infoCard.x)
                    );
                    const flipAbove = infoCard.yBottom > infoCard.containerH - 190;
                    const anchorY = flipAbove ? infoCard.yTop - 10 : infoCard.yBottom + 10;
                    const arrowDx = Math.max(-128, Math.min(128, infoCard.x - clampedX));
                    return (
                      <div
                        onMouseDown={(e) => e.stopPropagation()}
                        onMouseUp={(e) => e.stopPropagation()}
                        onClick={(e) => e.stopPropagation()}
                        className="absolute z-30 select-text"
                        style={{
                          width: `${cardW}px`,
                          left: `${clampedX}px`,
                          top: `${anchorY}px`,
                          transform: flipAbove ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
                          backgroundColor: liveSpec.css.infoPopoverBg,
                          color: liveSpec.css.infoPopoverFg,
                          border: liveSpec.css.infoPopoverBorder,
                          borderRadius: liveSpec.css.infoPopoverRadius,
                          boxShadow: liveSpec.css.infoPopoverShadow,
                        }}
                      >
                        <div
                          aria-hidden="true"
                          className="w-2.5 h-2.5 rotate-45 pointer-events-none absolute"
                          style={{
                            left: `calc(50% + ${arrowDx}px - 5px)`,
                            backgroundColor: liveSpec.css.infoPopoverBg,
                            ...(flipAbove
                              ? { bottom: '-6px', borderRight: liveSpec.css.infoPopoverBorder, borderBottom: liveSpec.css.infoPopoverBorder }
                              : { top: '-6px', borderLeft: liveSpec.css.infoPopoverBorder, borderTop: liveSpec.css.infoPopoverBorder }),
                          }}
                        />
                        <div className="p-2.5 space-y-2 text-[11px]">
                          <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-1.5">
                            <span className="font-semibold truncate">{infoCard.title}</span>
                            <button
                              type="button"
                              onClick={() => setInfoCard(null)}
                              className="p-0.5 rounded opacity-75 hover:opacity-100 hover:bg-white/15 cursor-pointer shrink-0"
                              title="Close (Esc)"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <p className="leading-relaxed opacity-90">{infoCard.body}</p>
                          {infoCard.showAiCfg && (
                            <div className="pt-0.5 flex justify-end">
                              <button
                                type="button"
                                onClick={() => {
                                  setModalSubject(infoCard.subject ?? null);
                                  setInfoCard(null);
                                  setActiveModal('ai');
                                }}
                                className="px-2 py-1 rounded bg-white/12 hover:bg-white/20 font-medium cursor-pointer"
                              >
                                Configure AI APIs…
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </>
            )}

            {/* Aa Options Popover (exact GTK3 visual options controls) */}
            {aaOpen && (
              <div className="absolute top-2 right-2 z-30 w-80 max-h-[calc(100%-16px)] overflow-auto bg-white text-slate-800 border border-slate-300 rounded-lg shadow-2xl p-4 space-y-3.5 text-xs">
                <div className="flex items-center justify-between border-b border-slate-200 pb-2 gap-2">
                  <span className="font-bold text-slate-900">Aa Visual Options</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSettings(liveSpec.defaultSettings);
                        setShelfGrid(liveSpec.defaultShelfGrid);
                        showToast('Reset preview to current app source defaults');
                      }}
                      className="text-[10px] font-medium px-1.5 py-0.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-100 cursor-pointer whitespace-nowrap"
                    >
                      App defaults
                    </button>
                    <button
                      type="button"
                      onClick={() => setAaOpen(false)}
                      className="p-0.5 text-slate-500 hover:text-slate-900 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-700">
                    {liveSpec.themes.length} Reading Themes
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {liveSpec.themes.map((t) => {
                      const active = settings.theme === t.name;
                      return (
                        <button
                          key={t.name}
                          type="button"
                          onClick={() => setSettings((s) => ({ ...s, theme: t.name }))}
                          className={`px-1.5 py-1.5 rounded border text-[10px] font-medium truncate cursor-pointer ${
                            active ? 'ring-2 ring-sky-600 border-sky-600' : 'border-slate-300'
                          }`}
                          style={{
                            backgroundColor: `rgb(${t.bg[0]}, ${t.bg[1]}, ${t.bg[2]})`,
                            color: `rgb(${t.fg[0]}, ${t.fg[1]}, ${t.fg[2]})`,
                          }}
                        >
                          {t.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {settings.theme === 'Custom' && (
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex items-center justify-between border border-slate-200 rounded px-2 py-1">
                      <span>BG</span>
                      <input
                        type="color"
                        value={settings.customBgHex}
                        onChange={(e) => setSettings((s) => ({ ...s, customBgHex: e.target.value }))}
                      />
                    </label>
                    <label className="flex items-center justify-between border border-slate-200 rounded px-2 py-1">
                      <span>Text</span>
                      <input
                        type="color"
                        value={settings.customFgHex}
                        onChange={(e) => setSettings((s) => ({ ...s, customFgHex: e.target.value }))}
                      />
                    </label>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Page Texture</span>
                    <select
                      value={settings.bgTexture}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, bgTexture: e.target.value as PageTexture }))
                      }
                      className="w-full border border-slate-300 rounded px-2 py-1 bg-white"
                    >
                      {liveSpec.textures.map((tx) => (
                        <option key={tx} value={tx}>
                          {tx}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Font Family</span>
                    <select
                      value={settings.fontFamily}
                      onChange={(e) => setSettings((s) => ({ ...s, fontFamily: e.target.value }))}
                      className="w-full border border-slate-300 rounded px-2 py-1 bg-white"
                    >
                      {liveSpec.fonts.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="space-y-2">
                  <label className="block">
                    <div className="flex justify-between font-mono text-[11px]">
                      <span>Font Size</span>
                      <span className="tabular-nums">{settings.fontSize}px</span>
                    </div>
                    <input
                      type="range"
                      min={13}
                      max={28}
                      value={settings.fontSize}
                      onChange={(e) => setSettings((s) => ({ ...s, fontSize: Number(e.target.value) }))}
                      className="w-full accent-sky-700"
                    />
                  </label>
                  <label className="block">
                    <div className="flex justify-between font-mono text-[11px]">
                      <span>Line Spacing</span>
                      <span className="tabular-nums">{settings.lineHeight.toFixed(2)}×</span>
                    </div>
                    <input
                      type="range"
                      min={1.25}
                      max={2.15}
                      step={0.05}
                      value={settings.lineHeight}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, lineHeight: Number(e.target.value) }))
                      }
                      className="w-full accent-sky-700"
                    />
                  </label>
                  <label className="block">
                    <div className="flex justify-between font-mono text-[11px]">
                      <span>Blue Light Filter</span>
                      <span className="tabular-nums">{settings.blueLightFilter}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={60}
                      value={settings.blueLightFilter}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, blueLightFilter: Number(e.target.value) }))
                      }
                      className="w-full accent-amber-600"
                    />
                  </label>
                  <label className="block">
                    <div className="flex justify-between font-mono text-[11px]">
                      <span>Brightness</span>
                      <span className="tabular-nums">{settings.brightness}%</span>
                    </div>
                    <input
                      type="range"
                      min={45}
                      max={100}
                      value={settings.brightness}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, brightness: Number(e.target.value) }))
                      }
                      className="w-full accent-sky-700"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Align</span>
                    <select
                      value={settings.textAlign}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, textAlign: e.target.value as TextAlignMode }))
                      }
                      className="w-full border border-slate-300 rounded px-2 py-1 bg-white"
                    >
                      <option value="justify">Justify</option>
                      <option value="left">Left</option>
                      <option value="center">Center</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Page Flip</span>
                    <select
                      value={settings.animation}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, animation: e.target.value as PageAnimation }))
                      }
                      className="w-full border border-slate-300 rounded px-2 py-1 bg-white"
                    >
                      {liveSpec.animations.map((anim) => (
                        <option key={anim} value={anim}>
                          {anim}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 pt-1 border-t border-slate-200">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.paginated}
                      onChange={(e) => setSettings((s) => ({ ...s, paginated: e.target.checked }))}
                    />
                    Paginated Flip
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.dualPageSpread}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, dualPageSpread: e.target.checked }))
                      }
                    />
                    Dual-Page Spread
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.dropCaps}
                      onChange={(e) => setSettings((s) => ({ ...s, dropCaps: e.target.checked }))}
                    />
                    Drop-Caps
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.readingRuler}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, readingRuler: e.target.checked }))
                      }
                    />
                    Reading Ruler
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer col-span-2">
                    <input
                      type="checkbox"
                      checked={settings.pdfDehyphenate}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, pdfDehyphenate: e.target.checked }))
                      }
                    />
                    De-hyphenate PDF Line Ends (Reflow)
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer col-span-2">
                    <input
                      type="checkbox"
                      checked={settings.enableTranslate}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, enableTranslate: e.target.checked }))
                      }
                    />
                    Online Translate (opt-in · translate.googleapis.com)
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer col-span-2">
                    <input
                      type="checkbox"
                      checked={settings.enableAi}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, enableAi: e.target.checked }))
                      }
                    />
                    AI Dictionary (opt-in · HTTPS + libsecret keyring only)
                  </label>
                </div>

                {/* Customizable 9-Zone Tap Action Map */}
                <div className="pt-2 border-t border-slate-200 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-700">9-Zone Tap Map</span>
                    <div className="flex items-center gap-2">
                      <label className="inline-flex items-center gap-1 text-[10px] text-slate-600 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={showZoneGuide}
                          onChange={(e) => setShowZoneGuide(e.target.checked)}
                        />
                        Show grid
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setSettings((s) => ({ ...s, tapZones: [...DEFAULT_TAP_ZONES] }));
                          showToast('Tap zones reset to default');
                        }}
                        className="text-[10px] px-1.5 py-0.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-100 cursor-pointer"
                      >
                        Reset
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {TAP_ZONE_LABELS.map((zoneLabel, idx) => (
                      <div key={zoneLabel} className="space-y-0.5">
                        <span className="block text-[9px] text-slate-500 truncate">{zoneLabel}</span>
                        <select
                          aria-label={`Tap zone ${zoneLabel}`}
                          value={settings.tapZones[idx] ?? 'toggle_hud'}
                          onChange={(e) => {
                            const val = e.target.value as TapZoneAction;
                            setSettings((s) => {
                              const next = [...s.tapZones];
                              next[idx] = val;
                              return { ...s, tapZones: next };
                            });
                          }}
                          className="w-full text-[10px] border border-slate-300 rounded px-1 py-0.5 bg-white cursor-pointer"
                        >
                          {TAP_ZONE_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.short}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Floating Toast Pill (#moon-toast live-synced, top-center overlay) */}
            {toastMsg && (
              <div
                className="absolute top-3.5 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-3.5 py-1.5 rounded-lg text-xs shadow-lg whitespace-nowrap"
                style={{
                  backgroundColor: liveSpec.css.toastBg,
                  color: liveSpec.css.toastFg,
                  border: liveSpec.css.toastBorder,
                }}
              >
                {toastMsg}
              </div>
            )}

            {/* Moon+ Style Floating Bottom Quick-Action Dock (#moon-bottom-dock live-synced overlay) */}
            {view === 'reader' && hudVisible && (
              <div
                className="absolute left-4 right-4 bottom-2.5 z-20 px-3 py-2 space-y-1.5 select-none"
                style={{
                  backgroundColor: liveSpec.css.dockBg,
                  color: liveSpec.css.dockFg,
                  border: liveSpec.css.dockBorder,
                  borderRadius: liveSpec.css.dockRadius,
                  boxShadow: liveSpec.css.dockShadow,
                }}
              >
              <div className="flex items-center gap-2">
                {undoJumpPage !== null && (
                  <button
                    type="button"
                    onClick={() => {
                      const backTo = undoJumpPage;
                      setUndoJumpPage(null);
                      updateBookPage(backTo);
                      showToast(`Returned to page ${backTo}`);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded hover:brightness-110 whitespace-nowrap shrink-0 cursor-pointer"
                    style={{
                      backgroundColor: liveSpec.css.undoJumpBg,
                      color: liveSpec.css.undoJumpFg,
                    }}
                  >
                    <Undo2 className="w-3 h-3" />
                    p.{undoJumpPage}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => updateBookPage(1, true)}
                  className="px-1.5 py-0.5 text-xs rounded hover:brightness-110 cursor-pointer"
                  style={{
                    backgroundColor: liveSpec.css.dockButtonBg,
                    color: liveSpec.css.dockButtonFg,
                  }}
                  title="First page"
                >
                  ⏮
                </button>
                <input
                  type="range"
                  min={1}
                  max={activeBook.totalPages}
                  value={currentPage}
                  onChange={(e) => updateBookPage(Number(e.target.value))}
                  aria-label="Page scrubber"
                  className="flex-1 accent-sky-500 cursor-pointer"
                />
                <span className="text-[11px] font-mono tabular-nums text-slate-300 w-10 text-right">
                  {currentPage}/{activeBook.totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => updateBookPage(activeBook.totalPages, true)}
                  className="px-1.5 py-0.5 text-xs rounded hover:brightness-110 cursor-pointer"
                  style={{
                    backgroundColor: liveSpec.css.dockButtonBg,
                    color: liveSpec.css.dockButtonFg,
                  }}
                  title="Last page"
                >
                  ⏭
                </button>
              </div>

              <div className="flex items-center justify-between gap-1 flex-wrap">
                <div className="flex items-center gap-1 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setView('shelf')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded hover:brightness-110 whitespace-nowrap cursor-pointer"
                    style={{
                      backgroundColor: liveSpec.css.dockButtonBg,
                      color: liveSpec.css.dockButtonFg,
                    }}
                  >
                    {liveSpec.dockLabels.backShelf}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSidebarOpen((o) => !o)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded hover:brightness-110 whitespace-nowrap cursor-pointer"
                    style={{
                      backgroundColor: liveSpec.css.dockButtonBg,
                      color: liveSpec.css.dockButtonFg,
                    }}
                  >
                    {liveSpec.dockLabels.toc}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAaOpen((o) => !o)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded hover:brightness-110 whitespace-nowrap cursor-pointer"
                    style={{
                      backgroundColor: liveSpec.css.dockButtonBg,
                      color: liveSpec.css.dockButtonFg,
                    }}
                  >
                    <Type className="w-3 h-3" />
                    {liveSpec.dockLabels.aa}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSettings((s) => ({ ...s, paginated: !s.paginated }));
                      showToast(settings.paginated ? 'Continuous Scroll Mode' : 'Paginated Flip Mode');
                    }}
                    className="px-2.5 py-1 text-[11px] font-medium rounded hover:brightness-110 whitespace-nowrap cursor-pointer"
                    style={{
                      backgroundColor: liveSpec.css.dockButtonBg,
                      color: liveSpec.css.dockButtonFg,
                    }}
                  >
                    {settings.paginated ? liveSpec.dockLabels.mode : '↕ Scroll'}
                  </button>
                  <button
                    type="button"
                    onClick={toggleDayNight}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded hover:brightness-110 whitespace-nowrap cursor-pointer"
                    style={{
                      backgroundColor: liveSpec.css.dockButtonBg,
                      color: liveSpec.css.dockButtonFg,
                    }}
                  >
                    {theme.isNight ? <Sun className="w-3 h-3" /> : <Moon className="w-3 h-3" />}
                    {theme.isNight ? 'Day' : liveSpec.dockLabels.night.replace(/^☾\s*/, '')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAutoScroll((a) => !a);
                      showToast(!autoScroll ? 'Auto-turn started (4.5s interval)' : 'Auto-turn stopped');
                    }}
                    className="px-2.5 py-1 text-[11px] font-medium rounded hover:brightness-110 whitespace-nowrap cursor-pointer"
                    style={{
                      backgroundColor: autoScroll ? liveSpec.css.undoJumpBg : liveSpec.css.dockButtonBg,
                      color: autoScroll ? liveSpec.css.undoJumpFg : liveSpec.css.dockButtonFg,
                    }}
                  >
                    {liveSpec.dockLabels.autoScroll}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTtsActive((v) => !v);
                      setTtsPaused(false);
                      showToast(!ttsActive ? 'TTS read-aloud highlighting started' : 'TTS stopped');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded hover:brightness-110 whitespace-nowrap cursor-pointer"
                    style={{
                      backgroundColor: ttsActive ? '#047857' : liveSpec.css.dockButtonBg,
                      color: ttsActive ? '#ffffff' : liveSpec.css.dockButtonFg,
                    }}
                  >
                    <Volume2 className="w-3 h-3" />
                    {liveSpec.dockLabels.tts.replace(/^♪\s*/, '')}
                  </button>
                  {ttsActive && (
                    <button
                      type="button"
                      onClick={() => setTtsPaused((p) => !p)}
                      className="p-1 rounded hover:brightness-110 cursor-pointer"
                      style={{
                        backgroundColor: liveSpec.css.dockButtonBg,
                        color: liveSpec.css.dockButtonFg,
                      }}
                      title={ttsPaused ? 'Resume TTS' : 'Pause TTS'}
                    >
                      {ttsPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => updateBookPage(currentPage - 1)}
                    className="p-1 rounded hover:brightness-110 cursor-pointer"
                    style={{
                      backgroundColor: liveSpec.css.dockButtonBg,
                      color: liveSpec.css.dockButtonFg,
                    }}
                    title="Previous page"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => updateBookPage(currentPage + 1)}
                    className="p-1 rounded hover:brightness-110 cursor-pointer"
                    style={{
                      backgroundColor: liveSpec.css.dockButtonBg,
                      color: liveSpec.css.dockButtonFg,
                    }}
                    title="Next page"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
            )}
          </div>

          {/* Quiet Mini Status Bar (#moon-status-bar matching active reading theme!) */}
          {view === 'reader' && liveSpec.showStatusBar && (
            <div
              className="px-3 py-1 flex items-center justify-between gap-4 text-[11px] shrink-0 border-t transition-colors"
              style={{
                backgroundColor: theme.bg,
                color: theme.fg,
                borderColor: theme.isNight
                  ? 'rgba(255,255,255,0.12)'
                  : 'rgba(15,23,42,0.12)',
              }}
            >
              <div className="flex items-center gap-2 min-w-0 truncate opacity-85">
                {settings.showTitleInStatus && <span className="truncate">{activeBook.title}</span>}
                <span className="opacity-45">·</span>
                <span className="font-mono tabular-nums">
                  p.{currentPage}/{activeBook.totalPages}
                </span>
                {settings.showPercentInStatus && (
                  <>
                    <span className="opacity-45">·</span>
                    <span className="font-mono tabular-nums">{progressPct}%</span>
                  </>
                )}
                {settings.showEtaInStatus && (
                  <>
                    <span className="opacity-45">·</span>
                    <span className="tabular-nums">~{etaMinutes}m left</span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums opacity-85">
                {settings.showBatteryInStatus && <span>88%</span>}
                {settings.showClockInStatus && <span>{clockText}</span>}
              </div>
            </div>
          )}

          {/* Modal Previews (Wi-Fi Transfer / Rules / AI Dictionary) */}
          {activeModal && (
            <div className="absolute inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4">
              <div className="bg-white rounded-lg border border-slate-300 shadow-2xl w-full max-w-md overflow-hidden">
                <div className="px-4 py-2.5 bg-[#1f6f96] text-white flex items-center justify-between">
                  <span className="text-xs font-bold">
                    {activeModal === 'wifi'
                      ? 'Wi-Fi HTTP Book Transfer'
                      : activeModal === 'rules'
                      ? 'Auto-Tag & Shelf Rules'
                      : 'StarDict & Multi-API AI Dictionary'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveModal(null);
                      setModalSubject(null);
                    }}
                    className="p-0.5 hover:bg-white/15 rounded cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="p-4 text-xs text-slate-700 space-y-3">
                  {activeModal === 'wifi' && (
                    <>
                      <p>
                        When installed on Linux Mint, this starts a local LAN server so phones and tablets can upload ebooks directly to your shelf:
                      </p>
                      <div className="p-2.5 rounded bg-slate-100 border border-slate-200 font-mono text-[11px] text-slate-900">
                        http://192.168.1.42:8844
                      </div>
                      <p className="text-slate-500">Preview only — no server port is opened in this browser tab.</p>
                    </>
                  )}
                  {activeModal === 'rules' && (
                    <p>
                      Configure regex rules to auto-assign tags, move imported books into shelf collections, or apply default themes per format (e.g., Night theme for PDFs).
                    </p>
                  )}
                  {activeModal === 'ai' && (
                    <div className="space-y-2.5">
                      {modalSubject && (
                        <div className="p-2.5 rounded bg-slate-100 border border-slate-200 text-slate-900">
                          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                            Selected text
                          </div>
                          <p className="font-medium line-clamp-3">“{modalSubject}”</p>
                        </div>
                      )}
                      <p>
                        Supports offline StarDict dictionaries plus optional user-supplied OpenAI, Gemini, or local Ollama endpoints stored safely in the Linux Mint keyring.
                      </p>
                    </div>
                  )}
                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveModal(null);
                        setModalSubject(null);
                      }}
                      className="px-3 py-1.5 rounded bg-[#1f6f96] text-white font-semibold cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Optional Linux Mint Cinnamon Bottom Panel */}
        {showDesktopFrame && (
          <div className="absolute inset-x-0 bottom-0 h-10 px-3 bg-[#1c2124]/95 border-t border-white/10 text-slate-200 flex items-center justify-between text-xs select-none">
            <div className="flex items-center gap-2">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#69b53f]/20 text-[#9de077] font-semibold">
                <span className="w-2.5 h-2.5 rounded-full bg-[#69b53f]" />
                Menu
              </div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-white/12 border-b-2 border-[#69b53f]">
                {iconUrl ? (
                  <img src={iconUrl} alt="" className="w-4 h-4 rounded-sm object-contain" />
                ) : (
                  <BookOpen className="w-3.5 h-3.5 text-sky-300" />
                )}
                <span>{liveSpec.desktopName}</span>
              </div>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums opacity-85">
              <span>Mint 22</span>
              <span>{clockText}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
