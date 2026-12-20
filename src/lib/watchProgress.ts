export const WATCHED_THRESHOLD = 0.9;

export interface WatchProgress {
  /** Progress fraction clamped to [0, 1]. */
  fraction: number;
  /** Progress percentage clamped to [0, 100]. */
  percent: number;
  /** True when the user has watched >= 90% of the video. */
  isWatched: boolean;
  /** Resume offset in milliseconds (0 when completed/watched). */
  resumePositionMs: number;
  /** Resume offset in whole seconds (0 when completed/watched). */
  resumeSeconds: number;
}

export function calculateWatchProgress(
  positionMs: number,
  durationMs: number
): WatchProgress {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || !Number.isFinite(positionMs) || positionMs <= 0) {
    return {
      fraction: 0,
      percent: 0,
      isWatched: false,
      resumePositionMs: 0,
      resumeSeconds: 0,
    };
  }

  const fraction = Math.max(0, Math.min(1, positionMs / durationMs));
  const isWatched = fraction >= WATCHED_THRESHOLD;
  const resumePositionMs = isWatched ? 0 : Math.max(0, positionMs);

  return {
    fraction,
    percent: isWatched ? 100 : fraction * 100,
    isWatched,
    resumePositionMs,
    resumeSeconds: Math.floor(resumePositionMs / 1000),
  };
}
