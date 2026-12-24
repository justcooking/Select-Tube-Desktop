import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const errorsSource = await readFile(new URL("../src/lib/errors.ts", import.meta.url), "utf8");
const errorsJs = ts.transpileModule(errorsSource, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2020 },
}).outputText;
const errorsUrl = `data:text/javascript;base64,${Buffer.from(errorsJs).toString("base64")}`;

const source = await readFile(new URL("../src/lib/feedPaginator.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2020 },
});
const patchedOutput = outputText.replace('"./errors"', JSON.stringify(errorsUrl));
const {
  FeedPaginator,
  antiClump,
  parseUploadTimestamp,
  MAX_LATEST_PER_CHANNEL,
} = await import(
  `data:text/javascript;base64,${Buffer.from(patchedOutput).toString("base64")}`
);

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

function makeRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeVideo(videoId, channelId, minutesAgo, extra = {}) {
  return {
    videoId,
    title: `Video ${videoId}`,
    channelId,
    channelName: `Name ${channelId}`,
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    publishedAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
    textualDate: null,
    durationSeconds: 600,
    isShort: false,
    isLive: false,
    ...extra,
  };
}

test("parseUploadTimestamp parses ISO and relative textual dates", () => {
  const iso = new Date(NOW - 3_600_000).toISOString();
  assert.equal(parseUploadTimestamp(iso, null, NOW), NOW - 3_600_000);
  assert.equal(parseUploadTimestamp("", "2 hours ago", NOW), NOW - 2 * 3_600_000);
  assert.equal(parseUploadTimestamp("", "Streamed 3 days ago", NOW), NOW - 3 * 86_400_000);
  assert.equal(parseUploadTimestamp("", "just now", NOW), NOW);
  assert.equal(parseUploadTimestamp("", "", NOW), 0);
});

test("antiClump avoids consecutive same-channel items and respects anchor", () => {
  const items = [
    makeVideo("a1", "A", 1),
    makeVideo("a2", "A", 2),
    makeVideo("b1", "B", 3),
    makeVideo("b2", "B", 4),
  ];
  const out = antiClump(items, "A");
  assert.equal(out[0].channelId, "B");
  for (let i = 1; i < out.length; i++) {
    assert.notEqual(out[i].channelId, out[i - 1].channelId);
  }
});

test("priority latest caps at 2 per channel, sorts newest-first, and stamps canonical channelId", async () => {
  const channels = [
    { channelId: "UC_A", name: "Channel A" },
    { channelId: "UC_B", name: "Channel B" },
  ];
  const paginator = new FeedPaginator({
    rng: makeRng(1),
    now: () => NOW,
    fetchPage: async (channelId) => {
      if (channelId === "UC_A") {
        return {
          videos: [
            makeVideo("a1", "WRONG_ID", 1),
            makeVideo("a2", "WRONG_ID", 2),
            makeVideo("a3", "WRONG_ID", 3),
            makeVideo("a4", "WRONG_ID", 4),
            makeVideo("live_a", "UC_A", 0, { isLive: true }),
            makeVideo("short_a", "UC_A", 0, { isShort: true }),
          ],
          playlists: [],
          nextCursor: null,
        };
      }
      return {
        videos: [
          makeVideo("b1", "UC_B", 5),
          makeVideo("b2", "UC_B", 6),
        ],
        playlists: [],
        nextCursor: null,
      };
    },
  });

  const session = paginator.reset(channels, true);
  const res = await paginator.loadInitial(session);
  assert.equal(res.stale, false);
  // First 4 are Priority Latest (a1, a2, b1, b2 — max 2 per channel); a3/a4 are topped up from tail
  assert.deepEqual(
    res.items.slice(0, 4).map((v) => v.videoId),
    ["a1", "a2", "b1", "b2"]
  );
  // Live and Shorts filtered out
  assert.equal(res.items.some((v) => v.videoId === "live_a" || v.videoId === "short_a"), false);
  // Canonical DB channelId stamped
  for (const v of res.items) {
    assert.ok(v.channelId === "UC_A" || v.channelId === "UC_B");
  }
  assert.equal(MAX_LATEST_PER_CHANNEL, 2);
});

test("zero duplicates across priority, tail, and deep waves + per-channel errors", async () => {
  const channels = Array.from({ length: 16 }, (_, i) => ({
    channelId: `UC_${i}`,
    name: `Ch ${i}`,
  }));

  const paginator = new FeedPaginator({
    rng: makeRng(7),
    now: () => NOW,
    fetchPage: async (channelId, cursor) => {
      if (channelId === "UC_15") {
        throw new Error("Network timeout");
      }
      const pageNum = cursor ? Number(cursor) : 1;
      const videos = Array.from({ length: 4 }, (_, j) =>
        makeVideo(`${channelId}_p${pageNum}_${j}`, channelId, pageNum * 10 + j)
      );
      // Include a deliberate duplicate across page 1 and page 2
      if (pageNum === 2) {
        videos.push(makeVideo(`${channelId}_p1_0`, channelId, 999));
      }
      return {
        videos,
        playlists: [],
        nextCursor: pageNum < 2 ? "2" : null,
      };
    },
  });

  const session = paginator.reset(channels, true);
  const allIds = [];

  const first = await paginator.loadInitial(session);
  assert.equal(first.stale, false);
  assert.equal(first.errors.length, 1);
  assert.equal(first.errors[0].channelId, "UC_15");
  allIds.push(...first.items.map((v) => v.videoId));

  let hasMore = first.hasMore;
  let guard = 0;
  while (hasMore && guard < 30) {
    const next = await paginator.loadMore(session);
    assert.equal(next.stale, false);
    allIds.push(...next.items.map((v) => v.videoId));
    hasMore = next.hasMore;
    guard += 1;
  }

  assert.equal(hasMore, false);
  assert.equal(new Set(allIds).size, allIds.length, "Expected zero duplicate video IDs");
  assert.equal(allIds.length, 15 * 8);
});

test("reset randomizes channel rotation order and cancels stale in-flight wave", async () => {
  const channels = Array.from({ length: 8 }, (_, i) => ({
    channelId: `UC_${i}`,
    name: `Ch ${i}`,
  }));

  let releaseWave;
  const waveGate = new Promise((r) => {
    releaseWave = r;
  });
  const paginator = new FeedPaginator({
    rng: makeRng(123),
    now: () => NOW,
    fetchPage: async (channelId) => {
      await waveGate;
      return { videos: [makeVideo(`${channelId}_1`, channelId, 5)], playlists: [], nextCursor: null };
    },
  });

  const s1 = paginator.reset(channels, true);
  const order1 = paginator.getRotationOrder();
  const pendingWave = paginator.loadInitial(s1);

  const s2 = paginator.reset(channels, true);
  const order2 = paginator.getRotationOrder();
  assert.notEqual(s1, s2);
  assert.notDeepEqual(order1, order2, "Expected shuffled rotation order to change across resets");

  releaseWave();
  const staleResult = await pendingWave;
  assert.equal(staleResult.stale, true);
  assert.deepEqual(staleResult.items, []);
});
