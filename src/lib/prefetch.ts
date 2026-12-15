import { bridge } from "./bridge";

const HOVER_DELAY_MS = 150;
const PREFETCH_COOLDOWN_MS = 5 * 60 * 1000;

const prefetchedAt = new Map<string, number>();
let hoverTimer: number | null = null;

/**
 * Debounced hover prefetch: if the user rests on a video card for 150ms,
 * warm the Rust stream_cache in the background (deduplicated per video).
 */
export function scheduleVideoPrefetch(videoId: string): void {
  cancelScheduledPrefetch();
  if (!videoId) return;
  const last = prefetchedAt.get(videoId);
  if (last && Date.now() - last < PREFETCH_COOLDOWN_MS) {
    return;
  }
  hoverTimer = window.setTimeout(() => {
    hoverTimer = null;
    prefetchedAt.set(videoId, Date.now());
    void bridge.prefetchVideoStream(videoId);
  }, HOVER_DELAY_MS);
}

export function cancelScheduledPrefetch(): void {
  if (hoverTimer !== null) {
    window.clearTimeout(hoverTimer);
    hoverTimer = null;
  }
}
