import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  AppSettings,
  BackupBundle,
  Category,
  Channel,
  ChannelTabKey,
  ChannelTabPage,
  LocalPlaylist,
  LocalPlaylistVideo,
  ResolvedChannel,
  ResolvedPlaylist,
  ResolvedVideoStream,
  UpdateInfo,
  VideoFeedItem,
  WatchHistoryItem,
  YouTubePlaylist,
  YtDlpStatus,
} from "../types";

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const LS_PREFIX = "selecttube_preview_";

function lsRead<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function lsWrite<T>(key: string, value: T): void {
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors in preview
  }
}

function previewSettings(): AppSettings {
  return { ...DEFAULT_SETTINGS, ...lsRead<Partial<AppSettings>>("settings", {}) };
}

const DEFAULT_SETTINGS: AppSettings = {
  onboardingCompleted: false,
  theme: "dark",
  hideShorts: true,
  defaultQuality: "1080",
  activationDelayMs: 2 * 60 * 60 * 1000,
  hasPassword: false,
  defaultPlaybackSpeed: 1.0,
  categorisationEnabled: false,
  selectedCategoryId: null,
};

export const bridge = {
  async getSettings(): Promise<AppSettings> {
    if (isTauri()) return invoke<AppSettings>("get_settings");
    return previewSettings();
  },

  async updateSetting(key: string, value: string): Promise<AppSettings> {
    if (isTauri()) return invoke<AppSettings>("update_setting", { key, value });
    const current = previewSettings();
    const updated: AppSettings = { ...current };
    if (key === "onboarding_completed") updated.onboardingCompleted = value === "true";
    if (key === "theme" && (value === "dark" || value === "light")) updated.theme = value;
    if (key === "hide_shorts") updated.hideShorts = value === "true";
    if (key === "default_quality") updated.defaultQuality = value;
    if (key === "activation_delay_ms") updated.activationDelayMs = Number(value) || 0;
    if (key === "default_playback_speed") updated.defaultPlaybackSpeed = Number(value) || 1.0;
    lsWrite("settings", updated);
    return updated;
  },

  async setLockPassword(currentPassword: string | null, newPassword: string | null): Promise<AppSettings> {
    if (isTauri()) {
      return invoke<AppSettings>("set_lock_password", { currentPassword, newPassword });
    }
    const existing = lsRead<string | null>("pw_plain", null);
    if (existing && existing !== (currentPassword ?? "")) {
      throw new Error("Current password is incorrect.");
    }
    lsWrite("pw_plain", newPassword || null);
    const settings = previewSettings();
    settings.hasPassword = Boolean(newPassword);
    lsWrite("settings", settings);
    return settings;
  },

  async verifyLockPassword(password: string): Promise<boolean> {
    if (isTauri()) return invoke<boolean>("verify_lock_password", { password });
    const existing = lsRead<string | null>("pw_plain", null);
    return !existing || existing === password;
  },

  async listChannels(): Promise<Channel[]> {
    if (isTauri()) return invoke<Channel[]>("list_channels");
    return lsRead<Channel[]>("channels", []);
  },

  async listCategories(): Promise<Category[]> {
    if (isTauri()) return invoke<Category[]>("get_categories");
    return lsRead<Category[]>("categories", []);
  },

  async createCategory(name: string, parentId: string | null = null): Promise<Category> {
    if (isTauri()) return invoke<Category>("create_category", { name, parentId });
    const categories = lsRead<Category[]>("categories", []);
    if (parentId && categories.find((category) => category.id === parentId)?.parentId) {
      throw new Error("Subcategories cannot contain further subcategories.");
    }
    const siblings = categories.filter((category) => category.parentId === parentId);
    const category: Category = {
      id: crypto.randomUUID(),
      name: name.trim(),
      parentId,
      sortOrder: siblings.length,
      createdAt: Date.now(),
    };
    lsWrite("categories", [...categories, category]);
    return category;
  },

  async renameCategory(id: string, name: string): Promise<void> {
    if (isTauri()) return invoke<void>("rename_category", { id, name });
    lsWrite(
      "categories",
      lsRead<Category[]>("categories", []).map((category) =>
        category.id === id ? { ...category, name: name.trim() } : category
      )
    );
  },

  async deleteCategory(id: string): Promise<void> {
    if (isTauri()) return invoke<void>("delete_category", { id });
    const categories = lsRead<Category[]>("categories", []);
    const ids = new Set([id, ...categories.filter((category) => category.parentId === id).map((category) => category.id)]);
    lsWrite("categories", categories.filter((category) => !ids.has(category.id)));
    lsWrite(
      "channels",
      lsRead<Channel[]>("channels", []).map((channel) =>
        channel.categoryId && ids.has(channel.categoryId)
          ? { ...channel, categoryId: null }
          : channel
      )
    );
    const settings = previewSettings();
    if (settings.selectedCategoryId && ids.has(settings.selectedCategoryId)) {
      settings.selectedCategoryId = null;
      lsWrite("settings", settings);
    }
  },

  async assignChannelCategory(channelId: string, categoryId: string | null): Promise<void> {
    if (isTauri()) return invoke<void>("assign_channel_category", { channelId, categoryId });
    const channels = lsRead<Channel[]>("channels", []);
    lsWrite(
      "channels",
      channels.map((channel) =>
        channel.channelId === channelId ? { ...channel, categoryId } : channel
      )
    );
  },

  async assignChannelsCategory(channelIds: string[], categoryId: string | null): Promise<void> {
    if (isTauri()) return invoke<void>("assign_channels_category", { channelIds, categoryId });
    const ids = new Set(channelIds);
    const channels = lsRead<Channel[]>("channels", []);
    lsWrite(
      "channels",
      channels.map((channel) =>
        ids.has(channel.channelId) ? { ...channel, categoryId } : channel
      )
    );
  },

  async setCategorisationEnabled(enabled: boolean): Promise<AppSettings> {
    if (isTauri()) return invoke<AppSettings>("set_categorisation_enabled", { enabled });
    const settings = { ...previewSettings(), categorisationEnabled: enabled };
    lsWrite("settings", settings);
    return settings;
  },

  async setSelectedCategoryId(categoryId: string | null): Promise<AppSettings> {
    if (isTauri()) return invoke<AppSettings>("set_selected_category_id", { categoryId });
    const categories = lsRead<Category[]>("categories", []);
    const selection =
      categoryId === "__uncategorised__" ||
      (categoryId !== null && categories.some((category) => category.id === categoryId))
        ? categoryId
        : null;
    const settings = { ...previewSettings(), selectedCategoryId: selection };
    lsWrite("settings", settings);
    return settings;
  },

  async addChannel(params: {
    channelId: string;
    name: string;
    handle?: string | null;
    thumbnailUrl?: string | null;
    immediate?: boolean;
  }): Promise<Channel> {
    if (isTauri()) return invoke<Channel>("add_channel", params);
    const settings = previewSettings();
    const now = Date.now();
    const activatesAt =
      params.immediate || !settings.onboardingCompleted ? now : now + settings.activationDelayMs;
    const next: Channel = {
      channelId: params.channelId,
      name: params.name,
      handle: params.handle ?? null,
      thumbnailUrl: params.thumbnailUrl ?? null,
      addedAt: now,
      activatesAt,
    };
    const existing = lsRead<Channel[]>("channels", []).filter(
      (c) => c.channelId !== params.channelId
    );
    lsWrite("channels", [next, ...existing]);
    return next;
  },

  async removeChannel(channelId: string): Promise<void> {
    if (isTauri()) return invoke<void>("remove_channel", { channelId });
    const existing = lsRead<Channel[]>("channels", []).filter((c) => c.channelId !== channelId);
    lsWrite("channels", existing);
  },

  async listYouTubePlaylists(): Promise<YouTubePlaylist[]> {
    if (isTauri()) return invoke<YouTubePlaylist[]>("list_youtube_playlists");
    return lsRead<YouTubePlaylist[]>("yt_playlists", []);
  },

  async addYouTubePlaylist(playlist: YouTubePlaylist): Promise<YouTubePlaylist> {
    if (isTauri()) return invoke<YouTubePlaylist>("add_youtube_playlist", { playlist });
    const existing = lsRead<YouTubePlaylist[]>("yt_playlists", []).filter(
      (p) => p.playlistId !== playlist.playlistId
    );
    lsWrite("yt_playlists", [playlist, ...existing]);
    return playlist;
  },

  async removeYouTubePlaylist(playlistId: string): Promise<void> {
    if (isTauri()) return invoke<void>("remove_youtube_playlist", { playlistId });
    lsWrite(
      "yt_playlists",
      lsRead<YouTubePlaylist[]>("yt_playlists", []).filter((p) => p.playlistId !== playlistId)
    );
  },

  async listLocalPlaylists(): Promise<LocalPlaylist[]> {
    if (isTauri()) return invoke<LocalPlaylist[]>("list_local_playlists");
    return lsRead<LocalPlaylist[]>("local_playlists", []);
  },

  async createLocalPlaylist(name: string): Promise<LocalPlaylist> {
    if (isTauri()) return invoke<LocalPlaylist>("create_local_playlist", { name });
    const item: LocalPlaylist = {
      id: crypto.randomUUID(),
      name: name.trim(),
      createdAt: Date.now(),
      videoCount: 0,
    };
    lsWrite("local_playlists", [item, ...lsRead<LocalPlaylist[]>("local_playlists", [])]);
    return item;
  },

  async deleteLocalPlaylist(id: string): Promise<void> {
    if (isTauri()) return invoke<void>("delete_local_playlist", { id });
    lsWrite(
      "local_playlists",
      lsRead<LocalPlaylist[]>("local_playlists", []).filter((p) => p.id !== id)
    );
  },

  async addVideoToLocalPlaylist(item: LocalPlaylistVideo): Promise<void> {
    if (isTauri()) return invoke<void>("add_video_to_local_playlist", { item });
    const all = lsRead<LocalPlaylistVideo[]>("local_playlist_videos", []).filter(
      (v) => !(v.playlistId === item.playlistId && v.videoId === item.videoId)
    );
    lsWrite("local_playlist_videos", [item, ...all]);
    const playlists = lsRead<LocalPlaylist[]>("local_playlists", []).map((p) =>
      p.id === item.playlistId
        ? {
            ...p,
            videoCount: [item, ...all].filter((v) => v.playlistId === p.id).length,
          }
        : p
    );
    lsWrite("local_playlists", playlists);
  },

  async removeVideoFromLocalPlaylist(playlistId: string, videoId: string): Promise<void> {
    if (isTauri()) return invoke<void>("remove_video_from_local_playlist", { playlistId, videoId });
    const remaining = lsRead<LocalPlaylistVideo[]>("local_playlist_videos", []).filter(
      (v) => !(v.playlistId === playlistId && v.videoId === videoId)
    );
    lsWrite("local_playlist_videos", remaining);
  },

  async listLocalPlaylistVideos(playlistId: string): Promise<LocalPlaylistVideo[]> {
    if (isTauri()) return invoke<LocalPlaylistVideo[]>("list_local_playlist_videos", { playlistId });
    return lsRead<LocalPlaylistVideo[]>("local_playlist_videos", []).filter(
      (v) => v.playlistId === playlistId
    );
  },

  async upsertWatchHistory(item: WatchHistoryItem): Promise<void> {
    if (isTauri()) return invoke<void>("upsert_watch_history", { item });
    const existing = lsRead<WatchHistoryItem[]>("history", []).filter(
      (h) => h.videoId !== item.videoId
    );
    lsWrite("history", [item, ...existing].slice(0, 100));
  },

  async listWatchHistory(limit = 100): Promise<WatchHistoryItem[]> {
    if (isTauri()) return invoke<WatchHistoryItem[]>("list_watch_history", { limit });
    return lsRead<WatchHistoryItem[]>("history", []).slice(0, limit);
  },

  async removeWatchHistoryItem(videoId: string): Promise<void> {
    if (isTauri()) return invoke<void>("remove_watch_history_item", { videoId });
    const remaining = lsRead<WatchHistoryItem[]>("history", []).filter(
      (h) => h.videoId !== videoId
    );
    lsWrite("history", remaining);
  },

  async clearWatchHistory(): Promise<void> {
    if (isTauri()) return invoke<void>("clear_watch_history");
    lsWrite("history", []);
  },

  async exportBackup(): Promise<BackupBundle> {
    if (isTauri()) return invoke<BackupBundle>("export_backup");
    const settings = previewSettings();
    return {
      version: 2,
      exportedAt: Date.now(),
      channels: lsRead<Channel[]>("channels", []),
      categories: lsRead<Category[]>("categories", []),
      categorisationEnabled: settings.categorisationEnabled,
      selectedCategoryId: settings.selectedCategoryId,
      playlists: lsRead<YouTubePlaylist[]>("yt_playlists", []),
      localPlaylists: lsRead<LocalPlaylist[]>("local_playlists", []),
      localPlaylistVideos: lsRead<LocalPlaylistVideo[]>("local_playlist_videos", []),
    };
  },

  async importBackup(bundle: BackupBundle): Promise<void> {
    if (isTauri()) return invoke<void>("import_backup", { bundle });
    lsWrite("channels", bundle.channels ?? []);
    if (bundle.categories) lsWrite("categories", bundle.categories);
    if (bundle.version >= 2) {
      const categories = lsRead<Category[]>("categories", []);
      const selectedCategoryId = bundle.selectedCategoryId ?? null;
      const validSelection =
        selectedCategoryId === "__uncategorised__" ||
        (selectedCategoryId !== null &&
          categories.some((category) => category.id === selectedCategoryId));
      lsWrite("settings", {
        ...previewSettings(),
        categorisationEnabled: bundle.categorisationEnabled ?? false,
        selectedCategoryId: validSelection ? selectedCategoryId : null,
      });
    }
    lsWrite("yt_playlists", bundle.playlists ?? []);
    lsWrite("local_playlists", bundle.localPlaylists ?? []);
    lsWrite("local_playlist_videos", bundle.localPlaylistVideos ?? []);
  },

  async checkYtDlp(): Promise<YtDlpStatus> {
    if (isTauri()) return invoke<YtDlpStatus>("check_yt_dlp");
    return {
      available: false,
      version: null,
      binaryPath: "",
    };
  },

  async resolveChannel(input: string): Promise<ResolvedChannel> {
    if (isTauri()) return invoke<ResolvedChannel>("resolve_channel", { input });
    const cleaned = input.trim().replace(/^@/, "");
    return {
      channelId: `UC_PREVIEW_${cleaned.toUpperCase().slice(0, 12)}`,
      name: cleaned || "Demo Channel",
      handle: `@${cleaned.toLowerCase().replace(/\s+/g, "")}`,
      thumbnailUrl: null,
    };
  },

  async fetchChannelTab(
    channelId: string,
    tab: ChannelTabKey,
    cursor?: string | null
  ): Promise<ChannelTabPage> {
    if (isTauri()) {
      return invoke<ChannelTabPage>("fetch_channel_tab", {
        channelId,
        tab,
        cursor: cursor ?? null,
      });
    }
    return { videos: [], playlists: [], nextCursor: null };
  },

  async searchChannels(query: string): Promise<ResolvedChannel[]> {
    if (isTauri()) return invoke<ResolvedChannel[]>("search_channels", { query });
    return [
      {
        channelId: `UC_DEMO_${query.slice(0, 8).toUpperCase()}`,
        name: `${query} (Preview)`,
        handle: `@${query.toLowerCase().replace(/\s+/g, "")}`,
        thumbnailUrl: null,
      },
    ];
  },

  async searchCuratedVideos(
    query: string,
    targetChannelId?: string | null
  ): Promise<VideoFeedItem[]> {
    if (isTauri()) {
      return invoke<VideoFeedItem[]>("search_curated_videos", {
        query,
        targetChannelId: targetChannelId ?? null,
      });
    }
    return [];
  },

  async resolvePlaylist(input: string): Promise<ResolvedPlaylist> {
    if (isTauri()) return invoke<ResolvedPlaylist>("resolve_playlist", { input });
    throw new Error("Open the SelectTube desktop app to load playlists.");
  },

  async resolveVideoStream(videoId: string, forceRefresh = false): Promise<ResolvedVideoStream> {
    if (isTauri()) {
      return invoke<ResolvedVideoStream>("resolve_video_stream", { videoId, forceRefresh });
    }
    throw new Error("Open the SelectTube desktop app to play videos.");
  },

  async prefetchVideoStream(videoId: string): Promise<void> {
    if (isTauri()) {
      await invoke<void>("prefetch_video_stream", { videoId }).catch(() => {});
    }
  },

  async fetchAllFeeds(): Promise<VideoFeedItem[]> {
    if (isTauri()) return invoke<VideoFeedItem[]>("fetch_all_feeds");
    return [];
  },

  async setPipMode(enabled: boolean): Promise<void> {
    if (isTauri()) return invoke<void>("set_pip_mode", { enabled });
  },

  async checkForUpdate(): Promise<UpdateInfo> {
    if (isTauri()) return invoke<UpdateInfo>("check_for_update");
    return { available: false, currentVersion: "0.4.0", version: null, body: null };
  },

  async installUpdate(): Promise<void> {
    if (isTauri()) return invoke<void>("install_update");
  },

  windowControls: {
    async minimize() {
      if (isTauri()) await getCurrentWindow().minimize();
    },
    async toggleMaximize() {
      if (isTauri()) await getCurrentWindow().toggleMaximize();
    },
    async close() {
      if (isTauri()) await getCurrentWindow().close();
    },
    async setFullscreen(enabled: boolean) {
      if (isTauri()) await getCurrentWindow().setFullscreen(enabled);
    },
  },
};
