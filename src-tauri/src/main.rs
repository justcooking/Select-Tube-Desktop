#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod security;
mod sidecar;
mod youtube;

use db::{
    AppSettings, BackupBundle, Category, Channel, LocalPlaylist, LocalPlaylistVideo,
    WatchHistoryItem, YouTubePlaylist,
};
use rusqlite::Connection;
use sidecar::SidecarManager;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{LogicalSize, Manager, RunEvent, Size, State, WebviewWindow};
use tauri_plugin_updater::UpdaterExt;
use youtube::{
    ChannelTabPage, ResolvedChannel, ResolvedPlaylist, ResolvedVideoStream, VideoFeedItem,
    YtDlpStatus,
};

#[cfg(target_os = "windows")]
fn apply_window_chrome(window: &WebviewWindow, theme: &str) {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const std::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn SetWindowPos(
            hwnd: isize,
            hwnd_insert_after: isize,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
    }

    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_COLOR_NONE: u32 = 0xFFFFFFFE;

    // COLORREF is 0x00BBGGRR
    const COLOR_DARK_BG: u32 = 0x000B0909; // #09090B (Cinema-Dark)
    const COLOR_LIGHT_BG: u32 = 0x00EBF2F5; // #F5F2EB (Warm Parchment)

    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    if let Ok(hwnd) = window.hwnd() {
        let hwnd_raw = hwnd.0 as isize;
        let is_light = theme == "light";
        let dark_mode: u32 = if is_light { 0 } else { 1 };
        let border_none: u32 = DWMWA_COLOR_NONE;
        let caption_color: u32 = if is_light {
            COLOR_LIGHT_BG
        } else {
            COLOR_DARK_BG
        };
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd_raw,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &dark_mode as *const u32 as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd_raw,
                DWMWA_BORDER_COLOR,
                &border_none as *const u32 as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd_raw,
                DWMWA_CAPTION_COLOR,
                &caption_color as *const u32 as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let _ = SetWindowPos(
                hwnd_raw,
                0,
                0,
                0,
                0,
                0,
                SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_window_chrome(_window: &WebviewWindow, _theme: &str) {}

struct CachedStream {
    stream: ResolvedVideoStream,
    expires_at: Instant,
}

type InflightStreamRx =
    tokio::sync::watch::Receiver<Option<Result<ResolvedVideoStream, String>>>;

struct AppState {
    db: Mutex<Connection>,
    sidecar: Arc<SidecarManager>,
    stream_cache: tokio::sync::Mutex<HashMap<String, CachedStream>>,
    inflight_streams: tokio::sync::Mutex<HashMap<String, InflightStreamRx>>,
}

fn proxy_channel_avatar(sidecar: &SidecarManager, mut ch: Channel) -> Channel {
    if let Some(clean) = ch
        .thumbnail_url
        .as_deref()
        .and_then(youtube::normalize_avatar_url)
    {
        ch.thumbnail_url = Some(sidecar.proxy_image_url(&clean));
    }
    ch
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    Ok(db::load_settings(&conn))
}

#[tauri::command]
fn update_setting(
    window: WebviewWindow,
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> Result<AppSettings, String> {
    let settings = {
        let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
        db::set_setting(&conn, &key, &value)?;
        db::load_settings(&conn)
    };
    if key == "theme" {
        apply_window_chrome(&window, &settings.theme);
    }
    Ok(settings)
}

#[tauri::command]
fn get_categories(state: State<'_, AppState>) -> Result<Vec<Category>, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::list_categories(&conn)
}

#[tauri::command]
fn create_category(
    state: State<'_, AppState>,
    name: String,
    parent_id: Option<String>,
) -> Result<Category, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::create_category(&conn, &name, parent_id.as_deref())
}

#[tauri::command]
fn rename_category(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::rename_category(&conn, &id, &name)
}

#[tauri::command]
fn delete_category(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let mut conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::delete_category(&mut conn, &id)
}

#[tauri::command]
fn assign_channel_category(
    state: State<'_, AppState>,
    channel_id: String,
    category_id: Option<String>,
) -> Result<(), String> {
    let mut conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::assign_channels_category(&mut conn, &[channel_id], category_id.as_deref())
}

#[tauri::command]
fn assign_channels_category(
    state: State<'_, AppState>,
    channel_ids: Vec<String>,
    category_id: Option<String>,
) -> Result<(), String> {
    let mut conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::assign_channels_category(&mut conn, &channel_ids, category_id.as_deref())
}

#[tauri::command]
fn set_categorisation_enabled(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<AppSettings, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::set_categorisation_enabled(&conn, enabled)?;
    Ok(db::load_settings(&conn))
}

#[tauri::command]
fn set_selected_category_id(
    state: State<'_, AppState>,
    category_id: Option<String>,
) -> Result<AppSettings, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::set_selected_category_id(&conn, category_id.as_deref())?;
    Ok(db::load_settings(&conn))
}

#[tauri::command]
fn set_lock_password(
    state: State<'_, AppState>,
    current_password: Option<String>,
    new_password: Option<String>,
) -> Result<AppSettings, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    if let Some(existing_hash) = db::get_password_hash(&conn) {
        let provided = current_password.unwrap_or_default();
        if !security::verify_password(&provided, &existing_hash) {
            return Err("Current password is incorrect.".to_string());
        }
    }

    match new_password {
        Some(pw) if !pw.is_empty() => {
            let hashed = security::hash_password(&pw)?;
            db::set_setting(&conn, "password_hash", &hashed)?;
        }
        _ => {
            db::delete_setting(&conn, "password_hash")?;
        }
    }

    Ok(db::load_settings(&conn))
}

#[tauri::command]
fn verify_lock_password(state: State<'_, AppState>, password: String) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    match db::get_password_hash(&conn) {
        Some(hash) => Ok(security::verify_password(&password, &hash)),
        None => Ok(true),
    }
}

