import { gzipSync } from 'fflate';
import { md5Hex } from './md5';

export type DebianArchitecture = 'all' | 'amd64' | 'arm64' | 'i386';
export type DebianPriority = 'optional' | 'standard' | 'important' | 'extra';

export interface PackageMetadata {
  packageName: string;
  version: string;
  architecture: DebianArchitecture;
  section: string;
  priority: DebianPriority;
  maintainerName: string;
  maintainerEmail: string;
  depends: string;
  homepage: string;
  shortDescription: string;
  longDescription: string;
}

export interface DesktopLauncherConfig {
  enabled: boolean;
  displayName: string;
  comment: string;
  execCommand: string;
  categories: string;
  terminal: boolean;
  startupNotify: boolean;
  keywords: string;
  mimeTypes?: string;
}

export interface IconConfig {
  mode: 'preset' | 'uploaded';
  accentColor: string;
  surfaceColor: string;
  glyph: 'mint-leaf' | 'terminal' | 'window' | 'globe' | 'gear' | 'box';
  label: string;
  uploadedDataUrl: string | null;
}

export interface PackageFileEntry {
  id: string;
  path: string; // relative to package root, e.g. "usr/bin/my-app"
  content: string;
  executable: boolean;
  readonly?: boolean;
}

export interface MaintainerScripts {
  usePostinst: boolean;
  postinst: string;
  usePrerm: boolean;
  prerm: string;
  usePostrm: boolean;
  postrm: string;
}

export interface DebProject {
  templateId: string;
  metadata: PackageMetadata;
  desktop: DesktopLauncherConfig;
  icon: IconConfig;
  files: PackageFileEntry[];
  scripts: MaintainerScripts;
}

export interface ValidationIssue {
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface ResolvedArchiveEntry {
  tarPath: string;
  type: 'dir' | 'file';
  mode: number;
  size: number;
  md5?: string;
  bytes?: Uint8Array;
}

export interface BuiltDebPackage {
  filename: string;
  debBytes: Uint8Array;
  controlText: string;
  desktopText: string | null;
  md5sumsText: string;
  installedSizeKiB: number;
  dataEntries: ResolvedArchiveEntry[];
  controlEntries: ResolvedArchiveEntry[];
}

const textEncoder = new TextEncoder();

export function normalizeArchivePath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
}

export function validateDebProject(project: DebProject): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const { metadata, desktop, files } = project;

  if (!/^[a-z0-9][a-z0-9+.-]+$/.test(metadata.packageName) || metadata.packageName.length < 2) {
    issues.push({
      field: 'packageName',
      message: 'Package name must be at least 2 characters using lowercase letters, digits, +, ., or -.',
      severity: 'error',
    });
  }

  if (!/^[0-9][a-zA-Z0-9.+~:-]*$/.test(metadata.version)) {
    issues.push({
      field: 'version',
      message: 'Version must start with a digit (for example, 1.0.0 or 1.2.0-1).',
      severity: 'error',
    });
  }

  if (!metadata.maintainerName.trim() || !metadata.maintainerEmail.includes('@')) {
    issues.push({
      field: 'maintainer',
      message: 'Maintainer name and a valid email address are required by Debian policy.',
      severity: 'error',
    });
  }

  if (!metadata.shortDescription.trim()) {
    issues.push({
      field: 'shortDescription',
      message: 'Short description synopsis cannot be empty.',
      severity: 'error',
    });
  } else if (metadata.shortDescription.length > 72) {
    issues.push({
      field: 'shortDescription',
      message: 'Short description should stay under 72 characters for apt/gdebi display.',
      severity: 'warning',
    });
  }

  if (files.length === 0) {
    issues.push({
      field: 'files',
      message: 'Add at least one file to the package payload.',
      severity: 'error',
    });
  }

  const seenPaths = new Set<string>();
  for (const file of files) {
    const clean = normalizeArchivePath(file.path);
    if (!clean) {
      issues.push({
        field: 'files',
        message: 'A payload file has an empty install path.',
        severity: 'error',
      });
      continue;
    }
    if (clean.includes('..')) {
      issues.push({
        field: 'files',
        message: `Invalid relative traversal in path "${clean}".`,
        severity: 'error',
      });
    }
    if (seenPaths.has(clean)) {
      issues.push({
        field: 'files',
        message: `Duplicate install path "${clean}".`,
        severity: 'error',
      });
    }
    seenPaths.add(clean);
  }

  if (desktop.enabled && !desktop.displayName.trim()) {
    issues.push({
      field: 'desktopName',
      message: 'Desktop entry display name is required when launcher is enabled.',
      severity: 'error',
    });
  }

  return issues;
}

