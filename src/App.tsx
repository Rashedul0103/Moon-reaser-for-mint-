import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileCode,
  LayoutGrid,
  Package,
  RotateCcw,
  Settings2,
  Terminal,
} from 'lucide-react';
import {
  buildDebPackage,
  generateDesktopEntryText,
  generateRustDebBuildScript,
  generateShellBuildScript,
  validateDebProject,
  type DebianArchitecture,
  type DebianPriority,
  type DebProject,
} from './lib/debBuilder';
import { renderIconToPngBytes } from './lib/iconRenderer';
import { MINT_TEMPLATES } from './data/mintTemplates';
import { IconDesigner } from './components/IconDesigner';
import { FilesEditor } from './components/FilesEditor';
import { PackageInspector } from './components/PackageInspector';
import { InstallGuide } from './components/InstallGuide';
import { MoonReaderPreview } from './preview/MoonReaderPreview';

type TopView = 'workspace' | 'templates' | 'preview' | 'guide';
type WorkspaceTab = 'metadata' | 'launcher' | 'files' | 'scripts' | 'export';

const STORAGE_KEY = 'mintdeb_studio_project_v7';

const COMMON_MINT_DEPS = [
  'python3',
  'python3-gi',
  'gir1.2-gtk-3.0',
  'zenity',
  'libnotify-bin',
  'curl',
  'rclone',
  'mupdf-tools',
  'qpdf',
  'sqlite3',
  'libsecret-tools',
  'djvulibre-bin',
  'p7zip-full',
  'bash',
];

const DESKTOP_CATEGORIES = [
  'Utility',
  'System',
  'Network',
  'Development',
  'Graphics',
  'AudioVideo',
  'Office',
];

function loadInitialProject(): DebProject {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DebProject;
      if (parsed && parsed.metadata && Array.isArray(parsed.files)) {
        return parsed;
      }
    }
  } catch {
    // Fallback to default template
  }
  return MINT_TEMPLATES[0].create();
}

