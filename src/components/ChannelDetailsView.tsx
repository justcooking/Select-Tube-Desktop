import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  Check,
  Clock,
  ListPlus,
  ListVideo,
  Loader2,
  MoreVertical,
  Plus,
  Radio,
  Trash2,
  Tv,
} from "lucide-react";
import type {
  Channel,
  Category,
  ChannelPlaylistSummary,
  ChannelTabKey,
  ResolvedChannel,
  VideoFeedItem,
  WatchHistoryItem,
} from "../types";
import { bridge } from "../lib/bridge";
import { translateError } from "../lib/errors";
import { formatCountdown, formatPlayerTime, formatRelativeDate } from "../lib/format";
import { calculateWatchProgress } from "../lib/watchProgress";
import { cancelScheduledPrefetch, scheduleVideoPrefetch } from "../lib/prefetch";
import { CategorySelect } from "./CategorySelect";
import { VideoThumbnailOverlay } from "./VideoThumbnailOverlay";

interface ChannelDetailsViewProps {
  channelId: string;
  initialName?: string;
  channels: Channel[];
  hideShorts: boolean;
  hasPassword: boolean;
  onBack: () => void;
  onRequireUnlock: (action: () => Promise<void>) => void;
  onChannelsChanged: () => Promise<void>;
  onPlayVideo: (video: VideoFeedItem, nextQueue?: VideoFeedItem[]) => void;
  onAddToQueue: (video: VideoFeedItem, playNext?: boolean) => void;
  onOpenVideoMenu: (video: VideoFeedItem, e: React.MouseEvent) => void;
  onOpenPlaylist?: (playlistId: string) => void;
  categories: Category[];
  categorisationEnabled: boolean;
  historyMap?: Map<string, WatchHistoryItem>;
}

function formatSubscriberCount(count?: number | null): string {
  if (!count || count <= 0) return "";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M subscribers`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K subscribers`;
  return `${count} subscribers`;
}

