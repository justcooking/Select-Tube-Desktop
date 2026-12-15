use rustypipe::client::{ClientType, RustyPipe};
use rustypipe::model::richtext::ToPlaintext;
use rustypipe::model::{
    AudioFormat, ChannelItem, Thumbnail, UrlTarget, VideoFormat, VideoPlayer,
};
use rustypipe::param::search_filter::{ItemType, SearchFilter};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

static HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn shared_http_client() -> &'static reqwest::Client {
    HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(BROWSER_USER_AGENT)
            .timeout(Duration::from_secs(10))
            .build()
            .expect("failed to build shared reqwest client")
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoFeedItem {
    pub video_id: String,
    pub title: String,
    pub channel_name: String,
    pub channel_id: String,
    pub thumbnail_url: String,
    pub published_at: String,
    pub duration_seconds: Option<i64>,
    pub is_short: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedChannel {
    pub channel_id: String,
    pub name: String,
    pub handle: Option<String>,
    pub thumbnail_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoChapter {
    pub title: String,
    pub start_seconds: f64,
    pub end_seconds: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ByteRange {
    pub start: u64,
    pub end: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrack {
    pub id: String,
    pub url: String,
    pub mime_type: String,
    pub codecs: String,
    pub bitrate: u64,
    pub init_range: Option<ByteRange>,
    pub index_range: Option<ByteRange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamOption {
    pub id: String,
    pub label: String,
    pub height: i64,
    pub width: Option<i64>,
    pub fps: Option<i64>,
    pub bitrate: Option<u64>,
    pub mime_type: Option<String>,
    pub codecs: Option<String>,
    pub init_range: Option<ByteRange>,
    pub index_range: Option<ByteRange>,
    pub video_url: String,
    pub audio_url: Option<String>,
    pub is_muxed: bool,
    pub ext: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedVideoStream {
    pub video_id: String,
    pub title: String,
    pub channel_name: String,
    pub channel_id: String,
    pub thumbnail_url: String,
    pub duration_seconds: f64,
    pub upload_date: Option<String>,
    pub description: Option<String>,
    pub chapters: Vec<VideoChapter>,
    pub streams: Vec<StreamOption>,
    pub audio_tracks: Vec<AudioTrack>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedPlaylist {
    pub playlist_id: String,
    pub name: String,
    pub channel_name: Option<String>,
    pub thumbnail_url: Option<String>,
    pub videos: Vec<VideoFeedItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtDlpStatus {
    pub available: bool,
    pub version: Option<String>,
    pub binary_path: String,
    pub botguard_available: bool,
    pub botguard_path: Option<String>,
    pub botguard_install_dir: String,
}

type ItagRangeMap = HashMap<String, (ByteRange, ByteRange)>;

/// Locates `rustypipe-botguard` sidecar next to the app executable, inside
/// `%APPDATA%\com.selecttube.desktop\bin\`, or on the system `PATH`.
pub fn find_botguard_binary(app_data_dir: &Path) -> Option<PathBuf> {
    let exe_candidates = [
        "rustypipe-botguard.exe",
        "rustypipe-botguard-x86_64-pc-windows-msvc.exe",
        "rustypipe-botguard-aarch64-pc-windows-msvc.exe",
        "rustypipe-botguard",
    ];

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            for name in &exe_candidates {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    let bin_dir = app_data_dir.join("bin");
    for name in &["rustypipe-botguard.exe", "rustypipe-botguard"] {
        let candidate = bin_dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in &["rustypipe-botguard.exe", "rustypipe-botguard"] {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    None
}

fn find_yt_dlp_binary() -> PathBuf {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            let local_win = dir.join("yt-dlp.exe");
            if local_win.exists() {
                return local_win;
            }
            let local_bin = dir.join("yt-dlp");
            if local_bin.exists() {
                return local_bin;
            }
        }
    }
    PathBuf::from("yt-dlp")
}

fn build_yt_dlp_cmd() -> Command {
    let bin = find_yt_dlp_binary();
    let mut cmd = Command::new(bin);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

pub async fn check_yt_dlp(
    botguard_path: Option<&Path>,
    botguard_install_dir: &Path,
) -> YtDlpStatus {
    let bin = find_yt_dlp_binary();
    let mut cmd = build_yt_dlp_cmd();
    cmd.arg("--version");

    let botguard_available = botguard_path.is_some();
    let botguard_path_str = botguard_path.map(|p| p.to_string_lossy().to_string());
    let botguard_install_dir_str = botguard_install_dir.to_string_lossy().to_string();

    match cmd.output().await {
        Ok(output) if output.status.success() => {
            let version = String::from_utf8_lossy(&output.stdout).trim().to_string();
            YtDlpStatus {
                available: true,
                version: Some(version),
                binary_path: bin.to_string_lossy().to_string(),
                botguard_available,
                botguard_path: botguard_path_str,
                botguard_install_dir: botguard_install_dir_str,
            }
        }
        _ => YtDlpStatus {
            available: false,
            version: None,
            binary_path: bin.to_string_lossy().to_string(),
            botguard_available,
            botguard_path: botguard_path_str,
            botguard_install_dir: botguard_install_dir_str,
        },
    }
}

async fn run_yt_dlp_json(args: &[&str]) -> Result<String, String> {
    let mut cmd = build_yt_dlp_cmd();
    cmd.args(args);
    let output = cmd.output().await.map_err(|e| {
        format!(
            "Failed to launch yt-dlp ({}). Install it via `winget install yt-dlp.yt-dlp`.",
            e
        )
    })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "yt-dlp exited with an error".to_string()
        } else {
            stderr
        });
    }

    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// Fast, zero-API-key RSS fetch directly from YouTube for an active channel.
pub async fn fetch_channel_rss(
    channel_id: &str,
    fallback_name: &str,
    hide_shorts: bool,
) -> Result<Vec<VideoFeedItem>, String> {
    let url = format!(
        "https://www.youtube.com/feeds/videos.xml?channel_id={}",
        channel_id
    );
    let xml = shared_http_client()
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Network error fetching feed: {}", e))?
        .error_for_status()
        .map_err(|e| format!("YouTube RSS returned error: {}", e))?
        .text()
        .await
        .map_err(|e| e.to_string())?;

    let doc = roxmltree::Document::parse(&xml).map_err(|e| format!("XML parse error: {}", e))?;

    let mut feed_channel_name = fallback_name.to_string();
    if let Some(title_node) = doc
        .root_element()
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "title")
    {
        if let Some(t) = title_node.text() {
            if !t.trim().is_empty() {
                feed_channel_name = t.trim().to_string();
            }
        }
    }

    let mut items = Vec::new();
    for entry in doc
        .root_element()
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "entry")
    {
        let mut video_id = String::new();
        let mut title = String::new();
        let mut published = String::new();
        let mut link_href = String::new();
        let mut thumb = String::new();

        for child in entry.children().filter(|n| n.is_element()) {
            match child.tag_name().name() {
                "videoId" => {
                    video_id = child.text().unwrap_or("").trim().to_string();
                }
                "title" => {
                    title = child.text().unwrap_or("").trim().to_string();
                }
                "published" => {
                    published = child.text().unwrap_or("").trim().to_string();
                }
                "link" => {
                    if let Some(href) = child.attribute("href") {
                        link_href = href.to_string();
                    }
                }
                "group" => {
                    for media_child in child.children().filter(|n| n.is_element()) {
                        if media_child.tag_name().name() == "thumbnail" {
                            if let Some(u) = media_child.attribute("url") {
                                thumb = u.to_string();
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        if video_id.is_empty() {
            continue;
        }

        let is_short = link_href.contains("/shorts/")
            || title.to_lowercase().contains("#shorts");
        if hide_shorts && is_short {
            continue;
        }

        if thumb.is_empty() {
            thumb = format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", video_id);
        }

        items.push(VideoFeedItem {
            video_id,
            title,
            channel_name: feed_channel_name.clone(),
            channel_id: channel_id.to_string(),
            thumbnail_url: thumb,
            published_at: published,
            duration_seconds: None,
            is_short,
        });
    }

    Ok(items)
}

/// Normalizes a YouTube channel avatar URL to `https://` and rejects empty strings,
/// video thumbnails (`i.ytimg.com`), and banner crops (`fcrop64`).
pub fn normalize_avatar_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains("i.ytimg.com") || trimmed.contains("fcrop64") {
        return None;
    }
    if trimmed.starts_with("//") {
        Some(format!("https:{}", trimmed))
    } else if trimmed.starts_with("https://") {
        Some(trimmed.to_string())
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        Some(format!("https://{}", rest))
    } else {
        None
    }
}

fn extract_rustypipe_avatar(avatars: &[Thumbnail]) -> Option<String> {
    avatars
        .iter()
        .rev()
        .find_map(|t| normalize_avatar_url(&t.url))
}

/// Fetches the square channel avatar URL from the channel's YouTube page (`og:image`).
pub async fn fetch_channel_avatar(channel_id: &str) -> Option<String> {
    let url = format!("https://www.youtube.com/channel/{}", channel_id.trim());
    let html = shared_http_client()
        .get(&url)
        .send()
        .await
        .ok()?
        .text()
        .await
        .ok()?;
    let marker = "property=\"og:image\" content=\"";
    let start = html.find(marker)? + marker.len();
    let end = html[start..].find('"')? + start;
    let img = html[start..end].trim();
    if img.contains("yt3.googleusercontent.com") || img.contains("ggpht.com") {
        normalize_avatar_url(img)
    } else {
        None
    }
}

fn extract_avatar_from_thumbnails(v: &Value) -> Option<String> {
    let arr = v.get("thumbnails").and_then(|t| t.as_array())?;
    // Prefer explicit avatar_uncropped or square avatar (never banner or video thumbnail)
    if let Some(url) = arr.iter().find_map(|item| {
        let id = item.get("id").and_then(|x| x.as_str()).unwrap_or("");
        let url = item.get("url").and_then(|u| u.as_str())?;
        if id == "avatar_uncropped" {
            return normalize_avatar_url(url);
        }
        None
    }) {
        return Some(url);
    }
    arr.iter().rev().find_map(|item| {
        let w = item.get("width").and_then(|x| x.as_u64()).unwrap_or(0);
        let h = item.get("height").and_then(|x| x.as_u64()).unwrap_or(0);
        let url = item.get("url").and_then(|u| u.as_str())?;
        if w > 0 && w == h {
            normalize_avatar_url(url)
        } else {
            None
        }
    })
}

/// Resolves a YouTube channel URL, @handle, UC... ID, or channel search query into metadata.
/// Uses native Rust InnerTube (`rustypipe`) first, falling back to `yt-dlp` on error.
pub async fn resolve_channel_input(rp: &RustyPipe, input: &str) -> Result<ResolvedChannel, String> {
    if let Ok(ch) = resolve_channel_input_fast(rp, input).await {
        return Ok(ch);
    }
    resolve_channel_input_yt_dlp(input).await
}

async fn resolve_channel_input_fast(rp: &RustyPipe, input: &str) -> Result<ResolvedChannel, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Enter a YouTube channel URL, @handle, or UC channel ID.".to_string());
    }

    if trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with('@')
        || (trimmed.starts_with("UC") && trimmed.len() >= 20)
    {
        let target = rp
            .query()
            .resolve_string(trimmed, false)
            .await
            .map_err(|e| e.to_string())?;
        if let UrlTarget::Channel { id } = target {
            let ch = rp
                .query()
                .channel_videos(&id)
                .await
                .map_err(|e| e.to_string())?;
            let thumb = match extract_rustypipe_avatar(&ch.avatar) {
                Some(url) => Some(url),
                None => fetch_channel_avatar(&ch.id).await,
            };
            return Ok(ResolvedChannel {
                channel_id: ch.id,
                name: ch.name,
                handle: ch.handle,
                thumbnail_url: thumb,
            });
        }
        return Err("Target did not resolve to a channel".to_string());
    }

    let results = search_channels_fast(rp, trimmed).await?;
    results
        .into_iter()
        .next()
        .ok_or_else(|| "No matching channel found".to_string())
}

async fn resolve_channel_input_yt_dlp(input: &str) -> Result<ResolvedChannel, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Enter a YouTube channel URL, @handle, or UC channel ID.".to_string());
    }

    let target_url = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.starts_with('@') {
        format!("https://www.youtube.com/{}/videos", trimmed)
    } else if trimmed.starts_with("UC") && trimmed.len() >= 20 {
        format!("https://www.youtube.com/channel/{}/videos", trimmed)
    } else {
        format!("ytsearch1:{}", trimmed)
    };

    let raw = run_yt_dlp_json(&[
        "--dump-single-json",
        "--flat-playlist",
        "--playlist-items",
        "1",
        "--no-warnings",
        &target_url,
    ])
    .await?;

    let v: Value = serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON: {}", e))?;

    // Check top-level or first entry (ytsearch1 wraps inside entries[0])
    let source = if v.get("channel_id").and_then(|x| x.as_str()).is_some() {
        &v
    } else if let Some(first) = v.get("entries").and_then(|e| e.as_array()).and_then(|a| a.first()) {
        first
    } else {
        &v
    };

    let channel_id = source
        .get("channel_id")
        .or_else(|| source.get("uploader_id"))
        .or_else(|| v.get("channel_id"))
        .and_then(|x| x.as_str())
        .filter(|s| s.starts_with("UC"))
        .map(|s| s.to_string())
        .ok_or_else(|| {
            "Could not extract a UC channel ID. Try pasting the channel URL or @handle directly."
                .to_string()
        })?;

    let name = source
        .get("channel")
        .or_else(|| source.get("uploader"))
        .or_else(|| v.get("channel"))
        .or_else(|| v.get("title"))
        .and_then(|x| x.as_str())
        .unwrap_or("Unknown Channel")
        .trim_end_matches(" - Videos")
        .to_string();

    let handle = source
        .get("uploader_id")
        .or_else(|| v.get("uploader_id"))
        .and_then(|x| x.as_str())
        .filter(|s| s.starts_with('@'))
        .map(|s| s.to_string());

    let thumbnail_url = match extract_avatar_from_thumbnails(&v) {
        Some(url) => Some(url),
        None => fetch_channel_avatar(&channel_id).await,
    };

    Ok(ResolvedChannel {
        channel_id,
        name,
        handle,
        thumbnail_url,
    })
}

/// Intentional channel discovery search (returns unique channels matching a query).
/// Uses native Rust InnerTube (`rustypipe`) first, falling back to `yt-dlp` on error.
pub async fn search_channels(rp: &RustyPipe, query: &str) -> Result<Vec<ResolvedChannel>, String> {
    if let Ok(list) = search_channels_fast(rp, query).await {
        if !list.is_empty() {
            return Ok(list);
        }
    }
    search_channels_yt_dlp(query).await
}

async fn search_channels_fast(rp: &RustyPipe, query: &str) -> Result<Vec<ResolvedChannel>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(vec![]);
    }
    let filter = SearchFilter::new().item_type(ItemType::Channel);
    let res = rp
        .query()
        .search_filter::<ChannelItem, _>(trimmed, &filter)
        .await
        .map_err(|e| e.to_string())?;

    let mut items = Vec::new();
    for ch in res.items.items.into_iter().take(12) {
        let thumb = extract_rustypipe_avatar(&ch.avatar);
        items.push((ch.id, ch.name, ch.handle, thumb));
    }

    let mut fallback_handles = Vec::with_capacity(items.len());
    for (cid, _, _, thumb) in &items {
        if thumb.is_none() {
            let cid_clone = cid.clone();
            fallback_handles.push(Some(tokio::spawn(async move {
                fetch_channel_avatar(&cid_clone).await
            })));
        } else {
            fallback_handles.push(None);
        }
    }

    let mut out = Vec::with_capacity(items.len());
    for ((cid, name, handle, thumb), handle_opt) in items.into_iter().zip(fallback_handles) {
        let final_thumb = match thumb {
            Some(url) => Some(url),
            None => match handle_opt {
                Some(h) => h.await.ok().flatten(),
                None => None,
            },
        };
        out.push(ResolvedChannel {
            channel_id: cid,
            name,
            handle,
            thumbnail_url: final_thumb,
        });
    }
    Ok(out)
}

async fn search_channels_yt_dlp(query: &str) -> Result<Vec<ResolvedChannel>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(vec![]);
    }
    let search_arg = format!("ytsearch8:{}", trimmed);
    let raw = run_yt_dlp_json(&[
        "--flat-playlist",
        "--dump-single-json",
        "--no-warnings",
        &search_arg,
    ])
    .await?;

    let v: Value = serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON: {}", e))?;
    let mut seen = HashSet::new();
    let mut candidates = Vec::new();

    if let Some(entries) = v.get("entries").and_then(|e| e.as_array()) {
        for item in entries {
            let cid = match item.get("channel_id").and_then(|x| x.as_str()) {
                Some(id) if id.starts_with("UC") => id.to_string(),
                _ => continue,
            };
            if !seen.insert(cid.clone()) {
                continue;
            }
            let name = item
                .get("channel")
                .or_else(|| item.get("uploader"))
                .and_then(|x| x.as_str())
                .unwrap_or("Channel")
                .to_string();
            let handle = item
                .get("uploader_id")
                .and_then(|x| x.as_str())
                .filter(|s| s.starts_with('@'))
                .map(|s| s.to_string());

            candidates.push((cid, name, handle));
        }
    }

    let mut avatar_handles = Vec::with_capacity(candidates.len());
    for (cid, _, _) in &candidates {
        let cid_clone = cid.clone();
        avatar_handles.push(tokio::spawn(async move {
            fetch_channel_avatar(&cid_clone).await
        }));
    }

    let mut out = Vec::with_capacity(candidates.len());
    for ((cid, name, handle), handle_task) in candidates.into_iter().zip(avatar_handles) {
        let thumb = handle_task.await.ok().flatten();
        out.push(ResolvedChannel {
            channel_id: cid,
            name,
            handle,
            thumbnail_url: thumb,
        });
    }

    Ok(out)
}

/// Resolves a curated YouTube playlist URL or ID into metadata + video entries.
/// Uses native Rust InnerTube (`rustypipe`) first, falling back to `yt-dlp` on error.
pub async fn resolve_playlist(rp: &RustyPipe, input: &str) -> Result<ResolvedPlaylist, String> {
    if let Ok(pl) = resolve_playlist_fast(rp, input).await {
        return Ok(pl);
    }
    resolve_playlist_yt_dlp(input).await
}

async fn resolve_playlist_fast(rp: &RustyPipe, input: &str) -> Result<ResolvedPlaylist, String> {
    let trimmed = input.trim();
    let playlist_id = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        match rp
            .query()
            .resolve_string(trimmed, false)
            .await
            .map_err(|e| e.to_string())?
        {
            UrlTarget::Playlist { id } => id,
            _ => return Err("URL did not resolve to a playlist".to_string()),
        }
    } else {
        trimmed.to_string()
    };

    let pl = rp
        .query()
        .playlist(&playlist_id)
        .await
        .map_err(|e| e.to_string())?;

    let ch_name_default = pl.channel.as_ref().map(|c| c.name.clone());
    let mut videos = Vec::new();
    for entry in pl.videos.items {
        let thumb = format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", entry.id);
        let ch_name = entry
            .channel
            .as_ref()
            .map(|c| c.name.clone())
            .or_else(|| ch_name_default.clone())
            .unwrap_or_else(|| "YouTube".to_string());
        let ch_id = entry
            .channel
            .as_ref()
            .map(|c| c.id.clone())
            .unwrap_or_default();
        let published_at = entry
            .publish_date
            .map(|d| d.to_string())
            .unwrap_or_default();
        videos.push(VideoFeedItem {
            video_id: entry.id,
            title: entry.name,
            channel_name: ch_name,
            channel_id: ch_id,
            thumbnail_url: thumb,
            published_at,
            duration_seconds: entry.duration.map(|d| d as i64),
            is_short: entry.is_short,
        });
    }

    let thumbnail_url = pl
        .thumbnail
        .last()
        .map(|t| t.url.clone())
        .or_else(|| videos.first().map(|v| v.thumbnail_url.clone()));

    Ok(ResolvedPlaylist {
        playlist_id: pl.id,
        name: pl.name,
        channel_name: ch_name_default,
        thumbnail_url,
        videos,
    })
}

async fn resolve_playlist_yt_dlp(input: &str) -> Result<ResolvedPlaylist, String> {
    let trimmed = input.trim();
    let url = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://www.youtube.com/playlist?list={}", trimmed)
    };

    let raw = run_yt_dlp_json(&[
        "--flat-playlist",
        "--dump-single-json",
        "--no-warnings",
        &url,
    ])
    .await?;

    let v: Value = serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON: {}", e))?;
    let playlist_id = v
        .get("id")
        .and_then(|x| x.as_str())
        .unwrap_or(trimmed)
        .to_string();
    let name = v
        .get("title")
        .and_then(|x| x.as_str())
        .unwrap_or("Curated Playlist")
        .to_string();
    let channel_name = v
        .get("channel")
        .or_else(|| v.get("uploader"))
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());

    let mut videos = Vec::new();
    if let Some(entries) = v.get("entries").and_then(|e| e.as_array()) {
        for entry in entries {
            let vid = match entry.get("id").and_then(|x| x.as_str()) {
                Some(id) if !id.is_empty() => id.to_string(),
                _ => continue,
            };
            let title = entry
                .get("title")
                .and_then(|x| x.as_str())
                .unwrap_or("Untitled")
                .to_string();
            if title == "[Deleted video]" || title == "[Private video]" {
                continue;
            }
            let ch_name = entry
                .get("channel")
                .or_else(|| entry.get("uploader"))
                .and_then(|x| x.as_str())
                .unwrap_or(channel_name.as_deref().unwrap_or("YouTube"))
                .to_string();
            let ch_id = entry
                .get("channel_id")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let duration_seconds = entry.get("duration").and_then(|x| x.as_f64()).map(|d| d as i64);
            let thumb = format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", vid);

            videos.push(VideoFeedItem {
                video_id: vid,
                title,
                channel_name: ch_name,
                channel_id: ch_id,
                thumbnail_url: thumb,
                published_at: String::new(),
                duration_seconds,
                is_short: false,
            });
        }
    }

    let thumbnail_url = videos.first().map(|v| v.thumbnail_url.clone());

    Ok(ResolvedPlaylist {
        playlist_id,
        name,
        channel_name,
        thumbnail_url,
        videos,
    })
}

