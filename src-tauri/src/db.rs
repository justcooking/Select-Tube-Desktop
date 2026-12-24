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
    #[serde(default)]
    pub category_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub sort_order: i64,
    pub created_at: i64,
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
    pub categorisation_enabled: bool,
    pub selected_category_id: Option<String>,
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
            categorisation_enabled: false,
            selected_category_id: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupBundle {
    pub version: u32,
    pub exported_at: i64,
    pub channels: Vec<Channel>,
    #[serde(default)]
    pub categories: Vec<Category>,
    #[serde(default)]
    pub categorisation_enabled: bool,
    #[serde(default)]
    pub selected_category_id: Option<String>,
    pub playlists: Vec<YouTubePlaylist>,
    pub local_playlists: Vec<LocalPlaylist>,
    pub local_playlist_videos: Vec<LocalPlaylistVideo>,
}

pub fn init_db(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            eprintln!("[selecttube] create app data dir error: {}", e);
            "Could not prepare local storage. Please restart the app.".to_string()
        })?;
    }

    let conn = Connection::open(path).map_err(|e| {
        eprintln!("[selecttube] open database error: {}", e);
        "Could not open local storage. Please restart the app.".to_string()
    })?;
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

        CREATE TABLE IF NOT EXISTS categories (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            parent_id TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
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
    .map_err(|e| {
        eprintln!("[selecttube] init schema error: {}", e);
        "Could not initialize local storage. Please restart the app.".to_string()
    })?;

    let has_category_id = {
        let mut stmt = conn.prepare("PRAGMA table_info(channels)").map_err(|e| {
            eprintln!("[selecttube] inspect channels schema error: {}", e);
            "Could not initialize local storage. Please restart the app.".to_string()
        })?;
        let columns = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| {
                eprintln!("[selecttube] inspect channels schema error: {}", e);
                "Could not initialize local storage. Please restart the app.".to_string()
            })?;
        let mut found = false;
        for column in columns {
            if column.map_err(|e| {
                eprintln!("[selecttube] inspect channels schema error: {}", e);
                "Could not initialize local storage. Please restart the app.".to_string()
            })? == "category_id"
            {
                found = true;
                break;
            }
        }
        found
    };
    if !has_category_id {
        conn.execute(
            "ALTER TABLE channels ADD COLUMN category_id TEXT DEFAULT NULL",
            [],
        )
        .map_err(|e| {
            eprintln!("[selecttube] add channel category column error: {}", e);
            "Could not update local storage. Please restart the app.".to_string()
        })?;
    }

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
    .map_err(|e| {
        eprintln!("[selecttube] update setting {} error: {}", key, e);
        "Could not save setting right now. Please try again.".to_string()
    })?;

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
        .map_err(|e| {
            eprintln!("[selecttube] delete setting {} error: {}", key, e);
            "Could not save setting right now. Please try again.".to_string()
        })?;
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
    s.categorisation_enabled = get_setting(conn, "categorisation_enabled")
        .map(|v| v == "true")
        .unwrap_or(false);
    s.selected_category_id = get_setting(conn, "selected_category_id")
        .filter(|id| id == "__uncategorised__" || category_exists(conn, id));
    s.has_password = get_setting(conn, "password_hash")
        .map(|h| !h.is_empty())
        .unwrap_or(false);
    s
}

pub fn get_password_hash(conn: &Connection) -> Option<String> {
    get_setting(conn, "password_hash").filter(|s| !s.is_empty())
}

fn category_exists(conn: &Connection, id: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM categories WHERE id = ?1)",
        params![id],
        |row| row.get(0),
    )
    .unwrap_or(false)
}

pub fn list_categories(conn: &Connection) -> Result<Vec<Category>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, parent_id, sort_order, created_at
             FROM categories ORDER BY sort_order, name COLLATE NOCASE",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Category {
                id: row.get(0)?,
                name: row.get(1)?,
                parent_id: row.get(2)?,
                sort_order: row.get(3)?,
                created_at: row.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.map(|row| row.map_err(|e| e.to_string())).collect()
}

pub fn create_category(
    conn: &Connection,
    name: &str,
    parent_id: Option<&str>,
) -> Result<Category, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Category name cannot be empty.".to_string());
    }
    if let Some(parent_id) = parent_id {
        let parent_depth: Option<Option<String>> = conn
            .query_row(
                "SELECT parent_id FROM categories WHERE id = ?1",
                params![parent_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match parent_depth {
            None => return Err("Parent category does not exist.".to_string()),
            Some(Some(_)) => {
                return Err("Subcategories cannot contain further subcategories.".to_string())
            }
            Some(None) => {}
        }
    }
    let sort_order: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_order) + 1, 0) FROM categories WHERE parent_id IS ?1",
            params![parent_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    let category = Category {
        id: Uuid::new_v4().to_string(),
        name: name.to_string(),
        parent_id: parent_id.map(str::to_string),
        sort_order,
        created_at: now_ms(),
    };
    conn.execute(
        "INSERT INTO categories (id, name, parent_id, sort_order, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            category.id,
            category.name,
            category.parent_id,
            category.sort_order,
            category.created_at
        ],
    )
    .map_err(|e| {
        eprintln!("[selecttube] create category error: {}", e);
        "Could not save category right now. Please try again.".to_string()
    })?;
    Ok(category)
}

