# MintDeb Studio & Mint Moon Reader (Rust Pro v4)

MintDeb Studio packages native Linux Mint `.deb` applications and embeds **Mint Moon Reader (`mint-moon-reader-rs` v4.0.0)** — a Rust + GTK3 + WebKit2GTK + MuPDF desktop e-book reader inspired by Moon+ Reader Pro.

## Automated Build & Release via GitHub Actions

Every push to `main` automatically runs `.github/workflows/build-deb.yml`, increments the version tag (e.g. `v4.0.1`, `v4.0.2`, ...), compiles the Rust binary in isolation, and publishes both `.deb` packages under **Releases**:
- **Linux Mint 22** (`mint-moon-reader-rs_<version>_mint-22_amd64.deb`)
- **Linux Mint 21** (`mint-moon-reader-rs_<version>_mint-21_amd64.deb`)

Download the `.deb` for your Mint version from the **Releases** tab and install it:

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
