use crate::db::{self, Channel};
use crate::sidecar::{percent_decode, percent_encode, SidecarManager};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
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
            .timeout(Duration::from_secs(20))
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
    #[serde(default)]
    pub uploader_handle: Option<String>,
    pub thumbnail_url: String,
    pub published_at: String,
    #[serde(default)]
    pub textual_date: Option<String>,
    pub duration_seconds: Option<i64>,
    pub is_short: bool,
    #[serde(default)]
    pub is_live: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedChannel {
    pub channel_id: String,
    pub name: String,
    pub handle: Option<String>,
    pub thumbnail_url: Option<String>,
    #[serde(default)]
    pub banner_url: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub subscriber_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelPlaylistSummary {
    pub playlist_id: String,
    pub name: String,
    pub channel_name: Option<String>,
    pub thumbnail_url: Option<String>,
    pub video_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelTabPage {
    #[serde(default)]
    pub videos: Vec<VideoFeedItem>,
    #[serde(default)]
    pub playlists: Vec<ChannelPlaylistSummary>,
    pub next_cursor: Option<String>,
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
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub language_code: Option<String>,
    #[serde(default)]
    pub is_original: bool,
    pub init_range: Option<ByteRange>,
    pub index_range: Option<ByteRange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrack {
    pub language_code: String,
    pub display_name: String,
    pub url: String,
    #[serde(default)]
    pub is_auto_generated: bool,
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
    #[serde(default)]
    pub audio_tracks: Vec<AudioTrack>,
    #[serde(default)]
    pub subtitles: Vec<SubtitleTrack>,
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
    pub sidecar_available: bool,
    pub sidecar_port: Option<u16>,
    pub sidecar_jar_path: Option<String>,
    pub java_available: bool,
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

pub async fn check_engine_status(sidecar: &SidecarManager) -> YtDlpStatus {
    let sidecar_port = sidecar.wait_port().await;
    let bin = find_yt_dlp_binary();
    let mut cmd = build_yt_dlp_cmd();
    cmd.arg("--version");

    let (available, version) = match cmd.output().await {
        Ok(output) if output.status.success() => (
            true,
            Some(String::from_utf8_lossy(&output.stdout).trim().to_string()),
        ),
        _ => (false, None),
    };

    YtDlpStatus {
        available,
        version,
        binary_path: bin.to_string_lossy().to_string(),
        sidecar_available: sidecar_port.is_some(),
        sidecar_port,
        sidecar_jar_path: sidecar.jar_path().map(|p| p.to_string_lossy().to_string()),
        java_available: sidecar.java_available(),
    }
}

async fn run_yt_dlp_json(args: &[&str]) -> Result<String, String> {
    let mut cmd = build_yt_dlp_cmd();
    cmd.args(["--js-runtimes", "node"]);
    cmd.args(args);
    let output = cmd.output().await.map_err(|e| {
        #[cfg(debug_assertions)]
        eprintln!("[selecttube] fallback extractor launch failed: {}", e);
        "Unable to load content right now. Please try again.".to_string()
    })?;

    if !output.status.success() {
        #[cfg(debug_assertions)]
        {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            eprintln!("[selecttube] fallback extractor error: {}", stderr);
        }
        return Err("Unable to load content right now. Please try again.".to_string());
    }

    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// Fast feed fetch for an active channel.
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
        .map_err(|_| "Could not refresh feed. Check your connection.".to_string())?
        .error_for_status()
        .map_err(|_| "Could not refresh feed right now.".to_string())?
        .text()
        .await
        .map_err(|_| "Could not refresh feed right now.".to_string())?;

    let doc = roxmltree::Document::parse(&xml)
        .map_err(|_| "Could not refresh feed right now.".to_string())?;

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
            uploader_handle: None,
            thumbnail_url: thumb,
            published_at: published,
            textual_date: None,
            duration_seconds: None,
            is_short,
            is_live: false,
        });
    }

    Ok(items)
}

/// Fail-closed scoped video search across active allowed channels only.
/// Matches strictly by canonical channel ID (`UC...`) or exact normalized `@handle`;
/// display-name collisions are rejected.
pub async fn search_curated_videos(
    sidecar: &SidecarManager,
    query: &str,
    allowed_channels: &[Channel],
    target_channel_id: Option<&str>,
    hide_shorts: bool,
) -> Result<Vec<VideoFeedItem>, String> {
    let trimmed_query = query.trim();
    if trimmed_query.is_empty() || allowed_channels.is_empty() {
        return Ok(vec![]);
    }

    let now = db::now_ms();
    let active_channels: Vec<&Channel> = allowed_channels
        .iter()
        .filter(|c| c.activates_at <= now)
        .filter(|c| {
            target_channel_id
                .map(|tid| c.channel_id.eq_ignore_ascii_case(tid))
                .unwrap_or(true)
        })
        .collect();

    if active_channels.is_empty() {
        return Ok(vec![]);
    }

    let port = sidecar
        .wait_port()
        .await
        .ok_or_else(|| "Search is unavailable right now.".to_string())?;

    let mut search_queries = Vec::new();
    for ch in &active_channels {
        search_queries.push(format!("{} \"{}\"", trimmed_query, ch.name));
        if let Some(ref handle) = ch.handle {
            let clean_h = if handle.starts_with('@') {
                handle.clone()
            } else {
                format!("@{}", handle)
            };
            search_queries.push(format!("{} {}", trimmed_query, clean_h));
        } else {
            search_queries.push(format!("{} {}", trimmed_query, ch.name));
        }
    }
    search_queries.sort();
    search_queries.dedup();

    let mut handles = Vec::with_capacity(search_queries.len());
    for sq in search_queries {
        let url = format!(
            "http://127.0.0.1:{}/search/videos?q={}",
            port,
            percent_encode(&sq)
        );
        handles.push(tokio::spawn(async move {
            let resp = shared_http_client().get(&url).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            resp.json::<Vec<VideoFeedItem>>().await.ok()
        }));
    }

    let mut seen_ids = HashSet::new();
    let mut matched = Vec::new();

    for h in handles {
        let Ok(Some(items)) = h.await else {
            continue;
        };
        for mut item in items {
            if hide_shorts && item.is_short {
                continue;
            }
            let Some(approved) = active_channels
                .iter()
                .find(|ch| matches_channel_strictly(&item, ch))
            else {
                continue;
            };
            if !seen_ids.insert(item.video_id.clone()) {
                continue;
            }
            item.channel_id = approved.channel_id.clone();
            if item.channel_name.is_empty() {
                item.channel_name = approved.name.clone();
            }
            matched.push(item);
        }
    }

    let lower_q = trimmed_query.to_lowercase();
    matched.sort_by(|a, b| {
        let a_hit = a.title.to_lowercase().contains(&lower_q);
        let b_hit = b.title.to_lowercase().contains(&lower_q);
        b_hit
            .cmp(&a_hit)
            .then_with(|| b.published_at.cmp(&a.published_at))
    });

    Ok(matched)
}

fn matches_channel_strictly(item: &VideoFeedItem, approved: &Channel) -> bool {
    if !item.channel_id.is_empty() && approved.channel_id.starts_with("UC") {
        if item.channel_id.eq_ignore_ascii_case(&approved.channel_id) {
            return true;
        }
    }

    let item_handle = item
        .uploader_handle
        .as_deref()
        .or_else(|| {
            if item.channel_id.starts_with('@') {
                Some(item.channel_id.as_str())
            } else {
                None
            }
        })
        .map(|h| h.trim().trim_start_matches('@').to_lowercase())
        .filter(|h| !h.is_empty());

    let approved_handle = approved
        .handle
        .as_deref()
        .or_else(|| {
            if approved.channel_id.starts_with('@') {
                Some(approved.channel_id.as_str())
            } else {
                None
            }
        })
        .map(|h| h.trim().trim_start_matches('@').to_lowercase())
        .filter(|h| !h.is_empty());

    if let (Some(ih), Some(ah)) = (item_handle, approved_handle) {
        if ih == ah {
            return true;
        }
    }

    // Fail-closed: never match on display name alone
    false
}

/// Unwraps any local `/proxy/image?url=...` wrapper and normalizes a channel avatar URL
/// to `https://` for clean database storage.
pub fn normalize_avatar_url(raw: &str) -> Option<String> {
    let mut candidate = raw.trim().to_string();
    if candidate.starts_with("http://127.0.0.1:") {
        if let Some(idx) = candidate.find("/proxy/image?url=") {
            let encoded = &candidate[idx + "/proxy/image?url=".len()..];
            let encoded = encoded.split('&').next().unwrap_or(encoded);
            candidate = percent_decode(encoded);
        }
    }
    let trimmed = candidate.trim();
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

pub async fn fetch_channel_avatar(sidecar: &SidecarManager, channel_id: &str) -> Option<String> {
    if let Some(port) = sidecar.wait_port().await {
        let url = format!(
            "http://127.0.0.1:{}/channel?input={}",
            port,
            percent_encode(channel_id.trim())
        );
        if let Ok(resp) = shared_http_client().get(&url).send().await {
            if resp.status().is_success() {
                if let Ok(ch) = resp.json::<ResolvedChannel>().await {
                    if let Some(norm) = ch.thumbnail_url.as_deref().and_then(normalize_avatar_url) {
                        return Some(norm);
                    }
                }
            }
        }
    }

    fetch_channel_avatar_html(channel_id).await
}

async fn fetch_channel_avatar_html(channel_id: &str) -> Option<String> {
    let url = format!("https://www.youtube.com/channel/{}", channel_id.trim());
    let html = shared_http_client()
        .get(&url)
        .send()
        .await
        .ok()?
        .text()
        .await
        .ok()?;
    for marker in [
        "property=\"og:image\" content=\"",
        "content=\"https://yt3.googleusercontent.com/",
        "\"avatar\":{\"thumbnails\":[{\"url\":\"",
    ] {
        if let Some(pos) = html.find(marker) {
            let start = if marker.starts_with("content=\"") {
                pos + "content=\"".len()
            } else {
                pos + marker.len()
            };
            if let Some(end_rel) = html[start..].find('"') {
                let img = html[start..start + end_rel].trim();
                if img.contains("yt3.googleusercontent.com") || img.contains("ggpht.com") {
                    if let Some(norm) = normalize_avatar_url(img) {
                        return Some(norm);
                    }
                }
            }
        }
    }
    None
}

fn extract_avatar_from_thumbnails(v: &Value) -> Option<String> {
    let arr = v.get("thumbnails").and_then(|t| t.as_array())?;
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

pub async fn resolve_channel_input(
    sidecar: &SidecarManager,
    input: &str,
) -> Result<ResolvedChannel, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Enter a YouTube channel URL, @handle, or channel ID.".to_string());
    }

    if let Some(port) = sidecar.wait_port().await {
        let url = format!(
            "http://127.0.0.1:{}/channel?input={}",
            port,
            percent_encode(trimmed)
        );
        if let Ok(resp) = shared_http_client().get(&url).send().await {
            if resp.status().is_success() {
                if let Ok(mut ch) = resp.json::<ResolvedChannel>().await {
                    let clean = ch
                        .thumbnail_url
                        .as_deref()
                        .and_then(normalize_avatar_url);
                    ch.thumbnail_url = clean.map(|u| sidecar.proxy_image_url(&u));
                    return Ok(ch);
                }
            }
        }
    }

    let mut ch = resolve_channel_input_yt_dlp(trimmed).await?;
    if let Some(clean) = ch.thumbnail_url.as_deref().and_then(normalize_avatar_url) {
        ch.thumbnail_url = Some(sidecar.proxy_image_url(&clean));
    }
    Ok(ch)
}

pub async fn fetch_channel_tab(
    sidecar: &SidecarManager,
    channel_id: &str,
    tab: &str,
    cursor: Option<&str>,
) -> Result<ChannelTabPage, String> {
    let port = sidecar
        .wait_port()
        .await
        .ok_or_else(|| "Channel tabs are unavailable right now.".to_string())?;

    let url = if let Some(c) = cursor.filter(|s| !s.trim().is_empty()) {
        format!(
            "http://127.0.0.1:{}/channel/tab?cursor={}",
            port,
            percent_encode(c.trim())
        )
    } else {
        format!(
            "http://127.0.0.1:{}/channel/tab?id={}&tab={}",
            port,
            percent_encode(channel_id.trim()),
            percent_encode(tab.trim())
        )
    };

    let resp = shared_http_client()
        .get(&url)
        .send()
        .await
        .map_err(|_| "Could not load channel videos right now.".to_string())?;

    if !resp.status().is_success() {
        return Err("Could not load channel videos right now.".to_string());
    }

    resp.json::<ChannelTabPage>()
        .await
        .map_err(|_| "Could not load channel videos right now.".to_string())
}

async fn resolve_channel_input_yt_dlp(trimmed: &str) -> Result<ResolvedChannel, String> {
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

    let v: Value = serde_json::from_str(&raw)
        .map_err(|_| "Could not find that channel. Try pasting the full URL or @handle.".to_string())?;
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
            "Channel not found. Try pasting the channel URL or @handle directly.".to_string()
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
        None => fetch_channel_avatar_html(&channel_id).await,
    };

    Ok(ResolvedChannel {
        channel_id,
        name,
        handle,
        thumbnail_url,
        banner_url: None,
        description: None,
        subscriber_count: None,
    })
}