fn parse_mime_and_codecs(mime: &str, fallback_mime: &str, fallback_codec: &str) -> (String, String) {
    let mime_type = mime
        .split(';')
        .next()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_mime)
        .to_string();

    let codecs = mime
        .find("codecs=\"")
        .and_then(|idx| {
            let rest = &mime[idx + 8..];
            rest.find('"').map(|end| rest[..end].trim().to_string())
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_codec.to_string());

    (mime_type, codecs)
}

/// Codec preference rank for WebView2 hardware-accelerated decoding:
/// H.264 (avc1) > VP9 (vp9/vp09) > AV1 (av01) > other.
fn video_codec_rank(codecs: &str) -> u8 {
    let lower = codecs.to_ascii_lowercase();
    if lower.starts_with("avc1") {
        3
    } else if lower.starts_with("vp9") || lower.starts_with("vp09") {
        2
    } else if lower.starts_with("av01") {
        1
    } else {
        0
    }
}

async fn verify_stream_playable(url: &str) -> bool {
    match shared_http_client()
        .get(url)
        .header(reqwest::header::RANGE, "bytes=0-0")
        .timeout(Duration::from_millis(2500))
        .send()
        .await
    {
        Ok(resp) => {
            resp.status() == reqwest::StatusCode::OK
                || resp.status() == reqwest::StatusCode::PARTIAL_CONTENT
        }
        Err(_) => false,
    }
}

