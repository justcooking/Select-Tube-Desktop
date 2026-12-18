import React, { useEffect, useState } from "react";
import { Clock, ExternalLink, Loader2, Lock, Plus, Search, Trash2 } from "lucide-react";
import type { Category, Channel, ResolvedChannel } from "../types";
import { bridge } from "../lib/bridge";
import { formatCountdown } from "../lib/format";
import { CategorySelect } from "./CategorySelect";

interface ChannelsViewProps {
  channels: Channel[];
  hasPassword: boolean;
  onRequireUnlock: (action: () => Promise<void>) => void;
  onChannelsChanged: () => Promise<void>;
  onOpenChannelDetails: (channelId: string, name?: string) => void;
  categories: Category[];
  categorisationEnabled: boolean;
}

const ChannelAvatar: React.FC<{ src?: string | null; name: string }> = ({ src, name }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <div className="channel-avatar">
      {src && !failed ? (
        <img
          src={src}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        name.slice(0, 1).toUpperCase()
      )}
    </div>
  );
};

export const ChannelsView: React.FC<ChannelsViewProps> = ({
  channels,
  hasPassword,
  onRequireUnlock,
  onChannelsChanged,
  onOpenChannelDetails,
  categories,
  categorisationEnabled,
}) => {
  const [now, setNow] = useState(Date.now());
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<ResolvedChannel[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const activeChannels = channels.filter((c) => c.activatesAt <= now);
  const pendingChannels = channels.filter((c) => c.activatesAt > now);
  const existingIds = new Set(channels.map((c) => c.channelId));

  const runSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    setSearching(true);
    setError(null);
    try {
      if (
        trimmed.startsWith("http") ||
        trimmed.startsWith("@") ||
        (trimmed.startsWith("UC") && trimmed.length >= 20)
      ) {
        const ch = await bridge.resolveChannel(trimmed);
        setResults([ch]);
      } else {
        const list = await bridge.searchChannels(trimmed);
        setResults(list);
        if (list.length === 0) {
          setError("No channels found. Try pasting the full channel URL or @handle.");
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const handleAddChannel = (ch: ResolvedChannel) => {
    const exec = async () => {
      await bridge.addChannel({
        channelId: ch.channelId,
        name: ch.name,
        handle: ch.handle ?? null,
        thumbnailUrl: ch.thumbnailUrl ?? null,
        immediate: false,
      });
      await onChannelsChanged();
    };
    if (hasPassword) {
      onRequireUnlock(exec);
    } else {
      exec();
    }
  };

  const handleRemoveChannel = (channelId: string) => {
    const exec = async () => {
      await bridge.removeChannel(channelId);
      await onChannelsChanged();
    };
    if (hasPassword) {
      onRequireUnlock(exec);
    } else {
      exec();
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Curated Channels</h1>
          <p className="page-subtitle">
            New channels wait out the cooling-off timer before unlocking in your feed.
          </p>
        </div>
        {hasPassword && (
          <span className="pending-pill">
            <Lock size={12} /> Lock Active
          </span>
        )}
      </div>

      <div className="panel">
        <div className="panel-title">Add Channel</div>
        <form onSubmit={runSearch} style={{ display: "flex", gap: 8 }}>
          <input
            className="input"
            style={{ flex: 1 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Channel URL, @handle, UC ID, or search name..."
          />
          <button type="submit" className="btn btn-primary" disabled={searching}>
            {searching ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
            Lookup
          </button>
        </form>

        {error && (
          <div className="error-banner" style={{ marginTop: 10 }}>
            {error}
          </div>
        )}

        {results.length > 0 && (
          <div className="row-list" style={{ marginTop: 12 }}>
            {results.map((ch) => {
              const exists = existingIds.has(ch.channelId);
              return (
                <div key={ch.channelId} className="list-row">
                  <button
                    type="button"
                    onClick={() => onOpenChannelDetails(ch.channelId, ch.name)}
                    style={{ display: "flex", alignItems: "center", gap: 10, textAlign: "left" }}
                  >
                    <ChannelAvatar src={ch.thumbnailUrl} name={ch.name} />
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 500 }}>{ch.name}</div>
                      <div className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                        {ch.handle || ch.channelId}
                      </div>
                    </div>
                  </button>
                  <button
                    className={`btn btn-sm ${exists ? "" : "btn-primary"}`}
                    disabled={exists}
                    onClick={() => handleAddChannel(ch)}
                  >
                    <Plus size={13} /> {exists ? "Added" : "Queue Channel"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {pendingChannels.length > 0 && (
        <div className="panel">
          <div className="panel-title">Cooling-Off Pending ({pendingChannels.length})</div>
          <div className="row-list">
            {pendingChannels.map((ch) => (
              <div key={ch.channelId} className="list-row">
                <button
                  type="button"
                  onClick={() => onOpenChannelDetails(ch.channelId, ch.name)}
                  style={{ display: "flex", alignItems: "center", gap: 10, textAlign: "left" }}
                >
                  <ChannelAvatar src={ch.thumbnailUrl} name={ch.name} />
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 500 }}>{ch.name}</div>
                    <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      {ch.handle || ch.channelId}
                    </div>
                  </div>
                </button>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <CategorySelect
                    categories={categories}
                    value={ch.categoryId ?? null}
                    enabled={categorisationEnabled}
                    onChange={async (categoryId) => {
                      await bridge.assignChannelCategory(ch.channelId, categoryId);
                      await onChannelsChanged();
                    }}
                  />
                  <span className="pending-pill mono">
                    <Clock size={12} /> {formatCountdown(ch.activatesAt - now)}
                  </span>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => handleRemoveChannel(ch.channelId)}
                    title="Cancel Pending Channel"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-title">Active Channels ({activeChannels.length})</div>
        {activeChannels.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
            No active channels yet. Add a channel above to populate your feed.
          </div>
        ) : (
          <div className="row-list">
            {activeChannels.map((ch) => (
              <div key={ch.channelId} className="list-row">
                <button
                  type="button"
                  onClick={() => onOpenChannelDetails(ch.channelId, ch.name)}
                  style={{ display: "flex", alignItems: "center", gap: 10, textAlign: "left", flex: 1, minWidth: 0 }}
                >
                  <ChannelAvatar src={ch.thumbnailUrl} name={ch.name} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 500 }}>{ch.name}</div>
                    <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      {ch.handle || ch.channelId}
                    </div>
                  </div>
                </button>
                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <CategorySelect
                    categories={categories}
                    value={ch.categoryId ?? null}
                    enabled={categorisationEnabled}
                    onChange={async (categoryId) => {
                      await bridge.assignChannelCategory(ch.channelId, categoryId);
                      await onChannelsChanged();
                    }}
                  />
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => onOpenChannelDetails(ch.channelId, ch.name)}
                    title="Open Channel"
                  >
                    <ExternalLink size={13} />
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => handleRemoveChannel(ch.channelId)}
                    title="Unsubscribe"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
