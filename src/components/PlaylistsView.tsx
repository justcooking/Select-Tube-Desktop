import React, { useEffect, useState } from "react";
import { FolderPlus, ListVideo, Loader2, MoreVertical, Play, Plus, Trash2 } from "lucide-react";
import type { LocalPlaylist, LocalPlaylistVideo, VideoFeedItem, YouTubePlaylist } from "../types";
import { bridge } from "../lib/bridge";
import { formatPlayerTime } from "../lib/format";
import { cancelScheduledPrefetch, scheduleVideoPrefetch } from "../lib/prefetch";

interface PlaylistsViewProps {
  youtubePlaylists: YouTubePlaylist[];
  localPlaylists: LocalPlaylist[];
  initialPlaylistId?: string | null;
  onInitialPlaylistConsumed?: () => void;
  onRefreshPlaylists: () => Promise<void>;
  onPlayVideo: (video: VideoFeedItem, nextQueue?: VideoFeedItem[]) => void;
  onOpenVideoMenu: (video: VideoFeedItem, e: React.MouseEvent) => void;
}

export const PlaylistsView: React.FC<PlaylistsViewProps> = ({
  youtubePlaylists,
  localPlaylists,
  initialPlaylistId,
  onInitialPlaylistConsumed,
  onRefreshPlaylists,
  onPlayVideo,
  onOpenVideoMenu,
}) => {
  const [ytInput, setYtInput] = useState("");
  const [localName, setLocalName] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedTitle, setSelectedTitle] = useState<string | null>(null);
  const [selectedLocalId, setSelectedLocalId] = useState<string | null>(null);
  const [videos, setVideos] = useState<VideoFeedItem[]>([]);

  useEffect(() => {
    if (!initialPlaylistId) return;
    setLoading(true);
    setError(null);
    bridge
      .resolvePlaylist(initialPlaylistId)
      .then((resolved) => {
        setSelectedTitle(resolved.name);
        setSelectedLocalId(null);
        setVideos(resolved.videos);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        setLoading(false);
        onInitialPlaylistConsumed?.();
      });
  }, [initialPlaylistId, onInitialPlaylistConsumed]);

  const handleAddYouTubePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ytInput.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const resolved = await bridge.resolvePlaylist(ytInput.trim());
      await bridge.addYouTubePlaylist({
        playlistId: resolved.playlistId,
        name: resolved.name,
        channelName: resolved.channelName ?? null,
        thumbnailUrl: resolved.thumbnailUrl ?? null,
        videoCount: resolved.videos.length,
        addedAt: Date.now(),
      });
      setYtInput("");
      await onRefreshPlaylists();
      setSelectedTitle(resolved.name);
      setSelectedLocalId(null);
      setVideos(resolved.videos);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleCreateLocal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!localName.trim()) return;
    await bridge.createLocalPlaylist(localName.trim());
    setLocalName("");
    await onRefreshPlaylists();
  };

  const openYouTubePlaylist = async (pl: YouTubePlaylist) => {
    setLoading(true);
    setError(null);
    try {
      const resolved = await bridge.resolvePlaylist(pl.playlistId);
      setSelectedTitle(resolved.name);
      setSelectedLocalId(null);
      setVideos(resolved.videos);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const openLocalPlaylist = async (lp: LocalPlaylist) => {
    const items: LocalPlaylistVideo[] = await bridge.listLocalPlaylistVideos(lp.id);
    setSelectedTitle(lp.name);
    setSelectedLocalId(lp.id);
    setVideos(
      items.map((i) => ({
        videoId: i.videoId,
        title: i.title,
        channelName: i.channelName,
        channelId: i.channelId,
        thumbnailUrl: i.thumbnailUrl,
        publishedAt: "",
        durationSeconds: i.durationSeconds,
        isShort: false,
      }))
    );
  };

  const removeLocalVideo = async (videoId: string) => {
    if (!selectedLocalId) return;
    await bridge.removeVideoFromLocalPlaylist(selectedLocalId, videoId);
    setVideos((prev) => prev.filter((v) => v.videoId !== videoId));
    await onRefreshPlaylists();
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Playlists</h1>
          <p className="page-subtitle">
            Curated YouTube playlists and local offline collections.
          </p>
        </div>
      </div>

      {error && (
        <div className="error-banner" style={{ marginBottom: 16 }}>
          {error}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
        <div className="panel">
          <div className="panel-title">Curated YouTube Playlists</div>
          <form onSubmit={handleAddYouTubePlaylist} style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            <input
              className="input"
              style={{ flex: 1 }}
              value={ytInput}
              onChange={(e) => setYtInput(e.target.value)}
              placeholder="Paste YouTube playlist URL or PL... ID"
            />
            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Add
            </button>
          </form>

          <div className="row-list">
            {youtubePlaylists.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                No YouTube playlists saved yet.
              </div>
            ) : (
              youtubePlaylists.map((pl) => (
                <div key={pl.playlistId} className="list-row">
                  <button
                    style={{ flex: 1, textAlign: "left" }}
                    onClick={() => openYouTubePlaylist(pl)}
                  >
                    <div style={{ fontSize: 13, fontWeight: 500 }}>{pl.name}</div>
                    <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                      {pl.channelName || "YouTube"} · {pl.videoCount} videos
                    </div>
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={async () => {
                      await bridge.removeYouTubePlaylist(pl.playlistId);
                      await onRefreshPlaylists();
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="panel">
          <div className="panel-title">Local Playlists</div>
          <form onSubmit={handleCreateLocal} style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            <input
              className="input"
              style={{ flex: 1 }}
              value={localName}
              onChange={(e) => setLocalName(e.target.value)}
              placeholder="New local playlist name (e.g. Study, Watch Later)"
            />
            <button type="submit" className="btn btn-primary">
              <FolderPlus size={14} /> Create
            </button>
          </form>

          <div className="row-list">
            {localPlaylists.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                No local playlists yet.
              </div>
            ) : (
              localPlaylists.map((lp) => (
                <div key={lp.id} className="list-row">
                  <button
                    style={{ flex: 1, textAlign: "left" }}
                    onClick={() => openLocalPlaylist(lp)}
                  >
                    <div style={{ fontSize: 13, fontWeight: 500 }}>{lp.name}</div>
                    <div className="mono" style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                      {lp.videoCount} saved videos
                    </div>
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={async () => {
                      await bridge.deleteLocalPlaylist(lp.id);
                      if (selectedLocalId === lp.id) {
                        setSelectedTitle(null);
                        setSelectedLocalId(null);
                        setVideos([]);
                      }
                      await onRefreshPlaylists();
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {selectedTitle && (
        <div className="panel">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 12,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <ListVideo size={16} />
              <span style={{ fontSize: 15, fontWeight: 600 }}>{selectedTitle}</span>
              <span className="mono" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                ({videos.length})
              </span>
            </div>
            {videos.length > 0 && (
              <button
                className="btn btn-primary btn-sm"
                onClick={() => onPlayVideo(videos[0], videos.slice(1))}
              >
                <Play size={13} /> Play All
              </button>
            )}
          </div>

          {videos.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
              This playlist has no videos yet.
            </div>
          ) : (
            <div className="row-list">
              {videos.map((v, idx) => (
                <div
                  key={v.videoId}
                  className="list-row"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onOpenVideoMenu(v, e);
                  }}
                >
                  <button
                    style={{
                      flex: 1,
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                      textAlign: "left",
                      minWidth: 0,
                    }}
                    onMouseEnter={() => scheduleVideoPrefetch(v.videoId)}
                    onMouseLeave={cancelScheduledPrefetch}
                    onClick={() => onPlayVideo(v, videos.slice(idx + 1))}
                  >
                    <img
                      src={v.thumbnailUrl}
                      alt={v.title}
                      style={{ width: 88, height: 50, borderRadius: 5, objectFit: "cover" }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 500,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {v.title}
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                        {v.channelName}
                        {v.durationSeconds ? ` · ${formatPlayerTime(v.durationSeconds)}` : ""}
                      </div>
                    </div>
                  </button>
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <button
                      className="btn btn-ghost btn-sm"
                      title="More options"
                      onClick={(e) => onOpenVideoMenu(v, e)}
                    >
                      <MoreVertical size={13} />
                    </button>
                    {selectedLocalId && (
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => removeLocalVideo(v.videoId)}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