pub async fn search_channels(
    sidecar: &SidecarManager,
    query: &str,
) -> Result<Vec<ResolvedChannel>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(vec![]);
    }

    if let Some(port) = sidecar.wait_port().await {
        let url = format!(
            "http://127.0.0.1:{}/search?q={}",
            port,
            percent_encode(trimmed)
        );
        if let Ok(resp) = shared_http_client().get(&url).send().await {
            if resp.status().is_success() {
                if let Ok(mut list) = resp.json::<Vec<ResolvedChannel>>().await {
                    if !list.is_empty() {
                        for ch in &mut list {
                            let clean = ch
                                .thumbnail_url
                                .as_deref()
                                .and_then(normalize_avatar_url);
                            ch.thumbnail_url = clean.map(|u| sidecar.proxy_image_url(&u));
                        }
                        return Ok(list);
                    }
                }
            }
        }
    }

    let mut list = search_channels_yt_dlp(trimmed).await?;
    for ch in &mut list {
        if let Some(clean) = ch.thumbnail_url.as_deref().and_then(normalize_avatar_url) {
            ch.thumbnail_url = Some(sidecar.proxy_image_url(&clean));
        }
    }
    Ok(list)
}

async fn search_channels_yt_dlp(trimmed: &str) -> Result<Vec<ResolvedChannel>, String> {
    let search_arg = format!("ytsearch8:{}", trimmed);
    let raw = run_yt_dlp_json(&[
        "--flat-playlist",
        "--dump-single-json",
        "--no-warnings",
        &search_arg,
    ])
    .await?;

    let v: Value = serde_json::from_str(&raw)
        .map_err(|_| "Search failed. Please try again.".to_string())?;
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
            fetch_channel_avatar_html(&cid_clone).await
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
            banner_url: None,
            description: None,
            subscriber_count: None,
        });
    }

    Ok(out)
}

