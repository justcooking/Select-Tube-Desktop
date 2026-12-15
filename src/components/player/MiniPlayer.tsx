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
    <div className="mini-capsule">
      <div className="mini-capsule-main">
        <img src={thumbnailUrl} alt={title} className="mini-thumb" onClick={onExpand} />
        <div className="mini-meta" onClick={onExpand}>
          <div className="mini-title">{title}</div>
          <div className="mini-channel">{channelName}</div>
        </div>
        <button className="ctrl-btn" onClick={onTogglePlay} title={isPlaying ? "Pause" : "Play"}>
          {isPlaying ? <Pause size={16} /> : <Play size={16} />}
        </button>
        {hasNext && onPlayNext && (
          <button className="ctrl-btn" onClick={onPlayNext} title="Play Next">
            <SkipForward size={15} />
          </button>
        )}
        <button className="ctrl-btn" onClick={onExpand} title="Expand Player">
          <Maximize2 size={14} />
        </button>
        <button className="ctrl-btn" onClick={onClose} title="Close Player">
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