/// Parses ISO-BMFF top-level boxes (`ftyp`, `moov`, `sidx`) from the first 8KB of an MP4/M4A
/// stream to recover exact DASH `initRange` and `indexRange` when yt-dlp metadata omits them.
async fn probe_mp4_dash_ranges(url: &str) -> Option<(ByteRange, ByteRange)> {
    let resp = shared_http_client()
        .get(url)
        .header(reqwest::header::RANGE, "bytes=0-8191")
        .timeout(Duration::from_millis(2500))
        .send()
        .await
        .ok()?;
    if resp.status() != reqwest::StatusCode::OK
        && resp.status() != reqwest::StatusCode::PARTIAL_CONTENT
    {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    let mut offset: usize = 0;
    let mut init_end: Option<u64> = None;

    while offset + 8 <= bytes.len() {
        let size32 = u32::from_be_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]) as u64;
        let box_type = &bytes[offset + 4..offset + 8];
        let box_size: u64 = if size32 == 1 {
            if offset + 16 > bytes.len() {
                break;
            }
            u64::from_be_bytes([
                bytes[offset + 8],
                bytes[offset + 9],
                bytes[offset + 10],
                bytes[offset + 11],
                bytes[offset + 12],
                bytes[offset + 13],
                bytes[offset + 14],
                bytes[offset + 15],
            ])
        } else {
            size32
        };

        if box_size < 8 {
            break;
        }

        let box_start = offset as u64;
        let box_end = box_start.saturating_add(box_size).saturating_sub(1);

        if box_type == b"moov" {
            init_end = Some(box_end);
        } else if box_type == b"sidx" {
            let init = ByteRange {
                start: 0,
                end: init_end.unwrap_or_else(|| box_start.saturating_sub(1)),
            };
            let index = ByteRange {
                start: box_start,
                end: box_end,
            };
            return Some((init, index));
        }

        let next = box_start.saturating_add(box_size);
        if next > bytes.len() as u64 {
            break;
        }
        offset = next as usize;
    }

    None
}