export function generateDesktopEntryText(project: DebProject): string {
  const { desktop, metadata } = project;
  const execLine = desktop.execCommand.trim() || metadata.packageName;
  const categories = desktop.categories.trim().endsWith(';')
    ? desktop.categories.trim()
    : `${desktop.categories.trim() || 'Utility'};`;

  const lines = [
    '[Desktop Entry]',
    'Version=1.0',
    'Type=Application',
    `Name=${desktop.displayName.trim() || metadata.packageName}`,
    `Comment=${desktop.comment.trim() || metadata.shortDescription.trim()}`,
    `Exec=${execLine}`,
    `Icon=${metadata.packageName}`,
    `Terminal=${desktop.terminal ? 'true' : 'false'}`,
    `Categories=${categories}`,
    `StartupNotify=${desktop.startupNotify ? 'true' : 'false'}`,
  ];

  if (desktop.keywords.trim()) {
    const kw = desktop.keywords.trim().endsWith(';')
      ? desktop.keywords.trim()
      : `${desktop.keywords.trim()};`;
    lines.push(`Keywords=${kw}`);
  }

  if (desktop.mimeTypes && desktop.mimeTypes.trim()) {
    const mimes = desktop.mimeTypes.trim().endsWith(';')
      ? desktop.mimeTypes.trim()
      : `${desktop.mimeTypes.trim()};`;
    lines.push(`MimeType=${mimes}`);
  }

  return `${lines.join('\n')}\n`;
}

