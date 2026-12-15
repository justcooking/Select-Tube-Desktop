#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod security;
mod youtube;

use db::{
    AppSettings, BackupBundle, Channel, LocalPlaylist, LocalPlaylistVideo, WatchHistoryItem,
    YouTubePlaylist,
};
use rusqlite::Connection;
use rustypipe::client::RustyPipe;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{LogicalSize, Manager, Size, State, WebviewWindow};
use youtube::{ResolvedChannel, ResolvedPlaylist, ResolvedVideoStream, VideoFeedItem, YtDlpStatus};

struct CachedStream {
    stream: ResolvedVideoStream,
    expires_at: Instant,
}

type InflightStreamRx =
    tokio::sync::watch::Receiver<Option<Result<ResolvedVideoStream, String>>>;

struct AppState {
    db: Mutex<Connection>,
    rp: RustyPipe,
    botguard_path: Option<PathBuf>,
    botguard_install_dir: PathBuf,
    stream_cache: tokio::sync::Mutex<HashMap<String, CachedStream>>,
    inflight_streams: tokio::sync::Mutex<HashMap<String, InflightStreamRx>>,
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    Ok(db::load_settings(&conn))
}

#[tauri::command]
fn update_setting(state: State<'_, AppState>, key: String, value: String) -> Result<AppSettings, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::set_setting(&conn, &key, &value)?;
    Ok(db::load_settings(&conn))
}

#[tauri::command]
fn set_lock_password(
    state: State<'_, AppState>,
    current_password: Option<String>,
    new_password: Option<String>,
) -> Result<AppSettings, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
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
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    match db::get_password_hash(&conn) {
        Some(hash) => Ok(security::verify_password(&password, &hash)),
        None => Ok(true),
    }
}

#[tauri::command]
fn list_channels(state: State<'_, AppState>) -> Result<Vec<Channel>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::list_channels(&conn)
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
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let normalized_thumb = thumbnail_url
        .as_deref()
        .and_then(youtube::normalize_avatar_url);
    db::add_channel(
        &conn,
        &channel_id,
        &name,
        handle,
        normalized_thumb,
        immediate.unwrap_or(false),
    )
}

#[tauri::command]
fn remove_channel(state: State<'_, AppState>, channel_id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::remove_channel(&conn, &channel_id)
}

#[tauri::command]
fn list_youtube_playlists(state: State<'_, AppState>) -> Result<Vec<YouTubePlaylist>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::list_youtube_playlists(&conn)
}

#[tauri::command]
fn add_youtube_playlist(
    state: State<'_, AppState>,
    playlist: YouTubePlaylist,
) -> Result<YouTubePlaylist, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::add_youtube_playlist(&conn, &playlist)
}

#[tauri::command]
fn remove_youtube_playlist(state: State<'_, AppState>, playlist_id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::remove_youtube_playlist(&conn, &playlist_id)
}

#[tauri::command]
fn list_local_playlists(state: State<'_, AppState>) -> Result<Vec<LocalPlaylist>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::list_local_playlists(&conn)
}

#[tauri::command]
fn create_local_playlist(state: State<'_, AppState>, name: String) -> Result<LocalPlaylist, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::create_local_playlist(&conn, &name)
}

#[tauri::command]
fn delete_local_playlist(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::delete_local_playlist(&conn, &id)
}

#[tauri::command]
fn add_video_to_local_playlist(
    state: State<'_, AppState>,
    item: LocalPlaylistVideo,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::add_video_to_local_playlist(&conn, &item)
}

#[tauri::command]
fn remove_video_from_local_playlist(
    state: State<'_, AppState>,
    playlist_id: String,
    video_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::remove_video_from_local_playlist(&conn, &playlist_id, &video_id)
}

#[tauri::command]
fn list_local_playlist_videos(
    state: State<'_, AppState>,
    playlist_id: String,
) -> Result<Vec<LocalPlaylistVideo>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::list_local_playlist_videos(&conn, &playlist_id)
}

#[tauri::command]
fn upsert_watch_history(
    state: State<'_, AppState>,
    item: WatchHistoryItem,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::upsert_watch_history(&conn, &item)
}

#[tauri::command]
fn list_watch_history(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<WatchHistoryItem>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::list_watch_history(&conn, limit.unwrap_or(100))
}

#[tauri::command]
fn clear_watch_history(state: State<'_, AppState>) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::clear_watch_history(&conn)
}

#[tauri::command]
fn export_backup(state: State<'_, AppState>) -> Result<BackupBundle, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::export_backup(&conn)
}

#[tauri::command]
fn import_backup(state: State<'_, AppState>, bundle: BackupBundle) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db::import_backup(&conn, &bundle)
}

