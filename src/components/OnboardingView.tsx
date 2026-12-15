import React, { useEffect, useState } from "react";
import { ArrowRight, Check, Loader2, Plus, Search, ShieldCheck, Trash2 } from "lucide-react";
import type { Channel, ResolvedChannel } from "../types";
import { bridge } from "../lib/bridge";
import { BrandLogo } from "./BrandLogo";

interface OnboardingViewProps {
  channels: Channel[];
  onChannelsChanged: () => Promise<void>;
  onComplete: () => Promise<void>;
}

const OnboardingAvatar: React.FC<{ src?: string | null; name: string }> = ({ src, name }) => {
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

export const OnboardingView: React.FC<OnboardingViewProps> = ({
  channels,
  onChannelsChanged,
  onComplete,
}) => {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<ResolvedChannel[]>([]);
  const [error, setError] = useState<string | null>(null);

  const handleResolveOrSearch = async (e: React.FormEvent) => {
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
          setError("No channels found. Try pasting a YouTube channel URL or @handle.");
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const handleAddImmediate = async (ch: ResolvedChannel) => {
    await bridge.addChannel({
      channelId: ch.channelId,
      name: ch.name,
      handle: ch.handle ?? null,
      thumbnailUrl: ch.thumbnailUrl ?? null,
      immediate: true,
    });
    await onChannelsChanged();
  };

  const handleRemove = async (channelId: string) => {
    await bridge.removeChannel(channelId);
    await onChannelsChanged();
  };

  const addedIds = new Set(channels.map((c) => c.channelId));

  return (
    <div className="onboarding-wrap">
      <div className="onboarding-card">
        <div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              marginBottom: 12,
            }}
          >
            <BrandLogo size={32} />
            <div
              style={{
                fontSize: 11,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: "var(--text-secondary)",
              }}
            >
              Initial Setup Batch
            </div>
          </div>
          <h1 className="page-title" style={{ fontSize: 24 }}>
            Only the channels you chose.
          </h1>
          <p className="page-subtitle" style={{ marginTop: 6, fontSize: 13 }}>
            Add your initial curated channels now—they activate immediately. Any channel you add
            after setup enters a <strong>2-hour cooling-off lock</strong> to prevent impulse
            subscriptions.
          </p>
        </div>

        <form onSubmit={handleResolveOrSearch} style={{ display: "flex", gap: 8 }}>
          <input
            className="input"
            style={{ flex: 1 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Paste channel URL, @handle (e.g. @3blue1brown), or search..."
          />
          <button type="submit" className="btn btn-primary" disabled={searching}>
            {searching ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
            Find
          </button>
        </form>

        {error && <div className="error-banner">{error}</div>}

        {results.length > 0 && (
          <div className="row-list" style={{ maxHeight: 200, overflowY: "auto" }}>
            {results.map((ch) => {
              const added = addedIds.has(ch.channelId);
              return (
                <div key={ch.channelId} className="list-row">
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <OnboardingAvatar src={ch.thumbnailUrl} name={ch.name} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>{ch.name}</div>
                      <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                        {ch.handle || ch.channelId}
                      </div>
                    </div>
                  </div>
                  <button
                    className={`btn btn-sm ${added ? "" : "btn-primary"}`}
                    disabled={added}
                    onClick={() => handleAddImmediate(ch)}
                  >
                    {added ? (
                      <>
                        <Check size={13} /> Added
                      </>
                    ) : (
                      <>
                        <Plus size={13} /> Add
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div>
          <div className="panel-title">Selected Channels ({channels.length})</div>
          {channels.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
              No channels added yet. You can also skip and add channels later.
            </div>
          ) : (
            <div className="row-list" style={{ maxHeight: 170, overflowY: "auto" }}>
              {channels.map((ch) => (
                <div key={ch.channelId} className="list-row">
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <OnboardingAvatar src={ch.thumbnailUrl} name={ch.name} />
                    <span style={{ fontSize: 13, fontWeight: 500 }}>{ch.name}</span>
                  </div>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => handleRemove(ch.channelId)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            paddingTop: 10,
            borderTop: "1px solid var(--hairline)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-secondary)" }}>
            <ShieldCheck size={14} /> 100% private & local · No account required
          </div>
          <button className="btn btn-primary" onClick={onComplete}>
            Enter SelectTube <ArrowRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
};