function triggerFileDownload(bytes: Uint8Array | string, filename: string, mimeType: string): void {
  const part: BlobPart =
    typeof bytes === 'string' ? bytes : new Uint8Array(bytes).buffer;
  const blob = new Blob([part], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function App() {
  const [project, setProject] = useState<DebProject>(loadInitialProject);
  const [topView, setTopView] = useState<TopView>('workspace');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('metadata');
  const [iconPngBytes, setIconPngBytes] = useState<Uint8Array | null>(null);
  const [isBuilding, setIsBuilding] = useState(false);
  const [buildNotice, setBuildNotice] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    } catch {
      // Ignore storage quota issues
    }
  }, [project]);

  useEffect(() => {
    let cancelled = false;
    if (!project.desktop.enabled) {
      setIconPngBytes(null);
      return;
    }
    renderIconToPngBytes(project.icon)
      .then((bytes) => {
        if (!cancelled) setIconPngBytes(bytes);
      })
      .catch(() => {
        if (!cancelled) setIconPngBytes(null);
      });
    return () => {
      cancelled = true;
    };
  }, [project.desktop.enabled, project.icon]);

  const issues = useMemo(() => validateDebProject(project), [project]);
  const errorCount = issues.filter((i) => i.severity === 'error').length;

  const built = useMemo(
    () => buildDebPackage(project, iconPngBytes),
    [project, iconPngBytes]
  );

  const desktopPreview = useMemo(
    () => generateDesktopEntryText(project),
    [project]
  );

  const handleSelectTemplate = (templateId: string) => {
    const found = MINT_TEMPLATES.find((t) => t.id === templateId);
    if (!found) return;
    setProject(found.create());
    setTopView('workspace');
    setActiveTab('metadata');
    setBuildNotice(`Loaded "${found.title}" template.`);
  };

  const handleResetTemplate = () => {
    const found =
      MINT_TEMPLATES.find((t) => t.id === project.templateId) ?? MINT_TEMPLATES[0];
    setProject(found.create());
    setBuildNotice(`Reset workspace to "${found.title}".`);
  };

  const handleDownloadDeb = async () => {
    if (errorCount > 0) {
      setTopView('workspace');
      setActiveTab('export');
      return;
    }
    setIsBuilding(true);
    try {
      const freshIcon = project.desktop.enabled
        ? await renderIconToPngBytes(project.icon)
        : null;
      const result = buildDebPackage(project, freshIcon);
      triggerFileDownload(result.debBytes, result.filename, 'application/vnd.debian.binary-package');
      setBuildNotice(`Built ${result.filename} (${(result.debBytes.length / 1024).toFixed(1)} KiB).`);
    } finally {
      setIsBuilding(false);
    }
  };

  const isRustProject = project.files.some((f) => f.path.endsWith('Cargo.toml'));

  const handleDownloadScript = () => {
    const scriptText = isRustProject
      ? generateRustDebBuildScript(project)
      : generateShellBuildScript(project);
    const filename = `build-${project.metadata.packageName || 'package'}.sh`;
    triggerFileDownload(scriptText, filename, 'text/x-shellscript');
    setBuildNotice(`Downloaded ${filename}.`);
  };

  const addDependency = (dep: string) => {
    const existing = project.metadata.depends
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (existing.includes(dep)) return;
    const next = [...existing, dep].join(', ');
    setProject((prev) => ({
      ...prev,
      metadata: { ...prev.metadata, depends: next },
    }));
  };

  const toggleCategory = (cat: string) => {
    const existing = project.desktop.categories
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const has = existing.includes(cat);
    const nextList = has ? existing.filter((c) => c !== cat) : [...existing, cat];
    const nextStr = nextList.length > 0 ? `${nextList.join(';')};` : 'Utility;';
    setProject((prev) => ({
      ...prev,
      desktop: { ...prev.desktop, categories: nextStr },
    }));
  };

  const navTabs: Array<{ id: WorkspaceTab; label: string; icon: typeof Package }> = [
    { id: 'metadata', label: '01. Control Metadata', icon: Package },
    { id: 'launcher', label: '02. Desktop Launcher', icon: LayoutGrid },
    { id: 'files', label: '03. Files & Payload', icon: FileCode },
    { id: 'scripts', label: '04. Lifecycle Scripts', icon: Terminal },
    { id: 'export', label: '05. Inspect & Export', icon: Settings2 },
  ];

  const desktopPath = `usr/share/applications/${project.metadata.packageName || 'app'}.desktop`;
  const iconPath = `usr/share/icons/hicolor/256x256/apps/${project.metadata.packageName || 'app'}.png`;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200">
        <div className="max-w-[1440px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#workspace"
            onClick={(e) => {
              e.preventDefault();
              setTopView('workspace');
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            MintDeb Studio
          </a>

          <nav className="flex items-center gap-6 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => setTopView('templates')}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
                topView === 'templates'
                  ? 'border-emerald-700 text-slate-900'
                  : 'border-transparent hover:text-slate-900'
              }`}
            >
              Templates
            </button>
            <button
              type="button"
              onClick={() => setTopView('workspace')}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
                topView === 'workspace'
                  ? 'border-emerald-700 text-slate-900'
                  : 'border-transparent hover:text-slate-900'
              }`}
            >
              Workspace
            </button>
            <button
              type="button"
              onClick={() => setTopView('preview')}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
                topView === 'preview'
                  ? 'border-emerald-700 text-slate-900'
                  : 'border-transparent hover:text-slate-900'
              }`}
            >
              App Preview
            </button>
            <button
              type="button"
              onClick={() => setTopView('guide')}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
                topView === 'guide'
                  ? 'border-emerald-700 text-slate-900'
                  : 'border-transparent hover:text-slate-900'
              }`}
            >
              Install Guide
            </button>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              disabled={isBuilding}
              onClick={isRustProject ? handleDownloadScript : handleDownloadDeb}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-400 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {isBuilding ? 'Building...' : isRustProject ? 'Export Rust Builder' : 'Build .deb'}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-8">
        {buildNotice && (
          <div className="mb-6 flex items-center justify-between gap-4 px-4 py-3 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-lg">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>{buildNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setBuildNotice(null)}
              className="text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {topView === 'preview' && (
          <MoonReaderPreview
            project={project}
            iconPngBytes={iconPngBytes}
            onBackToWorkspace={() => setTopView('workspace')}
          />
        )}

        {topView === 'templates' && (
          <section className="max-w-5xl mx-auto space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                  Linux Mint Starter Templates
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Select a Debian package structure preconfigured for Linux Mint Cinnamon, MATE, and Xfce.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTopView('workspace')}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Return to Workspace
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {MINT_TEMPLATES.map((tpl) => {
                const isCurrent = project.templateId === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    className="border border-slate-200 bg-white rounded-lg p-6 flex flex-col justify-between gap-5"
                  >
                    <div>
                      <div className="text-xs text-slate-500 mb-1.5">{tpl.stackLabel}</div>
                      <h2 className="text-lg font-semibold text-slate-900">{tpl.title}</h2>
                      <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">{tpl.subtitle}</p>
                    </div>
                    <div className="flex items-center justify-between pt-4 border-t border-slate-100">
                      <span className="text-xs font-medium text-slate-500">
                        {isCurrent ? 'Active in workspace' : 'Ready to customize'}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleSelectTemplate(tpl.id)}
                        className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          isCurrent
                            ? 'bg-slate-900 text-white hover:bg-slate-800'
                            : 'bg-emerald-700 text-white hover:bg-emerald-800'
                        }`}
                      >
                        {isCurrent ? 'Reload Template' : 'Use Template'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {topView === 'guide' && (
          <InstallGuide
            filename={built.filename}
            packageName={project.metadata.packageName}
            onBackToWorkspace={() => setTopView('workspace')}
          />
        )}

        {topView === 'workspace' && (
          <div className="flex flex-col lg:flex-row gap-8 items-start">
            <aside className="w-full lg:w-[260px] shrink-0 space-y-5">
              <div className="border border-slate-200 bg-white rounded-lg p-4">
                <div className="text-xs text-slate-500">Current Package</div>
                <div className="text-sm font-mono font-semibold text-slate-900 mt-1 truncate">
                  {project.metadata.packageName || 'unnamed'}
                </div>
                <div className="text-xs text-slate-500 mt-0.5 tabular-nums font-mono">
                  v{project.metadata.version || '0.0.0'} · {project.metadata.architecture}
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setTopView('templates')}
                    className="text-xs font-medium text-emerald-700 hover:text-emerald-800 cursor-pointer"
                  >
                    Switch Template
                  </button>
                  <button
                    type="button"
                    onClick={handleResetTemplate}
                    className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset
                  </button>
                </div>
              </div>

              <nav className="border border-slate-200 bg-white rounded-lg p-2 space-y-1">
                {navTabs.map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-emerald-50 text-emerald-900'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      }`}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-emerald-700' : 'text-slate-400'}`} />
                      <span className="truncate">{tab.label}</span>
                    </button>
                  );
                })}
              </nav>

              <div className="border border-slate-200 bg-white rounded-lg p-4">
                {errorCount === 0 ? (
                  <div className="flex items-start gap-2.5 text-xs text-slate-700">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-slate-900">Debian Policy Check Passed</div>
                      <div className="text-slate-500 mt-0.5 tabular-nums">
                        {built.dataEntries.filter((e) => e.type === 'file').length} files ·{' '}
                        {(built.debBytes.length / 1024).toFixed(1)} KiB archive
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-2.5 text-xs text-red-800">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold">
                        {errorCount} {errorCount === 1 ? 'issue' : 'issues'} to resolve
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveTab('export')}
                        className="text-red-700 underline mt-1 cursor-pointer"
                      >
                        Review in Inspect & Export
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </aside>

            <section className="flex-1 min-w-0 w-full space-y-6">
              {activeTab === 'metadata' && (
                <div className="border border-slate-200 bg-white rounded-lg p-6 space-y-6">
                  <div className="pb-4 border-b border-slate-100">
                    <h1 className="text-lg font-semibold text-slate-900">
                      01. Control Metadata (DEBIAN/control)
                    </h1>
                    <p className="text-sm text-slate-600 mt-1">
                      Define how APT, dpkg, and Linux Mint Software Manager identify and resolve your package.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Package Name
                      </label>
                      <input
                        type="text"
                        value={project.metadata.packageName}
                        onChange={(e) =>
                          setProject((prev) => ({
                            ...prev,
                            metadata: { ...prev.metadata, packageName: e.target.value.toLowerCase() },
                          }))
                        }
                        placeholder="my-mint-app"
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                      />
                      <p className="text-[11px] text-slate-500 mt-1">
                        Lowercase letters, digits, hyphens, dots, or plus signs only.
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1.5">
                          Version
                        </label>
                        <input
                          type="text"
                          value={project.metadata.version}
                          onChange={(e) =>
                            setProject((prev) => ({
                              ...prev,
                              metadata: { ...prev.metadata, version: e.target.value },
                            }))
                          }
                          placeholder="1.0.0"
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1.5">
                          Architecture
                        </label>
                        <select
                          value={project.metadata.architecture}
                          onChange={(e) =>
                            setProject((prev) => ({
                              ...prev,
                              metadata: {
                                ...prev.metadata,
                                architecture: e.target.value as DebianArchitecture,
                              },
                            }))
                          }
                          className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                        >
                          <option value="all">all (scripts / Python)</option>
                          <option value="amd64">amd64 (64-bit PC)</option>
                          <option value="arm64">arm64</option>
                          <option value="i386">i386</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Section
                      </label>
                      <select
                        value={project.metadata.section}
                        onChange={(e) =>
                          setProject((prev) => ({
                            ...prev,
                            metadata: { ...prev.metadata, section: e.target.value },
                          }))
                        }
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                      >
                        <option value="utils">utils</option>
                        <option value="admin">admin</option>
                        <option value="devel">devel</option>
                        <option value="editors">editors</option>
                        <option value="graphics">graphics</option>
                        <option value="net">net</option>
                        <option value="sound">sound</option>
                        <option value="video">video</option>
                        <option value="misc">misc</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Priority
                      </label>
                      <select
                        value={project.metadata.priority}
                        onChange={(e) =>
                          setProject((prev) => ({
                            ...prev,
                            metadata: {
                              ...prev.metadata,
                              priority: e.target.value as DebianPriority,
                            },
                          }))
                        }
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                      >
                        <option value="optional">optional</option>
                        <option value="standard">standard</option>
                        <option value="extra">extra</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Maintainer Name
                      </label>
                      <input
                        type="text"
                        value={project.metadata.maintainerName}
                        onChange={(e) =>
                          setProject((prev) => ({
                            ...prev,
                            metadata: { ...prev.metadata, maintainerName: e.target.value },
                          }))
                        }
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Maintainer Email
                      </label>
                      <input
                        type="email"
                        value={project.metadata.maintainerEmail}
                        onChange={(e) =>
                          setProject((prev) => ({
                            ...prev,
                            metadata: { ...prev.metadata, maintainerEmail: e.target.value },
                          }))
                        }
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      APT Dependencies (Depends)
                    </label>
                    <input
                      type="text"
                      value={project.metadata.depends}
                      onChange={(e) =>
                        setProject((prev) => ({
                          ...prev,
                          metadata: { ...prev.metadata, depends: e.target.value },
                        }))
                      }
                      placeholder="python3, python3-gi, gir1.2-gtk-3.0"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      <span className="text-[11px] text-slate-500 mr-1">Quick add:</span>
                      {COMMON_MINT_DEPS.map((dep) => (
                        <button
                          key={dep}
                          type="button"
                          onClick={() => addDependency(dep)}
                          className="px-2 py-1 text-[11px] font-mono text-slate-700 bg-slate-50 border border-slate-200 rounded hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          + {dep}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Homepage URL (optional)
                    </label>
                    <input
                      type="url"
                      value={project.metadata.homepage}
                      onChange={(e) =>
                        setProject((prev) => ({
                          ...prev,
                          metadata: { ...prev.metadata, homepage: e.target.value },
                        }))
                      }
                      placeholder="https://github.com/yourname/your-app"
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-medium text-slate-700">
                        Short Description (1-line synopsis)
                      </label>
                      <span className="text-[11px] text-slate-500 tabular-nums font-mono">
                        {project.metadata.shortDescription.length}/72 chars
                      </span>
                    </div>
                    <input
                      type="text"
                      value={project.metadata.shortDescription}
                      onChange={(e) =>
                        setProject((prev) => ({
                          ...prev,
                          metadata: { ...prev.metadata, shortDescription: e.target.value },
                        }))
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Extended Description
                    </label>
                    <textarea
                      rows={4}
                      value={project.metadata.longDescription}
                      onChange={(e) =>
                        setProject((prev) => ({
                          ...prev,
                          metadata: { ...prev.metadata, longDescription: e.target.value },
                        }))
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                  </div>
                </div>
              )}

              {activeTab === 'launcher' && (
                <div className="space-y-6">
                  <div className="border border-slate-200 bg-white rounded-lg p-6 space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
                      <div>
                        <h2 className="text-lg font-semibold text-slate-900">
                          02. Desktop Launcher (.desktop)
                        </h2>
                        <p className="text-sm text-slate-600 mt-1">
                          Registers your application inside the Linux Mint Cinnamon start menu.
                        </p>
                      </div>

                      <label className="inline-flex items-center gap-2.5 text-sm font-medium text-slate-800 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={project.desktop.enabled}
                          onChange={(e) =>
                            setProject((prev) => ({
                              ...prev,
                              desktop: { ...prev.desktop, enabled: e.target.checked },
                            }))
                          }
                          className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                        />
                        Include Menu Launcher & Icon
                      </label>
                    </div>

                    {project.desktop.enabled ? (
                      <div className="space-y-5">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1.5">
                              Menu Display Name
                            </label>
                            <input
                              type="text"
                              value={project.desktop.displayName}
                              onChange={(e) =>
                                setProject((prev) => ({
                                  ...prev,
                                  desktop: { ...prev.desktop, displayName: e.target.value },
                                }))
                              }
                              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                            />
                          </div>

                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1.5">
                              Exec Command
                            </label>
                            <input
                              type="text"
                              value={project.desktop.execCommand}
                              onChange={(e) =>
                                setProject((prev) => ({
                                  ...prev,
                                  desktop: { ...prev.desktop, execCommand: e.target.value },
                                }))
                              }
                              className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1.5">
                            Menu Tooltip Comment
                          </label>
                          <input
                            type="text"
                            value={project.desktop.comment}
                            onChange={(e) =>
                              setProject((prev) => ({
                                ...prev,
                                desktop: { ...prev.desktop, comment: e.target.value },
                              }))
                            }
                            className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1.5">
                            Cinnamon Menu Categories
                          </label>
                          <input
                            type="text"
                            value={project.desktop.categories}
                            onChange={(e) =>
                              setProject((prev) => ({
                                ...prev,
                                desktop: { ...prev.desktop, categories: e.target.value },
                              }))
                            }
                            className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                          />
                          <div className="flex flex-wrap gap-1.5 mt-2">
                            {DESKTOP_CATEGORIES.map((cat) => {
                              const active = project.desktop.categories
                                .split(';')
                                .map((s) => s.trim())
                                .includes(cat);
                              return (
                                <button
                                  key={cat}
                                  type="button"
                                  onClick={() => toggleCategory(cat)}
                                  className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                    active
                                      ? 'bg-emerald-50 border-emerald-600 text-emerald-800'
                                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                                  }`}
                                >
                                  {cat}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1.5">
                            Supported File MIME Types (optional)
                          </label>
                          <input
                            type="text"
                            value={project.desktop.mimeTypes ?? ''}
                            onChange={(e) =>
                              setProject((prev) => ({
                                ...prev,
                                desktop: { ...prev.desktop, mimeTypes: e.target.value },
                              }))
                            }
                            placeholder="application/epub+zip;application/pdf;text/plain;"
                            className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                          />
                        </div>

                        <div className="flex flex-wrap gap-6 pt-2">
                          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={project.desktop.terminal}
                              onChange={(e) =>
                                setProject((prev) => ({
                                  ...prev,
                                  desktop: { ...prev.desktop, terminal: e.target.checked },
                                }))
                              }
                              className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                            />
                            Run inside a Terminal window (Terminal=true)
                          </label>

                          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={project.desktop.startupNotify}
                              onChange={(e) =>
                                setProject((prev) => ({
                                  ...prev,
                                  desktop: { ...prev.desktop, startupNotify: e.target.checked },
                                }))
                              }
                              className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                            />
                            Enable Startup Notification
                          </label>
                        </div>
                      </div>
                    ) : (
                      <p className="text-sm text-slate-600">
                        Menu launcher is disabled for this package (recommended for CLI-only tools or background systemd services).
                      </p>
                    )}
                  </div>

                  {project.desktop.enabled && (
                    <IconDesigner
                      icon={project.icon}
                      packageName={project.metadata.packageName}
                      displayName={project.desktop.displayName}
                      comment={project.desktop.comment}
                      onChange={(nextIcon) =>
                        setProject((prev) => ({ ...prev, icon: nextIcon }))
                      }
                    />
                  )}
                </div>
              )}

              {activeTab === 'files' && (
                <FilesEditor
                  files={project.files}
                  desktopEnabled={project.desktop.enabled}
                  desktopPath={desktopPath}
                  desktopPreview={desktopPreview}
                  iconPath={iconPath}
                  onChange={(nextFiles) =>
                    setProject((prev) => ({ ...prev, files: nextFiles }))
                  }
                />
              )}

              {activeTab === 'scripts' && (
                <div className="border border-slate-200 bg-white rounded-lg p-6 space-y-6">
                  <div className="pb-4 border-b border-slate-100">
                    <h2 className="text-lg font-semibold text-slate-900">
                      04. Maintainer Lifecycle Scripts
                    </h2>
                    <p className="text-sm text-slate-600 mt-1">
                      Shell hooks executed by <span className="font-mono text-xs">dpkg</span> during installation and removal.
                    </p>
                  </div>

                  <div className="space-y-5">
                    <div className="border border-slate-200 rounded-md p-4 space-y-3">
                      <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={project.scripts.usePostinst}
                          onChange={(e) =>
                            setProject((prev) => ({
                              ...prev,
                              scripts: { ...prev.scripts, usePostinst: e.target.checked },
                            }))
                          }
                          className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                        />
                        DEBIAN/postinst (runs after package files are unpacked)
                      </label>
                      {project.scripts.usePostinst && (
                        <textarea
                          rows={7}
                          spellCheck={false}
                          value={project.scripts.postinst}
                          onChange={(e) =>
                            setProject((prev) => ({
                              ...prev,
                              scripts: { ...prev.scripts, postinst: e.target.value },
                            }))
                          }
                          className="w-full p-3 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-emerald-600"
                        />
                      )}
                    </div>

                    <div className="border border-slate-200 rounded-md p-4 space-y-3">
                      <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={project.scripts.usePrerm}
                          onChange={(e) =>
                            setProject((prev) => ({
                              ...prev,
                              scripts: { ...prev.scripts, usePrerm: e.target.checked },
                            }))
                          }
                          className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                        />
                        DEBIAN/prerm (runs before package files are removed)
                      </label>
                      {project.scripts.usePrerm && (
                        <textarea
                          rows={5}
                          spellCheck={false}
                          value={project.scripts.prerm}
                          onChange={(e) =>
                            setProject((prev) => ({
                              ...prev,
                              scripts: { ...prev.scripts, prerm: e.target.value },
                            }))
                          }
                          className="w-full p-3 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-emerald-600"
                        />
                      )}
                    </div>

                    <div className="border border-slate-200 rounded-md p-4 space-y-3">
                      <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={project.scripts.usePostrm}
                          onChange={(e) =>
                            setProject((prev) => ({
                              ...prev,
                              scripts: { ...prev.scripts, usePostrm: e.target.checked },
                            }))
                          }
                          className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                        />
                        DEBIAN/postrm (runs after package files are removed)
                      </label>
                      {project.scripts.usePostrm && (
                        <textarea
                          rows={5}
                          spellCheck={false}
                          value={project.scripts.postrm}
                          onChange={(e) =>
                            setProject((prev) => ({
                              ...prev,
                              scripts: { ...prev.scripts, postrm: e.target.value },
                            }))
                          }
                          className="w-full p-3 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-emerald-600"
                        />
                      )}
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'export' && (
                <PackageInspector
                  built={built}
                  issues={issues}
                  isBuilding={isBuilding}
                  isRustProject={isRustProject}
                  onDownloadDeb={handleDownloadDeb}
                  onDownloadScript={handleDownloadScript}
                />
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
