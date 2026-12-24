import type { ChannelTabPage, VideoFeedItem } from "../types";
import { translateError } from "./errors";

export const MAX_LATEST_PER_CHANNEL = 2;
export const INITIAL_BATCH_SIZE = 25;
export const DEEP_BATCH_SIZE = 25;
export const INITIAL_CONCURRENCY = 5;
export const DEEP_CONCURRENCY = 3;

export interface FeedChannelRef {
  channelId: string;
  name: string;
}

export interface ChannelFetchError {
  channelId: string;
  channelName: string;
  message: string;
}

export interface FeedBatchResult {
  stale: boolean;
  items: VideoFeedItem[];
  hasMore: boolean;
  errors: ChannelFetchError[];
}

export type FetchChannelTabFn = (
  channelId: string,
  cursor: string | null
) => Promise<ChannelTabPage>;

export interface FeedPaginatorOptions {
  fetchPage: FetchChannelTabFn;
  rng?: () => number;
  now?: () => number;
}

interface ChannelState {
  channel: FeedChannelRef;
  nextCursor: string | null;
  exhausted: boolean;
}

const UNIT_MS: Record<string, number> = {
  second: 1000,
  sec: 1000,
  minute: 60 * 1000,
  min: 60 * 1000,
  hour: 60 * 60 * 1000,
  hr: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  wk: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
  mo: 30 * 24 * 60 * 60 * 1000,
  year: 365 * 24 * 60 * 60 * 1000,
  yr: 365 * 24 * 60 * 60 * 1000,
};

/**
 * Parses an ISO publishedAt date, falling back to relative textual dates
 * such as "2 hours ago", "Streamed 3 days ago", or "just now".
 */
export function parseUploadTimestamp(
  publishedAt?: string | null,
  textualDate?: string | null,
  nowMs: number = Date.now()
): number {
  if (publishedAt) {
    const parsed = Date.parse(publishedAt);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  if (textualDate) {
    const normalized = textualDate.trim().toLowerCase();
    if (!normalized) return 0;
    if (normalized.includes("just now") || normalized.includes("moments ago")) {
      return nowMs;
    }
    const match = normalized.match(
      /(\d+)\s+(second|sec|minute|min|hour|hr|day|week|wk|month|mo|year|yr)s?\s+ago/
    );
    if (match) {
      const value = Number(match[1]);
      const unit = UNIT_MS[match[2]];
      if (Number.isFinite(value) && unit) {
        return Math.max(0, nowMs - value * unit);
      }
    }
  }

  return 0;
}

export function shuffleCopy<T>(items: T[], rng: () => number = Math.random): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/**
 * Reorders items so consecutive videos from the same channel are avoided
 * whenever another channel is available, continuing from `initialLastChannelId`.
 */
export function antiClump(
  items: VideoFeedItem[],
  initialLastChannelId?: string | null
): VideoFeedItem[] {
  const remaining = items.slice();
  const result: VideoFeedItem[] = [];
  let lastChannelId = (initialLastChannelId ?? "").trim();

  while (remaining.length > 0) {
    let pickIdx = remaining.findIndex(
      (item) => item.channelId.trim() !== lastChannelId
    );
    if (pickIdx === -1) {
      pickIdx = 0;
    }
    const [picked] = remaining.splice(pickIdx, 1);
    result.push(picked);
    lastChannelId = picked.channelId.trim();
  }

  return result;
}

export function stampChannelVideo(
  raw: VideoFeedItem,
  channel: FeedChannelRef
): VideoFeedItem {
  const canonicalId = channel.channelId.trim();
  return {
    ...raw,
    channelId: canonicalId,
    channelName: raw.channelName?.trim() || channel.name,
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx]);
    }
  });

  await Promise.all(workers);
  return results;
}

export class FeedPaginator {
  private readonly fetchPage: FetchChannelTabFn;
  private readonly rng: () => number;
  private readonly now: () => number;

  private generation = 0;
  private hideShorts = true;
  private channelStates: ChannelState[] = [];
  private rotationIdx = 0;
  private seenVideoIds = new Set<string>();
  private buffer: VideoFeedItem[] = [];
  private lastEmittedChannelId: string | null = null;
  private initialLoaded = false;

  constructor(options: FeedPaginatorOptions) {
    this.fetchPage = options.fetchPage;
    this.rng = options.rng ?? Math.random;
    this.now = options.now ?? Date.now;
  }