export const ChannelDetailsView: React.FC<ChannelDetailsViewProps> = ({
  channelId,
  initialName,
  channels,
  hideShorts,
  hasPassword,
  onBack,
  onRequireUnlock,
  onChannelsChanged,
  onPlayVideo,
  onAddToQueue,
  onOpenVideoMenu,
  onOpenPlaylist,
  categories,
  categorisationEnabled,
  historyMap,
}) => {
  const [now, setNow] = useState(Date.now());
  const [profile, setProfile] = useState<ResolvedChannel | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [descExpanded, setDescExpanded] = useState(false);

  const [tab, setTab] = useState<ChannelTabKey>("videos");
  const [videos, setVideos] = useState<VideoFeedItem[]>([]);
  const [playlists, setPlaylists] = useState<ChannelPlaylistSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingTab, setLoadingTab] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [tabError, setTabError] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const storedChannel = channels.find(
    (c) =>
      c.channelId.toLowerCase() === channelId.toLowerCase() ||
      (profile?.channelId && c.channelId.toLowerCase() === profile.channelId.toLowerCase())
  );
  const isApproved = Boolean(storedChannel);
  const isActive = Boolean(storedChannel && storedChannel.activatesAt <= now);

  useEffect(() => {
    let cancelled = false;
    setLoadingProfile(true);
    setDescExpanded(false);
    bridge
      .resolveChannel(channelId)
      .then((res) => {
        if (!cancelled) {
          setProfile(res);
          setLoadingProfile(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadingProfile(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [channelId]);

  const canonicalId = profile?.channelId || channelId;

  const loadTab = useCallback(
    async (targetTab: ChannelTabKey) => {
      if (!isActive) return;
      setLoadingTab(true);
      setTabError(null);
      setVideos([]);
      setPlaylists([]);
      setNextCursor(null);
      try {
        const page = await bridge.fetchChannelTab(canonicalId, targetTab, null);
        setVideos(page.videos);
        setPlaylists(page.playlists);
        setNextCursor(page.nextCursor ?? null);
      } catch (err) {
        setTabError(translateError(err, "channel").message);
      } finally {
        setLoadingTab(false);
      }
    },
    [canonicalId, isActive]
  );

  useEffect(() => {
    if (isActive) {
      void loadTab(tab);
    }
  }, [isActive, tab, loadTab]);

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await bridge.fetchChannelTab(canonicalId, tab, nextCursor);
      setVideos((prev) => {
        const seen = new Set(prev.map((v) => v.videoId));
        return [...prev, ...page.videos.filter((v) => !seen.has(v.videoId))];
      });
      setPlaylists((prev) => {
        const seen = new Set(prev.map((p) => p.playlistId));
        return [...prev, ...page.playlists.filter((p) => !seen.has(p.playlistId))];
      });
      setNextCursor(page.nextCursor ?? null);
    } finally {
      setLoadingMore(false);
    }
  };

  const handleApproveChannel = () => {
    const exec = async () => {
      await bridge.addChannel({
        channelId: canonicalId,
        name: profile?.name || initialName || channelId,
        handle: profile?.handle ?? null,
        thumbnailUrl: profile?.thumbnailUrl ?? null,
        immediate: false,
      });
      await onChannelsChanged();
    };
    if (hasPassword) {
      onRequireUnlock(exec);
    } else {
      void exec();
    }
  };

  const handleRemoveChannel = () => {
    const targetId = storedChannel?.channelId || canonicalId;
    const exec = async () => {
      await bridge.removeChannel(targetId);
      await onChannelsChanged();
    };
    if (hasPassword) {
      onRequireUnlock(exec);
    } else {
      void exec();
    }
  };

  const displayName = profile?.name || storedChannel?.name || initialName || "Channel";
  const avatarSrc = profile?.thumbnailUrl || storedChannel?.thumbnailUrl;
  const subText = formatSubscriberCount(profile?.subscriberCount);
  const availableTabs: { key: ChannelTabKey; label: string }[] = hideShorts
    ? [
        { key: "videos", label: "Videos" },
        { key: "live", label: "Live" },
        { key: "playlists", label: "Playlists" },
      ]
    : [
        { key: "videos", label: "Videos" },
        { key: "shorts", label: "Shorts" },
        { key: "live", label: "Live" },
        { key: "playlists", label: "Playlists" },
      ];

  return (
    <div>
      <div style={{ marginBottom: 14 }}>
        <button type="button" className="btn btn-sm" onClick={onBack}>
          <ArrowLeft size={14} /> Back
        </button>
      </div>

      {/* Banner + Frosted Profile Header */}
      <div className="panel channel-hero-panel">
        {profile?.bannerUrl ? (
          <div className="channel-banner">
            <img src={profile.bannerUrl} alt={displayName} referrerPolicy="no-referrer" />
          </div>
        ) : (
          <div className="channel-banner channel-banner-fallback" />
        )}

        <div className="channel-hero-body">
          <div className="channel-hero-row">
            <div className="channel-hero-identity">
              <div className="channel-avatar channel-hero-avatar">
                {avatarSrc ? (
                  <img src={avatarSrc} alt={displayName} referrerPolicy="no-referrer" />
                ) : (
                  displayName.slice(0, 1).toUpperCase()
                )}
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="channel-hero-name">{displayName}</div>
                <div className="channel-hero-meta mono">
                  {[profile?.handle || storedChannel?.handle, subText].filter(Boolean).join(" · ") ||
                    canonicalId}
                </div>
              </div>
            </div>

            <div className="channel-hero-actions">
              {storedChannel && (
                <CategorySelect
                  categories={categories}
                  value={storedChannel.categoryId ?? null}
                  enabled={categorisationEnabled}
                  onChange={async (categoryId) => {
                    await bridge.assignChannelCategory(storedChannel.channelId, categoryId);
                    await onChannelsChanged();
                  }}
                />
              )}
              {isActive ? (
                <>
                  <span className="pending-pill">
                    <Check size={12} /> Approved
                  </span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={handleRemoveChannel}>
                    <Trash2 size={13} /> Remove
                  </button>
                </>
              ) : isApproved && storedChannel ? (
                <>
                  <span className="pending-pill mono">
                    <Clock size={12} /> {formatCountdown(storedChannel.activatesAt - now)}
                  </span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={handleRemoveChannel}>
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={loadingProfile}
                  onClick={handleApproveChannel}
                >
                  <Plus size={13} /> Approve Channel
                </button>
              )}
            </div>
          </div>

          {profile?.description && (
            <div
              className={`channel-description${descExpanded ? " expanded" : ""}`}
              role="button"
              tabIndex={0}
              onClick={() => setDescExpanded((e) => !e)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setDescExpanded((prev) => !prev);
                }
              }}
              title={descExpanded ? "Click to collapse description" : "Click to expand description"}
            >
              {profile.description}
            </div>
          )}
        </div>
      </div>

      {/* Fail-closed gating when channel is not yet active */}
      {!isActive ? (
        <div className="empty-state">
          <Tv size={26} />
          <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text-primary)" }}>
            {isApproved ? "Channel Cooling Off" : "Channel Not Approved"}
          </div>
          <div style={{ fontSize: 12.5, maxWidth: 400 }}>
            {isApproved && storedChannel
              ? `Videos unlock automatically in ${formatCountdown(storedChannel.activatesAt - now)}.`
              : "Approve this channel to browse and watch its uploads."}
          </div>
        </div>
      ) : (
        <>
          <div className="pill-strip">
            {availableTabs.map((t) => (
              <button
                type="button"
                key={t.key}
                className={`pill ${tab === t.key ? "active" : ""}`}
                onClick={() => setTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tabError && (
            <div className="error-banner" style={{ marginBottom: 14 }}>
              {tabError}
            </div>
          )}

          {loadingTab ? (
            <div className="empty-state">
              <Loader2 size={22} className="spin" />
              <div>Loading {tab}...</div>
            </div>
          ) : tab === "playlists" ? (
            playlists.length === 0 ? (
              <div className="empty-state">
                <ListVideo size={24} />
                <div>No playlists found on this channel.</div>
              </div>
            ) : (
              <>
                <div className="video-grid">
                  {playlists.map((pl) => (
                    <div
                      key={pl.playlistId}
                      className="video-card"
                      role="button"
                      tabIndex={0}
                      onClick={() => onOpenPlaylist?.(pl.playlistId)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onOpenPlaylist?.(pl.playlistId);
                        }
                      }}
                    >
                      <div className="thumb-wrap">
                        {pl.thumbnailUrl ? (
                          <img src={pl.thumbnailUrl} alt={pl.name} loading="lazy" />
                        ) : (
                          <div style={{ display: "grid", placeItems: "center", height: "100%" }}>
                            <ListVideo size={26} />
                          </div>
                        )}
                        <span className="thumb-badge mono">{pl.videoCount} videos</span>
                      </div>
                      <div className="video-card-body">
                        <div className="video-card-title">{pl.name}</div>
                        <div className="video-card-meta">
                          <span>{pl.channelName || displayName}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                {nextCursor && (
                  <div style={{ display: "flex", justifyContent: "center", marginTop: 22 }}>
                    <button type="button" className="btn" disabled={loadingMore} onClick={handleLoadMore}>
                      {loadingMore ? <Loader2 size={14} className="spin" /> : null}
                      {loadingMore ? "Loading..." : "Load More"}
                    </button>
                  </div>
                )}
              </>
            )
          ) : videos.length === 0 ? (
            <div className="empty-state">
              <Radio size={24} />
              <div>No {tab} found on this channel.</div>
            </div>
          ) : (
            <>
              <div className={tab === "shorts" ? "shorts-grid" : "video-grid"}>
                {videos.map((item) => (
                  <div
                    key={item.videoId}
                    className="video-card"
                    role="button"
                    tabIndex={0}
                    onMouseEnter={() => scheduleVideoPrefetch(item.videoId)}
                    onMouseLeave={cancelScheduledPrefetch}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      onOpenVideoMenu(item, e);
                    }}
                    onClick={() => onPlayVideo(item)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onPlayVideo(item);
                      }
                    }}
                  >
                    <div className={tab === "shorts" ? "thumb-wrap short-thumb" : "thumb-wrap"}>
                      {(() => {
                        const hist = historyMap?.get(item.videoId);
                        const progress = calculateWatchProgress(
                          hist?.positionMs ?? 0,
                          hist?.durationMs ?? 0
                        );
                        return (
                          <>
                            <img
                              src={item.thumbnailUrl}
                              alt={item.title}
                              loading="lazy"
                              className={progress.isWatched ? "thumb-dimmed" : undefined}
                            />
                            {tab === "live" ? (
                              <span className="thumb-badge mono">LIVE</span>
                            ) : item.durationSeconds ? (
                              <span className="thumb-badge mono">
                                {formatPlayerTime(item.durationSeconds)}
                              </span>
                            ) : null}
                            <VideoThumbnailOverlay progress={progress} />
                          </>
                        );
                      })()}
                    </div>
                    <div className="video-card-body">
                      <div className="video-card-title">{item.title}</div>
                      <div className="video-card-meta">
                        <span
                          style={{
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {item.textualDate ||
                            (item.publishedAt ? formatRelativeDate(item.publishedAt) : displayName)}
                        </span>
                        <div
                          className="video-card-actions"
                          style={{ opacity: 1 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title="Add to Queue"
                            onClick={() => onAddToQueue(item, false)}
                          >
                            <ListPlus size={14} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title="More options"
                            onClick={(e) => onOpenVideoMenu(item, e)}
                          >
                            <MoreVertical size={14} />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {nextCursor && (
                <div style={{ display: "flex", justifyContent: "center", marginTop: 22 }}>
                  <button type="button" className="btn" disabled={loadingMore} onClick={handleLoadMore}>
                    {loadingMore ? <Loader2 size={14} className="spin" /> : null}
                    {loadingMore ? "Loading..." : "Load More"}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};
