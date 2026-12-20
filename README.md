# SelectTube Desktop (Windows)

[![Download Windows Installer](https://img.shields.io/badge/Download-Windows%20Installer-161618?style=for-the-badge&logo=windows&logoColor=F2F0EB)](https://github.com/justcooking/Select-Tube-Desktop/releases/latest)
[![Release](https://img.shields.io/github/v/release/justcooking/Select-Tube-Desktop?style=for-the-badge&color=F2F0EB&labelColor=161618)](https://github.com/justcooking/Select-Tube-Desktop/releases/latest)
[![Android App](https://img.shields.io/badge/Android-Select--Tube-161618?style=for-the-badge&logo=android&logoColor=F2F0EB)](https://github.com/justcooking/Select-Tube)
[![Website](https://img.shields.io/badge/Website-select%20tube-000000?style=for-the-badge&logo=githubpages&logoColor=F2F0EB)](https://justcooking.github.io/Select-Tube/)

> 💻 **[Download the latest Windows installer](https://github.com/justcooking/Select-Tube-Desktop/releases/latest)** (`.exe` / `.msi`, includes bundled extractor & JRE — no extra setup needed), or visit the **[Select Tube Website](https://justcooking.github.io/Select-Tube/)**.
> 📲 **Looking for Android?** Get the mobile app at **[justcooking/Select-Tube](https://github.com/justcooking/Select-Tube)**.

Distraction-free, subscription-only YouTube client for Windows built with **Tauri v2**, **React + TypeScript**, **Rust**, and a bundled **NewPipeExtractor** sidecar.

## Core Principles & Features

- **Curated Subscription Feed Only:** Chronological uploads from your approved channels—zero recommendations, zero algorithmic home feed, zero Shorts rabbit holes, zero YouTube account required.
- **Curated Scoped Search (Fail-Closed):** Search videos strictly inside your active approved channels (verified by canonical channel ID or exact `@handle`).
- **2-Hour Cooling-Off Lock & Direct-Link Gating:** Initial onboarding channels activate immediately; subsequent channel and playlist additions enter a 2-hour pending countdown with a permanent anti-bypass latch.
- **Cinema-Dark & Warm Parchment Themes:** Monochrome industrial interface (`#09090B` / `#111113` / `#1C1C20` and `#F5F2EB` / `#EAE6DC` / `#D3CFC4`) with crisp `1px` hairlines and `Inter` + `JetBrains Mono` tabular numerals.
- **Custom Monochrome Player:**
  - Adaptive DASH 1080p/4K playback via Shaka Player + local chunked proxy sidecar
  - Multi-language audio track selector, WebVTT subtitles/CC, and clickable description timestamps
  - Chapter-notched scrubber with hover chapter preview, rotary speed dial (`0.25x` – `3.00x`), and **Skip Silence**
  - Widescreen **Audio-Only Listening Desk** with live monochrome audio visualizer
  - Chapters drawer, Up Next queue with shuffle/save, sleep timer, floating Mini-Player capsule, and Always-on-Top PiP window (`Shift+P`)
- **Automatic Signed In-App Updates:** Checks GitHub Releases via `tauri-plugin-updater` and installs signed updates automatically.
- **Local SQLite + BCrypt Settings Lock:** Everything stays local (`channels`, `playlists`, `local_playlists`, `watch_history`, `app_settings`) with BCrypt (cost 12) password protection and JSON backup/restore.

## Quick Start (Development)

```powershell
# 1. Install JS dependencies
npm install

# 2. Build the local NewPipeExtractor sidecar JAR (requires JDK 17+)
npm run build:sidecar

# 3. Sync brand logo & native Windows icons (optional)
npm run sync:logo

# 4. Run desktop app in dev mode
npm run tauri dev

# 5. Build Windows installer (.exe / .msi)
npm run tauri build
```

Built by [Nejad Ihsan](https://nejadihsan.me). See [`ANTIGRAVITY_HANDOFF.md`](./ANTIGRAVITY_HANDOFF.md) for testing and polishing notes.

## Code Signing

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).
