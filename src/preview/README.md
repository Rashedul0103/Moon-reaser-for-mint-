# Mint Moon Reader — Standalone Visual Preview

This directory contains a **purely client-side visual simulation** of how **Mint Moon Reader (`mint-moon-reader-rs`)** looks and behaves once compiled and installed on Linux Mint Cinnamon.

## Strict One-Way Isolation Guarantee
- **Live Sync (Real App → Preview):** `src/preview/liveSourceSync.ts` reads visual definitions directly from the live `DebProject` (`src/main.rs`, `src/library.rs`, desktop name, and icon) so any visual changes in the actual app automatically appear in **App Preview**.
- **Never imported** by `src/data/mintTemplates.ts`, `src/data/moonReaderRustSource.ts`, `src/data/rust*.ts`, or `src/lib/debBuilder.ts`.
- **Never packaged** into the generated `.deb` archive or GitHub Actions Rust build.
- Only mounted from the top-level **App Preview** tab in `src/App.tsx`.
- Deleting `src/preview/` and removing the `preview` tab from `src/App.tsx` leaves the real Rust desktop application completely untouched.
