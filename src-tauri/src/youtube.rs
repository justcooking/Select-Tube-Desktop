use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use tokio::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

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
pub struct StreamOption {
    pub id: String,
    pub label: String,
    pub height: i64,
    pub fps: Option<i64>,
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

pub async fn check_yt_dlp() -> YtDlpStatus {
    let bin = find_yt_dlp_binary();
    let mut cmd = build_yt_dlp_cmd();
    cmd.arg("--version");

    match cmd.output().await {
        Ok(output) if output.status.success() => {
            let version = String::from_utf8_lossy(&output.stdout).trim().to_string();
            YtDlpStatus {
                available: true,
                version: Some(version),
                binary_path: bin.to_string_lossy().to_string(),
            }
        }
        _ => YtDlpStatus {
            available: false,
            version: None,
            binary_path: bin.to_string_lossy().to_string(),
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
    let client = reqwest::Client::builder()
        .user_agent("SelectTubeDesktop/0.1")
        .build()
        .map_err(|e| e.to_string())?;

    let xml = client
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

/// Resolves a YouTube channel URL, @handle, UC... ID, or channel search query into metadata.
pub async fn resolve_channel_input(input: &str) -> Result<ResolvedChannel, String> {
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

    let thumbnail_url = v
        .get("thumbnails")
        .and_then(|t| t.as_array())
        .and_then(|arr| {
            arr.iter()
                .rev()
                .find_map(|item| item.get("url").and_then(|u| u.as_str()))
        })
        .or_else(|| source.get("thumbnail").and_then(|u| u.as_str()))
        .map(|s| s.to_string());

    Ok(ResolvedChannel {
        channel_id,
        name,
        handle,
        thumbnail_url,
    })
}

/// Intentional channel discovery search (returns unique channels matching a query).
pub async fn search_channels(query: &str) -> Result<Vec<ResolvedChannel>, String> {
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
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();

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
            let thumb = item
                .get("thumbnails")
                .and_then(|t| t.as_array())
                .and_then(|a| a.first())
                .and_then(|x| x.get("url"))
                .and_then(|u| u.as_str())
                .map(|s| s.to_string());

            out.push(ResolvedChannel {
                channel_id: cid,
                name,
                handle,
                thumbnail_url: thumb,
            });
        }
    }

    Ok(out)
}

/// Resolves a curated YouTube playlist URL or ID into metadata + video entries.
pub async fn resolve_playlist(input: &str) -> Result<ResolvedPlaylist, String> {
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

/// Resolves direct playable video/audio stream URLs + chapters for a video ID via yt-dlp.
pub async fn resolve_video_stream(video_id: &str) -> Result<ResolvedVideoStream, String> {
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

    // Parse formats into best audio + adaptive video options + muxed fallback
    let formats = v
        .get("formats")
        .and_then(|f| f.as_array())
        .cloned()
        .unwrap_or_default();

    let best_audio_url = formats
        .iter()
        .filter(|f| {
            let vcodec = f.get("vcodec").and_then(|x| x.as_str()).unwrap_or("none");
            let acodec = f.get("acodec").and_then(|x| x.as_str()).unwrap_or("none");
            let ext = f.get("ext").and_then(|x| x.as_str()).unwrap_or("");
            let proto = f.get("protocol").and_then(|x| x.as_str()).unwrap_or("");
            vcodec == "none"
                && acodec != "none"
                && (ext == "m4a" || ext == "webm")
                && (proto == "https" || proto == "http")
                && f.get("url").and_then(|u| u.as_str()).is_some()
        })
        .max_by(|a, b| {
            let a_ext = a.get("ext").and_then(|x| x.as_str()).unwrap_or("");
            let b_ext = b.get("ext").and_then(|x| x.as_str()).unwrap_or("");
            let a_pref = if a_ext == "m4a" { 1 } else { 0 };
            let b_pref = if b_ext == "m4a" { 1 } else { 0 };
            let a_abr = a.get("abr").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let b_abr = b.get("abr").and_then(|x| x.as_f64()).unwrap_or(0.0);
            (a_pref, a_abr as i64).cmp(&(b_pref, b_abr as i64))
        })
        .and_then(|f| f.get("url").and_then(|u| u.as_str()).map(|s| s.to_string()));

    let mut by_height: std::collections::BTreeMap<i64, StreamOption> =
        std::collections::BTreeMap::new();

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
            Some(h) if h >= 240 && h <= 2160 => h,
            _ => continue,
        };
        let fps = f.get("fps").and_then(|x| x.as_f64()).map(|x| x.round() as i64);
        let is_muxed = acodec != "none";

        if !is_muxed && best_audio_url.is_none() {
            continue;
        }

        // Prefer H.264/avc1 mp4 for maximum WebView2 hardware-decode compatibility
        let is_avc = vcodec.starts_with("avc1");
        let format_id = f
            .get("format_id")
            .and_then(|x| x.as_str())
            .unwrap_or("fmt")
            .to_string();

        let candidate = StreamOption {
            id: format_id,
            label: format!("{}p{}", height, if is_muxed { "" } else { " HD" }),
            height,
            fps,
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
                // Prefer muxed over split at same height; otherwise prefer mp4 avc1
                if candidate.is_muxed && !existing.is_muxed {
                    true
                } else if !candidate.is_muxed && existing.is_muxed {
                    false
                } else {
                    is_avc && existing.ext != "mp4"
                }
            }
        };

        if replace {
            by_height.insert(height, candidate);
        }
    }

    let mut streams: Vec<StreamOption> = by_height.into_values().rev().collect();

    // Absolute fallback if yt-dlp returned a single direct url
    if streams.is_empty() {
        if let Some(direct) = v.get("url").and_then(|u| u.as_str()) {
            streams.push(StreamOption {
                id: "direct".to_string(),
                label: "Auto".to_string(),
                height: 720,
                fps: Some(30),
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
    })
}