#[tauri::command]
async fn list_channels(state: State<'_, AppState>) -> Result<Vec<Channel>, String> {
    let _ = state.sidecar.wait_port().await;
    let channels = {
        let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
        db::list_channels(&conn)?
    };
    Ok(channels
        .into_iter()
        .map(|c| proxy_channel_avatar(&state.sidecar, c))
        .collect())
}

#[tauri::command]
fn add_channel(
    state: State<'_, AppState>,
    channel_id: String,
    name: String,
    handle: Option<String>,
    thumbnail_url: Option<String>,
    immediate: Option<bool>,
) -> Result<Channel, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    let normalized_thumb = thumbnail_url
        .as_deref()
        .and_then(youtube::normalize_avatar_url);
    let saved = db::add_channel(
        &conn,
        &channel_id,
        &name,
        handle,
        normalized_thumb,
        immediate.unwrap_or(false),
    )?;
    Ok(proxy_channel_avatar(&state.sidecar, saved))
}

#[tauri::command]
fn remove_channel(state: State<'_, AppState>, channel_id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::remove_channel(&conn, &channel_id)
}

#[tauri::command]
fn list_youtube_playlists(state: State<'_, AppState>) -> Result<Vec<YouTubePlaylist>, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::list_youtube_playlists(&conn)
}

#[tauri::command]
fn add_youtube_playlist(
    state: State<'_, AppState>,
    playlist: YouTubePlaylist,
) -> Result<YouTubePlaylist, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::add_youtube_playlist(&conn, &playlist)
}

#[tauri::command]
fn remove_youtube_playlist(state: State<'_, AppState>, playlist_id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::remove_youtube_playlist(&conn, &playlist_id)
}

#[tauri::command]
fn list_local_playlists(state: State<'_, AppState>) -> Result<Vec<LocalPlaylist>, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::list_local_playlists(&conn)
}

#[tauri::command]
fn create_local_playlist(state: State<'_, AppState>, name: String) -> Result<LocalPlaylist, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::create_local_playlist(&conn, &name)
}

#[tauri::command]
fn delete_local_playlist(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::delete_local_playlist(&conn, &id)
}

#[tauri::command]
fn add_video_to_local_playlist(
    state: State<'_, AppState>,
    item: LocalPlaylistVideo,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::add_video_to_local_playlist(&conn, &item)
}

#[tauri::command]
fn remove_video_from_local_playlist(
    state: State<'_, AppState>,
    playlist_id: String,
    video_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::remove_video_from_local_playlist(&conn, &playlist_id, &video_id)
}