#[tauri::command]
async fn check_yt_dlp(state: State<'_, AppState>) -> Result<YtDlpStatus, String> {
    Ok(youtube::check_yt_dlp(
        state.botguard_path.as_deref(),
        &state.botguard_install_dir,
    )
    .await)
}

#[tauri::command]
async fn resolve_channel(state: State<'_, AppState>, input: String) -> Result<ResolvedChannel, String> {
    youtube::resolve_channel_input(&state.rp, &input).await
}

#[tauri::command]
async fn search_channels(state: State<'_, AppState>, query: String) -> Result<Vec<ResolvedChannel>, String> {
    youtube::search_channels(&state.rp, &query).await
}

#[tauri::command]
async fn resolve_playlist(state: State<'_, AppState>, input: String) -> Result<ResolvedPlaylist, String> {
    youtube::resolve_playlist(&state.rp, &input).await
}

async fn get_or_resolve_stream(
    state: &AppState,
    video_id: &str,
) -> Result<ResolvedVideoStream, String> {
    let vid = video_id.trim().to_string();
    let now = Instant::now();
    {
        let cache = state.stream_cache.lock().await;
        if let Some(entry) = cache.get(&vid) {
            if entry.expires_at > now {
                return Ok(entry.stream.clone());
            }
        }
    }

    // Deduplicate in-flight resolutions so hover-prefetch + click share a single extraction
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
                let (stream, _) = youtube::resolve_video_stream(
                    &state.rp,
                    &vid,
                    state.botguard_path.is_some(),
                )
                .await?;
                return Ok(stream);
            }
        },
    };

    let resolved =
        youtube::resolve_video_stream(&state.rp, &vid, state.botguard_path.is_some()).await;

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
) -> Result<ResolvedVideoStream, String> {
    get_or_resolve_stream(&state, &video_id).await
}

#[tauri::command]
async fn prefetch_video_stream(state: State<'_, AppState>, video_id: String) -> Result<(), String> {
    let _ = get_or_resolve_stream(&state, &video_id).await;
    Ok(())
}

#[tauri::command]
async fn fetch_all_feeds(state: State<'_, AppState>) -> Result<Vec<VideoFeedItem>, String> {
    let (active_channels, broken_avatar_ids, hide_shorts) = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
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
        avatar_handles.push(tokio::spawn(async move {
            let url = youtube::fetch_channel_avatar(&cid).await;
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

    // Sort newest first by ISO-8601 published_at timestamp
    all_videos.sort_by(|a, b| b.published_at.cmp(&a.published_at));
    Ok(all_videos)
}

#[tauri::command]
fn set_pip_mode(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    if enabled {
        window
            .set_min_size(Some(Size::Logical(LogicalSize::new(360.0, 202.0))))
            .map_err(|e| e.to_string())?;
        window
            .set_size(Size::Logical(LogicalSize::new(448.0, 252.0)))
            .map_err(|e| e.to_string())?;
        window.set_always_on_top(true).map_err(|e| e.to_string())?;
    } else {
        window.set_always_on_top(false).map_err(|e| e.to_string())?;
        window
            .set_min_size(Some(Size::Logical(LogicalSize::new(900.0, 600.0))))
            .map_err(|e| e.to_string())?;
        window
            .set_size(Size::Logical(LogicalSize::new(1280.0, 820.0)))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("Could not resolve app data directory");
            let db_path = data_dir.join("selecttube.db");
            let conn = db::init_db(&db_path).expect("Failed to initialize SQLite database");

            let rp_dir = data_dir.join("rustypipe");
            let _ = std::fs::create_dir_all(&rp_dir);
            let botguard_install_dir = data_dir.join("bin");
            let _ = std::fs::create_dir_all(&botguard_install_dir);
            let botguard_path = youtube::find_botguard_binary(&data_dir);

            let mut rp_builder = RustyPipe::builder().storage_dir(&rp_dir);
            if let Some(ref bg) = botguard_path {
                rp_builder = rp_builder.botguard_bin(bg.clone().into_os_string());
            }
            let rp = rp_builder.build().unwrap_or_else(|_| RustyPipe::new());

            app.manage(AppState {
                db: Mutex::new(conn),
                rp,
                botguard_path,
                botguard_install_dir,
                stream_cache: tokio::sync::Mutex::new(HashMap::new()),
                inflight_streams: tokio::sync::Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            update_setting,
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
            clear_watch_history,
            export_backup,
            import_backup,
            check_yt_dlp,
            resolve_channel,
            search_channels,
            resolve_playlist,
            resolve_video_stream,
            prefetch_video_stream,
            fetch_all_feeds,
            set_pip_mode
        ])
        .run(tauri::generate_context!())
        .expect("error while running SelectTube Desktop");
}
