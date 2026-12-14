import { useEffect, useRef } from 'react';
import { Upload, RotateCcw } from 'lucide-react';
import type { IconConfig } from '../lib/debBuilder';
import { drawIconToCanvas } from '../lib/iconRenderer';

interface IconDesignerProps {
  icon: IconConfig;
  packageName: string;
  displayName: string;
  comment: string;
  onChange: (next: IconConfig) => void;
}

const GLYPHS: Array<{ id: IconConfig['glyph']; label: string }> = [
  { id: 'mint-leaf', label: 'Leaf' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'window', label: 'Window' },
  { id: 'globe', label: 'Web' },
  { id: 'gear', label: 'Service' },
  { id: 'box', label: 'Monogram' },
];

const PALETTES: Array<{ name: string; surface: string; accent: string }> = [
  { name: 'Mint Forest', surface: '#166534', accent: '#16a34a' },
  { name: 'Slate Graphite', surface: '#1e293b', accent: '#475569' },
  { name: 'Nordic Cobalt', surface: '#1e3a8a', accent: '#0284c7' },
  { name: 'Deep Teal', surface: '#134e4a', accent: '#0d9488' },
  { name: 'Warm Charcoal', surface: '#27272a', accent: '#b45309' },
];

export function IconDesigner({
  icon,
  packageName,
  displayName,
  comment,
  onChange,
}: IconDesignerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || icon.mode !== 'preset') return;
    drawIconToCanvas(canvas, icon);
  }, [icon]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onChange({
          ...icon,
          mode: 'uploaded',
          uploadedDataUrl: reader.result,
        });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  return (
    <div className="border border-slate-200 bg-white rounded-lg p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
        <div>
          <h3 className="text-base font-semibold text-slate-900">Application Icon (256×256 PNG)</h3>
          <p className="text-sm text-slate-500 mt-0.5 font-mono">
            /usr/share/icons/hicolor/256x256/apps/{packageName || 'app'}.png
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/svg+xml,image/webp"
            onChange={handleFileUpload}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload PNG / SVG
          </button>
          {icon.mode === 'uploaded' && (
            <button
              type="button"
              onClick={() => onChange({ ...icon, mode: 'preset', uploadedDataUrl: null })}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Use Vector Builder
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-5 items-start">
        <div className="lg:col-span-5 flex flex-col gap-4">
          <div className="bg-slate-50 border border-slate-200 rounded-md p-4">
            <div className="text-xs font-medium text-slate-500 mb-3">Cinnamon Menu Preview</div>
            <div className="flex items-center gap-3.5 bg-white border border-slate-200 rounded-md p-3">
              {icon.mode === 'uploaded' && icon.uploadedDataUrl ? (
                <img
                  src={icon.uploadedDataUrl}
                  alt={displayName || packageName}
                  className="w-12 h-12 rounded-lg object-contain shrink-0 bg-slate-100"
                />
              ) : (
                <canvas
                  ref={canvasRef}
                  width={128}
                  height={128}
                  className="w-12 h-12 shrink-0"
                />
              )}
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 truncate">
                  {displayName || packageName || 'Application'}
                </div>
                <div className="text-xs text-slate-500 truncate mt-0.5">
                  {comment || 'Desktop application'}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 space-y-4">
          {icon.mode === 'uploaded' ? (
            <div className="text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-md p-4">
              Custom icon image loaded. It will be scaled cleanly into a 256×256 PNG when building the package.
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-2">Symbol</label>
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                  {GLYPHS.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => onChange({ ...icon, glyph: g.id })}
                      className={`px-2.5 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        icon.glyph === g.id
                          ? 'bg-emerald-50 border-emerald-600 text-emerald-800'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              </div>

              {icon.glyph === 'box' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Monogram Letters (1–2 chars)
                  </label>
                  <input
                    type="text"
                    maxLength={2}
                    value={icon.label}
                    onChange={(e) => onChange({ ...icon, label: e.target.value })}
                    className="w-28 px-3 py-2 text-sm font-mono uppercase border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-2">Color Palette</label>
                <div className="flex flex-wrap gap-2">
                  {PALETTES.map((p) => {
                    const active =
                      icon.surfaceColor === p.surface && icon.accentColor === p.accent;
                    return (
                      <button
                        key={p.name}
                        type="button"
                        onClick={() =>
                          onChange({ ...icon, surfaceColor: p.surface, accentColor: p.accent })
                        }
                        className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          active
                            ? 'bg-slate-900 border-slate-900 text-white'
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span
                          className="w-3 h-3 rounded-sm shrink-0"
                          style={{
                            background: `linear-gradient(135deg, ${p.surface}, ${p.accent})`,
                          }}
                        />
                        {p.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
