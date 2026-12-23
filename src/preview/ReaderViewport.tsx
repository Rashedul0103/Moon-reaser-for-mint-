import React, { useEffect, useRef, useState } from 'react';
import {
  FONT_OPTIONS,
  PDF_PAGES,
  REFLOW_PAGES,
  TAP_ZONE_OPTIONS,
  getTextureBackgroundImage,
  resolveThemeColors,
  type HighlightItem,
  type PdfTool,
  type PreviewBook,
  type PreviewSettings,
  type PreviewTheme,
} from './previewData';

export interface SelectionAnchor {
  text: string;
  x: number; // midpoint X relative to overlay container
  yTop: number; // top Y relative to overlay container
  yBottom: number; // bottom Y relative to overlay container
  containerW: number;
  containerH: number;
}

export interface StrokeAnnotation {
  id: string;
  page: number;
  tool: PdfTool;
  color: string;
  points: Array<{ x: number; y: number }>;
  noteText?: string;
}

interface ReaderViewportProps {
  book: PreviewBook;
  page: number;
  settings: PreviewSettings;
  pdfZoom: number;
  pdfAutoCrop: boolean;
  pdfReflow: boolean;
  pdfTool: PdfTool;
  pdfColor: string;
  pdfArticleCols?: 0 | 2 | 3;
  pdfArticleColIdx?: number;
  annotations: StrokeAnnotation[];
  onAddAnnotation: (ann: StrokeAnnotation) => void;
  searchQuery: string;
  ttsActive: boolean;
  ttsSentenceIdx: number;
  onPrevPage: () => void;
  onNextPage: () => void;
  onToggleHud: () => void;
  onTapZone?: (zone: number) => void;
  showZoneGuide?: boolean;
  onInternalJump: (targetPage: number) => void;
  onTextSelected: (sel: SelectionAnchor | null) => void;
  onToast: (msg: string) => void;
  highlights?: HighlightItem[];
  hasSelection?: boolean;
  themesList?: PreviewTheme[];
  fontsList?: Array<{ id: string; label: string; css: string }>;
}

const HL_BG: Record<HighlightItem['color'], string> = {
  yellow: 'rgba(250, 204, 21, 0.42)',
  green: 'rgba(74, 222, 128, 0.36)',
  blue: 'rgba(56, 189, 248, 0.36)',
  pink: 'rgba(244, 114, 182, 0.36)',
};
const HL_LINE: Record<HighlightItem['color'], string> = {
  yellow: '#eab308',
  green: '#16a34a',
  blue: '#0284c7',
  pink: '#db2777',
};

function renderAnnotatedText(
  text: string,
  query: string,
  pageHighlights: HighlightItem[]
): React.ReactNode {
  // Apply saved highlights first as clean non-overlapping spans, then search term highlight inside plain segments
  if (pageHighlights.length === 0) {
    return highlightMatches(text, query);
  }
  const lower = text.toLowerCase();
  const ranges: Array<{ start: number; end: number; hl: HighlightItem }> = [];
  for (const hl of pageHighlights) {
    const q = hl.quote.trim().toLowerCase();
    if (q.length < 2) continue;
    const idx = lower.indexOf(q);
    if (idx !== -1) {
      ranges.push({ start: idx, end: idx + q.length, hl });
    }
  }
  if (ranges.length === 0) {
    return highlightMatches(text, query);
  }
  ranges.sort((a, b) => a.start - b.start);
  const out: React.ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i++) {
    const { start, end, hl } = ranges[i];
    if (start < cursor) continue;
    if (start > cursor) {
      out.push(<React.Fragment key={`t-${cursor}`}>{highlightMatches(text.slice(cursor, start), query)}</React.Fragment>);
    }
    const styleKind = hl.style ?? 'highlight';
    const segStyle: React.CSSProperties =
      styleKind === 'underline'
        ? { textDecoration: `underline 2px ${HL_LINE[hl.color]}`, textUnderlineOffset: '3px' }
        : styleKind === 'wavy'
        ? { textDecoration: `underline wavy 1.5px ${HL_LINE[hl.color]}`, textUnderlineOffset: '3px' }
        : styleKind === 'strike'
        ? { textDecoration: `line-through 2px ${HL_LINE[hl.color]}` }
        : { backgroundColor: HL_BG[hl.color], borderRadius: '3px', padding: '0 1px' };
    out.push(
      <mark
        key={`hl-${hl.id}-${start}`}
        style={segStyle}
        className={styleKind === 'highlight' ? 'text-inherit' : 'text-inherit bg-transparent'}
      >
        {highlightMatches(text.slice(start, end), query)}
      </mark>
    );
    cursor = end;
  }
  if (cursor < text.length) {
    out.push(<React.Fragment key={`t-end`}>{highlightMatches(text.slice(cursor), query)}</React.Fragment>);
  }
  return out;
}

