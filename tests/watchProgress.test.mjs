import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/watchProgress.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2020 },
});
const { calculateWatchProgress, WATCHED_THRESHOLD } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("WATCHED_THRESHOLD is 0.90", () => {
  assert.equal(WATCHED_THRESHOLD, 0.9);
});

test("zero or invalid duration returns safe empty progress", () => {
  for (const [pos, dur] of [
    [0, 0],
    [10_000, 0],
    [10_000, -500],
    [-1_000, 60_000],
    [NaN, 60_000],
    [10_000, NaN],
  ]) {
    const p = calculateWatchProgress(pos, dur);
    assert.deepEqual(p, {
      fraction: 0,
      percent: 0,
      isWatched: false,
      resumePositionMs: 0,
      resumeSeconds: 0,
    });
  }
});

test("partial watch progress preserves resume position", () => {
  const p = calculateWatchProgress(45_500, 100_000);
  assert.equal(p.fraction, 0.455);
  assert.ok(Math.abs(p.percent - 45.5) < 0.001);
  assert.equal(p.isWatched, false);
  assert.equal(p.resumePositionMs, 45_500);
  assert.equal(p.resumeSeconds, 45);
});

test("videos at or above 90% are marked watched and restart at 0", () => {
  const exact = calculateWatchProgress(90_000, 100_000);
  assert.equal(exact.isWatched, true);
  assert.equal(exact.fraction, 0.9);
  assert.equal(exact.percent, 100);
  assert.equal(exact.resumePositionMs, 0);
  assert.equal(exact.resumeSeconds, 0);

  const over = calculateWatchProgress(120_000, 100_000);
  assert.equal(over.isWatched, true);
  assert.equal(over.fraction, 1);
  assert.equal(over.percent, 100);
  assert.equal(over.resumePositionMs, 0);
  assert.equal(over.resumeSeconds, 0);
});