  /**
   * Cancels any in-flight wave and prepares a fresh session with shuffled
   * channel rotation order for the given visible active channels.
   */
  reset(channels: FeedChannelRef[], hideShorts: boolean): number {
    this.generation += 1;
    this.hideShorts = hideShorts;
    const unique: FeedChannelRef[] = [];
    const seenIds = new Set<string>();
    for (const ch of channels) {
      const id = ch.channelId.trim();
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      unique.push({ channelId: id, name: ch.name });
    }
    this.channelStates = shuffleCopy(unique, this.rng).map((channel) => ({
      channel,
      nextCursor: null,
      exhausted: false,
    }));
    this.rotationIdx = 0;
    this.seenVideoIds.clear();
    this.buffer = [];
    this.lastEmittedChannelId = null;
    this.initialLoaded = false;
    return this.generation;
  }

  get hasMore(): boolean {
    return (
      this.buffer.length > 0 ||
      this.channelStates.some((state) => !state.exhausted)
    );
  }

  getRotationOrder(): string[] {
    return this.channelStates.map((state) => state.channel.channelId);
  }

  /**
   * Stage 1: fetch page 1 from ALL visible active channels (concurrency 5),
   * split into Priority Latest (newest-first, max 2/channel, up to 25) and
   * Shuffled Tail (anti-clumped into buffer), and emit the initial batch.
   */
  async loadInitial(sessionId: number): Promise<FeedBatchResult> {
    if (sessionId !== this.generation) {
      return { stale: true, items: [], hasMore: this.hasMore, errors: [] };
    }
    if (this.channelStates.length === 0) {
      this.initialLoaded = true;
      return { stale: false, items: [], hasMore: false, errors: [] };
    }

    const statesSnapshot = this.channelStates.slice();
    const errors: ChannelFetchError[] = [];

    const outcomes = await mapWithConcurrency(
      statesSnapshot,
      INITIAL_CONCURRENCY,
      async (state) => {
        try {
          const page = await this.fetchPage(state.channel.channelId, null);
          return { state, page, error: null as string | null };
        } catch (err) {
          return {
            state,
            page: null as ChannelTabPage | null,
            error: translateError(err, "channel").message,
          };
        }
      }
    );

    if (sessionId !== this.generation) {
      return { stale: true, items: [], hasMore: this.hasMore, errors: [] };
    }

    const nowMs = this.now();
    const candidates: Array<{ item: VideoFeedItem; ts: number }> = [];

    for (const outcome of outcomes) {
      if (outcome.error !== null || !outcome.page) {
        outcome.state.nextCursor = null;
        outcome.state.exhausted = true;
        errors.push({
          channelId: outcome.state.channel.channelId,
          channelName: outcome.state.channel.name,
          message: outcome.error || "Failed to load channel videos",
        });
        continue;
      }

      const cursor = outcome.page.nextCursor ?? null;
      outcome.state.nextCursor = cursor;
      outcome.state.exhausted = !cursor;

      for (const raw of outcome.page.videos) {
        if (!raw.videoId) continue;
        if (raw.isLive) continue;
        if (this.hideShorts && raw.isShort) continue;
        if (this.seenVideoIds.has(raw.videoId)) continue;
        this.seenVideoIds.add(raw.videoId);

        const stamped = stampChannelVideo(raw, outcome.state.channel);
        const ts = parseUploadTimestamp(
          stamped.publishedAt,
          stamped.textualDate,
          nowMs
        );
        candidates.push({ item: stamped, ts });
      }
    }

    candidates.sort((a, b) => b.ts - a.ts);

    const priority: VideoFeedItem[] = [];
    const leftover: VideoFeedItem[] = [];
    const perChannelCount = new Map<string, number>();

    for (const { item } of candidates) {
      const chId = item.channelId;
      const count = perChannelCount.get(chId) ?? 0;
      if (priority.length < INITIAL_BATCH_SIZE && count < MAX_LATEST_PER_CHANNEL) {
        priority.push(item);
        perChannelCount.set(chId, count + 1);
      } else {
        leftover.push(item);
      }
    }

    const lastPriorityCh =
      priority.length > 0 ? priority[priority.length - 1].channelId : null;
    const shuffledTail = antiClump(
      shuffleCopy(leftover, this.rng),
      lastPriorityCh
    );
    this.buffer.push(...shuffledTail);

    // Top up to INITIAL_BATCH_SIZE from buffer if Priority Latest had fewer
    const needed = Math.max(0, INITIAL_BATCH_SIZE - priority.length);
    const initialBatch =
      needed > 0
        ? [...priority, ...this.buffer.splice(0, needed)]
        : priority;

    if (initialBatch.length > 0) {
      this.lastEmittedChannelId =
        initialBatch[initialBatch.length - 1].channelId;
    }
    this.initialLoaded = true;

    return {
      stale: false,
      items: initialBatch,
      hasMore: this.hasMore,
      errors,
    };
  }

