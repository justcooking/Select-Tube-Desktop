import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/categoryFilter.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2020 },
});
const categoryFilter = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

const channel = (channelId, activatesAt, categoryId = null) => ({
  channelId,
  name: channelId,
  addedAt: 0,
  activatesAt,
  categoryId,
});

const category = (id, name, parentId = null) => ({
  id,
  name,
  parentId,
  sortOrder: 0,
  createdAt: 0,
});

test("pending channels are excluded until their activation time", () => {
  const channels = [channel("active", 100), channel("pending", 101)];

  assert.deepEqual(categoryFilter.getActiveChannels(channels, 100), [channels[0]]);
  assert.deepEqual(categoryFilter.getActiveChannels(channels, 101), channels);
});

test("category feed filtering matches active channel IDs after trimming", () => {
  const categories = [category("parent", "Parent"), category("child", "Child", "parent")];
  const activeChannels = [
    channel(" parent-channel ", 0, "parent"),
    channel("child-channel", 0, "child"),
    channel("uncategorised-channel", 0),
  ];
  const videos = [
    { channelId: "parent-channel" },
    { channelId: "child-channel " },
    { channelId: "uncategorised-channel" },
    { channelId: "pending-channel" },
  ];

  assert.deepEqual(
    categoryFilter.filterCategoryFeed(videos, activeChannels, categories, true, "parent").videos,
    videos.slice(0, 2)
  );
  assert.deepEqual(
    categoryFilter.filterCategoryFeed(videos, activeChannels, categories, true, "__uncategorised__").videos,
    [videos[2]]
  );
});

test("command category modes keep parents beside children and omit empty uncategorised mode", () => {
  const categories = [
    category("parent-a", "Parent A"),
    category("parent-b", "Parent B"),
    category("child-a", "Child A", "parent-a"),
    category("child-b", "Child B", "parent-a"),
    category("child-c", "Child C", "parent-b"),
  ];

  assert.deepEqual(
    categoryFilter
      .buildCategoryModeOptions(categories, 0)
      .map((option) => option.label),
    [
      "All Channels",
      "Parent A",
      "Parent A / Child A",
      "Parent A / Child B",
      "Parent B",
      "Parent B / Child C",
      "Manage categories",
    ]
  );
  assert.equal(
    categoryFilter.buildCategoryModeOptions(categories, 1).some(
      (option) => option.id === "__uncategorised__"
    ),
    true
  );
});
