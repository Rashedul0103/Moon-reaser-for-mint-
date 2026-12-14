# MintDeb Studio & Mint Moon Reader (Rust Pro v4)

MintDeb Studio packages native Linux Mint `.deb` applications and embeds **Mint Moon Reader (`mint-moon-reader-rs` v4.0.0)** — a Rust + GTK3 + WebKit2GTK + MuPDF desktop e-book reader inspired by Moon+ Reader Pro.

## Automated Build via GitHub Actions

This repository includes `.github/workflows/build-deb.yml`, which automatically extracts the Rust source from `src/data/`, compiles the release binary, and builds installable `.deb` packages for:
- **Linux Mint 22** (`ubuntu-24.04` runner -> artifact `mint-moon-reader-rs-mint-22`)
- **Linux Mint 21** (`ubuntu-22.04` runner -> artifact `mint-moon-reader-rs-mint-21`)

Download the `.deb` artifact from the **Actions** tab, unzip it, and install on Linux Mint:

```bash
sudo apt update
sudo apt install ./mint-moon-reader-rs_*.deb
```

## Build Locally on Linux Mint

1. Run MintDeb Studio (`npm install && npm run dev`) or generate `build-mint-moon-reader-rs.sh` from the **Inspect & Export** tab.
2. Execute the script on your Linux Mint PC:

```bash
chmod +x build-mint-moon-reader-rs.sh
./build-mint-moon-reader-rs.sh
sudo apt install ./mint-moon-reader-rs_*.deb
```
