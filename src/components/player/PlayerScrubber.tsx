import React, { useMemo, useRef, useState } from "react";
import type { VideoChapter } from "../../types";
import { formatPlayerTime } from "../../lib/format";

interface PlayerScrubberProps {
  currentTime: number;
  duration: number;
  bufferedTime: number;
  chapters: VideoChapter[];
  onSeek: (seconds: number) => void;
}

interface Segment {
  start: number;
  end: number;
  title?: string;
}

export const PlayerScrubber: React.FC<PlayerScrubberProps> = ({
  currentTime,
  duration,
  bufferedTime,
  chapters,
  onSeek,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dragTime, setDragTime] = useState<number | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{ pct: number; time: number; title?: string } | null>(
    null
  );

  const safeDuration = duration > 0 ? duration : 0;

  const segments = useMemo<Segment[]>(() => {
    if (safeDuration <= 0) return [{ start: 0, end: 1 }];
    if (!chapters || chapters.length <= 1) {
      return [{ start: 0, end: safeDuration, title: chapters[0]?.title }];
    }
    const sorted = [...chapters]
      .filter((c) => c.startSeconds < safeDuration)
      .sort((a, b) => a.startSeconds - b.startSeconds);

    const out: Segment[] = [];
    if (sorted.length > 0 && sorted[0].startSeconds > 1) {
      out.push({ start: 0, end: sorted[0].startSeconds });
    }
    for (let i = 0; i < sorted.length; i++) {
      const start = Math.max(0, sorted[i].startSeconds);
      const nextStart = i + 1 < sorted.length ? sorted[i + 1].startSeconds : safeDuration;
      const end = Math.min(safeDuration, Math.max(start + 0.1, nextStart));
      out.push({ start, end, title: sorted[i].title });
    }
    return out.length > 0 ? out : [{ start: 0, end: safeDuration }];
  }, [chapters, safeDuration]);

  const computeFromClientX = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || safeDuration <= 0) {
      return { pct: 0, time: 0, title: undefined as string | undefined };
    }
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const time = ratio * safeDuration;
    const match = segments.find((s) => time >= s.start && time <= s.end);
    return { pct: ratio * 100, time, title: match?.title };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (safeDuration <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    const info = computeFromClientX(e.clientX);
    setDragTime(info.time);
    setHoverInfo(info);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (safeDuration <= 0) return;
    const info = computeFromClientX(e.clientX);
    setHoverInfo(info);
    if (dragging) {
      setDragTime(info.time);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const info = computeFromClientX(e.clientX);
    setDragging(false);
    setDragTime(null);
    onSeek(info.time);
  };

  const displayedTime = dragging && dragTime !== null ? dragTime : currentTime;
  const thumbPct =
    safeDuration > 0 ? Math.min(100, Math.max(0, (displayedTime / safeDuration) * 100)) : 0;

  return (
    <div
      ref={trackRef}
      role="slider"
      aria-label="Seek playback position"
      aria-valuemin={0}
      aria-valuemax={Math.floor(safeDuration)}
      aria-valuenow={Math.floor(displayedTime)}
      className={`scrubber-outer ${dragging ? "dragging" : ""}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={() => {
        if (!dragging) setHoverInfo(null);
      }}
    >
      {hoverInfo && safeDuration > 0 && (
        <div
          className="scrubber-tooltip"
          style={{ left: `${Math.min(92, Math.max(8, hoverInfo.pct))}%` }}
        >
          {hoverInfo.title && (
            <span style={{ color: "#a1a1aa", fontSize: 11 }}>{hoverInfo.title}</span>
          )}
          <span className="mono">{formatPlayerTime(hoverInfo.time)}</span>
        </div>
      )}

      <div className="scrubber-segments">
        {segments.map((seg, idx) => {
          const span = Math.max(0.01, seg.end - seg.start);
          const widthPct = safeDuration > 0 ? (span / safeDuration) * 100 : 100;
          const fillRatio = Math.min(1, Math.max(0, (displayedTime - seg.start) / span));
          const bufRatio = Math.min(1, Math.max(0, (bufferedTime - seg.start) / span));
          return (
            <div key={idx} className="scrubber-seg" style={{ width: `${widthPct}%` }}>
              <div
                className="scrubber-seg-buf"
                style={{ transform: `scaleX(${bufRatio})` }}
              />
              <div
                className="scrubber-seg-fill"
                style={{ transform: `scaleX(${fillRatio})` }}
              />
            </div>
          );
        })}
      </div>

      <div className="scrubber-thumb" style={{ left: `${thumbPct}%` }} />
    </div>
  );
};
