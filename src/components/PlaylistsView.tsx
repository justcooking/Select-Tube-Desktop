import React, { useEffect, useState } from "react";
import {
  Clock,
  FolderPlus,
  ListVideo,
  Loader2,
  Lock,
  MoreVertical,
  Play,
  Plus,
  Trash2,
} from "lucide-react";
import type {
  LocalPlaylist,
  LocalPlaylistVideo,
  ResolvedPlaylist,
  VideoFeedItem,
  WatchHistoryItem,
  YouTubePlaylist,
} from "../types";
import { bridge } from "../lib/bridge";
import { translateError } from "../lib/errors";
import { formatCountdown, formatPlayerTime } from "../lib/format";
import { calculateWatchProgress } from "../lib/watchProgress";
import { cancelScheduledPrefetch, scheduleVideoPrefetch } from "../lib/prefetch";
import { VideoThumbnailOverlay } from "./VideoThumbnailOverlay";

interface PlaylistsViewProps {
  youtubePlaylists: YouTubePlaylist[];
  localPlaylists: LocalPlaylist[];
  hasPassword: boolean;
  initialPlaylistId?: string | null;
  onInitialPlaylistConsumed?: () => void;
  onRequireUnlock: (action: () => Promise<void>) => void;
  onRefreshPlaylists: () => Promise<void>;
  onPlayVideo: (video: VideoFeedItem, nextQueue?: VideoFeedItem[]) => void;
  onOpenVideoMenu: (video: VideoFeedItem, e: React.MouseEvent) => void;
  historyMap?: Map<string, WatchHistoryItem>;
}

