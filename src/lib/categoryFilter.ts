import type { Category, Channel, VideoFeedItem } from "../types";

export const UNCATEGORISED_ID = "__uncategorised__";

export type CategoryModeOption =
  | { id: string; label: string; kind: "mode"; mode: string | null }
  | { id: "manage"; label: string; kind: "manage" };

export function getActiveChannels(channels: Channel[], now: number): Channel[] {
  return channels.filter((channel) => channel.activatesAt <= now);
}

export function buildCategoryModeOptions(
  categories: Category[],
  uncategorisedCount: number
): CategoryModeOption[] {
  const options: CategoryModeOption[] = [
    { id: "all", label: "All Channels", kind: "mode", mode: null },
  ];
  categories
    .filter((category) => !category.parentId)
    .forEach((parent) => {
      options.push({
        id: parent.id,
        label: parent.name,
        kind: "mode",
        mode: parent.id,
      });
      categories
        .filter((category) => category.parentId === parent.id)
        .forEach((child) =>
          options.push({
            id: child.id,
            label: `${parent.name} / ${child.name}`,
            kind: "mode",
            mode: child.id,
          })
        );
    });
  if (uncategorisedCount > 0) {
    options.push({
      id: UNCATEGORISED_ID,
      label: "Uncategorised",
      kind: "mode",
      mode: UNCATEGORISED_ID,
    });
  }
  options.push({ id: "manage", label: "Manage categories", kind: "manage" });
  return options;
}

export function filterCategoryFeed(
  videos: VideoFeedItem[],
  channels: Channel[],
  categories: Category[],
  enabled: boolean,
  selectedCategoryId: string | null
): { videos: VideoFeedItem[]; selectedCategoryId: string | null } {
  const validSelection =
    selectedCategoryId === UNCATEGORISED_ID ||
    (selectedCategoryId !== null && categories.some((category) => category.id === selectedCategoryId));
  const selection = validSelection ? selectedCategoryId : null;
  if (!enabled || selection === null) {
    return { videos, selectedCategoryId: selection };
  }

  const selected = selection === UNCATEGORISED_ID
    ? null
    : categories.find((category) => category.id === selection);
  const matchingChannelIds = new Set(
    channels
      .filter((channel) => {
        if (selection === UNCATEGORISED_ID) return !channel.categoryId;
        if (channel.categoryId === selection) return true;
        return Boolean(
          selected &&
          selected.parentId === null &&
          categories.some(
            (child) => child.id === channel.categoryId && child.parentId === selected.id
          )
        );
      })
      .map((channel) => channel.channelId.trim())
  );
  return {
    videos: videos.filter((video) => matchingChannelIds.has(video.channelId.trim())),
    selectedCategoryId: selection,
  };
}
