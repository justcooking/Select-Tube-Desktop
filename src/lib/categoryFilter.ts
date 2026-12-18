import type { Category, Channel, VideoFeedItem } from "../types";

export const UNCATEGORISED_ID = "__uncategorised__";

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
      .map((channel) => channel.channelId)
  );
  return {
    videos: videos.filter((video) => matchingChannelIds.has(video.channelId)),
    selectedCategoryId: selection,
  };
}