/// Resolves direct playable video/audio stream URLs + DASH byte ranges + chapters for a video ID.
/// Uses native Rust InnerTube (`rustypipe`) first (with BotGuard PO tokens when installed),
/// falling back to `yt-dlp` on timeout, error, or 403 playability probe failure.
pub async fn resolve_video_stream(
    rp: &RustyPipe,
    video_id: &str,
    has_botguard: bool,
) -> Result<(ResolvedVideoStream, Duration), String> {
    let fast_timeout = if has_botguard {
        Duration::from_secs(6)
    } else {
        Duration::from_secs(4)
    };
    let mut itag_ranges: ItagRangeMap = HashMap::new();

    match tokio::time::timeout(
        fast_timeout,
        resolve_video_stream_fast(rp, video_id, has_botguard),
    )
    .await
    {
        Ok(Ok(res)) => return Ok(res),
        Ok(Err((_, ranges))) => {
            itag_ranges = ranges;
        }
        Err(_) => {}
    }

    let stream = resolve_video_stream_yt_dlp(video_id, &itag_ranges).await?;
    Ok((stream, Duration::from_secs(4 * 3600)))
}

async fn resolve_video_stream_fast(
    rp: &RustyPipe,
    video_id: &str,
    has_botguard: bool,
) -> Result<(ResolvedVideoStream, Duration), (String, ItagRangeMap)> {
    let vid = video_id.trim();
    let clients: &[ClientType] = if has_botguard {
        &[ClientType::Desktop, ClientType::Tv, ClientType::Ios]
    } else {
        &[ClientType::Tv, ClientType::Ios]
    };
    let q1 = rp.query();
    let q2 = rp.query();
    let (player_res, details_res) =
        tokio::join!(q1.player_from_clients(vid, clients), q2.video_details(vid));
    let player: VideoPlayer = player_res.map_err(|e| (e.to_string(), HashMap::new()))?;
    let details_opt = details_res.ok();

    // Capture exact DASH init/index byte ranges by itag so even if URLs 403 and
    // we fall back to yt-dlp, yt-dlp streams still get instant zero-cost DASH ranges.
    let mut itag_ranges: ItagRangeMap = HashMap::new();
    for vs in &player.video_only_streams {
        if let (Some(init), Some(index)) = (&vs.init_range, &vs.index_range) {
            itag_ranges.insert(
                vs.itag.to_string(),
                (
                    ByteRange {
                        start: init.start as u64,
                        end: init.end as u64,
                    },
                    ByteRange {
                        start: index.start as u64,
                        end: index.end as u64,
                    },
                ),
            );
        }
    }
    for a in &player.audio_streams {
        if let (Some(init), Some(index)) = (&a.init_range, &a.index_range) {
            itag_ranges.insert(
                a.itag.to_string(),
                (
                    ByteRange {
                        start: init.start as u64,
                        end: init.end as u64,
                    },
                    ByteRange {
                        start: index.start as u64,
                        end: index.end as u64,
                    },
                ),
            );
        }
    }

    // Pick best M4A and best WebM audio tracks (M4A first for universal WebView2 decode)
    let mut best_m4a: Option<AudioTrack> = None;
    let mut best_webm_audio: Option<AudioTrack> = None;
    for a in &player.audio_streams {
        if a.url.is_empty() || !matches!(a.format, AudioFormat::M4a | AudioFormat::Webm) {
            continue;
        }
        let is_m4a = matches!(a.format, AudioFormat::M4a);
        let (mime_type, codecs) = parse_mime_and_codecs(
            &a.mime,
            if is_m4a { "audio/mp4" } else { "audio/webm" },
            if is_m4a { "mp4a.40.2" } else { "opus" },
        );
        let track = AudioTrack {
            id: a.itag.to_string(),
            url: a.url.clone(),
            mime_type,
            codecs,
            bitrate: a.bitrate as u64,
            init_range: a.init_range.as_ref().map(|r| ByteRange {
                start: r.start as u64,
                end: r.end as u64,
            }),
            index_range: a.index_range.as_ref().map(|r| ByteRange {
                start: r.start as u64,
                end: r.end as u64,
            }),
        };
        let slot = if is_m4a {
            &mut best_m4a
        } else {
            &mut best_webm_audio
        };
        let replace = match slot {
            None => true,
            Some(existing) => {
                let cand_dash = track.init_range.is_some() && track.index_range.is_some();
                let ex_dash = existing.init_range.is_some() && existing.index_range.is_some();
                (cand_dash, track.bitrate) > (ex_dash, existing.bitrate)
            }
        };
        if replace {
            *slot = Some(track);
        }
    }

    let mut audio_tracks = Vec::new();
    if let Some(m4a) = best_m4a {
        audio_tracks.push(m4a);
    }
    if let Some(webm) = best_webm_audio {
        audio_tracks.push(webm);
    }
    let has_dash_audio = audio_tracks
        .iter()
        .any(|a| a.init_range.is_some() && a.index_range.is_some());
    let best_audio_url = audio_tracks.first().map(|a| a.url.clone());

    let mut by_height: BTreeMap<i64, StreamOption> = BTreeMap::new();

    for (is_muxed, vs) in player
        .video_streams
        .iter()
        .map(|s| (true, s))
        .chain(player.video_only_streams.iter().map(|s| (false, s)))
    {
        if vs.url.is_empty() || !vs.drm_systems.is_empty() {
            continue;
        }
        let ext = match vs.format {
            VideoFormat::Mp4 => "mp4",
            VideoFormat::Webm => "webm",
            _ => continue,
        };
        let height = vs.height as i64;
        if !(240..=2160).contains(&height) {
            continue;
        }
        if !is_muxed && best_audio_url.is_none() {
            continue;
        }
        let (mime_type, codecs) = parse_mime_and_codecs(
            &vs.mime,
            if ext == "mp4" {
                "video/mp4"
            } else {
                "video/webm"
            },
            if ext == "mp4" { "avc1.640028" } else { "vp9" },
        );
        let init_range = if is_muxed {
            None
        } else {
            vs.init_range.as_ref().map(|r| ByteRange {
                start: r.start as u64,
                end: r.end as u64,
            })
        };
        let index_range = if is_muxed {
            None
        } else {
            vs.index_range.as_ref().map(|r| ByteRange {
                start: r.start as u64,
                end: r.end as u64,
            })
        };

        let candidate = StreamOption {
            id: vs.itag.to_string(),
            label: format!("{}p{}", height, if is_muxed { "" } else { " HD" }),
            height,
            width: if vs.width > 0 {
                Some(vs.width as i64)
            } else {
                None
            },
            fps: Some(vs.fps as i64),
            bitrate: if vs.bitrate > 0 {
                Some(vs.bitrate as u64)
            } else {
                None
            },
            mime_type: Some(mime_type),
            codecs: Some(codecs),
            init_range,
            index_range,
            video_url: vs.url.clone(),
            audio_url: if is_muxed { None } else { best_audio_url.clone() },
            is_muxed,
            ext: ext.to_string(),
        };

        let replace = match by_height.get(&height) {
            None => true,
            Some(existing) => {
                let cand_dash = has_dash_audio
                    && !candidate.is_muxed
                    && candidate.init_range.is_some()
                    && candidate.index_range.is_some();
                let ex_dash = has_dash_audio
                    && !existing.is_muxed
                    && existing.init_range.is_some()
                    && existing.index_range.is_some();
                let cand_rank = video_codec_rank(candidate.codecs.as_deref().unwrap_or(""));
                let ex_rank = video_codec_rank(existing.codecs.as_deref().unwrap_or(""));
                if cand_dash != ex_dash {
                    cand_dash
                } else if !cand_dash && candidate.is_muxed != existing.is_muxed {
                    candidate.is_muxed
                } else if cand_rank != ex_rank {
                    cand_rank > ex_rank
                } else {
                    candidate.fps.unwrap_or(0) > existing.fps.unwrap_or(0)
                }
            }
        };
        if replace {
            by_height.insert(height, candidate);
        }
    }

    let streams: Vec<StreamOption> = by_height.into_values().rev().collect();
    if streams.is_empty() {
        return Err(("No playable streams from rustypipe".to_string(), itag_ranges));
    }

    // Verify top video stream (and paired audio stream in parallel if split) returns 200/206
    // so 403 / PO-token-gated streams fall back cleanly to yt-dlp instead of poisoning the cache.
    let probe_target = &streams[0];
    let playable = match &probe_target.audio_url {
        Some(audio_url) => {
            let (v_ok, a_ok) = tokio::join!(
                verify_stream_playable(&probe_target.video_url),
                verify_stream_playable(audio_url)
            );
            v_ok && a_ok
        }
        None => verify_stream_playable(&probe_target.video_url).await,
    };
    if !playable {
        return Err((
            "rustypipe stream probe failed (non-200/206)".to_string(),
            itag_ranges,
        ));
    }

    let duration_seconds = player.details.duration as f64;
    let chapters = if let Some(ref det) = details_opt {
        let chs = &det.chapters;
        chs.iter()
            .enumerate()
            .map(|(i, c)| {
                let start = c.position as f64;
                let end = chs
                    .get(i + 1)
                    .map(|n| n.position as f64)
                    .unwrap_or(duration_seconds);
                VideoChapter {
                    title: c.name.clone(),
                    start_seconds: start,
                    end_seconds: end.max(start),
                }
            })
            .collect()
    } else {
        Vec::new()
    };

    let thumbnail_url = player
        .details
        .thumbnail
        .last()
        .map(|t| t.url.clone())
        .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{}/maxresdefault.jpg", vid));

    let upload_date = details_opt
        .as_ref()
        .and_then(|d| d.publish_date.map(|dt| dt.date().to_string()));
    let description = player
        .details
        .description
        .or_else(|| details_opt.as_ref().map(|d| d.description.to_plaintext()));

    // Keep TTL within YouTube's URL/PO-token expiry (capped at 4h with a 5m safety buffer)
    let ttl_secs = (player.expires_in_seconds as u64)
        .saturating_sub(300)
        .clamp(60, 4 * 3600);

    Ok((
        ResolvedVideoStream {
            video_id: vid.to_string(),
            title: player
                .details
                .name
                .unwrap_or_else(|| "Untitled".to_string()),
            channel_name: player
                .details
                .channel_name
                .unwrap_or_else(|| "Unknown Channel".to_string()),
            channel_id: player.details.channel_id,
            thumbnail_url,
            duration_seconds,
            upload_date,
            description,
            chapters,
            streams,
            audio_tracks,
        },
        Duration::from_secs(ttl_secs),
    ))
}