#[tauri::command]
fn list_local_playlist_videos(
    state: State<'_, AppState>,
    playlist_id: String,
) -> Result<Vec<LocalPlaylistVideo>, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::list_local_playlist_videos(&conn, &playlist_id)
}

#[tauri::command]
fn upsert_watch_history(
    state: State<'_, AppState>,
    item: WatchHistoryItem,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::upsert_watch_history(&conn, &item)
}

#[tauri::command]
fn list_watch_history(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<WatchHistoryItem>, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::list_watch_history(&conn, limit.unwrap_or(100))
}

#[tauri::command]
fn remove_watch_history_item(state: State<'_, AppState>, video_id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::remove_watch_history_item(&conn, &video_id)
}

#[tauri::command]
fn clear_watch_history(state: State<'_, AppState>) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::clear_watch_history(&conn)
}

#[tauri::command]
fn export_backup(state: State<'_, AppState>) -> Result<BackupBundle, String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::export_backup(&conn)
}

#[tauri::command]
fn import_backup(state: State<'_, AppState>, bundle: BackupBundle) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
    db::import_backup(&conn, &bundle)
}

#[tauri::command]
async fn check_yt_dlp(state: State<'_, AppState>) -> Result<YtDlpStatus, String> {
    Ok(youtube::check_engine_status(&state.sidecar).await)
}

#[tauri::command]
async fn resolve_channel(state: State<'_, AppState>, input: String) -> Result<ResolvedChannel, String> {
    youtube::resolve_channel_input(&state.sidecar, &input).await
}

#[tauri::command]
async fn fetch_channel_tab(
    state: State<'_, AppState>,
    channel_id: String,
    tab: String,
    cursor: Option<String>,
) -> Result<ChannelTabPage, String> {
    youtube::fetch_channel_tab(&state.sidecar, &channel_id, &tab, cursor.as_deref()).await
}

#[tauri::command]
async fn search_channels(state: State<'_, AppState>, query: String) -> Result<Vec<ResolvedChannel>, String> {
    youtube::search_channels(&state.sidecar, &query).await
}

#[tauri::command]
async fn search_curated_videos(
    state: State<'_, AppState>,
    query: String,
    target_channel_id: Option<String>,
) -> Result<Vec<VideoFeedItem>, String> {
    let (channels, hide_shorts) = {
        let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
        let settings = db::load_settings(&conn);
        let list = db::list_channels(&conn)?;
        (list, settings.hide_shorts)
    };
    youtube::search_curated_videos(
        &state.sidecar,
        &query,
        &channels,
        target_channel_id.as_deref(),
        hide_shorts,
    )
    .await
}

#[tauri::command]
async fn resolve_playlist(state: State<'_, AppState>, input: String) -> Result<ResolvedPlaylist, String> {
    youtube::resolve_playlist(&state.sidecar, &input).await
}

async fn get_or_resolve_stream(
    state: &AppState,
    video_id: &str,
    force_refresh: bool,
) -> Result<ResolvedVideoStream, String> {
    let vid = video_id.trim().to_string();
    let now = Instant::now();
    {
        let mut cache = state.stream_cache.lock().await;
        if force_refresh {
            cache.remove(&vid);
        } else if let Some(entry) = cache.get(&vid) {
            if entry.expires_at > now {
                return Ok(entry.stream.clone());
            }
        }
    }

    let leader_or_waiter = {
        let mut inflight = state.inflight_streams.lock().await;
        if let Some(rx) = inflight.get(&vid) {
            Err(rx.clone())
        } else {
            let (tx, rx) = tokio::sync::watch::channel(None);
            inflight.insert(vid.clone(), rx);
            Ok(tx)
        }
    };

    let tx = match leader_or_waiter {
        Ok(tx) => tx,
        Err(mut rx) => loop {
            if let Some(res) = rx.borrow().clone() {
                return res;
            }
            if rx.changed().await.is_err() {
                let (stream, _) = youtube::resolve_video_stream(&state.sidecar, &vid).await?;
                return Ok(stream);
            }
        },
    };

    let resolved = youtube::resolve_video_stream(&state.sidecar, &vid).await;

    let out = match resolved {
        Ok((stream, ttl)) => {
            let mut cache = state.stream_cache.lock().await;
            if cache.len() >= 50 {
                cache.retain(|_, v| v.expires_at > Instant::now());
                if cache.len() >= 50 {
                    cache.clear();
                }
            }
            cache.insert(
                vid.clone(),
                CachedStream {
                    stream: stream.clone(),
                    expires_at: Instant::now() + ttl.max(Duration::from_secs(60)),
                },
            );
            Ok(stream)
        }
        Err(err) => Err(err),
    };

    {
        let mut inflight = state.inflight_streams.lock().await;
        inflight.remove(&vid);
    }
    let _ = tx.send(Some(out.clone()));
    out
}