export function generateControlFileText(
  metadata: PackageMetadata,
  installedSizeKiB: number
): string {
  const lines = [
    `Package: ${metadata.packageName.trim()}`,
    `Version: ${metadata.version.trim()}`,
    `Section: ${metadata.section.trim() || 'utils'}`,
    `Priority: ${metadata.priority}`,
    `Architecture: ${metadata.architecture}`,
    `Installed-Size: ${installedSizeKiB}`,
    `Maintainer: ${metadata.maintainerName.trim()} <${metadata.maintainerEmail.trim()}>`,
  ];

  if (metadata.depends.trim()) {
    lines.push(`Depends: ${metadata.depends.trim()}`);
  }

  if (metadata.homepage.trim()) {
    lines.push(`Homepage: ${metadata.homepage.trim()}`);
  }

  lines.push(`Description: ${metadata.shortDescription.trim()}`);
  const longLines = metadata.longDescription.replace(/\r\n/g, '\n').split('\n');
  for (const rawLine of longLines) {
    const trimmedRight = rawLine.replace(/\s+$/, '');
    if (trimmedRight.length === 0) {
      lines.push(' .');
    } else {
      lines.push(` ${trimmedRight}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function writeAscii(buf: Uint8Array, offset: number, length: number, value: string): void {
  const bytes = textEncoder.encode(value);
  const count = Math.min(bytes.length, length);
  for (let i = 0; i < count; i++) {
    buf[offset + i] = bytes[i];
  }
}

function splitUstarPath(tarPath: string): { name: string; prefix: string } {
  if (textEncoder.encode(tarPath).length <= 100) {
    return { name: tarPath, prefix: '' };
  }
  const parts = tarPath.split('/');
  for (let i = parts.length - 1; i > 0; i--) {
    const prefix = parts.slice(0, i).join('/');
    const name = parts.slice(i).join('/');
    if (
      textEncoder.encode(prefix).length <= 155 &&
      textEncoder.encode(name).length <= 100
    ) {
      return { name, prefix };
    }
  }
  return {
    name: tarPath.slice(-100),
    prefix: '',
  };
}

function createTarHeader(
  tarPath: string,
  type: 'dir' | 'file',
  mode: number,
  size: number,
  mtimeSeconds: number
): Uint8Array {
  const header = new Uint8Array(512);
  const { name, prefix } = splitUstarPath(tarPath);

  writeAscii(header, 0, 100, name);
  writeAscii(header, 100, 8, `${mode.toString(8).padStart(7, '0')}\0`);
  writeAscii(header, 108, 8, '0000000\0');
  writeAscii(header, 116, 8, '0000000\0');
  writeAscii(header, 124, 12, `${size.toString(8).padStart(11, '0')}\0`);
  writeAscii(header, 136, 12, `${mtimeSeconds.toString(8).padStart(11, '0')}\0`);

  // Checksum field filled with spaces during computation
  for (let i = 148; i < 156; i++) {
    header[i] = 0x20;
  }

  header[156] = type === 'dir' ? 0x35 : 0x30; // '5' for dir, '0' for regular file
  writeAscii(header, 257, 6, 'ustar\0');
  writeAscii(header, 263, 2, '00');
  writeAscii(header, 265, 32, 'root');
  writeAscii(header, 297, 32, 'root');
  if (prefix) {
    writeAscii(header, 345, 155, prefix);
  }

  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += header[i];
  }
  writeAscii(header, 148, 8, `${sum.toString(8).padStart(6, '0')}\0 `);

  return header;
}

function buildTarArchive(entries: ResolvedArchiveEntry[], mtimeSeconds: number): Uint8Array {
  const chunks: Uint8Array[] = [];

  for (const entry of entries) {
    const data = entry.type === 'file' ? (entry.bytes ?? new Uint8Array(0)) : new Uint8Array(0);
    const header = createTarHeader(entry.tarPath, entry.type, entry.mode, data.length, mtimeSeconds);
    chunks.push(header);

    if (data.length > 0) {
      chunks.push(data);
      const remainder = data.length % 512;
      if (remainder !== 0) {
        chunks.push(new Uint8Array(512 - remainder));
      }
    }
  }

  // Two 512-byte zero blocks terminate a tar archive
  chunks.push(new Uint8Array(1024));

  const totalLength = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function createArHeader(name: string, size: number, mtimeSeconds: number): Uint8Array {
  const header = new Uint8Array(60);
  header.fill(0x20); // space padded

  writeAscii(header, 0, 16, name.slice(0, 16));
  writeAscii(header, 16, 12, String(mtimeSeconds).slice(0, 12));
  writeAscii(header, 28, 6, '0');
  writeAscii(header, 34, 6, '0');
  writeAscii(header, 40, 8, '100644');
  writeAscii(header, 48, 10, String(size).slice(0, 10));
  header[58] = 0x60; // '`'
  header[59] = 0x0a; // '\n'

  return header;
}

function buildArArchive(
  members: Array<{ name: string; data: Uint8Array }>,
  mtimeSeconds: number
): Uint8Array {
  const magic = textEncoder.encode('!<arch>\n');
  const parts: Uint8Array[] = [magic];

  for (const member of members) {
    parts.push(createArHeader(member.name, member.data.length, mtimeSeconds));
    parts.push(member.data);
    if (member.data.length % 2 === 1) {
      parts.push(new Uint8Array([0x0a]));
    }
  }

  const totalLength = parts.reduce((acc, p) => acc + p.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function buildDebPackage(
  project: DebProject,
  iconPngBytes: Uint8Array | null
): BuiltDebPackage {
  const mtimeSeconds = Math.floor(Date.now() / 1000);
  const rawFiles: Array<{ path: string; bytes: Uint8Array; mode: number }> = [];

  for (const file of project.files) {
    const clean = normalizeArchivePath(file.path);
    if (!clean) continue;
    rawFiles.push({
      path: clean,
      bytes: textEncoder.encode(file.content.replace(/\r\n/g, '\n')),
      mode: file.executable ? 0o755 : 0o644,
    });
  }

  let desktopText: string | null = null;
  if (project.desktop.enabled) {
    desktopText = generateDesktopEntryText(project);
    const desktopPath = `usr/share/applications/${project.metadata.packageName}.desktop`;
    if (!rawFiles.some((f) => f.path === desktopPath)) {
      rawFiles.push({
        path: desktopPath,
        bytes: textEncoder.encode(desktopText),
        mode: 0o644,
      });
    }
  }

  if (project.desktop.enabled && iconPngBytes && iconPngBytes.length > 0) {
    const iconPath = `usr/share/icons/hicolor/256x256/apps/${project.metadata.packageName}.png`;
    if (!rawFiles.some((f) => f.path === iconPath)) {
      rawFiles.push({
        path: iconPath,
        bytes: iconPngBytes,
        mode: 0o644,
      });
    }
  }

  rawFiles.sort((a, b) => a.path.localeCompare(b.path));

  // Collect all unique parent directories
  const dirSet = new Set<string>(['.']);
  for (const file of rawFiles) {
    const segments = file.path.split('/');
    for (let i = 1; i < segments.length; i++) {
      dirSet.add(`./${segments.slice(0, i).join('/')}`);
    }
  }
  const sortedDirs = Array.from(dirSet).sort((a, b) => a.localeCompare(b));

  const dataEntries: ResolvedArchiveEntry[] = sortedDirs.map((dir) => ({
    tarPath: dir === '.' ? './' : `${dir}/`,
    type: 'dir',
    mode: 0o755,
    size: 0,
  }));

  const md5Lines: string[] = [];
  let totalPayloadBytes = 0;

  for (const file of rawFiles) {
    const digest = md5Hex(file.bytes);
    md5Lines.push(`${digest}  ${file.path}`);
    totalPayloadBytes += file.bytes.length;
    dataEntries.push({
      tarPath: `./${file.path}`,
      type: 'file',
      mode: file.mode,
      size: file.bytes.length,
      md5: digest,
      bytes: file.bytes,
    });
  }

  const installedSizeKiB = Math.max(1, Math.ceil(totalPayloadBytes / 1024));
  const controlText = generateControlFileText(project.metadata, installedSizeKiB);
  const md5sumsText = md5Lines.length > 0 ? `${md5Lines.join('\n')}\n` : '';

  const controlEntries: ResolvedArchiveEntry[] = [
    {
      tarPath: './',
      type: 'dir',
      mode: 0o755,
      size: 0,
    },
    {
      tarPath: './control',
      type: 'file',
      mode: 0o644,
      size: textEncoder.encode(controlText).length,
      bytes: textEncoder.encode(controlText),
    },
  ];

  if (md5sumsText) {
    const md5Bytes = textEncoder.encode(md5sumsText);
    controlEntries.push({
      tarPath: './md5sums',
      type: 'file',
      mode: 0o644,
      size: md5Bytes.length,
      bytes: md5Bytes,
    });
  }

  const optionalScripts: Array<{ enabled: boolean; name: string; content: string }> = [
    { enabled: project.scripts.usePostinst, name: './postinst', content: project.scripts.postinst },
    { enabled: project.scripts.usePrerm, name: './prerm', content: project.scripts.prerm },
    { enabled: project.scripts.usePostrm, name: './postrm', content: project.scripts.postrm },
  ];

  for (const script of optionalScripts) {
    if (script.enabled && script.content.trim()) {
      const normalized = `${script.content.replace(/\r\n/g, '\n').trimEnd()}\n`;
      const scriptBytes = textEncoder.encode(normalized);
      controlEntries.push({
        tarPath: script.name,
        type: 'file',
        mode: 0o755,
        size: scriptBytes.length,
        bytes: scriptBytes,
      });
    }
  }

  const controlTar = buildTarArchive(controlEntries, mtimeSeconds);
  const dataTar = buildTarArchive(dataEntries, mtimeSeconds);

  const controlTarGz = gzipSync(controlTar, { level: 9, mtime: mtimeSeconds });
  const dataTarGz = gzipSync(dataTar, { level: 9, mtime: mtimeSeconds });
  const debianBinary = textEncoder.encode('2.0\n');

  const debBytes = buildArArchive(
    [
      { name: 'debian-binary', data: debianBinary },
      { name: 'control.tar.gz', data: controlTarGz },
      { name: 'data.tar.gz', data: dataTarGz },
    ],
    mtimeSeconds
  );

  const filename = `${project.metadata.packageName}_${project.metadata.version}_${project.metadata.architecture}.deb`;

  return {
    filename,
    debBytes,
    controlText,
    desktopText,
    md5sumsText,
    installedSizeKiB,
    dataEntries,
    controlEntries,
  };
}

export function generateShellBuildScript(project: DebProject): string {
  const pkg = project.metadata.packageName;
  const ver = project.metadata.version;
  const arch = project.metadata.architecture;
  const buildDir = `${pkg}_${ver}_${arch}`;

  const lines: string[] = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    `PKG_DIR="${buildDir}"`,
    'rm -rf "$PKG_DIR"',
    'mkdir -p "$PKG_DIR/DEBIAN"',
    '',
  ];

  let totalBytes = 0;
  for (const f of project.files) {
    totalBytes += textEncoder.encode(f.content).length;
    const clean = normalizeArchivePath(f.path);
    const dir = clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/')) : '';
    if (dir) {
      lines.push(`mkdir -p "$PKG_DIR/${dir}"`);
    }
    lines.push(`cat << 'MINTDEB_EOF' > "$PKG_DIR/${clean}"`);
    lines.push(f.content.replace(/\r\n/g, '\n').trimEnd());
    lines.push('MINTDEB_EOF');
    if (f.executable) {
      lines.push(`chmod 0755 "$PKG_DIR/${clean}"`);
    } else {
      lines.push(`chmod 0644 "$PKG_DIR/${clean}"`);
    }
    lines.push('');
  }

  if (project.desktop.enabled) {
    const desktopText = generateDesktopEntryText(project);
    lines.push('mkdir -p "$PKG_DIR/usr/share/applications"');
    lines.push(`cat << 'MINTDEB_EOF' > "$PKG_DIR/usr/share/applications/${pkg}.desktop"`);
    lines.push(desktopText.trimEnd());
    lines.push('MINTDEB_EOF');
    lines.push(`chmod 0644 "$PKG_DIR/usr/share/applications/${pkg}.desktop"`);
    lines.push('');
  }

  const controlText = generateControlFileText(
    project.metadata,
    Math.max(1, Math.ceil(totalBytes / 1024))
  );
  lines.push('cat << \'MINTDEB_EOF\' > "$PKG_DIR/DEBIAN/control"');
  lines.push(controlText.trimEnd());
  lines.push('MINTDEB_EOF');
  lines.push('');

  const scripts: Array<{ enabled: boolean; name: string; content: string }> = [
    { enabled: project.scripts.usePostinst, name: 'postinst', content: project.scripts.postinst },
    { enabled: project.scripts.usePrerm, name: 'prerm', content: project.scripts.prerm },
    { enabled: project.scripts.usePostrm, name: 'postrm', content: project.scripts.postrm },
  ];

  for (const s of scripts) {
    if (s.enabled && s.content.trim()) {
      lines.push(`cat << 'MINTDEB_EOF' > "$PKG_DIR/DEBIAN/${s.name}"`);
      lines.push(s.content.replace(/\r\n/g, '\n').trimEnd());
      lines.push('MINTDEB_EOF');
      lines.push(`chmod 0755 "$PKG_DIR/DEBIAN/${s.name}"`);
      lines.push('');
    }
  }

  lines.push('dpkg-deb --build --root-owner-group "$PKG_DIR"');
  lines.push(`echo "Built ${buildDir}.deb — install on Linux Mint with: sudo apt install ./${buildDir}.deb"`);
  lines.push('');

  return lines.join('\n');
}

export function generateRustDebBuildScript(project: DebProject): string {
  const pkg = project.metadata.packageName;
  const ver = project.metadata.version;
  const lines: string[] = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    'ARCH="$(dpkg --print-architecture)"',
    `PKG_NAME="${pkg}"`,
    `PKG_VER="${ver}"`,
    'SRC_DIR="$PWD/${PKG_NAME}-src"',
    'PKG_DIR="$PWD/${PKG_NAME}_${PKG_VER}_${ARCH}"',
    '',
    'echo "1/4 Installing Rust toolchain, GTK3, Poppler, and MuPDF dependencies via apt..."',
    'sudo apt-get update',
    'RUST_APT_PKGS=""',
    'if ! command -v cargo >/dev/null 2>&1; then',
    '  RUST_APT_PKGS="cargo rustc"',
    'fi',
    'sudo DEBIAN_FRONTEND=noninteractive apt-get install -y $RUST_APT_PKGS dpkg-dev libgtk-3-dev libcairo2-dev libpoppler-glib-dev librsvg2-common pkg-config build-essential mupdf-tools qpdf sqlite3 libsecret-tools unzip poppler-utils djvulibre-bin p7zip-full speech-dispatcher curl rclone',
    'echo "Rust toolchain: $(rustc --version)"',
    '',
    'echo "2/4 Extracting Rust project files..."',
    'rm -rf "$SRC_DIR/src" "$SRC_DIR/Cargo.toml" "$SRC_DIR/build.rs" "$PKG_DIR"',
    'mkdir -p "$SRC_DIR/src"',
    '',
  ];

  for (const f of project.files) {
    const clean = normalizeArchivePath(f.path);
    // Map usr/src/<pkg>/... into $SRC_DIR/...
    const prefix = `usr/src/${pkg}/`;
    const rel = clean.startsWith(prefix) ? clean.slice(prefix.length) : clean;
    const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    if (dir) {
      lines.push(`mkdir -p "$SRC_DIR/${dir}"`);
    }
    lines.push(`cat << 'MINTDEB_RUST_EOF' > "$SRC_DIR/${rel}"`);
    lines.push(f.content.replace(/\r\n/g, '\n').trimEnd());
    lines.push('MINTDEB_RUST_EOF');
    lines.push('');
  }

  lines.push('echo "3/4 Compiling release binary (optimized for low-memory PCs)..."');
  lines.push('(cd "$SRC_DIR" && cargo build --release)');
  lines.push('');
  lines.push('echo "4/4 Packaging Debian .deb archive..."');
  lines.push('mkdir -p "$PKG_DIR/DEBIAN" "$PKG_DIR/usr/bin"');
  lines.push('cp "$SRC_DIR/target/release/${PKG_NAME}" "$PKG_DIR/usr/bin/${PKG_NAME}"');
  lines.push('chmod 0755 "$PKG_DIR/usr/bin/${PKG_NAME}"');
  lines.push('');

  if (project.desktop.enabled) {
    const desktopText = generateDesktopEntryText(project);
    const label = (project.icon.label || 'MR').slice(0, 2).toUpperCase();
    lines.push('mkdir -p "$PKG_DIR/usr/share/applications" "$PKG_DIR/usr/share/icons/hicolor/scalable/apps"');
    lines.push('cat << \'MINTDEB_RUST_EOF\' > "$PKG_DIR/usr/share/applications/${PKG_NAME}.desktop"');
    lines.push(desktopText.trimEnd());
    lines.push('MINTDEB_RUST_EOF');
    lines.push('chmod 0644 "$PKG_DIR/usr/share/applications/${PKG_NAME}.desktop"');
    lines.push('cat << \'MINTDEB_RUST_EOF\' > "$PKG_DIR/usr/share/icons/hicolor/scalable/apps/${PKG_NAME}.svg"');
    lines.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect x="8" y="8" width="112" height="112" rx="24" fill="${project.icon.surfaceColor}"/><text x="64" y="76" font-family="sans-serif" font-size="44" font-weight="700" text-anchor="middle" fill="#ffffff">${label}</text></svg>`);
    lines.push('MINTDEB_RUST_EOF');
    lines.push('chmod 0644 "$PKG_DIR/usr/share/icons/hicolor/scalable/apps/${PKG_NAME}.svg"');
    lines.push('');
  }

  const controlTemplate = generateControlFileText(
    { ...project.metadata, architecture: 'amd64' },
    4096
  )
    .replace(/([\\`$])/g, '\\$1')
    .replace(/^Architecture: .*$/m, 'Architecture: ${ARCH}')
    .replace(/^Installed-Size: .*$/m, 'Installed-Size: ${INSTALLED_KB}');

  lines.push('echo "Computing exact shared library dependencies with dpkg-shlibdeps..."');
  lines.push('SHLIB_TMP="$(mktemp -d)"');
  lines.push('mkdir -p "$SHLIB_TMP/debian"');
  lines.push('cat << SHLIB_EOF > "$SHLIB_TMP/debian/control"');
  lines.push('Source: ${PKG_NAME}');
  lines.push('');
  lines.push('Package: ${PKG_NAME}');
  lines.push('Architecture: ${ARCH}');
  lines.push('SHLIB_EOF');
  lines.push('SHLIBS_OUT="$(cd "$SHLIB_TMP" && dpkg-shlibdeps -O "$PKG_DIR/usr/bin/${PKG_NAME}")"');
  lines.push('rm -rf "$SHLIB_TMP"');
  lines.push('SHLIBS_DEPS="$(printf \'%s\\n\' "$SHLIBS_OUT" | sed -n \'s/^shlibs:Depends=//p\')"');
  lines.push('if [ -z "$SHLIBS_DEPS" ]; then');
  lines.push('  echo "Error: dpkg-shlibdeps returned empty shlibs:Depends" >&2');
  lines.push('  exit 1');
  lines.push('fi');
  lines.push('CLI_DEPS="' + project.metadata.depends.trim() + '"');
  lines.push('if [ -n "$CLI_DEPS" ]; then');
  lines.push('  FINAL_DEPS="${SHLIBS_DEPS}, ${CLI_DEPS}"');
  lines.push('else');
  lines.push('  FINAL_DEPS="${SHLIBS_DEPS}"');
  lines.push('fi');
  lines.push('echo "Resolved Depends: ${FINAL_DEPS}"');
  lines.push('INSTALLED_KB="$(du -sk "$PKG_DIR" | awk \'{print $1}\')"');
  lines.push('cat << MINTDEB_RUST_EOF > "$PKG_DIR/DEBIAN/control"');
  lines.push(controlTemplate.replace(/^Depends: .*$/m, 'Depends: ${FINAL_DEPS}').trimEnd());
  lines.push('MINTDEB_RUST_EOF');
  lines.push('');

  const scripts: Array<{ enabled: boolean; name: string; content: string }> = [
    { enabled: project.scripts.usePostinst, name: 'postinst', content: project.scripts.postinst },
    { enabled: project.scripts.usePrerm, name: 'prerm', content: project.scripts.prerm },
    { enabled: project.scripts.usePostrm, name: 'postrm', content: project.scripts.postrm },
  ];

  for (const s of scripts) {
    if (s.enabled && s.content.trim()) {
      lines.push(`cat << 'MINTDEB_RUST_EOF' > "$PKG_DIR/DEBIAN/${s.name}"`);
      lines.push(s.content.replace(/\r\n/g, '\n').trimEnd());
      lines.push('MINTDEB_RUST_EOF');
      lines.push(`chmod 0755 "$PKG_DIR/DEBIAN/${s.name}"`);
      lines.push('');
    }
  }

  lines.push('dpkg-deb --build --root-owner-group "$PKG_DIR"');
  lines.push('echo ""');
  lines.push('echo "Success! Created ${PKG_DIR}.deb"');
  lines.push('echo "Install on Linux Mint with: sudo apt install ./${PKG_NAME}_${PKG_VER}_${ARCH}.deb"');
  lines.push('');

  return lines.join('\n');
}

