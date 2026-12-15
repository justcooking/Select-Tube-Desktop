# SelectTube Desktop (Windows)

Distraction-free, subscription-only YouTube client for Windows built with **Tauri v2**, **React + TypeScript**, and **Rust**. Companion to [`justcooking/Select-Tube`](https://github.com/justcooking/Select-Tube) (Android).

## Core Principles & Features

- **Curated Subscription Feed Only:** Chronological uploads via YouTube RSS feeds—zero recommendations, zero algorithmic home feed, zero Shorts rabbit holes, zero YouTube account required.
- **2-Hour Cooling-Off Lock:** Channels added during initial onboarding activate immediately; any channel added afterward enters a 2-hour pending countdown before appearing in your feed.
- **Cinema-Dark & Warm Parchment Themes:** Exact monochrome surface ramp (`#09090B` / `#111113` / `#1C1C20` and `#F5F2EB` / `#EAE6DC` / `#D3CFC4`) with crisp `1px` hairlines and `Inter` + `JetBrains Mono` tabular numerals.
- **Custom Monochrome Player:**
  - Chapter-notched scrubber with hover chapter preview
  - Hardware-style rotary playback speed dial (`0.25x` – `3.00x`, `0.05x` detents)
  - Adaptive 1080p+ synced video/audio playback via local `yt-dlp`
  - Chapters sheet, Up Next queue drawer, sleep timer, keyboard HUD, and monochrome Replay/Next ended overlay
  - Docked floating Mini-Player capsule + Always-on-Top PiP window mode
- **Local SQLite + BCrypt Settings Lock:** Everything stays local (`channels`, `playlists`, `local_playlists`, `watch_history`, `app_settings`) with BCrypt (cost 12) password protection.

## Quick Start

```powershell
# 1. Install JS dependencies
npm install

# 2. Ensure yt-dlp is installed on Windows
winget install yt-dlp.yt-dlp

# 3. Generate native Windows .ico / PNG icons from public/icon.svg
npx tauri icon public/icon.svg

# 4. Run desktop app in dev mode
npm run tauri dev

# 5. Build Windows installer (.exe / .msi)
npm run tauri build
```

See [`ANTIGRAVITY_HANDOFF.md`](./ANTIGRAVITY_HANDOFF.md) for testing and polishing notes.
