interface InstallGuideProps {
  filename: string;
  packageName: string;
  onBackToWorkspace: () => void;
}

export function InstallGuide({
  filename,
  packageName,
  onBackToWorkspace,
}: InstallGuideProps) {
  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="border border-slate-200 bg-white rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-xl font-semibold text-slate-900">
              Installing Your .deb Package on Linux Mint
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              Compatible with Linux Mint 21 and 22 (Cinnamon, MATE, and Xfce editions).
            </p>
          </div>
          <button
            type="button"
            onClick={onBackToWorkspace}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Back to Workspace
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-5">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              01. Graphical Install (GDebi)
            </h3>
            <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
              Linux Mint includes <strong>GDebi Package Installer</strong> by default. Open your Downloads folder in Nemo, double-click{' '}
              <span className="font-mono text-xs text-slate-900">{filename}</span>, and click <strong>Install Package</strong>. GDebi resolves any listed dependencies automatically.
            </p>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              02. Terminal Install (APT)
            </h3>
            <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
              Using <span className="font-mono text-xs">apt</span> installs both your local package and any required system libraries:
            </p>
            <pre className="mt-2.5 text-xs font-mono bg-slate-900 text-slate-100 rounded-md p-3 overflow-x-auto">
{`cd ~/Downloads
sudo apt update
sudo apt install ./${filename}`}
            </pre>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="border border-slate-200 bg-white rounded-lg p-6">
          <h3 className="text-sm font-semibold text-slate-900">03. Verify & Inspect Before Installing</h3>
          <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
            You can audit every file, permission bit, and metadata field inside the generated archive using standard Debian tools:
          </p>
          <pre className="mt-3 text-xs font-mono bg-slate-50 border border-slate-200 text-slate-800 rounded-md p-3 overflow-x-auto">
{`dpkg -I ${filename}
dpkg -c ${filename}`}
          </pre>
        </div>

        <div className="border border-slate-200 bg-white rounded-lg p-6">
          <h3 className="text-sm font-semibold text-slate-900">04. Clean Removal</h3>
          <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
            Removing the package deletes all tracked binaries, desktop shortcuts, and icons cleanly from your Linux Mint system:
          </p>
          <pre className="mt-3 text-xs font-mono bg-slate-50 border border-slate-200 text-slate-800 rounded-md p-3 overflow-x-auto">
{`sudo apt remove ${packageName || 'my-app'}`}
          </pre>
        </div>
      </div>

      <div className="border border-slate-200 bg-white rounded-lg p-6 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Running Android Apps (.apk / .xapk) on Linux Mint
          </h3>
          <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
            An Android <span className="font-mono text-xs">.xapk</span> file cannot be converted directly into a native Linux <span className="font-mono text-xs">.deb</span> package because it contains Android ART bytecode and Android system libraries. On Linux Mint, you have two clean paths:
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-1">
          <div className="bg-slate-50 border border-slate-200 rounded-md p-4">
            <div className="text-xs font-semibold text-slate-900">
              Option A: Native Linux Mint Reader (.deb &amp; Rust Pro v4)
            </div>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Use the <strong>Mint Moon Reader</strong> templates in the Templates tab — choose the flagship <strong>Rust Pro v4</strong> build script (MuPDF PDF annotations/outlines/reflow, EPUB/DOCX/MOBI/CBZ, WebDAV PROPFIND + Keyring, Wi-Fi LAN upload, StarDict + AI dictionary, and sentence TTS) or the instant Python/GTK3 <span className="font-mono">.deb</span>.
            </p>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-md p-4">
            <div className="text-xs font-semibold text-slate-900">
              Option B: Run the Android .xapk via Waydroid
            </div>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Install <span className="font-mono">waydroid</span> and <span className="font-mono">weston</span> (since Mint Cinnamon uses X11), extract the <span className="font-mono">.xapk</span> (it is a ZIP containing <span className="font-mono">.apk</span> splits), and install them inside Waydroid with <span className="font-mono">adb install-multiple</span>.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