function highlightMatches(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(regex);
  return parts.map((part, i) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark key={i} className="bg-amber-300/85 text-slate-900 rounded-sm px-0.5">
        {part}
      </mark>
    ) : (
      part
    )
  );
}

function CbzComicPanel({ page, title }: { page: number; title: string }) {
  const palettes = [
    { sky: '#1e3a5f', horizon: '#f59e0b', hill: '#0f172a', accent: '#38bdf8' },
    { sky: '#312e81', horizon: '#fb7185', hill: '#111827', accent: '#fde047' },
    { sky: '#164e63', horizon: '#67e8f9', hill: '#0c2431', accent: '#f97316' },
    { sky: '#27272a', horizon: '#d97706', hill: '#09090b', accent: '#a7f3d0' },
  ];
  const p = palettes[(page - 1) % palettes.length];
  const captions = [
    'PANEL 01 · Low tide along the outer jetty. The harbor bell rings twice.',
    'PANEL 02 · A brass lantern blinks from the upper signal tower.',
    'PANEL 03 · Stepping aboard the night launch before the fog closes in.',
    'PANEL 04 · Dawn breaks over the northern breakwater — end of issue.',
  ];
  return (
    <svg
      viewBox="0 0 640 820"
      className="w-full h-auto block rounded shadow-xl border border-black/30 bg-neutral-950"
      role="img"
      aria-label={`${title} page ${page}`}
    >
      <rect x="0" y="0" width="640" height="820" fill="#0f172a" />
      {/* Top wide panel */}
      <rect x="24" y="24" width="592" height="290" fill={p.sky} stroke="#f8fafc" strokeWidth="4" />
      <rect x="24" y="210" width="592" height="104" fill={p.horizon} opacity="0.65" />
      <circle cx="485" cy="130" r="46" fill={p.accent} opacity="0.9" />
      <path d="M24 255 Q180 185 330 245 T616 235 L616 314 L24 314 Z" fill={p.hill} />
      <rect x="115" y="160" width="22" height="98" fill="#f8fafc" />
      <polygon points="108,160 126,132 144,160" fill="#dc2626" />
      <rect x="120" y="146" width="12" height="12" fill={p.accent} />
      {/* Speech caption box */}
      <rect x="44" y="42" width="320" height="44" fill="#fef3c7" stroke="#0f172a" strokeWidth="2.5" />
      <text x="58" y="69" fill="#0f172a" fontSize="14" fontWeight="700" fontFamily="Plus Jakarta Sans, sans-serif">
        {`HARBOR CHRONICLES · PAGE ${page}`}
      </text>

      {/* Middle split panels */}
      <rect x="24" y="334" width="286" height="240" fill={p.hill} stroke="#f8fafc" strokeWidth="4" />
      <circle cx="167" cy="442" r="56" fill={p.sky} stroke={p.accent} strokeWidth="3" />
      <path d="M128 456 Q167 410 206 456" stroke="#f8fafc" strokeWidth="5" fill="none" />
      <circle cx="167" cy="446" r="10" fill={p.accent} />
      <text x="40" y="366" fill="#e2e8f0" fontSize="13" fontWeight="600" fontFamily="JetBrains Mono, monospace">
        {`FIG. ${page}.A — SIGNAL`}
      </text>

      <rect x="330" y="334" width="286" height="240" fill={p.sky} stroke="#f8fafc" strokeWidth="4" />
      <line x1="330" y1="470" x2="616" y2="470" stroke={p.accent} strokeWidth="3" opacity="0.8" />
      <polygon points="390,470 465,412 525,470" fill={p.hill} />
      <rect x="425" y="445" width="60" height="25" fill="#f8fafc" opacity="0.85" />
      <path d="M350 515 Q470 495 595 520" stroke="#f8fafc" strokeWidth="3" fill="none" opacity="0.6" />
      <text x="348" y="366" fill="#f8fafc" fontSize="13" fontWeight="600" fontFamily="JetBrains Mono, monospace">
        {`04:1${page} HRS`}
      </text>

      {/* Bottom full panel */}
      <rect x="24" y="594" width="592" height="170" fill={p.hill} stroke="#f8fafc" strokeWidth="4" />
      <path d="M24 700 L180 650 L360 708 L520 644 L616 690 L616 764 L24 764 Z" fill={p.sky} opacity="0.65" />
      <rect x="44" y="618" width="552" height="40" rx="2" fill="#f8fafc" stroke="#0f172a" strokeWidth="2" />
      <text x="60" y="644" fill="#0f172a" fontSize="14" fontWeight="600" fontFamily="Plus Jakarta Sans, sans-serif">
        {captions[(page - 1) % captions.length]}
      </text>
      <text x="320" y="798" textAnchor="middle" fill="#94a3b8" fontSize="12" fontFamily="JetBrains Mono, monospace">
        {`${page} / 4 · NATIVE IMAGE VIEW (CBZ)`}
      </text>
    </svg>
  );
}