async fn resolve_video_stream_yt_dlp(
    video_id: &str,
    itag_ranges: &ItagRangeMap,
) -> Result<ResolvedVideoStream, String> {
    let url = format!("https://www.youtube.com/watch?v={}", video_id.trim());
    let raw = run_yt_dlp_json(&["-J", "--no-playlist", "--no-warnings", &url]).await?;
    let v: Value = serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON: {}", e))?;

    let title = v
        .get("title")
        .and_then(|x| x.as_str())
        .unwrap_or("Untitled")
        .to_string();
    let channel_name = v
        .get("channel")
        .or_else(|| v.get("uploader"))
        .and_then(|x| x.as_str())
        .unwrap_or("Unknown Channel")
        .to_string();
    let channel_id = v
        .get("channel_id")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let thumbnail_url = v
        .get("thumbnail")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{}/maxresdefault.jpg", video_id));
    let duration_seconds = v.get("duration").and_then(|x| x.as_f64()).unwrap_or(0.0);
    let upload_date = v
        .get("upload_date")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let description = v
        .get("description")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());

    // Extract chapters
    let mut chapters = Vec::new();
    if let Some(arr) = v.get("chapters").and_then(|c| c.as_array()) {
        for ch in arr {
            let start = ch.get("start_time").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let end = ch.get("end_time").and_then(|x| x.as_f64()).unwrap_or(duration_seconds);
            let ctitle = ch
                .get("title")
                .and_then(|x| x.as_str())
                .unwrap_or("Chapter")
                .to_string();
            chapters.push(VideoChapter {
                title: ctitle,
                start_seconds: start,
                end_seconds: end,
            });
        }
    }

    let formats = v
        .get("formats")
        .and_then(|f| f.as_array())
        .cloned()
        .unwrap_or_default();

    // Collect best M4A and best WebM audio tracks
    let mut best_m4a: Option<AudioTrack> = None;
    let mut best_webm_audio: Option<AudioTrack> = None;

    for f in &formats {
        let vcodec = f.get("vcodec").and_then(|x| x.as_str()).unwrap_or("none");
        let acodec = f.get("acodec").and_then(|x| x.as_str()).unwrap_or("none");
        let ext = f.get("ext").and_then(|x| x.as_str()).unwrap_or("");
        let proto = f.get("protocol").and_then(|x| x.as_str()).unwrap_or("");
        let url_str = match f.get("url").and_then(|u| u.as_str()) {
            Some(u) if !u.is_empty() => u,
            _ => continue,
        };
        if vcodec != "none"
            || acodec == "none"
            || (ext != "m4a" && ext != "webm")
            || (proto != "https" && proto != "http")
        {
            continue;
        }
        let format_id = f
            .get("format_id")
            .and_then(|x| x.as_str())
            .unwrap_or("audio")
            .to_string();
        let bitrate = f
            .get("abr")
            .or_else(|| f.get("tbr"))
            .and_then(|x| x.as_f64())
            .map(|kbps| (kbps * 1000.0).round() as u64)
            .unwrap_or(128_000);
        let is_m4a = ext == "m4a";
        let ranges = itag_ranges.get(&format_id);
        let track = AudioTrack {
            id: format_id,
            url: url_str.to_string(),
            mime_type: if is_m4a {
                "audio/mp4".to_string()
            } else {
                "audio/webm".to_string()
            },
            codecs: acodec.to_string(),
            bitrate,
            init_range: ranges.map(|(init, _)| init.clone()),
            index_range: ranges.map(|(_, idx)| idx.clone()),
        };
        let slot = if is_m4a {
            &mut best_m4a
        } else {
            &mut best_webm_audio
        };
        if slot.as_ref().map(|e| track.bitrate > e.bitrate).unwrap_or(true) {
            *slot = Some(track);
        }
    }

    let mut audio_tracks = Vec::new();
    if let Some(m4a) = best_m4a {
        audio_tracks.push(m4a);
    }
    if let Some(webm) = best_webm_audio {
        audio_tracks.push(webm);
    }

    // If the M4A track is missing DASH ranges (e.g., rustypipe timed out), probe its first 8KB
    if let Some(m4a) = audio_tracks.iter_mut().find(|a| a.mime_type == "audio/mp4") {
        if m4a.init_range.is_none() || m4a.index_range.is_none() {
            if let Some((init, idx)) = probe_mp4_dash_ranges(&m4a.url).await {
                m4a.init_range = Some(init);
                m4a.index_range = Some(idx);
            }
        }
    }

    let has_dash_audio = audio_tracks
        .iter()
        .any(|a| a.init_range.is_some() && a.index_range.is_some());
    let best_audio_url = audio_tracks.first().map(|a| a.url.clone());

    let mut by_height: BTreeMap<i64, StreamOption> = BTreeMap::new();

    for f in &formats {
        let url_str = match f.get("url").and_then(|u| u.as_str()) {
            Some(u) if !u.is_empty() => u,
            _ => continue,
        };
        let proto = f.get("protocol").and_then(|x| x.as_str()).unwrap_or("");
        if proto != "https" && proto != "http" {
            continue;
        }
        let ext = f.get("ext").and_then(|x| x.as_str()).unwrap_or("");
        if ext != "mp4" && ext != "webm" {
            continue;
        }
        let vcodec = f.get("vcodec").and_then(|x| x.as_str()).unwrap_or("none");
        let acodec = f.get("acodec").and_then(|x| x.as_str()).unwrap_or("none");
        if vcodec == "none" {
            continue;
        }
        let height = match f.get("height").and_then(|x| x.as_i64()) {
            Some(h) if (240..=2160).contains(&h) => h,
            _ => continue,
        };
        let width = f.get("width").and_then(|x| x.as_i64());
        let fps = f.get("fps").and_then(|x| x.as_f64()).map(|x| x.round() as i64);
        let bitrate = f
            .get("vbr")
            .or_else(|| f.get("tbr"))
            .and_then(|x| x.as_f64())
            .map(|kbps| (kbps * 1000.0).round() as u64);
        let is_muxed = acodec != "none";

        if !is_muxed && best_audio_url.is_none() {
            continue;
        }

        let format_id = f
            .get("format_id")
            .and_then(|x| x.as_str())
            .unwrap_or("fmt")
            .to_string();

        let ranges = if is_muxed {
            None
        } else {
            itag_ranges.get(&format_id)
        };

        let candidate = StreamOption {
            id: format_id,
            label: format!("{}p{}", height, if is_muxed { "" } else { " HD" }),
            height,
            width,
            fps,
            bitrate,
            mime_type: Some(if ext == "mp4" {
                "video/mp4".to_string()
            } else {
                "video/webm".to_string()
            }),
            codecs: Some(vcodec.to_string()),
            init_range: ranges.map(|(init, _)| init.clone()),
            index_range: ranges.map(|(_, idx)| idx.clone()),
            video_url: url_str.to_string(),
            audio_url: if is_muxed {
                None
            } else {
                best_audio_url.clone()
            },
            is_muxed,
            ext: ext.to_string(),
        };

        let replace = match by_height.get(&height) {
            None => true,
            Some(existing) => {
                // When DASH audio is ready, prefer adaptive MP4/ranged streams so all
                // resolutions live in one Shaka DASH manifest.
                let cand_dash_ready = has_dash_audio
                    && !candidate.is_muxed
                    && ((candidate.init_range.is_some() && candidate.index_range.is_some())
                        || candidate.ext == "mp4");
                let ex_dash_ready = has_dash_audio
                    && !existing.is_muxed
                    && ((existing.init_range.is_some() && existing.index_range.is_some())
                        || existing.ext == "mp4");
                let cand_rank = video_codec_rank(candidate.codecs.as_deref().unwrap_or(""));
                let ex_rank = video_codec_rank(existing.codecs.as_deref().unwrap_or(""));

                if cand_dash_ready != ex_dash_ready {
                    cand_dash_ready
                } else if !cand_dash_ready && candidate.is_muxed != existing.is_muxed {
                    candidate.is_muxed
                } else if cand_rank != ex_rank {
                    cand_rank > ex_rank
                } else {
                    candidate.fps.unwrap_or(0) > existing.fps.unwrap_or(0)
                }
            }
        };

        if replace {
            by_height.insert(height, candidate);
        }
    }

    let mut streams: Vec<StreamOption> = by_height.into_values().rev().collect();

    // Concurrently probe MP4 sidx/moov byte ranges for any adaptive MP4 streams missing them
    if has_dash_audio {
        let mut probe_tasks = Vec::new();
        for (idx, s) in streams.iter().enumerate() {
            if !s.is_muxed
                && s.ext == "mp4"
                && (s.init_range.is_none() || s.index_range.is_none())
            {
                let url_clone = s.video_url.clone();
                probe_tasks.push(tokio::spawn(async move {
                    (idx, probe_mp4_dash_ranges(&url_clone).await)
                }));
            }
        }
        for handle in probe_tasks {
            if let Ok((idx, Some((init, index)))) = handle.await {
                if let Some(stream) = streams.get_mut(idx) {
                    stream.init_range = Some(init);
                    stream.index_range = Some(index);
                }
            }
        }
    }

    // Absolute fallback if yt-dlp returned a single direct url
    if streams.is_empty() {
        if let Some(direct) = v.get("url").and_then(|u| u.as_str()) {
            streams.push(StreamOption {
                id: "direct".to_string(),
                label: "Auto".to_string(),
                height: 720,
                width: Some(1280),
                fps: Some(30),
                bitrate: None,
                mime_type: Some("video/mp4".to_string()),
                codecs: None,
                init_range: None,
                index_range: None,
                video_url: direct.to_string(),
                audio_url: None,
                is_muxed: true,
                ext: "mp4".to_string(),
            });
        }
    }

    if streams.is_empty() {
        return Err("No compatible browser-playable stream found for this video.".to_string());
    }

    Ok(ResolvedVideoStream {
        video_id: video_id.to_string(),
        title,
        channel_name,
        channel_id,
        thumbnail_url,
        duration_seconds,
        upload_date,
        description,
        chapters,
        streams,
        audio_tracks,
    })
}
