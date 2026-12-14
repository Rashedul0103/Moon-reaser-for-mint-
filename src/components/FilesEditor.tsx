import { useRef, useState } from 'react';
import { FileCode, Plus, Trash2, Upload, Terminal } from 'lucide-react';
import type { PackageFileEntry } from '../lib/debBuilder';
import { normalizeArchivePath } from '../lib/debBuilder';

interface FilesEditorProps {
  files: PackageFileEntry[];
  desktopEnabled: boolean;
  desktopPath: string;
  desktopPreview: string;
  iconPath: string;
  onChange: (nextFiles: PackageFileEntry[]) => void;
}

export function FilesEditor({
  files,
  desktopEnabled,
  desktopPath,
  desktopPreview,
  iconPath,
  onChange,
}: FilesEditorProps) {
  const [selectedId, setSelectedId] = useState<string>(files[0]?.id ?? '');
  const [newPath, setNewPath] = useState('');
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const selectedFile = files.find((f) => f.id === selectedId) ?? files[0] ?? null;

  const handleAddFile = () => {
    const cleaned = normalizeArchivePath(newPath || `usr/share/doc/package/file-${files.length + 1}.txt`);
    const id = `file-${Date.now()}`;
    const isBin = cleaned.startsWith('usr/bin/') || cleaned.startsWith('usr/local/bin/') || cleaned.endsWith('.sh');
    const next: PackageFileEntry = {
      id,
      path: cleaned,
      executable: isBin,
      content: isBin ? '#!/usr/bin/env bash\nset -euo pipefail\n\necho "Hello from Linux Mint"\n' : '',
    };
    onChange([...files, next]);
    setSelectedId(id);
    setNewPath('');
  };

  const handleUploadTextFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        const id = `file-${Date.now()}`;
        const isExec = file.name.endsWith('.sh') || file.name.endsWith('.py') || !file.name.includes('.');
        const next: PackageFileEntry = {
          id,
          path: isExec ? `usr/bin/${file.name}` : `usr/share/doc/${file.name}`,
          executable: isExec,
          content: reader.result,
        };
        onChange([...files, next]);
        setSelectedId(id);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const updateSelected = (patch: Partial<PackageFileEntry>) => {
    if (!selectedFile) return;
    onChange(files.map((f) => (f.id === selectedFile.id ? { ...f, ...patch } : f)));
  };

  const deleteFile = (id: string) => {
    const remaining = files.filter((f) => f.id !== id);
    onChange(remaining);
    if (selectedId === id) {
      setSelectedId(remaining[0]?.id ?? '');
    }
  };

  return (
    <div className="space-y-6">
      <div className="border border-slate-200 bg-white rounded-lg overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 bg-slate-50/70">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Package Payload Files</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Paths are installed relative to the Linux root filesystem (<span className="font-mono">/</span>).
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={uploadInputRef}
              type="file"
              onChange={handleUploadTextFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => uploadInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Import Script/File
            </button>
            <button
              type="button"
              onClick={handleAddFile}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              New File
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[460px]">
          <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/40 flex flex-col justify-between">
            <div className="divide-y divide-slate-100">
              {files.map((file) => {
                const active = selectedFile?.id === file.id;
                const byteLength = new TextEncoder().encode(file.content).length;
                return (
                  <button
                    key={file.id}
                    type="button"
                    onClick={() => setSelectedId(file.id)}
                    className={`w-full text-left px-4 py-3 flex items-start justify-between gap-2 transition-colors cursor-pointer ${
                      active ? 'bg-emerald-50/80 text-emerald-950' : 'hover:bg-slate-100/70 text-slate-700'
                    }`}
                  >
                    <div className="min-w-0 flex items-start gap-2.5">
                      {file.executable ? (
                        <Terminal className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" />
                      ) : (
                        <FileCode className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-medium truncate">
                          /{normalizeArchivePath(file.path)}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                          {file.executable ? '0755 executable' : '0644 file'} · {byteLength} B
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}

              {desktopEnabled && (
                <div className="px-4 py-3 bg-slate-50/70 text-slate-500">
                  <div className="text-xs font-mono truncate">/{desktopPath}</div>
                  <div className="text-[11px] mt-0.5">0644 · Generated from Launcher tab</div>
                </div>
              )}

              {desktopEnabled && (
                <div className="px-4 py-3 bg-slate-50/70 text-slate-500">
                  <div className="text-xs font-mono truncate">/{iconPath}</div>
                  <div className="text-[11px] mt-0.5">0644 · Generated 256×256 PNG icon</div>
                </div>
              )}
            </div>

            <div className="p-3 border-t border-slate-200 bg-white">
              <label className="block text-[11px] font-medium text-slate-500 mb-1.5">
                Quick Add Path
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={newPath}
                  onChange={(e) => setNewPath(e.target.value)}
                  placeholder="usr/bin/my-tool"
                  className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:border-emerald-600"
                />
                <button
                  type="button"
                  onClick={handleAddFile}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Add
                </button>
              </div>
            </div>
          </div>

          <div className="lg:col-span-8 flex flex-col bg-white">
            {selectedFile ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 bg-white">
                  <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                    <span className="text-xs font-mono text-slate-400">/</span>
                    <input
                      type="text"
                      value={selectedFile.path}
                      onChange={(e) => updateSelected({ path: e.target.value })}
                      className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono text-slate-900 border border-slate-200 rounded-md focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div className="flex items-center gap-3">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={selectedFile.executable}
                        onChange={(e) => updateSelected({ executable: e.target.checked })}
                        className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                      />
                      Executable (0755)
                    </label>

                    <button
                      type="button"
                      disabled={files.length <= 1}
                      onClick={() => deleteFile(selectedFile.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Remove
                    </button>
                  </div>
                </div>

                <textarea
                  value={selectedFile.content}
                  onChange={(e) => updateSelected({ content: e.target.value })}
                  spellCheck={false}
                  className="flex-1 w-full min-h-[380px] p-4 text-[13px] leading-relaxed font-mono text-slate-900 bg-slate-50/30 focus:outline-none resize-y"
                  placeholder="# Enter script, config, or source file contents..."
                />
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                <p className="text-sm text-slate-600 mb-3">No payload files in this package yet.</p>
                <button
                  type="button"
                  onClick={handleAddFile}
                  className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-md hover:bg-emerald-800 cursor-pointer"
                >
                  Create First File
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {desktopEnabled && (
        <div className="border border-slate-200 bg-white rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500 mb-2">
            Auto-Generated Desktop Entry Preview (<span className="font-mono">/{desktopPath}</span>)
          </div>
          <pre className="text-xs font-mono text-slate-800 bg-slate-50 border border-slate-200 rounded-md p-3.5 overflow-x-auto leading-relaxed">
            {desktopPreview}
          </pre>
        </div>
      )}
    </div>
  );
}