#[tauri::command]
async fn resolve_video_stream(
    state: State<'_, AppState>,
    video_id: String,
    force_refresh: Option<bool>,
) -> Result<ResolvedVideoStream, String> {
    get_or_resolve_stream(&state, &video_id, force_refresh.unwrap_or(false)).await
}

#[tauri::command]
async fn prefetch_video_stream(state: State<'_, AppState>, video_id: String) -> Result<(), String> {
    let _ = get_or_resolve_stream(&state, &video_id, false).await;
    Ok(())
}

#[tauri::command]
async fn fetch_all_feeds(state: State<'_, AppState>) -> Result<Vec<VideoFeedItem>, String> {
    let (active_channels, broken_avatar_ids, hide_shorts) = {
        let conn = state.db.lock().map_err(|_| {
        eprintln!("[selecttube] database lock poisoned");
        "Database is temporarily busy. Please try again.".to_string()
    })?;
        let settings = db::load_settings(&conn);
        let now = db::now_ms();
        let all = db::list_channels(&conn)?;
        let mut broken = Vec::new();
        for c in &all {
            match c.thumbnail_url.as_deref() {
                Some(u)
                    if u.starts_with("https://")
                        && youtube::normalize_avatar_url(u).is_some() => {}
                Some(u) => {
                    if let Some(fixed) = youtube::normalize_avatar_url(u) {
                        let _ = db::update_channel_thumbnail(&conn, &c.channel_id, &fixed);
                    } else {
                        broken.push(c.channel_id.clone());
                    }
                }
                None => broken.push(c.channel_id.clone()),
            }
        }
        let channels = all
            .into_iter()
            .filter(|c| c.activates_at <= now)
            .collect::<Vec<_>>();
        (channels, broken, settings.hide_shorts)
    };

    let mut avatar_handles = Vec::new();
    for cid in broken_avatar_ids {
        let sidecar = Arc::clone(&state.sidecar);
        avatar_handles.push(tokio::spawn(async move {
            let url = youtube::fetch_channel_avatar(&sidecar, &cid).await;
            (cid, url)
        }));
    }

    let mut handles = Vec::new();
    for ch in active_channels {
        let cid = ch.channel_id.clone();
        let name = ch.name.clone();
        handles.push(tokio::spawn(async move {
            youtube::fetch_channel_rss(&cid, &name, hide_shorts).await
        }));
    }

    for ah in avatar_handles {
        if let Ok((cid, Some(url))) = ah.await {
            if let Ok(conn) = state.db.lock() {
                let _ = db::update_channel_thumbnail(&conn, &cid, &url);
            }
        }
    }

    let mut all_videos = Vec::new();
    for h in handles {
        if let Ok(Ok(mut items)) = h.await {
            all_videos.append(&mut items);
        }
    }

    all_videos.sort_by(|a, b| b.published_at.cmp(&a.published_at));
    Ok(all_videos)
}