pub fn rename_category(conn: &Connection, id: &str, name: &str) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Category name cannot be empty.".to_string());
    }
    let changed = conn
        .execute(
            "UPDATE categories SET name = ?2 WHERE id = ?1",
            params![id, name],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        return Err("Category does not exist.".to_string());
    }
    Ok(())
}

pub fn delete_category(conn: &mut Connection, id: &str) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut ids = vec![id.to_string()];
    {
        let mut stmt = tx
            .prepare("SELECT id FROM categories WHERE parent_id = ?1")
            .map_err(|e| e.to_string())?;
        let children = stmt
            .query_map(params![id], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        for child in children {
            ids.push(child.map_err(|e| e.to_string())?);
        }
    }
    if !category_exists(&tx, id) {
        return Err("Category does not exist.".to_string());
    }
    for deleted_id in &ids {
        tx.execute(
            "UPDATE channels SET category_id = NULL WHERE category_id = ?1",
            params![deleted_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM categories WHERE id = ?1", params![deleted_id])
            .map_err(|e| e.to_string())?;
        if get_setting(&tx, "selected_category_id").as_deref() == Some(deleted_id) {
            tx.execute(
                "DELETE FROM app_settings WHERE key = 'selected_category_id'",
                [],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

pub fn assign_channels_category(
    conn: &mut Connection,
    channel_ids: &[String],
    category_id: Option<&str>,
) -> Result<(), String> {
    if let Some(id) = category_id {
        if !category_exists(conn, id) {
            return Err("Category does not exist.".to_string());
        }
    }
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for channel_id in channel_ids {
        let changed = tx
            .execute(
                "UPDATE channels SET category_id = ?2 WHERE channel_id = ?1",
                params![channel_id, category_id],
            )
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err(format!("Channel {} does not exist.", channel_id));
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

pub fn set_categorisation_enabled(conn: &Connection, enabled: bool) -> Result<(), String> {
    set_setting(
        conn,
        "categorisation_enabled",
        if enabled { "true" } else { "false" },
    )
}

pub fn set_selected_category_id(
    conn: &Connection,
    category_id: Option<&str>,
) -> Result<(), String> {
    let selected = match category_id {
        Some("__uncategorised__") => Some("__uncategorised__"),
        Some(id) if category_exists(conn, id) => Some(id),
        _ => None,
    };
    match selected {
        Some(id) => set_setting(conn, "selected_category_id", id),
        None => delete_setting(conn, "selected_category_id"),
    }
}

pub fn list_channels(conn: &Connection) -> Result<Vec<Channel>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT channel_id, name, handle, thumbnail_url, added_at, activates_at, category_id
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
                category_id: row.get(6)?,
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
    .map_err(|e| {
        eprintln!("[selecttube] save channel error: {}", e);
        "Could not save channel right now. Please try again.".to_string()
    })?;

    let category_id = conn
        .query_row(
            "SELECT category_id FROM channels WHERE channel_id = ?1",
            params![channel_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(Channel {
        channel_id: channel_id.to_string(),
        name: name.to_string(),
        handle,
        thumbnail_url,
        added_at: now,
        activates_at,
        category_id,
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
    let settings = load_settings(conn);
    let playlists = list_youtube_playlists(conn)?;
    let local_playlists = list_local_playlists(conn)?;
    let mut local_playlist_videos = Vec::new();
    for lp in &local_playlists {
        local_playlist_videos.extend(list_local_playlist_videos(conn, &lp.id)?);
    }
    Ok(BackupBundle {
        version: 2,
        exported_at: now_ms(),
        channels,
        categories: list_categories(conn)?,
        categorisation_enabled: settings.categorisation_enabled,
        selected_category_id: settings.selected_category_id,
        playlists,
        local_playlists,
        local_playlist_videos,
    })
}

pub fn import_backup(conn: &Connection, bundle: &BackupBundle) -> Result<(), String> {
    if bundle.version >= 2 {
        let mut categories = bundle.categories.clone();
        categories.sort_by_key(|category| category.parent_id.is_some());
        for category in categories {
            if let Some(parent_id) = category.parent_id.as_deref() {
                if parent_id == category.id.as_str() {
                    continue;
                }
                let parent_id_is_top_level: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM categories WHERE id = ?1 AND parent_id IS NULL)",
                        params![parent_id],
                        |row| row.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if !parent_id_is_top_level {
                    continue;
                }
            }
            conn.execute(
                "INSERT INTO categories (id, name, parent_id, sort_order, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    parent_id = excluded.parent_id,
                    sort_order = excluded.sort_order,
                    created_at = excluded.created_at",
                params![
                    category.id,
                    category.name,
                    category.parent_id,
                    category.sort_order,
                    category.created_at
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        set_categorisation_enabled(conn, bundle.categorisation_enabled)?;
        set_selected_category_id(conn, bundle.selected_category_id.as_deref())?;
    }
    for ch in &bundle.channels {
        if bundle.version >= 2 {
            let category_id = ch
                .category_id
                .as_deref()
                .filter(|id| category_exists(conn, id));
            conn.execute(
                "INSERT INTO channels (channel_id, name, handle, thumbnail_url, added_at, activates_at, category_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(channel_id) DO UPDATE SET category_id = excluded.category_id",
                params![
                    ch.channel_id,
                    ch.name,
                    ch.handle,
                    ch.thumbnail_url,
                    ch.added_at,
                    ch.activates_at,
                    category_id
                ],
            )
            .map_err(|e| e.to_string())?;
        } else {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn test_db_path() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("selecttube-{}.sqlite", Uuid::new_v4()))
    }

    #[test]
    fn migrates_existing_channels_without_losing_data() {
        let path = test_db_path();
        let old = Connection::open(&path).unwrap();
        old.execute_batch(
            "CREATE TABLE channels (
                channel_id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                handle TEXT,
                thumbnail_url TEXT,
                added_at INTEGER NOT NULL,
                activates_at INTEGER NOT NULL
            );
            INSERT INTO channels VALUES ('channel-a', 'Channel A', NULL, NULL, 1, 2);",
        )
        .unwrap();
        drop(old);

        let conn = init_db(&path).unwrap();
        let channels = list_channels(&conn).unwrap();
        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].name, "Channel A");
        assert_eq!(channels[0].category_id, None);
        assert!(!load_settings(&conn).categorisation_enabled);

        drop(conn);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    #[test]
    fn enforces_two_level_categories_and_cleans_up_deletion() {
        let path = test_db_path();
        let mut conn = init_db(&path).unwrap();
        let parent = create_category(&conn, "Tech", None).unwrap();
        let child = create_category(&conn, "Computing", Some(&parent.id)).unwrap();
        assert!(create_category(&conn, "Nested", Some(&child.id)).is_err());
        add_channel(
            &conn,
            "channel-a",
            "Channel A",
            None,
            None,
            true,
        )
        .unwrap();
        assign_channels_category(&mut conn, &["channel-a".to_string()], Some(&child.id)).unwrap();
        set_selected_category_id(&conn, Some(&child.id)).unwrap();

        delete_category(&mut conn, &parent.id).unwrap();

        assert!(list_categories(&conn).unwrap().is_empty());
        assert_eq!(list_channels(&conn).unwrap()[0].category_id, None);
        assert_eq!(load_settings(&conn).selected_category_id, None);

        drop(conn);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    #[test]
    fn backup_round_trip_preserves_categories_and_channel_assignments() {
        let source_path = test_db_path();
        let destination_path = test_db_path();
        let mut source = init_db(&source_path).unwrap();
        let parent = create_category(&source, "Tech", None).unwrap();
        let child = create_category(&source, "Computing", Some(&parent.id)).unwrap();
        add_channel(&source, "channel-a", "Channel A", None, None, true).unwrap();
        assign_channels_category(
            &mut source,
            &["channel-a".to_string()],
            Some(&child.id),
        )
        .unwrap();
        set_categorisation_enabled(&source, true).unwrap();
        set_selected_category_id(&source, Some(&child.id)).unwrap();
        let backup = export_backup(&source).unwrap();
        let mut destination = init_db(&destination_path).unwrap();
        destination
            .execute(
                "INSERT INTO categories (id, name, parent_id, sort_order, created_at)
                 VALUES (?1, 'Old name', NULL, 0, 0)",
                params![parent.id],
            )
            .unwrap();
        let extra = create_category(&destination, "Keep Existing", None).unwrap();
        add_channel(&destination, "channel-a", "Old Channel", None, None, true).unwrap();
        assign_channels_category(
            &mut destination,
            &["channel-a".to_string()],
            Some(&extra.id),
        )
        .unwrap();
        import_backup(&destination, &backup).unwrap();

        assert_eq!(backup.version, 2);
        let restored_categories = list_categories(&destination).unwrap();
        assert_eq!(restored_categories.len(), 3);
        assert_eq!(
            restored_categories
                .iter()
                .find(|category| category.id == parent.id)
                .unwrap()
                .name,
            "Tech"
        );
        assert!(restored_categories.iter().any(|category| category.id == extra.id));
        assert!(load_settings(&destination).categorisation_enabled);
        assert_eq!(
            load_settings(&destination).selected_category_id.as_deref(),
            Some(child.id.as_str())
        );
        assert_eq!(
            list_channels(&destination).unwrap()[0].category_id.as_deref(),
            Some(child.id.as_str())
        );

        drop(destination);
        drop(source);
        for path in [source_path, destination_path] {
            let _ = std::fs::remove_file(&path);
            let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
            let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
        }
    }
}