export const PlaylistsView: React.FC<PlaylistsViewProps> = ({
  youtubePlaylists,
  localPlaylists,
  hasPassword,
  initialPlaylistId,
  onInitialPlaylistConsumed,
  onRequireUnlock,
  onRefreshPlaylists,
  onPlayVideo,
  onOpenVideoMenu,
  historyMap,
}) => {
  const [now, setNow] = useState(Date.now());
  const [ytInput, setYtInput] = useState("");
  const [localName, setLocalName] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedTitle, setSelectedTitle] = useState<string | null>(null);
  const [selectedLocalId, setSelectedLocalId] = useState<string | null>(null);
  const [selectedYtPlaylist, setSelectedYtPlaylist] = useState<ResolvedPlaylist | null>(null);
  const [videos, setVideos] = useState<VideoFeedItem[]>([]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!initialPlaylistId) return;
    setLoading(true);
    setError(null);
    bridge
      .resolvePlaylist(initialPlaylistId)
      .then((resolved) => {
        setSelectedTitle(resolved.name);
        setSelectedLocalId(null);
        setSelectedYtPlaylist(resolved);
        setVideos(resolved.videos);
      })
      .catch((err) => {
        setError(translateError(err, "playlist").message);
      })
      .finally(() => {
        setLoading(false);
        onInitialPlaylistConsumed?.();
      });
  }, [initialPlaylistId, onInitialPlaylistConsumed]);

  const savedMatch = selectedYtPlaylist
    ? youtubePlaylists.find((p) => p.playlistId === selectedYtPlaylist.playlistId) ?? null
    : null;
  const isPreviewMode = Boolean(selectedYtPlaylist && !savedMatch);
  const isCoolingOff = Boolean(savedMatch && savedMatch.activatesAt > now);
  const canPlaySelected = Boolean(selectedLocalId || (savedMatch && !isCoolingOff));

  const saveResolvedYouTubePlaylist = (resolved: ResolvedPlaylist) => {
    const exec = async () => {
      await bridge.addYouTubePlaylist({
        playlistId: resolved.playlistId,
        name: resolved.name,
        channelName: resolved.channelName ?? null,
        thumbnailUrl: resolved.thumbnailUrl ?? null,
        videoCount: resolved.videos.length,
        addedAt: Date.now(),
        activatesAt: 0,
      });
      await onRefreshPlaylists();
    };
    if (hasPassword) {
      onRequireUnlock(exec);
    } else {
      void exec();
    }
  };

  const handleAddYouTubePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ytInput.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const resolved = await bridge.resolvePlaylist(ytInput.trim());
      setYtInput("");
      setSelectedTitle(resolved.name);
      setSelectedLocalId(null);
      setSelectedYtPlaylist(resolved);
      setVideos(resolved.videos);
      saveResolvedYouTubePlaylist(resolved);
    } catch (err) {
      setError(translateError(err, "playlist").message);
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
      setSelectedYtPlaylist(resolved);
      setVideos(resolved.videos);
    } catch (err) {
      setError(translateError(err, "playlist").message);
    } finally {
      setLoading(false);
    }
  };

  const openLocalPlaylist = async (lp: LocalPlaylist) => {
    const items: LocalPlaylistVideo[] = await bridge.listLocalPlaylistVideos(lp.id);
    setSelectedTitle(lp.name);
    setSelectedLocalId(lp.id);
    setSelectedYtPlaylist(null);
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

  const handleRemoveYouTubePlaylist = (playlistId: string) => {
    const exec = async () => {
      await bridge.removeYouTubePlaylist(playlistId);
      await onRefreshPlaylists();
    };
    if (hasPassword) {
      onRequireUnlock(exec);
    } else {
      void exec();
    }
  };

  const handleTrackPlay = (v: VideoFeedItem, rest: VideoFeedItem[]) => {
    if (!canPlaySelected) {
      if (isPreviewMode && selectedYtPlaylist) {
        saveResolvedYouTubePlaylist(selectedYtPlaylist);
      }
      return;
    }
    onPlayVideo(v, rest);
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Playlists</h1>
          <p className="page-subtitle">
            Curated YouTube playlists (with cooling-off) and local collections.
          </p>
        </div>
      </div>

      {error && (
        <div className="error-banner" style={{ marginBottom: 16 }}>
          {error}
        </div>
      )}

      <div className="playlists-grid">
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
              youtubePlaylists.map((pl) => {
                const pending = pl.activatesAt > now;
                const isSelected = selectedYtPlaylist?.playlistId === pl.playlistId;
                return (
                  <div key={pl.playlistId} className={`list-row${isSelected ? " active" : ""}`}>
                    <button
                      type="button"
                      style={{ flex: 1, textAlign: "left", minWidth: 0 }}
                      onClick={() => openYouTubePlaylist(pl)}
                    >
                      <div style={{ fontSize: 13, fontWeight: 500 }}>{pl.name}</div>
                      <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                        {pl.channelName || "YouTube"} · {pl.videoCount} videos
                      </div>
                    </button>
                    <div className="channel-row-controls">
                      {pending && (
                        <span className="pending-pill mono">
                          <Clock size={11} /> {formatCountdown(pl.activatesAt - now)}
                        </span>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleRemoveYouTubePlaylist(pl.playlistId)}
                        title={pending ? "Cancel Pending Playlist" : "Remove Playlist"}
                        aria-label={pending ? "Cancel Pending Playlist" : "Remove Playlist"}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })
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
              localPlaylists.map((lp) => {
                const isSelected = selectedLocalId === lp.id;
                return (
                  <div key={lp.id} className={`list-row${isSelected ? " active" : ""}`}>
                    <button
                      type="button"
                      style={{ flex: 1, textAlign: "left", minWidth: 0 }}
                      onClick={() => openLocalPlaylist(lp)}
                    >
                      <div style={{ fontSize: 13, fontWeight: 500 }}>{lp.name}</div>
                      <div className="mono" style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                        {lp.videoCount} saved videos
                      </div>
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      title="Delete local playlist"
                      aria-label={`Delete ${lp.name}`}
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
                );
              })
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
              marginBottom: 14,
              gap: 10,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
              <ListVideo size={16} />
              <span style={{ fontSize: 15.5, fontWeight: 600 }}>{selectedTitle}</span>
              <span className="pending-pill mono">{videos.length}</span>
            </div>
            {videos.length > 0 && canPlaySelected && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onPlayVideo(videos[0], videos.slice(1))}
              >
                <Play size={13} /> Play All
              </button>
            )}
          </div>

          {isPreviewMode && selectedYtPlaylist && (
            <div className="gating-banner" style={{ marginBottom: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <Lock size={15} style={{ flexShrink: 0 }} />
                <div style={{ fontSize: 12.5 }}>
                  <strong>Preview Mode</strong> — You can browse the tracklist below. Add this
                  playlist to unlock playback after the cooling-off period.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => saveResolvedYouTubePlaylist(selectedYtPlaylist)}
              >
                <Plus size={13} /> Add Playlist
              </button>
            </div>
          )}

          {isCoolingOff && savedMatch && (
            <div className="gating-banner" style={{ marginBottom: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <Clock size={15} style={{ flexShrink: 0 }} />
                <div style={{ fontSize: 12.5 }}>
                  <strong>Cooling Off</strong> — Playback unlocks automatically in{" "}
                  <span className="mono">{formatCountdown(savedMatch.activatesAt - now)}</span>.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => handleRemoveYouTubePlaylist(savedMatch.playlistId)}
              >
                Cancel
              </button>
            </div>
          )}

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
                  style={!canPlaySelected ? { opacity: 0.78 } : undefined}
                  onContextMenu={(e) => {
                    if (!canPlaySelected) return;
                    e.preventDefault();
                    onOpenVideoMenu(v, e);
                  }}
                >
                  <button
                    type="button"
                    style={{
                      flex: 1,
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                      textAlign: "left",
                      minWidth: 0,
                      cursor: canPlaySelected ? "pointer" : "default",
                    }}
                    onMouseEnter={() => {
                      if (canPlaySelected) scheduleVideoPrefetch(v.videoId);
                    }}
                    onMouseLeave={cancelScheduledPrefetch}
                    onClick={() => handleTrackPlay(v, videos.slice(idx + 1))}
                  >
                    <span className="playlist-track-index mono">{idx + 1}</span>
                    {(() => {
                      const hist = historyMap?.get(v.videoId);
                      const progress = calculateWatchProgress(
                        hist?.positionMs ?? 0,
                        hist?.durationMs ?? 0
                      );
                      return (
                        <div className="playlist-track-thumb">
                          <img
                            src={v.thumbnailUrl}
                            alt={v.title}
                            className={progress.isWatched ? "thumb-dimmed" : undefined}
                          />
                          <VideoThumbnailOverlay progress={progress} />
                        </div>
                      );
                    })()}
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
                  <div className="channel-row-controls">
                    {canPlaySelected ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        title="More options"
                        onClick={(e) => onOpenVideoMenu(v, e)}
                      >
                        <MoreVertical size={13} />
                      </button>
                    ) : (
                      <Lock size={13} color="var(--text-muted)" />
                    )}
                    {selectedLocalId && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        title="Remove from playlist"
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