#[tauri::command]
fn set_pip_mode(
    window: WebviewWindow,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<(), String> {
    if enabled {
        window
            .set_min_size(Some(Size::Logical(LogicalSize::new(360.0, 202.0))))
            .map_err(|e| {
                eprintln!("[selecttube] set_min_size error: {}", e);
                "Could not resize window right now.".to_string()
            })?;
        window
            .set_size(Size::Logical(LogicalSize::new(448.0, 252.0)))
            .map_err(|e| {
                eprintln!("[selecttube] set_size error: {}", e);
                "Could not resize window right now.".to_string()
            })?;
        window.set_always_on_top(true).map_err(|e| {
            eprintln!("[selecttube] set_always_on_top error: {}", e);
            "Could not update window mode right now.".to_string()
        })?;
    } else {
        window.set_always_on_top(false).map_err(|e| {
            eprintln!("[selecttube] set_always_on_top error: {}", e);
            "Could not update window mode right now.".to_string()
        })?;
        window
            .set_min_size(Some(Size::Logical(LogicalSize::new(900.0, 600.0))))
            .map_err(|e| {
                eprintln!("[selecttube] set_min_size error: {}", e);
                "Could not resize window right now.".to_string()
            })?;
        window
            .set_size(Size::Logical(LogicalSize::new(1280.0, 820.0)))
            .map_err(|e| {
                eprintln!("[selecttube] set_size error: {}", e);
                "Could not resize window right now.".to_string()
            })?;
    }
    let theme = state
        .db
        .lock()
        .map(|conn| db::load_settings(&conn).theme)
        .unwrap_or_else(|_| "dark".to_string());
    apply_window_chrome(&window, &theme);
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    available: bool,
    current_version: String,
    version: Option<String>,
    body: Option<String>,
}

#[tauri::command]
async fn check_for_update(app: tauri::AppHandle) -> Result<UpdateInfo, String> {
    let current_version = app.package_info().version.to_string();
    let updater = app.updater().map_err(|e| {
        eprintln!("[selecttube] updater init error: {}", e);
        "Couldn't check for updates right now. Please try again later.".to_string()
    })?;
    match updater.check().await.map_err(|e| {
        eprintln!("[selecttube] updater check error: {}", e);
        "Couldn't check for updates right now. Check your connection and try again.".to_string()
    })? {
        Some(update) => Ok(UpdateInfo {
            available: true,
            current_version,
            version: Some(update.version),
            body: update.body,
        }),
        None => Ok(UpdateInfo {
            available: false,
            current_version,
            version: None,
            body: None,
        }),
    }
}

#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let updater = app.updater().map_err(|e| {
        eprintln!("[selecttube] updater init error: {}", e);
        "Couldn't start the update right now. Please try again later.".to_string()
    })?;
    if let Some(update) = updater.check().await.map_err(|e| {
        eprintln!("[selecttube] updater check error: {}", e);
        "Couldn't download the update right now. Check your connection and try again.".to_string()
    })? {
        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(|e| {
                eprintln!("[selecttube] updater install error: {}", e);
                "Couldn't install the update right now. Please try again later.".to_string()
            })?;
        app.restart();
    }
    Ok(())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("Could not resolve app data directory");
            let db_path = data_dir.join("selecttube.db");
            let conn = db::init_db(&db_path).expect("Failed to initialize SQLite database");
            let initial_theme = db::load_settings(&conn).theme;

            if let Some(window) = app.get_webview_window("main") {
                apply_window_chrome(&window, &initial_theme);
            }

            let sidecar = Arc::new(SidecarManager::spawn(&data_dir));

            app.manage(AppState {
                db: Mutex::new(conn),
                sidecar,
                stream_cache: tokio::sync::Mutex::new(HashMap::new()),
                inflight_streams: tokio::sync::Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            update_setting,
            get_categories,
            create_category,
            rename_category,
            delete_category,
            assign_channel_category,
            assign_channels_category,
            set_categorisation_enabled,
            set_selected_category_id,
            set_lock_password,
            verify_lock_password,
            list_channels,
            add_channel,
            remove_channel,
            list_youtube_playlists,
            add_youtube_playlist,
            remove_youtube_playlist,
            list_local_playlists,
            create_local_playlist,
            delete_local_playlist,
            add_video_to_local_playlist,
            remove_video_from_local_playlist,
            list_local_playlist_videos,
            upsert_watch_history,
            list_watch_history,
            remove_watch_history_item,
            clear_watch_history,
            export_backup,
            import_backup,
            check_yt_dlp,
            resolve_channel,
            fetch_channel_tab,
            search_channels,
            search_curated_videos,
            resolve_playlist,
            resolve_video_stream,
            prefetch_video_stream,
            fetch_all_feeds,
            set_pip_mode,
            check_for_update,
            install_update
        ])
        .build(tauri::generate_context!())
        .expect("error while building SelectTube Desktop");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.sidecar.shutdown();
            }
        }
    });
}
