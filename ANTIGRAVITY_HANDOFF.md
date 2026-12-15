# Antigravity (`agy`) Handoff & Test Checklist

This repository was scaffolded as a complete Tauri v2 + React + TypeScript + Rust Windows desktop port of [`justcooking/Select-Tube`](https://github.com/justcooking/Select-Tube).

## 1. Prerequisites on Windows

1. **Node.js 20+** and **npm**
2. **Rust toolchain** (`rustup`, `cargo`) + **Visual Studio C++ Build Tools** (required by Tauri/MSVC)
3. **`yt-dlp`** on `PATH` (or dropped next to the binary as `yt-dlp.exe`):
   ```powershell
   winget install yt-dlp.yt-dlp
   ```
   Verify with `yt-dlp --version`.

## 2. First Run Commands

```powershell
git clone https://github.com/justcooking/Select-Tube-Desktop.git
cd Select-Tube-Desktop
npm install
npm run build        # Verify TypeScript + Vite compile cleanly
npm run tauri dev    # Compiles Rust backend + launches desktop window
```

### Generate Windows App Icons (before production build)
`src-tauri/tauri.conf.json` starts with `"icon": []` so dev builds never fail on missing binary assets. Run:
```powershell
npx tauri icon public/icon.svg
```
Then add the generated icon paths back to `src-tauri/tauri.conf.json` -> `bundle.icon` if `tauri icon` doesn't update it automatically.

## 3. Verification Checklist for `agy`

- [ ] **Rust compilation (`cargo check` inside `src-tauri/`):** Fix any platform-specific warnings or crate API nits.
- [ ] **Custom Window Frame:** Verify dragging titlebar, minimize, maximize/restore, close, and zero white flash on startup (`#09090B`).
- [ ] **Onboarding & 2-Hour Cooling-Off:**
  - Add 1–2 channels during onboarding -> confirm they activate immediately.
  - Complete onboarding, then add another channel -> confirm it enters `Pending` with live `01:59:xx` countdown.
  - Test the `1-minute test delay` toggle in Settings -> confirm pending channel transitions to `Active` automatically.
- [ ] **Feed & RSS Fetching:** Refresh feed from active channels via Rust `fetch_all_feeds` -> verify Shorts filtering and chronological sort.
- [ ] **Playback & Adaptive 1080p Sync:**
  - Click a video -> verify `yt-dlp` resolves streams and chapters without flashing a CMD window (`CREATE_NO_WINDOW`).
  - Test switching between muxed (720p/360p) and adaptive split-stream (1080p) qualities -> confirm `<video>` + `<audio>` stay in sync during seek, pause, and speed changes.
- [ ] **Player UI Components:**
  - Chapter-notched scrubber hover tooltip & drag seeking
  - Rotary hardware speed dial (drag, wheel, preset chips)
  - Chapters drawer, Up Next Queue, Sleep Timer, Ended Replay overlay
  - Floating Mini-Player capsule + Always-on-Top PiP window toggle (`Shift+P`)
- [ ] **BCrypt Settings Lock:** Set a password in Settings, verify channel-add / settings unlock requires the password, and test JSON export/import.

## 4. Architecture Map

- `src-tauri/src/main.rs` — Tauri v2 entry point, app state, all IPC commands, PiP window management
- `src-tauri/src/db.rs` — SQLite schema & CRUD (`channels`, `playlists`, `local_playlists`, `local_playlist_videos`, `watch_history`, `app_settings`)
- `src-tauri/src/youtube.rs` — Direct RSS feed fetcher (`reqwest` + `roxmltree`) + `yt-dlp` process wrapper (`resolve_channel`, `resolve_playlist`, `resolve_video_stream`, `search_channels`)
- `src-tauri/src/security.rs` — BCrypt cost-12 hashing/verification (matches Android `PasswordSecurity.kt`)
- `src/lib/bridge.ts` — Typed Tauri IPC bridge with automatic `localStorage` browser-preview fallback (`npm run dev`)
- `src/styles/tokens.css` & `src/styles/app.css` — Cinema-Dark (`#09090B`) & Warm Parchment (`#F5F2EB`) monochrome tokens and layouts
- `src/components/player/*` — `PlayerView`, `PlayerScrubber`, `PlaybackSpeedDial`, `PlayerChaptersSheet`, `PlayerQueueDrawer`, `PlayerEndedOverlay`, `MiniPlayer`
