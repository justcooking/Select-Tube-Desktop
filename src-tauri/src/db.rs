use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const DEFAULT_ACTIVATION_DELAY_MS: i64 = 2 * 60 * 60 * 1000; // 2 hours

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub channel_id: String,
    pub name: String,
    pub handle: Option<String>,
    pub thumbnail_url: Option<String>,
    pub added_at: i64,
    pub activates_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubePlaylist {
    pub playlist_id: String,
    pub name: String,
    pub channel_name: Option<String>,
    pub thumbnail_url: Option<String>,
    pub video_count: i64,
    pub added_at: i64,
    #[serde(default)]
    pub activates_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalPlaylist {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub video_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalPlaylistVideo {
    pub playlist_id: String,
    pub video_id: String,
    pub title: String,
    pub channel_name: String,
    pub channel_id: String,
    pub thumbnail_url: String,
    pub duration_seconds: i64,
    pub added_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchHistoryItem {
    pub video_id: String,
    pub title: String,
    pub channel_name: String,
    pub channel_id: String,
    pub thumbnail_url: String,
    pub position_ms: i64,
    pub duration_ms: i64,
    pub watched_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub onboarding_completed: bool,
    pub first_setup_consumed: bool,
    pub theme: String, // "dark" | "light"
    pub hide_shorts: bool,
    pub default_quality: String, // "auto" | "1080" | "720" | "480" | "360"
    pub activation_delay_ms: i64,
    pub has_password: bool,
    pub default_playback_speed: f64,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            onboarding_completed: false,
            first_setup_consumed: false,
            theme: "dark".to_string(),
            hide_shorts: true,
            default_quality: "1080".to_string(),
            activation_delay_ms: DEFAULT_ACTIVATION_DELAY_MS,
            has_password: false,
            default_playback_speed: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupBundle {
    pub version: u32,
    pub exported_at: i64,
    pub channels: Vec<Channel>,
    pub playlists: Vec<YouTubePlaylist>,
    pub local_playlists: Vec<LocalPlaylist>,
    pub local_playlist_videos: Vec<LocalPlaylistVideo>,
}

pub fn init_db(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create app data directory: {}", e))?;
    }

    let conn = Connection::open(path).map_err(|e| format!("Failed to open SQLite db: {}", e))?;
    conn.execute_batch(
        "
        PRAGMA foreign_keys = ON;
        PRAGMA journal_mode = WAL;

        CREATE TABLE IF NOT EXISTS channels (
            channel_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            handle TEXT,
            thumbnail_url TEXT,
            added_at INTEGER NOT NULL,
            activates_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS playlists (
            playlist_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            channel_name TEXT,
            thumbnail_url TEXT,
            video_count INTEGER NOT NULL DEFAULT 0,
            added_at INTEGER NOT NULL,
            activates_at INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS local_playlists (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS local_playlist_videos (
            playlist_id TEXT NOT NULL,
            video_id TEXT NOT NULL,
            title TEXT NOT NULL,
            channel_name TEXT NOT NULL,
            channel_id TEXT NOT NULL DEFAULT '',
            thumbnail_url TEXT NOT NULL,
            duration_seconds INTEGER NOT NULL DEFAULT 0,
            added_at INTEGER NOT NULL,
            PRIMARY KEY (playlist_id, video_id),
            FOREIGN KEY (playlist_id) REFERENCES local_playlists(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS watch_history (
            video_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            channel_name TEXT NOT NULL,
            channel_id TEXT NOT NULL DEFAULT '',
            thumbnail_url TEXT NOT NULL,
            position_ms INTEGER NOT NULL DEFAULT 0,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            watched_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        ",
    )
    .map_err(|e| format!("Failed to initialize SQLite schema: {}", e))?;

    // Non-destructive migration for existing databases lacking playlists.activates_at
    let _ = conn.execute(
        "ALTER TABLE playlists ADD COLUMN activates_at INTEGER NOT NULL DEFAULT 0",
        [],
    );

    Ok(conn)
}

fn get_setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM app_settings WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|e| format!("Failed to update setting {}: {}", key, e))?;

    // Permanent anti-bypass latch: once onboarding completes, immediate activation is never re-armed
    if key == "onboarding_completed" && value == "true" {
        let _ = conn.execute(
            "INSERT INTO app_settings (key, value) VALUES ('first_setup_consumed', 'true')
             ON CONFLICT(key) DO UPDATE SET value = 'true'",
            [],
        );
    }

    Ok(())
}

pub fn delete_setting(conn: &Connection, key: &str) -> Result<(), String> {
    conn.execute("DELETE FROM app_settings WHERE key = ?1", params![key])
        .map_err(|e| format!("Failed to delete setting {}: {}", key, e))?;
    Ok(())
}

pub fn load_settings(conn: &Connection) -> AppSettings {
    let mut s = AppSettings::default();
    if let Some(v) = get_setting(conn, "onboarding_completed") {
        s.onboarding_completed = v == "true";
    }
    if let Some(v) = get_setting(conn, "first_setup_consumed") {
        s.first_setup_consumed = v == "true";
    }
    if s.onboarding_completed {
        s.first_setup_consumed = true;
    }
    if let Some(v) = get_setting(conn, "theme") {
        if v == "dark" || v == "light" {
            s.theme = v;
        }
    }
    if let Some(v) = get_setting(conn, "hide_shorts") {
        s.hide_shorts = v == "true";
    }
    if let Some(v) = get_setting(conn, "default_quality") {
        s.default_quality = v;
    }
    if let Some(v) = get_setting(conn, "activation_delay_ms") {
        if let Ok(parsed) = v.parse::<i64>() {
            s.activation_delay_ms = parsed.max(0);
        }
    }
    if let Some(v) = get_setting(conn, "default_playback_speed") {
        if let Ok(parsed) = v.parse::<f64>() {
            s.default_playback_speed = parsed.clamp(0.25, 3.0);
        }
    }
    s.has_password = get_setting(conn, "password_hash")
        .map(|h| !h.is_empty())
        .unwrap_or(false);
    s
}

pub fn get_password_hash(conn: &Connection) -> Option<String> {
    get_setting(conn, "password_hash").filter(|s| !s.is_empty())
}

pub fn list_channels(conn: &Connection) -> Result<Vec<Channel>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT channel_id, name, handle, thumbnail_url, added_at, activates_at
             FROM channels ORDER BY added_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Channel {
                channel_id: row.get(0)?,
                name: row.get(1)?,
                handle: row.get(2)?,
                thumbnail_url: row.get(3)?,
                added_at: row.get(4)?,
                activates_at: row.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn add_channel(
    conn: &Connection,
    channel_id: &str,
    name: &str,
    handle: Option<String>,
    thumbnail_url: Option<String>,
    immediate: bool,
) -> Result<Channel, String> {
    let settings = load_settings(conn);
    let now = now_ms();
    // Anti-bypass: immediate activation is ONLY permitted before first_setup_consumed is latched
    let allow_immediate = !settings.first_setup_consumed && (immediate || !settings.onboarding_completed);
    let activates_at = if allow_immediate {
        now
    } else {
        now + settings.activation_delay_ms
    };

    conn.execute(
        "INSERT INTO channels (channel_id, name, handle, thumbnail_url, added_at, activates_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(channel_id) DO UPDATE SET
            name = excluded.name,
            handle = COALESCE(excluded.handle, channels.handle),
            thumbnail_url = COALESCE(excluded.thumbnail_url, channels.thumbnail_url)",
        params![channel_id, name, handle, thumbnail_url, now, activates_at],
    )
    .map_err(|e| format!("Failed to save channel: {}", e))?;

    Ok(Channel {
        channel_id: channel_id.to_string(),
        name: name.to_string(),
        handle,
        thumbnail_url,
        added_at: now,
        activates_at,
    })
}

pub fn update_channel_thumbnail(
    conn: &Connection,
    channel_id: &str,
    thumbnail_url: &str,
) -> Result<(), String> {
    conn.execute(
        "UPDATE channels SET thumbnail_url = ?2 WHERE channel_id = ?1",
        params![channel_id, thumbnail_url],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn remove_channel(conn: &Connection, channel_id: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM channels WHERE channel_id = ?1",
        params![channel_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_youtube_playlists(conn: &Connection) -> Result<Vec<YouTubePlaylist>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT playlist_id, name, channel_name, thumbnail_url, video_count, added_at, activates_at
             FROM playlists ORDER BY added_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(YouTubePlaylist {
                playlist_id: row.get(0)?,
                name: row.get(1)?,
                channel_name: row.get(2)?,
                thumbnail_url: row.get(3)?,
                video_count: row.get(4)?,
                added_at: row.get(5)?,
                activates_at: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn add_youtube_playlist(
    conn: &Connection,
    playlist: &YouTubePlaylist,
) -> Result<YouTubePlaylist, String> {
    let settings = load_settings(conn);
    let now = now_ms();
    let activates_at = if !settings.first_setup_consumed && !settings.onboarding_completed {
        now
    } else {
        now + settings.activation_delay_ms
    };

    conn.execute(
        "INSERT INTO playlists (playlist_id, name, channel_name, thumbnail_url, video_count, added_at, activates_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(playlist_id) DO UPDATE SET
            name = excluded.name,
            channel_name = COALESCE(excluded.channel_name, playlists.channel_name),
            thumbnail_url = COALESCE(excluded.thumbnail_url, playlists.thumbnail_url),
            video_count = excluded.video_count",
        params![
            playlist.playlist_id,
            playlist.name,
            playlist.channel_name,
            playlist.thumbnail_url,
            playlist.video_count,
            now,
            activates_at
        ],
    )
    .map_err(|e| e.to_string())?;
    let mut saved = playlist.clone();
    saved.added_at = now;
    saved.activates_at = activates_at;
    Ok(saved)
}

pub fn remove_youtube_playlist(conn: &Connection, playlist_id: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM playlists WHERE playlist_id = ?1",
        params![playlist_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_local_playlists(conn: &Connection) -> Result<Vec<LocalPlaylist>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT lp.id, lp.name, lp.created_at,
                    (SELECT COUNT(*) FROM local_playlist_videos v WHERE v.playlist_id = lp.id) AS video_count
             FROM local_playlists lp
             ORDER BY lp.created_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(LocalPlaylist {
                id: row.get(0)?,
                name: row.get(1)?,
                created_at: row.get(2)?,
                video_count: row.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn create_local_playlist(conn: &Connection, name: &str) -> Result<LocalPlaylist, String> {
    let id = Uuid::new_v4().to_string();
    let now = now_ms();
    conn.execute(
        "INSERT INTO local_playlists (id, name, created_at) VALUES (?1, ?2, ?3)",
        params![id, name.trim(), now],
    )
    .map_err(|e| e.to_string())?;
    Ok(LocalPlaylist {
        id,
        name: name.trim().to_string(),
        created_at: now,
        video_count: 0,
    })
}

pub fn delete_local_playlist(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM local_playlists WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn add_video_to_local_playlist(
    conn: &Connection,
    item: &LocalPlaylistVideo,
) -> Result<(), String> {
    let now = now_ms();
    conn.execute(
        "INSERT INTO local_playlist_videos
            (playlist_id, video_id, title, channel_name, channel_id, thumbnail_url, duration_seconds, added_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(playlist_id, video_id) DO UPDATE SET
            title = excluded.title,
            added_at = excluded.added_at",
        params![
            item.playlist_id,
            item.video_id,
            item.title,
            item.channel_name,
            item.channel_id,
            item.thumbnail_url,
            item.duration_seconds,
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn remove_video_from_local_playlist(
    conn: &Connection,
    playlist_id: &str,
    video_id: &str,
) -> Result<(), String> {
    conn.execute(
        "DELETE FROM local_playlist_videos WHERE playlist_id = ?1 AND video_id = ?2",
        params![playlist_id, video_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_local_playlist_videos(
    conn: &Connection,
    playlist_id: &str,
) -> Result<Vec<LocalPlaylistVideo>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT playlist_id, video_id, title, channel_name, channel_id, thumbnail_url, duration_seconds, added_at
             FROM local_playlist_videos
             WHERE playlist_id = ?1
             ORDER BY added_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![playlist_id], |row| {
            Ok(LocalPlaylistVideo {
                playlist_id: row.get(0)?,
                video_id: row.get(1)?,
                title: row.get(2)?,
                channel_name: row.get(3)?,
                channel_id: row.get(4)?,
                thumbnail_url: row.get(5)?,
                duration_seconds: row.get(6)?,
                added_at: row.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn upsert_watch_history(conn: &Connection, item: &WatchHistoryItem) -> Result<(), String> {
    let now = now_ms();
    conn.execute(
        "INSERT INTO watch_history
            (video_id, title, channel_name, channel_id, thumbnail_url, position_ms, duration_ms, watched_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(video_id) DO UPDATE SET
            title = excluded.title,
            channel_name = excluded.channel_name,
            channel_id = excluded.channel_id,
            thumbnail_url = excluded.thumbnail_url,
            position_ms = excluded.position_ms,
            duration_ms = CASE WHEN excluded.duration_ms > 0 THEN excluded.duration_ms ELSE watch_history.duration_ms END,
            watched_at = excluded.watched_at",
        params![
            item.video_id,
            item.title,
            item.channel_name,
            item.channel_id,
            item.thumbnail_url,
            item.position_ms,
            item.duration_ms,
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_watch_history(conn: &Connection, limit: i64) -> Result<Vec<WatchHistoryItem>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT video_id, title, channel_name, channel_id, thumbnail_url, position_ms, duration_ms, watched_at
             FROM watch_history
             ORDER BY watched_at DESC
             LIMIT ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![limit], |row| {
            Ok(WatchHistoryItem {
                video_id: row.get(0)?,
                title: row.get(1)?,
                channel_name: row.get(2)?,
                channel_id: row.get(3)?,
                thumbnail_url: row.get(4)?,
                position_ms: row.get(5)?,
                duration_ms: row.get(6)?,
                watched_at: row.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn remove_watch_history_item(conn: &Connection, video_id: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM watch_history WHERE video_id = ?1",
        params![video_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn clear_watch_history(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM watch_history", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn export_backup(conn: &Connection) -> Result<BackupBundle, String> {
    let channels = list_channels(conn)?;
    let playlists = list_youtube_playlists(conn)?;
    let local_playlists = list_local_playlists(conn)?;
    let mut local_playlist_videos = Vec::new();
    for lp in &local_playlists {
        local_playlist_videos.extend(list_local_playlist_videos(conn, &lp.id)?);
    }
    Ok(BackupBundle {
        version: 1,
        exported_at: now_ms(),
        channels,
        playlists,
        local_playlists,
        local_playlist_videos,
    })
}

pub fn import_backup(conn: &Connection, bundle: &BackupBundle) -> Result<(), String> {
    for ch in &bundle.channels {
        conn.execute(
            "INSERT OR IGNORE INTO channels (channel_id, name, handle, thumbnail_url, added_at, activates_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                ch.channel_id,
                ch.name,
                ch.handle,
                ch.thumbnail_url,
                ch.added_at,
                ch.activates_at
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    for pl in &bundle.playlists {
        conn.execute(
            "INSERT OR IGNORE INTO playlists (playlist_id, name, channel_name, thumbnail_url, video_count, added_at, activates_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                pl.playlist_id,
                pl.name,
                pl.channel_name,
                pl.thumbnail_url,
                pl.video_count,
                pl.added_at,
                pl.activates_at
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    for lp in &bundle.local_playlists {
        conn.execute(
            "INSERT OR IGNORE INTO local_playlists (id, name, created_at) VALUES (?1, ?2, ?3)",
            params![lp.id, lp.name, lp.created_at],
        )
        .map_err(|e| e.to_string())?;
    }
    for v in &bundle.local_playlist_videos {
        conn.execute(
            "INSERT OR IGNORE INTO local_playlist_videos
                (playlist_id, video_id, title, channel_name, channel_id, thumbnail_url, duration_seconds, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                v.playlist_id,
                v.video_id,
                v.title,
                v.channel_name,
                v.channel_id,
                v.thumbnail_url,
                v.duration_seconds,
                v.added_at
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}
