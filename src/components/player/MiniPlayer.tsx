import React from "react";
import { Maximize2, Pause, Play, SkipForward, X } from "lucide-react";

interface MiniPlayerProps {
  title: string;
  channelName: string;
  thumbnailUrl: string;
  isPlaying: boolean;
  progressRatio: number;
  hasNext?: boolean;
  onTogglePlay: () => void;
  onPlayNext?: () => void;
  onExpand: () => void;
  onClose: () => void;
}

export const MiniPlayer: React.FC<MiniPlayerProps> = ({
  title,
  channelName,
  thumbnailUrl,
  isPlaying,
  progressRatio,
  hasNext = false,
  onTogglePlay,
  onPlayNext,
  onExpand,
  onClose,
}) => {
  return (
    <div className="mini-capsule" role="region" aria-label="Mini player">
      <div className="mini-capsule-main">
        <img
          src={thumbnailUrl}
          alt={title}
          className="mini-thumb"
          onClick={onExpand}
        />
        <div
          className="mini-meta"
          role="button"
          tabIndex={0}
          onClick={onExpand}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onExpand();
            }
          }}
        >
          <div className="mini-title">{title}</div>
          <div className="mini-channel">{channelName}</div>
        </div>
        <button
          type="button"
          className="ctrl-btn"
          onClick={onTogglePlay}
          title={isPlaying ? "Pause" : "Play"}
          aria-label={isPlaying ? "Pause" : "Play"}
        >
          {isPlaying ? <Pause size={16} /> : <Play size={16} />}
        </button>
        {hasNext && onPlayNext && (
          <button
            type="button"
            className="ctrl-btn"
            onClick={onPlayNext}
            title="Play Next"
            aria-label="Play Next"
          >
            <SkipForward size={15} />
          </button>
        )}
        <button
          type="button"
          className="ctrl-btn"
          onClick={onExpand}
          title="Expand Player"
          aria-label="Expand Player"
        >
          <Maximize2 size={14} />
        </button>
        <button
          type="button"
          className="ctrl-btn"
          onClick={onClose}
          title="Close Player"
          aria-label="Close Player"
        >
          <X size={15} />
        </button>
      </div>
      <div className="mini-progress">
        <div
          className="mini-progress-fill"
          style={{ width: `${Math.min(100, Math.max(0, progressRatio * 100))}%` }}
        />
      </div>
    </div>
  );
};