export const ReaderViewport: React.FC<ReaderViewportProps> = ({
  book,
  page,
  settings,
  pdfZoom,
  pdfAutoCrop,
  pdfReflow,
  pdfTool,
  pdfColor,
  pdfArticleCols = 0,
  pdfArticleColIdx = 0,
  annotations,
  onAddAnnotation,
  searchQuery,
  ttsActive,
  ttsSentenceIdx,
  onPrevPage,
  onNextPage,
  onToggleHud,
  onTapZone,
  showZoneGuide = false,
  onInternalJump,
  onTextSelected,
  onToast,
  highlights = [],
  hasSelection = false,
  themesList,
  fontsList,
}) => {
  const theme = resolveThemeColors(settings, themesList);
  const availableFonts = fontsList && fontsList.length > 0 ? fontsList : FONT_OPTIONS;
  const fontObj = availableFonts.find((f) => f.id === settings.fontFamily) ?? availableFonts[0];
  const textureBg = getTextureBackgroundImage(settings.bgTexture, settings.textureOpacity);
  const pageHighlights = highlights.filter((h) => h.page === page);
  const [rulerY, setRulerY] = useState(210);
  const [transitionKey, setTransitionKey] = useState(page);
  const [animClass, setAnimClass] = useState('');
  const [draftPoints, setDraftPoints] = useState<Array<{ x: number; y: number }>>([]);
  const drawingRef = useRef(false);
  const justSelectedRef = useRef(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (page === transitionKey) return;
    if (settings.animation === 'Fade') {
      setAnimClass('opacity-40');
      const t = setTimeout(() => {
        setTransitionKey(page);
        setAnimClass('opacity-100');
      }, 90);
      return () => clearTimeout(t);
    }
    if (settings.animation === 'Slide') {
      const dir = page > transitionKey ? 'translate-x-4 opacity-50' : '-translate-x-4 opacity-50';
      setAnimClass(dir);
      const t = setTimeout(() => {
        setTransitionKey(page);
        setAnimClass('translate-x-0 opacity-100');
      }, 90);
      return () => clearTimeout(t);
    }
    setTransitionKey(page);
  }, [page, settings.animation, transitionKey]);

  const emitBrowserSelection = () => {
    const sel = window.getSelection();
    const txt = sel?.toString().trim() ?? '';
    const host = scrollWrapRef.current;
    if (!txt || !sel || sel.rangeCount === 0 || !host) {
      return false;
    }
    const rng = sel.getRangeAt(0);
    const r = rng.getBoundingClientRect();
    const hostR = host.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    justSelectedRef.current = true;
    onTextSelected({
      text: txt,
      x: r.left - hostR.left + r.width / 2,
      yTop: r.top - hostR.top,
      yBottom: r.bottom - hostR.top,
      containerW: hostR.width,
      containerH: hostR.height,
    });
    return true;
  };

  const startedInViewportRef = useRef(false);

  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      const host = scrollWrapRef.current;
      startedInViewportRef.current = Boolean(host && e.target instanceof Node && host.contains(e.target));
    };
    const onDocMouseUp = () => {
      if (!startedInViewportRef.current) return;
      startedInViewportRef.current = false;
      if (book.format === 'PDF' && !pdfReflow && pdfTool !== 'select') return;
      const host = scrollWrapRef.current;
      if (!host) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.toString().trim()) return;
      if (!host.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
      emitBrowserSelection();
    };
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('mouseup', onDocMouseUp);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('mouseup', onDocMouseUp);
    };
  });

  const handleViewportMouseUp = () => {
    if (book.format === 'PDF' && !pdfReflow && pdfTool !== 'select') return;
    window.setTimeout(() => {
      emitBrowserSelection();
    }, 0);
  };

  const handleViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (book.format === 'PDF' && !pdfReflow && pdfTool !== 'select') return;
    if (justSelectedRef.current) {
      justSelectedRef.current = false;
      return;
    }
    const sel = window.getSelection()?.toString().trim();
    if (sel) {
      emitBrowserSelection();
      return;
    }
    if (hasSelection) {
      onTextSelected(null);
      return;
    }
    onTextSelected(null);
    const target = e.target as HTMLElement;
    if (target.closest('button, a, mark[data-interactive]')) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
    if (onTapZone) {
      const col = Math.min(2, Math.max(0, Math.floor(relX * 3)));
      const row = Math.min(2, Math.max(0, Math.floor(relY * 3)));
      onTapZone(row * 3 + col);
      return;
    }
    if (relX < 0.22) onPrevPage();
    else if (relX > 0.78) onNextPage();
    else onToggleHud();
  };

  const getNormalizedCoords = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const r = svg.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1000, ((e.clientX - r.left) / Math.max(1, r.width)) * 1000)),
      y: Math.max(0, Math.min(1300, ((e.clientY - r.top) / Math.max(1, r.height)) * 1300)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (pdfTool === 'select') return;
    e.stopPropagation();
    const pt = getNormalizedCoords(e);
    if (pdfTool === 'stamp' || pdfTool === 'note') {
      onAddAnnotation({
        id: `ann-${Date.now()}`,
        page,
        tool: pdfTool,
        color: pdfColor,
        points: [pt],
        noteText: pdfTool === 'note' ? 'Margin note' : 'APPROVED',
      });
      onToast(pdfTool === 'note' ? `Pinned note on page ${page}` : `Stamped APPROVED on page ${page}`);
      return;
    }
    drawingRef.current = true;
    setDraftPoints([pt]);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawingRef.current) return;
    const pt = getNormalizedCoords(e);
    if (pdfTool === 'pen' || pdfTool === 'highlighter') {
      setDraftPoints((prev) => [...prev, pt]);
    } else {
      setDraftPoints((prev) => [prev[0], pt]);
    }
  };

  const handlePointerUp = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    if (draftPoints.length >= 2) {
      onAddAnnotation({
        id: `ann-${Date.now()}`,
        page,
        tool: pdfTool,
        color: pdfColor,
        points: draftPoints,
      });
    }
    setDraftPoints([]);
  };

  const renderAnnotation = (ann: StrokeAnnotation) => {
    if (ann.points.length === 0) return null;
    if (ann.tool === 'pen' || ann.tool === 'highlighter') {
      const d = ann.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
      return (
        <path
          key={ann.id}
          d={d}
          fill="none"
          stroke={ann.color}
          strokeWidth={ann.tool === 'highlighter' ? 28 : 5}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={ann.tool === 'highlighter' ? 0.36 : 0.92}
        />
      );
    }
    if (ann.tool === 'stamp') {
      const p = ann.points[0];
      return (
        <g key={ann.id} transform={`translate(${p.x - 56}, ${p.y - 18})`}>
          <rect width="112" height="36" rx="4" fill="none" stroke={ann.color} strokeWidth="3.5" />
          <text
            x="56"
            y="24"
            textAnchor="middle"
            fill={ann.color}
            fontSize="16"
            fontWeight="800"
            fontFamily="JetBrains Mono, monospace"
          >
            {ann.noteText || 'APPROVED'}
          </text>
        </g>
      );
    }
    if (ann.tool === 'note') {
      const p = ann.points[0];
      return (
        <g key={ann.id} transform={`translate(${p.x - 14}, ${p.y - 14})`}>
          <rect width="28" height="28" rx="5" fill="#fef08a" stroke="#a16207" strokeWidth="2" />
          <line x1="6" y1="10" x2="22" y2="10" stroke="#a16207" strokeWidth="2" />
          <line x1="6" y1="17" x2="18" y2="17" stroke="#a16207" strokeWidth="2" />
        </g>
      );
    }
    if (ann.points.length < 2) return null;
    const [a, b] = [ann.points[0], ann.points[ann.points.length - 1]];
    if (ann.tool === 'rect') {
      return (
        <rect
          key={ann.id}
          x={Math.min(a.x, b.x)}
          y={Math.min(a.y, b.y)}
          width={Math.abs(b.x - a.x)}
          height={Math.abs(b.y - a.y)}
          fill="none"
          stroke={ann.color}
          strokeWidth="4"
        />
      );
    }
    if (ann.tool === 'circle') {
      return (
        <ellipse
          key={ann.id}
          cx={(a.x + b.x) / 2}
          cy={(a.y + b.y) / 2}
          rx={Math.abs(b.x - a.x) / 2}
          ry={Math.abs(b.y - a.y) / 2}
          fill="none"
          stroke={ann.color}
          strokeWidth="4"
        />
      );
    }
    if (ann.tool === 'line' || ann.tool === 'arrow') {
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const len = 18;
      const ax1 = b.x - len * Math.cos(angle - Math.PI / 6);
      const ay1 = b.y - len * Math.sin(angle - Math.PI / 6);
      const ax2 = b.x - len * Math.cos(angle + Math.PI / 6);
      const ay2 = b.y - len * Math.sin(angle + Math.PI / 6);
      return (
        <g key={ann.id}>
          <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={ann.color} strokeWidth="4" strokeLinecap="round" />
          {ann.tool === 'arrow' && (
            <polygon points={`${b.x},${b.y} ${ax1},${ay1} ${ax2},${ay2}`} fill={ann.color} />
          )}
        </g>
      );
    }
    return null;
  };

  const brightnessFilter = `brightness(${Math.max(0.45, settings.brightness / 100)})`;
  const blueLightOverlay =
    settings.blueLightFilter > 0
      ? `rgba(255, 166, 48, ${Math.min(0.42, (settings.blueLightFilter / 60) * 0.36)})`
      : 'transparent';

  const zoneGuideOverlay = showZoneGuide ? (
    <div className="pointer-events-none absolute inset-0 z-10 grid grid-cols-3 grid-rows-3">
      {Array.from({ length: 9 }).map((_, idx) => {
        const actId = settings.tapZones?.[idx] ?? 'toggle_hud';
        const short = TAP_ZONE_OPTIONS.find((o) => o.id === actId)?.short ?? 'Off';
        return (
          <div
            key={idx}
            className="border border-dashed border-sky-500/45 bg-sky-500/[0.04] flex items-center justify-center"
          >
            <span className="px-2 py-0.5 rounded bg-slate-900/75 text-sky-100 font-mono text-[10px] tracking-wide">
              {short}
            </span>
          </div>
        );
      })}
    </div>
  ) : null;

  // MODE 1: NATIVE IMAGE VIEW (CBZ)
  if (book.format === 'CBZ') {
    return (
      <div
        onClick={handleViewportClick}
        className="relative flex-1 overflow-auto flex items-start justify-center p-6 select-none"
        style={{ backgroundColor: theme.isNight ? '#0b0f17' : '#26303d', filter: brightnessFilter }}
      >
        <div
          className={`transition-all duration-150 ${animClass}`}
          style={{ width: `${Math.round(520 * pdfZoom)}px`, maxWidth: '100%' }}
        >
          <CbzComicPanel page={Math.min(4, Math.max(1, page))} title={book.title} />
        </div>
        {zoneGuideOverlay}
        {settings.blueLightFilter > 0 && (
          <div className="pointer-events-none absolute inset-0" style={{ backgroundColor: blueLightOverlay }} />
        )}
      </div>
    );
  }

  // MODE 2: NATIVE PDF VIEW (Poppler-GLib + Cairo simulation)
  if (book.format === 'PDF' && !pdfReflow) {
    const pdfPage = PDF_PAGES[(page - 1) % PDF_PAGES.length];
    const pageAnns = annotations.filter((a) => a.page === page);
    const draftAnn: StrokeAnnotation | null =
      draftPoints.length >= 2
        ? { id: 'draft', page, tool: pdfTool, color: pdfColor, points: draftPoints }
        : null;
    const isDrawingTool = pdfTool !== 'select';

    return (
      <div
        ref={scrollWrapRef}
        onClick={handleViewportClick}
        onMouseUp={handleViewportMouseUp}
        onDoubleClick={handleViewportMouseUp}
        onMouseMove={(e) => {
          if (settings.readingRuler) {
            const r = e.currentTarget.getBoundingClientRect();
            setRulerY(e.clientY - r.top + e.currentTarget.scrollTop);
          }
        }}
        className="relative flex-1 overflow-auto flex justify-center pt-6 pb-28 px-4"
        style={{
          backgroundColor: theme.isNight ? '#0f172a' : '#cfd6de',
          filter: brightnessFilter,
        }}
      >
        <div
          className={`relative shadow-2xl border border-black/15 transition-all duration-150 shrink-0 overflow-hidden ${animClass}`}
          style={{
            width: pdfArticleCols >= 2 ? '100%' : `${Math.round((pdfAutoCrop ? 620 : 680) * pdfZoom)}px`,
            maxWidth: pdfArticleCols >= 2 ? '680px' : undefined,
            minHeight: `${Math.round(800 * pdfZoom)}px`,
            backgroundColor: theme.isNight ? theme.bg : '#ffffff',
            color: theme.isNight ? theme.fg : '#1e293b',
            padding: pdfAutoCrop ? `${Math.round(28 * pdfZoom)}px` : `${Math.round(48 * pdfZoom)}px`,
            backgroundImage: textureBg,
          }}
        >
          {/* Running header */}
          <div
            className="flex items-center justify-between border-b pb-2 mb-5 opacity-65 font-mono"
            style={{
              fontSize: `${Math.max(9, Math.round(10 * pdfZoom))}px`,
              borderColor: theme.isNight ? 'rgba(255,255,255,0.16)' : '#cbd5e1',
            }}
          >
            <span>{book.title.toUpperCase()}</span>
            <span>
              {pdfArticleCols >= 2
                ? `${pdfPage.section} · COL ${Math.min(pdfArticleCols, pdfArticleColIdx + 1)}/${pdfArticleCols}`
                : pdfPage.section}
            </span>
          </div>

          <h2
            className="font-bold tracking-tight mb-4"
            style={{
              fontSize: `${Math.round(22 * pdfZoom)}px`,
              lineHeight: 1.25,
              fontFamily: 'Georgia, serif',
            }}
          >
            {highlightMatches(pdfPage.title, searchQuery)}
          </h2>

          {pdfArticleCols >= 2 ? (
            <div className="overflow-hidden w-full">
              <div
                className="grid transition-transform duration-200 ease-out"
                style={{
                  gridTemplateColumns: `repeat(${pdfArticleCols}, minmax(0, 1fr))`,
                  width: `${pdfArticleCols * 100}%`,
                  transform: `translateX(-${(Math.min(pdfArticleCols - 1, Math.max(0, pdfArticleColIdx)) / pdfArticleCols) * 100}%)`,
                  fontSize: `${Math.round(15.5 * pdfZoom)}px`,
                  lineHeight: 1.72,
                  fontFamily: 'Georgia, "Liberation Serif", serif',
                  textAlign: 'justify',
                }}
              >
                {Array.from({ length: pdfArticleCols }).map((_, ci) => {
                  const sourceText =
                    pdfPage.paragraphs[ci % pdfPage.paragraphs.length] +
                    (ci === pdfArticleCols - 1 && pdfPage.callout ? ` ${pdfPage.callout.body}` : '');
                  return (
                    <div key={ci} className="space-y-4 px-2">
                      <div className="text-[10px] font-mono uppercase tracking-widest opacity-55 border-b border-current/15 pb-1">
                        {`Article Column ${ci + 1} of ${pdfArticleCols}`}
                      </div>
                      <p>{renderAnnotatedText(sourceText, searchQuery, pageHighlights)}</p>
                      <p className="opacity-90">
                        {renderAnnotatedText(pdfPage.paragraphs[(ci + 1) % pdfPage.paragraphs.length], searchQuery, pageHighlights)}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div
              className="space-y-4"
              style={{
                fontSize: `${Math.round(13.5 * pdfZoom)}px`,
                lineHeight: 1.65,
                fontFamily: 'Georgia, "Liberation Serif", serif',
                textAlign: 'justify',
              }}
            >
              {pdfPage.paragraphs.map((p, i) => (
                <p key={i}>{renderAnnotatedText(p, searchQuery, pageHighlights)}</p>
              ))}
            </div>
          )}

          {pdfPage.callout && (
            <div
              className="mt-5 rounded border-l-4 px-4 py-3"
              style={{
                borderColor: '#0284c7',
                backgroundColor: theme.isNight ? 'rgba(2,132,199,0.16)' : '#f0f9ff',
                fontSize: `${Math.round(12.5 * pdfZoom)}px`,
              }}
            >
              <div className="font-bold mb-1">{pdfPage.callout.heading}</div>
              <p className="opacity-90 leading-relaxed">{highlightMatches(pdfPage.callout.body, searchQuery)}</p>
            </div>
          )}

          {pdfPage.table && (
            <div className="mt-5 overflow-hidden rounded border border-slate-300/60">
              <table className="w-full text-left border-collapse" style={{ fontSize: `${Math.round(11.5 * pdfZoom)}px` }}>
                <thead>
                  <tr style={{ backgroundColor: theme.isNight ? 'rgba(255,255,255,0.08)' : '#f1f5f9' }}>
                    {pdfPage.table.headers.map((h) => (
                      <th key={h} className="px-3 py-2 font-semibold border-b border-slate-300/50">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {pdfPage.table.rows.map((row, ri) => (
                    <tr key={ri} className="border-b border-slate-300/35 last:border-b-0">
                      {row.map((cell, ci) => (
                        <td key={ci} className="px-3 py-2">
                          {highlightMatches(cell, searchQuery)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {pdfPage.diagramCaption && (
            <div
              className="mt-5 rounded border p-4"
              style={{
                borderColor: theme.isNight ? 'rgba(255,255,255,0.18)' : '#cbd5e1',
                backgroundColor: theme.isNight ? 'rgba(255,255,255,0.04)' : '#f8fafc',
              }}
            >
              <div className="grid grid-cols-3 gap-2 items-center text-center font-mono text-[11px]">
                <div className="py-3 px-2 rounded border border-sky-600/40 bg-sky-500/10">1. Poppler Vector</div>
                <div className="py-3 px-2 rounded border border-amber-600/40 bg-amber-500/10">2. Eye-Care Multiply</div>
                <div className="py-3 px-2 rounded border border-emerald-600/40 bg-emerald-500/10">3. Cairo Screen</div>
              </div>
              <p className="mt-2.5 text-center opacity-70" style={{ fontSize: `${Math.round(11 * pdfZoom)}px` }}>
                {pdfPage.diagramCaption}
              </p>
            </div>
          )}

          {pdfPage.link && (
            <div className="mt-6">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onInternalJump(pdfPage.link!.targetPage);
                }}
                className="text-left underline decoration-sky-500/70 underline-offset-4 text-sky-700 hover:text-sky-600 cursor-pointer"
                style={{
                  color: theme.isNight ? '#7dd3fc' : '#0369a1',
                  fontSize: `${Math.round(12.5 * pdfZoom)}px`,
                }}
              >
                {pdfPage.link.label}
              </button>
            </div>
          )}

          {/* Page footer */}
          <div
            className="absolute bottom-4 left-10 right-10 flex items-center justify-between opacity-55 font-mono"
            style={{ fontSize: `${Math.max(9, Math.round(10 * pdfZoom))}px` }}
          >
            <span>Poppler-GLib + Cairo</span>
            <span className="tabular-nums">{`Page ${pdfPage.page} of ${PDF_PAGES.length}`}</span>
          </div>

          {/* Interactive SVG Annotation Layer */}
          <svg
            ref={svgRef}
            viewBox="0 0 1000 1300"
            preserveAspectRatio="none"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            className={`absolute inset-0 w-full h-full ${isDrawingTool ? 'cursor-crosshair pointer-events-auto' : 'pointer-events-none'}`}
          >
            {pageAnns.map(renderAnnotation)}
            {draftAnn && renderAnnotation(draftAnn)}
          </svg>

          {settings.blueLightFilter > 0 && (
            <div
              className="pointer-events-none absolute inset-0"
              style={{ backgroundColor: blueLightOverlay }}
            />
          )}
        </div>

        {zoneGuideOverlay}
        {settings.readingRuler && (
          <div
            className="pointer-events-none absolute left-0 right-0 h-14 border-y border-sky-500/50 bg-sky-400/10"
            style={{ top: Math.max(0, rulerY - 28) }}
          />
        )}
      </div>
    );
  }

  // MODE 3: NATIVE REFLOW VIEW (Pango + Cairo simulation, also used for PDF Reflow!)
  const reflowBookPages = REFLOW_PAGES[book.id] ?? REFLOW_PAGES.default;
  const pageIdx = Math.max(0, Math.min(reflowBookPages.length - 1, page - 1));
  const current = reflowBookPages[pageIdx];
  const spreadRight =
    settings.dualPageSpread && settings.paginated ? reflowBookPages[(pageIdx + 1) % reflowBookPages.length] : null;

  const renderReflowSheet = (sheet: { chapter: string; heading: string; paragraphs: string[] }, sheetKey: string, isPrimary: boolean) => (
    <div key={sheetKey} className="min-w-0 flex-1">
      <div
        className="text-[11px] uppercase tracking-[0.14em] opacity-60 mb-2 font-sans"
      >
        {sheet.chapter}
      </div>
      <h2
        className="font-bold tracking-tight mb-5"
        style={{
          fontSize: `${Math.round(settings.fontSize * 1.38)}px`,
          lineHeight: 1.25,
          fontFamily: fontObj.css,
        }}
      >
        {highlightMatches(sheet.heading, searchQuery)}
      </h2>
      <div className="space-y-4">
        {sheet.paragraphs.map((p, idx) => {
          const isTts = isPrimary && ttsActive && idx === ttsSentenceIdx % sheet.paragraphs.length;
          const firstLetter = settings.dropCaps && idx === 0 ? p.charAt(0) : null;
          const restText = firstLetter ? p.slice(1) : p;
          return (
            <p
              key={idx}
              className={isTts ? 'rounded px-1.5 -mx-1.5 transition-colors' : ''}
              style={{
                backgroundColor: isTts ? (theme.isNight ? 'rgba(56,189,248,0.22)' : 'rgba(250,204,21,0.38)') : 'transparent',
                fontFamily: fontObj.css,
                fontSize: `${settings.fontSize}px`,
                lineHeight: settings.lineHeight,
                textAlign: settings.textAlign,
              }}
            >
              {firstLetter && (
                <span
                  className="float-left font-bold leading-[0.82] pr-2 pt-1 select-none"
                  style={{ fontSize: `${Math.round(settings.fontSize * 2.95)}px` }}
                >
                  {firstLetter}
                </span>
              )}
              {renderAnnotatedText(restText, searchQuery, pageHighlights)}
            </p>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="relative flex-1 flex min-w-0 min-h-0 overflow-hidden" style={{ filter: brightnessFilter }}>
      <div
        ref={scrollWrapRef}
        onClick={handleViewportClick}
        onMouseUp={handleViewportMouseUp}
        onDoubleClick={handleViewportMouseUp}
        onMouseMove={(e) => {
          if (settings.readingRuler) {
            const r = e.currentTarget.getBoundingClientRect();
            setRulerY(e.clientY - r.top + e.currentTarget.scrollTop);
          }
        }}
        className="relative flex-1 overflow-auto transition-colors duration-150"
        style={{
          backgroundColor: theme.bg,
          color: theme.fg,
          backgroundImage: textureBg,
        }}
      >
        <div
          className={`mx-auto transition-all duration-150 ${animClass} ${settings.paginated ? 'min-h-full flex items-start' : ''}`}
          style={{
            maxWidth: settings.dualPageSpread && settings.paginated ? '1060px' : '760px',
            padding: `40px ${settings.marginX}px 112px`,
          }}
        >
          {settings.paginated ? (
            <div
              className={`w-full ${spreadRight ? 'grid grid-cols-1 md:grid-cols-2 gap-12 relative' : ''}`}
            >
              {renderReflowSheet(current, `p-${pageIdx}`, true)}
              {spreadRight && (
                <>
                  <div
                    className="hidden md:block absolute top-0 bottom-0 left-1/2 -translate-x-1/2 w-px opacity-20"
                    style={{ backgroundColor: theme.fg }}
                  />
                  {renderReflowSheet(spreadRight, `p-${pageIdx}-r`, false)}
                </>
              )}
            </div>
          ) : (
            <div className="space-y-12">
              {reflowBookPages.map((sheet, idx) => (
                <div
                  key={idx}
                  className="pb-10 border-b last:border-b-0"
                  style={{ borderColor: theme.isNight ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.12)' }}
                >
                  {renderReflowSheet(sheet, `scroll-${idx}`, idx === pageIdx)}
                </div>
              ))}
            </div>
          )}
        </div>

        {settings.readingRuler && (
          <div
            className="pointer-events-none absolute left-0 right-0 h-14 border-y border-sky-500/45 bg-sky-400/10"
            style={{ top: Math.max(0, rulerY - 28) }}
          />
        )}
      </div>

      {zoneGuideOverlay}
      {settings.blueLightFilter > 0 && (
        <div
          className="pointer-events-none absolute inset-0"
          style={{ backgroundColor: blueLightOverlay }}
        />
      )}
    </div>
  );
};
