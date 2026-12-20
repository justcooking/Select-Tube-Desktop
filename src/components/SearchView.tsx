import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ListPlus,
  ListStart,
  Loader2,
  MoreVertical,
  Search,
  SearchX,
  Tv,
  X,
} from "lucide-react";
import type { Channel, VideoFeedItem, WatchHistoryItem } from "../types";
import { bridge } from "../lib/bridge";
import { formatPlayerTime, formatRelativeDate } from "../lib/format";
import { calculateWatchProgress } from "../lib/watchProgress";
import { cancelScheduledPrefetch, scheduleVideoPrefetch } from "../lib/prefetch";
import { VideoThumbnailOverlay } from "./VideoThumbnailOverlay";

interface SearchViewProps {
  activeChannels: Channel[];
  historyMap: Map<string, WatchHistoryItem>;
  onPlayVideo: (video: VideoFeedItem) => void;
  onAddToQueue: (video: VideoFeedItem, playNext?: boolean) => void;
  onOpenChannel: (channelId: string, name?: string) => void;
  onOpenVideoMenu: (video: VideoFeedItem, e: React.MouseEvent) => void;
  onGoToChannels: () => void;
}

export const SearchView: React.FC<SearchViewProps> = ({
  activeChannels,
  historyMap,
  onPlayVideo,
  onAddToQueue,
  onOpenChannel,
  onOpenVideoMenu,
  onGoToChannels,
}) => {
  const [query, setQuery] = useState("");
  const [selectedChannelId, setSelectedChannelId] = useState<string>("all");
  const [results, setResults] = useState<VideoFeedItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const runSearch = useCallback(
    async (rawQuery: string, channelFilter: string) => {
      const trimmed = rawQuery.trim();
      if (!trimmed || activeChannels.length === 0) {
        setResults([]);
        setLoading(false);
        setHasSearched(false);
        setError(null);
        return;
      }

      const seq = ++requestSeqRef.current;
      setLoading(true);
      setHasSearched(true);
      setError(null);

      try {
        const items = await bridge.searchCuratedVideos(
          trimmed,
          channelFilter === "all" ? null : channelFilter
        );
        if (seq !== requestSeqRef.current) return;
        setResults(items);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setResults([]);
        setError(err instanceof Error ? err.message : "Search failed. Please try again.");
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [activeChannels.length]
  );

  // Debounced live search on query or channel filter changes
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      requestSeqRef.current += 1;
      setResults([]);
      setLoading(false);
      setHasSearched(false);
      setError(null);
      return;
    }

    const timer = window.setTimeout(() => {
      void runSearch(trimmed, selectedChannelId);
    }, 420);

    return () => window.clearTimeout(timer);
  }, [query, selectedChannelId, runSearch]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch(query, selectedChannelId);
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Curated Search</h1>
          <p className="page-subtitle">
            Search videos strictly inside your active approved channels.
          </p>
        </div>
      </div>

      <form
        onSubmit={handleSubmit}
        style={{ display: "flex", gap: 8, marginBottom: 14 }}
      >
        <div style={{ position: "relative", flex: 1 }}>
          <Search
            size={14}
            style={{
              position: "absolute",
              left: 12,
              top: "50%",
              transform: "translateY(-50%)",
              color: "var(--text-muted)",
              pointerEvents: "none",
            }}
          />
          <input
            ref={inputRef}
            className="input"
            style={{ width: "100%", paddingLeft: 34, paddingRight: query ? 32 : 12 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              activeChannels.length === 0
                ? "Add channels first to search..."
                : "Search videos in your allowed channels..."
            }
            disabled={activeChannels.length === 0}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              title="Clear search"
              style={{
                position: "absolute",
                right: 8,
                top: "50%",
                transform: "translateY(-50%)",
                color: "var(--text-muted)",
                display: "grid",
                placeItems: "center",
                width: 22,
                height: 22,
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={loading || !query.trim() || activeChannels.length === 0}
        >
          {loading ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
          Search
        </button>
      </form>

      {activeChannels.length > 0 && (
        <div className="pill-strip">
          <button
            className={`pill ${selectedChannelId === "all" ? "active" : ""}`}
            onClick={() => setSelectedChannelId("all")}
          >
            All Channels ({activeChannels.length})
          </button>
          {activeChannels.map((ch) => (
            <button
              key={ch.channelId}
              className={`pill ${selectedChannelId === ch.channelId ? "active" : ""}`}
              onClick={() =>
                setSelectedChannelId((prev) =>
                  prev === ch.channelId ? "all" : ch.channelId
                )
              }
            >
              {ch.name}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="error-banner" style={{ marginBottom: 14 }}>
          {error}
        </div>
      )}

      {activeChannels.length === 0 ? (
        <div className="empty-state">
          <Tv size={26} />
          <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text-primary)" }}>
            No active channels to search
          </div>
          <div style={{ fontSize: 12.5, maxWidth: 380 }}>
            Add and activate channels first. Search only ever returns videos from your approved
            channels.
          </div>
          <button
            className="btn btn-primary"
            style={{ marginTop: 6 }}
            onClick={onGoToChannels}
          >
            Manage Channels
          </button>
        </div>
      ) : loading ? (
        <div className="empty-state">
          <Loader2 size={24} className="spin" />
          <div style={{ fontSize: 13 }}>Searching allowed channels...</div>
        </div>
      ) : !hasSearched && !query.trim() ? (
        <div className="empty-state">
          <Search size={26} />
          <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text-primary)" }}>
            Search Allowed Channels
          </div>
          <div style={{ fontSize: 12.5, maxWidth: 400 }}>
            Enter keywords or pick a channel filter above. Any result outside your approved
            channels is automatically blocked.
          </div>
        </div>
      ) : hasSearched && results.length === 0 ? (
        <div className="empty-state">
          <SearchX size={26} />
          <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text-primary)" }}>
            No matching videos found
          </div>
          <div style={{ fontSize: 12.5, maxWidth: 400 }}>
            {selectedChannelId !== "all"
              ? `No videos matching "${query.trim()}" in ${
                  activeChannels.find((c) => c.channelId === selectedChannelId)?.name ??
                  "this channel"
                }.`
              : `None of your ${activeChannels.length} active channels have videos matching "${query.trim()}".`}
          </div>
          {selectedChannelId !== "all" && (
            <button
              className="btn btn-sm"
              style={{ marginTop: 6 }}
              onClick={() => setSelectedChannelId("all")}
            >
              Search all allowed channels
            </button>
          )}
        </div>
      ) : (
        <>
          <div
            className="mono"
            style={{ fontSize: 11.5, color: "var(--text-muted)", marginBottom: 12 }}
          >
            {results.length} result{results.length === 1 ? "" : "s"}
          </div>
          <div className="video-grid">
            {results.map((item) => {
              const hist = historyMap.get(item.videoId);
              const progress = calculateWatchProgress(
                hist?.positionMs ?? 0,
                hist?.durationMs ?? 0
              );
              return (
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
                >
                  <div className="thumb-wrap">
                    <img
                      src={item.thumbnailUrl}
                      alt={item.title}
                      loading="lazy"
                      className={progress.isWatched ? "thumb-dimmed" : undefined}
                    />
                    {item.durationSeconds ? (
                      <span className="thumb-badge mono">
                        {formatPlayerTime(item.durationSeconds)}
                      </span>
                    ) : null}
                    <VideoThumbnailOverlay progress={progress} />
                  </div>
                  <div className="video-card-body">
                    <div className="video-card-title">{item.title}</div>
                    <div className="video-card-meta">
                      <button
                        type="button"
                        className="channel-inline-link"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenChannel(item.channelId, item.channelName);
                        }}
                      >
                        {item.channelName}
                        {item.textualDate
                          ? ` · ${item.textualDate}`
                          : item.publishedAt
                          ? ` · ${formatRelativeDate(item.publishedAt)}`
                          : ""}
                      </button>
                      <div
                        className="video-card-actions"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          className="btn btn-ghost btn-sm"
                          title="Play Next"
                          onClick={() => onAddToQueue(item, true)}
                        >
                          <ListStart size={14} />
                        </button>
                        <button
                          className="btn btn-ghost btn-sm"
                          title="Add to Queue"
                          onClick={() => onAddToQueue(item, false)}
                        >
                          <ListPlus size={14} />
                        </button>
                        <button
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
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};