pub async fn resolve_playlist(
    sidecar: &SidecarManager,
    input: &str,
) -> Result<ResolvedPlaylist, String> {
    let trimmed = input.trim();
    if let Some(port) = sidecar.wait_port().await {
        let url = format!(
            "http://127.0.0.1:{}/playlist?input={}",
            port,
            percent_encode(trimmed)
        );
        if let Ok(resp) = shared_http_client().get(&url).send().await {
            if resp.status().is_success() {
                if let Ok(pl) = resp.json::<ResolvedPlaylist>().await {
                    return Ok(pl);
                }
            }
        }
    }

    resolve_playlist_yt_dlp(trimmed).await
}

async fn resolve_playlist_yt_dlp(trimmed: &str) -> Result<ResolvedPlaylist, String> {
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

    let v: Value = serde_json::from_str(&raw)
        .map_err(|_| "Could not load that playlist. Check the URL and try again.".to_string())?;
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
                uploader_handle: None,
                thumbnail_url: thumb,
                published_at: String::new(),
                textual_date: None,
                duration_seconds,
                is_short: false,
                is_live: false,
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

fn extract_sidecar_error(body: &str) -> Option<String> {
    if let Ok(v) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = v.get("error").and_then(|x| x.as_str()) {
            let trimmed = msg.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn is_structured_availability_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    [
        "live_stream_offline",
        "premieres in",
        "live event will begin",
        "scheduled for",
        "join_membership",
        "members-only",
        "members only",
        "requires payment",
        "paid content",
        "age_restricted",
        "age-restricted",
        "confirm your age",
        "login_required",
        "sign in to confirm",
        "geo_restricted",
        "not available in your country",
        "blocked it in your country",
        "private_video",
        "video_unavailable",
        "private video",
        "removed by the uploader",
        "this video is unavailable",
        "account associated with this video has been terminated",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

pub async fn resolve_video_stream(
    sidecar: &SidecarManager,
    video_id: &str,
) -> Result<(ResolvedVideoStream, Duration), String> {
    let vid = video_id.trim();
    let mut captured_sidecar_error: Option<String> = None;

    if let Some(port) = sidecar.wait_port().await {
        let url = format!(
            "http://127.0.0.1:{}/stream?id={}",
            port,
            percent_encode(vid)
        );
        match shared_http_client().get(&url).send().await {
            Ok(resp) if resp.status().is_success() => {
                match resp.json::<ResolvedVideoStream>().await {
                    Ok(stream) if !stream.streams.is_empty() => {
                        return Ok((stream, Duration::from_secs(4 * 3600)));
                    }
                    Ok(_) => {
                        #[cfg(debug_assertions)]
                        eprintln!("[selecttube] extractor returned empty stream list for {}", vid);
                    }
                    Err(e) => {
                        #[cfg(debug_assertions)]
                        eprintln!("[selecttube] extractor parse error for {}: {}", vid, e);
                    }
                }
            }
            Ok(resp) => {
                let text = resp.text().await.unwrap_or_default();
                let parsed = extract_sidecar_error(&text);
                #[cfg(debug_assertions)]
                eprintln!("[selecttube] extractor HTTP error for {}: {}", vid, text);
                if let Some(msg) = parsed {
                    if is_structured_availability_error(&msg) {
                        captured_sidecar_error = Some(msg);
                    }
                }
            }
            Err(e) => {
                #[cfg(debug_assertions)]
                eprintln!("[selecttube] extractor connection error: {}", e);
            }
        }
    }

    match resolve_video_stream_yt_dlp(vid, sidecar.current_port()).await {
        Ok(stream) => Ok((stream, Duration::from_secs(4 * 3600))),
        Err(e) => {
            #[cfg(debug_assertions)]
            eprintln!("[selecttube] playback resolution failed for {}: {}", vid, e);
            if let Some(structured) = captured_sidecar_error {
                Err(structured)
            } else {
                Err("Unable to play this video right now. Please try again.".to_string())
            }
        }
    }
}

fn maybe_proxy_stream(url: &str, sidecar_port: Option<u16>) -> String {
    if let Some(port) = sidecar_port {
        format!(
            "http://127.0.0.1:{}/proxy/stream?url={}",
            port,
            percent_encode(url)
        )
    } else {
        url.to_string()
    }
}

async fn resolve_video_stream_yt_dlp(
    video_id: &str,
    sidecar_port: Option<u16>,
) -> Result<ResolvedVideoStream, String> {
    let url = format!("https://www.youtube.com/watch?v={}", video_id.trim());
    let raw = run_yt_dlp_json(&["-J", "--no-playlist", "--no-warnings", &url]).await?;
    let v: Value = serde_json::from_str(&raw)
        .map_err(|_| "Unable to play this video right now.".to_string())?;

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
        let lang = f
            .get("language")
            .and_then(|x| x.as_str())
            .map(|s| s.to_string());
        let is_m4a = ext == "m4a";
        let track = AudioTrack {
            id: format_id,
            url: maybe_proxy_stream(url_str, sidecar_port),
            mime_type: if is_m4a {
                "audio/mp4".to_string()
            } else {
                "audio/webm".to_string()
            },
            codecs: acodec.to_string(),
            bitrate,
            label: lang.clone().or_else(|| Some("Default".to_string())),
            language_code: lang,
            is_original: true,
            init_range: None,
            index_range: None,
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
            init_range: None,
            index_range: None,
            video_url: maybe_proxy_stream(url_str, sidecar_port),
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
                let cand_rank = video_codec_rank(candidate.codecs.as_deref().unwrap_or(""));
                let ex_rank = video_codec_rank(existing.codecs.as_deref().unwrap_or(""));
                if candidate.is_muxed != existing.is_muxed {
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
                video_url: maybe_proxy_stream(direct, sidecar_port),
                audio_url: None,
                is_muxed: true,
                ext: "mp4".to_string(),
            });
        }
    }

    if streams.is_empty() {
        return Err("This video isn't available for playback right now.".to_string());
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
        subtitles: Vec::new(),
    })
}
