import React from "react";
import type { WatchProgress } from "../lib/watchProgress";

interface VideoThumbnailOverlayProps {
  progress: WatchProgress;
}

export const VideoThumbnailOverlay: React.FC<VideoThumbnailOverlayProps> = ({
  progress,
}) => {
  if (progress.fraction <= 0) return null;

  return (
    <>
      {progress.isWatched && (
        <span className="thumb-watched-badge mono">WATCHED</span>
      )}
      <div className="thumb-progress">
        <div
          className="thumb-progress-fill"
          style={{ width: `${progress.isWatched ? 100 : progress.percent}%` }}
        />
      </div>
    </>
  );
};
