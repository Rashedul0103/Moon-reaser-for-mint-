import { useState } from 'react';
import { Download, FileTerminal, Check, Copy, AlertTriangle, AlertCircle } from 'lucide-react';
import type { BuiltDebPackage, ValidationIssue } from '../lib/debBuilder';

interface PackageInspectorProps {
  built: BuiltDebPackage;
  issues: ValidationIssue[];
  isBuilding: boolean;
  isRustProject: boolean;
  onDownloadDeb: () => void;
  onDownloadScript: () => void;
}

function formatOctalMode(type: 'dir' | 'file', mode: number): string {
  const prefix = type === 'dir' ? 'd' : '-';
  const perms = (idx: number) => {
    const bit = (mode >> idx) & 7;
    return `${bit & 4 ? 'r' : '-'}${bit & 2 ? 'w' : '-'}${bit & 1 ? 'x' : '-'}`;
  };
  return `${prefix}${perms(6)}${perms(3)}${perms(0)}`;
}

export function PackageInspector({
  built,
  issues,
  isBuilding,
  isRustProject,
  onDownloadDeb,
  onDownloadScript,
}: PackageInspectorProps) {
  const [copiedCmd, setCopiedCmd] = useState(false);

  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  const pkgName = built.filename.split('_')[0] || 'package';
  const installCmd = isRustProject
    ? `chmod +x build-${pkgName}.sh && ./build-${pkgName}.sh && sudo apt install ./${pkgName}_*.deb`
    : `sudo apt install ./${built.filename}`;

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(installCmd);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // Clipboard fallback ignored
    }
  };

  return (
    <div className="space-y-6">
      {isRustProject && (
        <div className="border border-slate-200 bg-white rounded-lg p-5">
          <div className="text-sm font-semibold text-slate-900">
            Native Rust Compilation on Linux Mint
          </div>
          <p className="text-xs text-slate-600 mt-1 leading-relaxed">
            Because this browser workspace does not include a Rust (<span className="font-mono">cargo</span>) compiler, download the build script below and run it on your Linux Mint PC. It automatically installs <span className="font-mono">cargo</span>, GTK3/Poppler-GLib dev headers, <span className="font-mono">librsvg2-common</span>, <span className="font-mono">mupdf-tools</span>, and <span className="font-mono">qpdf</span>, compiles an optimized release binary, and packages a ready-to-install <span className="font-mono">.deb</span> for your PC architecture.
          </p>
        </div>
      )}

      <div className="border border-slate-200 bg-white rounded-lg p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-lg font-semibold text-slate-900">
              {isRustProject ? 'Build Rust Project & .deb Package' : 'Build & Export .deb Package'}
            </h3>
            <p className="text-sm text-slate-600 mt-1">
              Output artifact: <span className="font-mono text-slate-900 font-medium">{built.filename}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onDownloadScript}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isRustProject
                  ? 'text-white bg-emerald-700 hover:bg-emerald-800'
                  : 'text-slate-700 bg-white border border-slate-200 hover:bg-slate-50'
              }`}
            >
              <FileTerminal className="w-4 h-4" />
              {isRustProject ? 'Download Rust Compile & .deb Script (.sh)' : 'Download Build Script (.sh)'}
            </button>
            {!isRustProject && (
              <button
                type="button"
                disabled={errors.length > 0 || isBuilding}
                onClick={onDownloadDeb}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                {isBuilding ? 'Packaging...' : 'Build & Download .deb'}
              </button>
            )}
          </div>
        </div>

        {(errors.length > 0 || warnings.length > 0) && (
          <div className="mt-5 space-y-2">
            {errors.map((err, idx) => (
              <div
                key={`err-${idx}`}
                className="flex items-start gap-2.5 px-3.5 py-2.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{err.message}</span>
              </div>
            ))}
            {warnings.map((warn, idx) => (
              <div
                key={`warn-${idx}`}
                className="flex items-start gap-2.5 px-3.5 py-2.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <span>{warn.message}</span>
              </div>
            ))}
          </div>
        )}

        <div className="mt-6 grid grid-cols-2 sm:grid-cols-4 gap-4 pt-5 border-t border-slate-100">
          <div>
            <div className="text-xs text-slate-500">Archive Size</div>
            <div className="text-lg font-semibold text-slate-900 mt-0.5 tabular-nums font-mono">
              {(built.debBytes.length / 1024).toFixed(1)} KiB
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Installed-Size</div>
            <div className="text-lg font-semibold text-slate-900 mt-0.5 tabular-nums font-mono">
              {built.installedSizeKiB} KiB
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Payload Entries</div>
            <div className="text-lg font-semibold text-slate-900 mt-0.5 tabular-nums font-mono">
              {built.dataEntries.filter((e) => e.type === 'file').length} files
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Debian Format</div>
            <div className="text-lg font-semibold text-slate-900 mt-0.5 font-mono">2.0 (ar/gz)</div>
          </div>
        </div>

        <div className="mt-5 flex items-center justify-between gap-3 px-3.5 py-2.5 bg-slate-900 text-slate-100 rounded-md">
          <code className="text-xs font-mono truncate">{installCmd}</code>
          <button
            type="button"
            onClick={handleCopyCommand}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-200 hover:text-white bg-slate-800 hover:bg-slate-700 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copiedCmd ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedCmd ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="border border-slate-200 bg-white rounded-lg p-5">
          <h4 className="text-sm font-semibold text-slate-900 mb-3">DEBIAN/control</h4>
          <pre className="text-xs font-mono text-slate-800 bg-slate-50 border border-slate-200 rounded-md p-3.5 overflow-x-auto leading-relaxed">
            {built.controlText}
          </pre>
        </div>

        <div className="border border-slate-200 bg-white rounded-lg p-5">
          <h4 className="text-sm font-semibold text-slate-900 mb-3">DEBIAN/md5sums</h4>
          <pre className="text-xs font-mono text-slate-800 bg-slate-50 border border-slate-200 rounded-md p-3.5 overflow-x-auto leading-relaxed">
            {built.md5sumsText || '(No payload files)'}
          </pre>
        </div>
      </div>

      <div className="border border-slate-200 bg-white rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
          <h4 className="text-sm font-semibold text-slate-900">Archive Manifest (data.tar.gz)</h4>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {built.dataEntries.length} entries
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-white">
                <th className="py-2.5 px-4">Mode</th>
                <th className="py-2.5 px-4">Owner</th>
                <th className="py-2.5 px-4 text-right">Bytes</th>
                <th className="py-2.5 px-4">Archive Path</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs font-mono">
              {built.dataEntries.map((entry) => (
                <tr key={entry.tarPath} className="hover:bg-slate-50/70">
                  <td className="py-2 px-4 text-slate-600 whitespace-nowrap">
                    {formatOctalMode(entry.type, entry.mode)}
                  </td>
                  <td className="py-2 px-4 text-slate-500 whitespace-nowrap">root/root</td>
                  <td className="py-2 px-4 text-right text-slate-700 tabular-nums whitespace-nowrap">
                    {entry.size}
                  </td>
                  <td className="py-2 px-4 text-slate-900 break-all">{entry.tarPath}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