  /**
   * Stage 2: drain up to 25 items from buffer first; if empty (or still short),
   * fetch nextCursor from up to 3 non-exhausted channels concurrently, shuffle,
   * anti-clump, deduplicate, and return the next batch.
   */
  async loadMore(sessionId: number): Promise<FeedBatchResult> {
    if (sessionId !== this.generation) {
      return { stale: true, items: [], hasMore: this.hasMore, errors: [] };
    }
    if (!this.initialLoaded) {
      return this.loadInitial(sessionId);
    }

    const errors: ChannelFetchError[] = [];

    if (this.buffer.length >= DEEP_BATCH_SIZE) {
      const batch = this.buffer.splice(0, DEEP_BATCH_SIZE);
      if (batch.length > 0) {
        this.lastEmittedChannelId = batch[batch.length - 1].channelId;
      }
      return {
        stale: false,
        items: batch,
        hasMore: this.hasMore,
        errors,
      };
    }

    const pickedStates = this.pickNextChannels(DEEP_CONCURRENCY);
    if (pickedStates.length > 0) {
      const outcomes = await mapWithConcurrency(
        pickedStates,
        DEEP_CONCURRENCY,
        async (state) => {
          try {
            const page = await this.fetchPage(
              state.channel.channelId,
              state.nextCursor
            );
            return { state, page, error: null as string | null };
          } catch (err) {
            return {
              state,
              page: null as ChannelTabPage | null,
              error: translateError(err, "channel").message,
            };
          }
        }
      );

      if (sessionId !== this.generation) {
        return { stale: true, items: [], hasMore: this.hasMore, errors: [] };
      }

      const fresh: VideoFeedItem[] = [];
      for (const outcome of outcomes) {
        if (outcome.error !== null || !outcome.page) {
          outcome.state.nextCursor = null;
          outcome.state.exhausted = true;
          errors.push({
            channelId: outcome.state.channel.channelId,
            channelName: outcome.state.channel.name,
            message: outcome.error || "Failed to load more channel videos",
          });
          continue;
        }

        const cursor = outcome.page.nextCursor ?? null;
        outcome.state.nextCursor = cursor;
        outcome.state.exhausted = !cursor;

        for (const raw of outcome.page.videos) {
          if (!raw.videoId) continue;
          if (raw.isLive) continue;
          if (this.hideShorts && raw.isShort) continue;
          if (this.seenVideoIds.has(raw.videoId)) continue;
          this.seenVideoIds.add(raw.videoId);
          fresh.push(stampChannelVideo(raw, outcome.state.channel));
        }
      }

      const anchor =
        this.buffer.length > 0
          ? this.buffer[this.buffer.length - 1].channelId
          : this.lastEmittedChannelId;
      const mixed = antiClump(shuffleCopy(fresh, this.rng), anchor);
      this.buffer.push(...mixed);
    }

    const batch = this.buffer.splice(0, DEEP_BATCH_SIZE);
    if (batch.length > 0) {
      this.lastEmittedChannelId = batch[batch.length - 1].channelId;
    }

    return {
      stale: false,
      items: batch,
      hasMore: this.hasMore,
      errors,
    };
  }

  private pickNextChannels(limit: number): ChannelState[] {
    const picked: ChannelState[] = [];
    const total = this.channelStates.length;
    if (total === 0) return picked;

    let scanned = 0;
    while (picked.length < limit && scanned < total) {
      const idx = this.rotationIdx % total;
      this.rotationIdx = (idx + 1) % total;
      scanned += 1;
      const state = this.channelStates[idx];
      if (!state.exhausted && state.nextCursor) {
        picked.push(state);
      }
    }
    return picked;
  }
}
