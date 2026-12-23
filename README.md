# MediaPress

Local desktop media compressor built with **Electron**, **React**, **Sharp**, and **FFmpeg**. Compress photos, videos, and entire folders directly on your machine — no cloud uploads, no database server — with Android **ADB** pull/copy-back support, real sample-based size estimation, metadata & timestamp preservation, and run analytics.

---

## Features

- **In-place PC compression** — drop files or folders anywhere on the window (or use **Add Files** / **Add Folder**); originals are read directly from disk.
- **High-efficiency defaults (no codec clutter)**
  - **Images:** MozJPEG (`Q 50–95`, step `5`) for photos; palette-quantized PNG for transparent PNGs so transparency is preserved.
  - **Videos:** 10-bit HEVC (`libx265 -preset slow`, `hvc1` tag for broad playback) with smart audio (`copy` for compact AAC ≤ 135 kbps, `-an` when silent, `aac 128k` otherwise).
  - **Never-Grow Guard & early auto-stop** — discards outputs larger than the original and stops oversized video encodes early.
- **Android ADB workflow** — browse your phone directly inside MediaPress (works even when Windows File Explorer is set to charging only), pull folders with timestamps preserved, and **Copy Back** compressed files while overwriting originals and triggering a MediaStore gallery rescan.
- **Exact size estimation (`Exact Est.`)** — measures images in memory (`sharp().toBuffer()`) and samples videos with three 1-second slices (20%, 50%, 80%). Skips unchanged settings immediately when a previous setting is known.
- **Smooth large-batch UI** — virtualized lists for hundreds/thousands of files, per-file live timers, pixel-second ETA, **Newest / Oldest / Name / Size** sorting, manual reordering, search/status filtering (`Ctrl+F`), **Re-compress Changed** with revert detection, and safe cancellation.
- **History & Analytics** — local JSON history (`server/data/history.json`) with **Unique Files** vs **All Runs** analytics: total space saved, daily chart, photos vs videos, sources, savings by `Q`/`CRF`, top folders, biggest single-file savers, and estimate accuracy.

---

## Prerequisites

- **Node.js** 20+ (LTS recommended; tested with Node 22)
- **FFmpeg & FFprobe** installed and available on `PATH` (or configure `FFMPEG_BIN` / `FFPROBE_BIN`)
- **Android SDK Platform-Tools (`adb`)** *(optional, for Android Phone browsing & Copy Back)* — version `1.0.41+` recommended

Verify tools:

```bash
node -v
ffmpeg -version
ffprobe -version
adb version   # optional
```

---

## Quick Start

Install dependencies in the root, `server/`, and `client/` folders:

```bash
npm install
npm --prefix server install
npm --prefix client install
```

Create your local environment file from the template:

```powershell
# Windows (PowerShell)
Copy-Item server\.env.example server\.env
```

```bash
# macOS / Linux
cp server/.env.example server/.env
```

Build the UI and launch the desktop app:

```bash
npm start
```

After the first build, launch directly with:

```bash
npm run launch
```

---

## Moving to a New Machine (`.env` Configuration)

All machine-specific paths, tool locations, and defaults live in `server/.env` (never committed to Git). Copy `server/.env.example` to `server/.env` and update only what differs on the new machine — blank/commented variables fall back to portable defaults.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind host for the backend API |
| `PORT` | `5000` | Port for standalone server dev mode (`npm run dev`); Electron always binds an ephemeral port automatically |
| `CORS_ORIGIN` | *(empty)* | Optional comma-separated allowed origins |
| `STAGING_ROOT` | `<HOME>/Documents/Compressor` | Staging folder for Android ADB pulls and Windows MTP Explorer drops |
| `OUTPUT_ROOT` | `<STAGING_ROOT>/Compressed Files` | Output folder mirroring source folder structure |
| `HISTORY_FILE` | `server/data/history.json` | Local JSON run history file |
| `THUMBNAILS_DIR` | `server/thumbnails` | Cached 96×96 thumbnail folder |
| `MAX_HISTORY_JOBS` | `100` | Maximum number of saved runs retained (10–1000) |
| `ADB_BIN` | `adb` | Path to `adb` executable if not on `PATH` |
| `TAR_BIN` | `<SystemRoot>\System32\tar.exe` (Win) / `tar` | Path to `tar` used for timestamp-preserving ADB transfers |
| `FFMPEG_BIN` | `ffmpeg` | Path to `ffmpeg` executable if not on `PATH` |
| `FFPROBE_BIN` | `ffprobe` | Path to `ffprobe` executable if not on `PATH` |
| `IMAGE_DEFAULT_QUALITY` | `75` | Default image quality (50–95) |
| `VIDEO_DEFAULT_CRF` | `22` | Default video CRF (18–30) |
| `INSPECT_CONCURRENCY` | `6` | Max parallel workers while scanning files (1–16) |
| `IMAGE_MAX_CONCURRENCY` | `10` | Max parallel workers while compressing images (2–32) |

`server/.env` is loaded relative to `server/`, so it works whether launched from the repo root (`npm run launch`) or from `server/`.

---

## Android ADB Tips

1. Enable **Developer Options → USB Debugging** on your Android device and allow your PC when prompted.
2. Open **Phone** inside MediaPress to browse `/sdcard` directly — this works independently of Windows File Explorer's USB mode.
3. Once a folder is pulled into `STAGING_ROOT`, you can unplug your phone during compression and plug it back in only for **Copy Back**.
4. **Keep MediaPress open** between pulling and clicking **Copy Back** so session links to each file's phone path stay in memory.
5. Prefer **Phone (ADB)** over dragging from Windows File Explorer (MTP) if you want exact filenames (without `(1)`), preserved file dates on WhatsApp photos, and one-click **Copy Back**.

---

## Scripts

| Command | Description |
| --- | --- |
| `npm start` | Build client and launch the MediaPress Electron app |
| `npm run launch` | Launch the Electron app using the existing `client/dist/` build |
| `npm run build` | Build the React client into `client/dist/` |
| `npm run dev` | Run backend (`--watch`) and Vite dev server together |
| `npm test` | Run all server and client unit/integration tests |

---

## Project Structure

```text
├── electron/               # Electron main process, single-instance lock, IPC preload
├── scripts/                # Launch helper (clears ELECTRON_RUN_AS_NODE)
├── server/
│   ├── .env.example        # Environment configuration template
│   ├── src/
│   │   ├── config.js       # Env-driven config with cross-platform defaults
│   │   ├── index.js        # Express server entry point
│   │   ├── routes/         # REST + SSE endpoints (inspect, estimate, compress, ADB, Copy Back, analytics)
│   │   ├── services/       # Image, video, thumbnail, timestamp, ADB, Copy Back, history, SSE, analytics
│   │   └── utils/          # Shared path, extension, and concurrency helpers
│   └── tests/              # Node test runner unit & route integration tests
└── client/
    ├── src/
    │   ├── components/     # TopBar, ImportStrip, MediaSection, MediaRow, ActionDock, modals & drawer
    │   └── utils/          # Size estimation, ETA calculation, state helpers, virtual window math
    └── tests/              # Client utility unit tests
```

---

## Privacy & Git Hygiene

Local runtime files (`server/.env`, `server/data/`, `server/thumbnails/`, `server/compressed/`, `server/uploads/`, `client/dist/`) are excluded in `.gitignore` so personal paths, photos, and compression history are never committed.
