import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Clock,
  ExternalLink,
  History,
  ListPlus,
  ListStart,
  ListVideo,
  Loader2,
  Lock,
  MoreVertical,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  Tv,
  X,
} from "lucide-react";
import type {
  AppSettings,
  Category,
  Channel,
  LocalPlaylist,
  NavTab,
  ParsedYouTubeLink,
  SurfaceTheme,
  UpdateInfo,
  VideoFeedItem,
  WatchHistoryItem,
  YouTubePlaylist,
} from "./types";
import { bridge, isTauri } from "./lib/bridge";
import { formatCountdown, formatPlayerTime, formatRelativeDate } from "./lib/format";
import {
  buildCategoryModeOptions,
  filterCategoryFeed,
  getActiveChannels,
  UNCATEGORISED_ID,
  type CategoryModeOption,
} from "./lib/categoryFilter";
import { cancelScheduledPrefetch, scheduleVideoPrefetch } from "./lib/prefetch";
import { FeedPaginator, type ChannelFetchError } from "./lib/feedPaginator";
import { calculateWatchProgress } from "./lib/watchProgress";
import { Titlebar } from "./components/Titlebar";
import { OnboardingView } from "./components/OnboardingView";
import { SearchView } from "./components/SearchView";
import { ChannelsView } from "./components/ChannelsView";
import { ChannelDetailsView } from "./components/ChannelDetailsView";
import { PlaylistsView } from "./components/PlaylistsView";
import { SettingsView } from "./components/SettingsView";
import { PlayerView } from "./components/player/PlayerView";
import { VideoContextMenu, type VideoMenuTarget } from "./components/VideoContextMenu";
import { VideoThumbnailOverlay } from "./components/VideoThumbnailOverlay";
import { UpdateModal } from "./components/UpdateModal";

const LS_OLED_KEY = "selecttube_oled_mode";
const LS_FROST_KEY = "selecttube_frost_blur";

type LinkGateState =
  | { kind: "none" }
  | { kind: "checking" }
  | {
      kind: "not_allowed";
      videoTitle: string;
      channelId: string;
      channelName: string;
      thumbnailUrl: string;
      adding: boolean;
    }
  | {
      kind: "cooling_off";
      videoTitle: string;
      channelName: string;
      activatesAt: number;
    }
  | { kind: "error"; message: string };

export const App: React.FC = () => {
  const [booting, setBooting] = useState(true);
  const [settings, setSettings] = useState<AppSettings>({
    onboardingCompleted: false,
    firstSetupConsumed: false,
    theme: "dark",
    hideShorts: true,
    defaultQuality: "1080",
    activationDelayMs: 2 * 60 * 60 * 1000,
    hasPassword: false,
    defaultPlaybackSpeed: 1.0,
    categorisationEnabled: false,
    selectedCategoryId: null,
  });
  const [oledEnabled, setOledEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LS_OLED_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [frostBlur, setFrostBlur] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(LS_FROST_KEY));
      if (Number.isFinite(saved) && saved >= 0 && saved <= 32) return saved;
    } catch {
      // ignore storage failure
    }
    return 22;
  });

  const [tab, setTab] = useState<NavTab>("feed");
  const [selectedChannelProfile, setSelectedChannelProfile] = useState<{
    channelId: string;
    name?: string;
  } | null>(null);
  const [pendingPlaylistId, setPendingPlaylistId] = useState<string | null>(null);

  const [channels, setChannels] = useState<Channel[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [feed, setFeed] = useState<VideoFeedItem[]>([]);
  const [feedLoading, setFeedLoading] = useState(false);
  const [feedLoadingMore, setFeedLoadingMore] = useState(false);
  const [feedHasMore, setFeedHasMore] = useState(false);
  const [feedErrors, setFeedErrors] = useState<ChannelFetchError[]>([]);
  const [selectedChannelId, setSelectedChannelId] = useState<string>("all");
  const paginatorRef = useRef<FeedPaginator | null>(null);
  if (!paginatorRef.current) {
    paginatorRef.current = new FeedPaginator({
      fetchPage: (channelId, cursor) =>
        bridge.fetchChannelTab(channelId, "videos", cursor),
    });
  }
  const feedSessionRef = useRef<number>(0);
  const feedLoadingMoreRef = useRef<boolean>(false);
  const feedSentinelRef = useRef<HTMLDivElement | null>(null);
  const [categorySectionCollapsed, setCategorySectionCollapsed] = useState(() => {
    try {
      return localStorage.getItem("selecttube_category_section_collapsed") === "true";
    } catch {
      return false;
    }
  });
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem("selecttube_collapsed_categories") || "{}");
    } catch {
      return {};
    }
  });
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [commandIndex, setCommandIndex] = useState(0);
  const [focusCategoryManager, setFocusCategoryManager] = useState(false);
  const [now, setNow] = useState(Date.now);
  const previousActiveChannelIds = useRef<string | null>(null);

  const [youtubePlaylists, setYoutubePlaylists] = useState<YouTubePlaylist[]>([]);
  const [localPlaylists, setLocalPlaylists] = useState<LocalPlaylist[]>([]);
  const [history, setHistory] = useState<WatchHistoryItem[]>([]);

  // Active playback + session queue/history state
  const [activeVideo, setActiveVideo] = useState<VideoFeedItem | null>(null);
  const [initialPositionSec, setInitialPositionSec] = useState(0);
  const [startAudioOnly, setStartAudioOnly] = useState(false);
  const [playerMinimized, setPlayerMinimized] = useState(false);
  const [queue, setQueue] = useState<VideoFeedItem[]>([]);
  const [sessionHistory, setSessionHistory] = useState<VideoFeedItem[]>([]);

  // Direct link curation gate modal
  const [linkGate, setLinkGate] = useState<LinkGateState>({ kind: "none" });
  const [gateNow, setGateNow] = useState(Date.now());

  // Video context menu + toast
  const [videoMenu, setVideoMenu] = useState<VideoMenuTarget | null>(null);
  const [appToast, setAppToast] = useState<string | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const activeVideoRef = useRef<VideoFeedItem | null>(null);
  activeVideoRef.current = activeVideo;

  // Lock modal state
  const [unlockAction, setUnlockAction] = useState<(() => Promise<void>) | null>(null);
  const [unlockPassword, setUnlockPassword] = useState("");
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const surfaceTheme: SurfaceTheme =
    settings.theme === "light" ? "light" : oledEnabled ? "oled" : "dark";

  const handleSurfaceThemeChange = useCallback(
    async (nextTheme: SurfaceTheme) => {
      if (nextTheme === "light") {
        if (settings.theme !== "light") {
          const updated = await bridge.updateSetting("theme", "light");
          setSettings(updated);
        }
        return;
      }

      const wantOled = nextTheme === "oled";
      setOledEnabled(wantOled);
      try {
        localStorage.setItem(LS_OLED_KEY, String(wantOled));
      } catch {
        // ignore storage errors
      }
      if (settings.theme !== "dark") {
        const updated = await bridge.updateSetting("theme", "dark");
        setSettings(updated);
      }
    },
    [settings.theme]
  );

  const handleCycleTheme = useCallback(async () => {
    const next: SurfaceTheme =
      surfaceTheme === "dark" ? "oled" : surfaceTheme === "oled" ? "light" : "dark";
    await handleSurfaceThemeChange(next);
  }, [surfaceTheme, handleSurfaceThemeChange]);

  const handleFrostBlurChange = useCallback((px: number) => {
    const clamped = Math.min(32, Math.max(0, Math.round(px)));
    setFrostBlur(clamped);
    try {
      localStorage.setItem(LS_FROST_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
  }, []);

  const flashAppToast = useCallback((msg: string) => {
    setAppToast(msg);
    window.setTimeout(() => setAppToast(null), 1900);
  }, []);

  useEffect(() => {
    let cancelled = false;
    bridge
      .checkForUpdate()
      .then((info) => {
        if (!cancelled && info.available) {
          setAvailableUpdate(info);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (linkGate.kind !== "cooling_off") return;
    const id = window.setInterval(() => setGateNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [linkGate.kind]);

  // Lock down native browser behaviors inside Tauri window
  useEffect(() => {
    if (!isTauri()) return;
    const onContextMenu = (e: MouseEvent) => e.preventDefault();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && e.key === "r")) {
        e.preventDefault();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSelectedChannelProfile(null);
        setTab("search");
      }
    };
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", surfaceTheme);
  }, [surfaceTheme]);

  useEffect(() => {
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--frost-blur", `${frostBlur}px`);
    rootStyle.setProperty("--frost-blur-soft", `${Math.round(frostBlur * 0.65)}px`);
    rootStyle.setProperty("--frost-blur-strong", `${Math.round(frostBlur * 1.28)}px`);
  }, [frostBlur]);

  const refreshChannels = useCallback(async () => {
    const list = await bridge.listChannels();
    setChannels(list);
  }, []);

  const refreshCategories = useCallback(async () => {
    const [nextCategories, nextChannels, nextSettings] = await Promise.all([
      bridge.listCategories(),
      bridge.listChannels(),
      bridge.getSettings(),
    ]);
    setCategories(nextCategories);
    setChannels(nextChannels);
    setSettings(nextSettings);
  }, []);

  const refreshPlaylists = useCallback(async () => {
    const [yt, local] = await Promise.all([
      bridge.listYouTubePlaylists(),
      bridge.listLocalPlaylists(),
    ]);
    setYoutubePlaylists(yt);
    setLocalPlaylists(local);
  }, []);

  const refreshHistory = useCallback(async () => {
    const items = await bridge.listWatchHistory(100);
    setHistory(items);
  }, []);

  const activeChannels = useMemo(() => getActiveChannels(channels, now), [channels, now]);

  const pendingCount = channels.length - activeChannels.length;
  const uncategorisedCount = activeChannels.filter((channel) => !channel.categoryId).length;

  const visibleFeedChannels = useMemo(() => {
    if (settings.categorisationEnabled) {
      return filterCategoryFeed(
        activeChannels.map((channel) => ({
          videoId: channel.channelId,
          title: "",
          channelName: channel.name,
          channelId: channel.channelId,
          thumbnailUrl: "",
          publishedAt: "",
          isShort: false,
        })),
        activeChannels,
        categories,
        true,
        settings.selectedCategoryId
      )
        .videos.map((v) =>
          activeChannels.find((c) => c.channelId.trim() === v.channelId.trim())
        )
        .filter((c): c is Channel => Boolean(c));
    }
    if (selectedChannelId === "all") return activeChannels;
    return activeChannels.filter((c) => c.channelId === selectedChannelId);
  }, [
    activeChannels,
    categories,
    selectedChannelId,
    settings.categorisationEnabled,
    settings.selectedCategoryId,
  ]);

  const visibleFeedChannelKey = useMemo(
    () =>
      visibleFeedChannels
        .map((c) => c.channelId.trim())
        .sort()
        .join("\0"),
    [visibleFeedChannels]
  );

  const visibleFeedChannelsRef = useRef<Channel[]>(visibleFeedChannels);
  visibleFeedChannelsRef.current = visibleFeedChannels;
  const hideShortsRef = useRef<boolean>(settings.hideShorts);
  hideShortsRef.current = settings.hideShorts;

  const refreshFeed = useCallback(async (overrideChannels?: Channel[], overrideHideShorts?: boolean) => {
    const paginator = paginatorRef.current!;
    const targetChannels = overrideChannels ?? visibleFeedChannelsRef.current;
    const hideShorts = overrideHideShorts ?? hideShortsRef.current;
    const sessionId = paginator.reset(
      targetChannels.map((c) => ({ channelId: c.channelId, name: c.name })),
      hideShorts
    );
    feedSessionRef.current = sessionId;
    feedLoadingMoreRef.current = false;
    setFeedLoadingMore(false);
    setFeedErrors([]);

    if (targetChannels.length === 0) {
      setFeed([]);
      setFeedHasMore(false);
      setFeedLoading(false);
      return;
    }

    setFeedLoading(true);
    try {
      const result = await paginator.loadInitial(sessionId);
      if (result.stale) return;
      setFeed(result.items);
      setFeedHasMore(result.hasMore);
      setFeedErrors(result.errors);
    } finally {
      if (feedSessionRef.current === sessionId) {
        setFeedLoading(false);
      }
    }
  }, []);

  const loadMoreFeed = useCallback(async () => {
    if (feedLoading || feedLoadingMoreRef.current || !feedHasMore) return;
    const paginator = paginatorRef.current!;
    const sessionId = feedSessionRef.current;
    feedLoadingMoreRef.current = true;
    setFeedLoadingMore(true);
    try {
      const result = await paginator.loadMore(sessionId);
      if (result.stale) return;
      if (result.items.length > 0) {
        setFeed((prev) => {
          const seen = new Set(prev.map((v) => v.videoId));
          const merged = [...prev];
          for (const item of result.items) {
            if (!seen.has(item.videoId)) {
              seen.add(item.videoId);
              merged.push(item);
            }
          }
          return merged;
        });
      }
      setFeedHasMore(result.hasMore);
      if (result.errors.length > 0) {
        setFeedErrors((prev) => [...prev, ...result.errors]);
      }
    } finally {
      if (feedSessionRef.current === sessionId) {
        feedLoadingMoreRef.current = false;
        setFeedLoadingMore(false);
      }
    }
  }, [feedHasMore, feedLoading]);

  useEffect(() => {
    (async () => {
      try {
        const [s, chs, cats, ytPl, locPl, hist] = await Promise.all([
          bridge.getSettings(),
          bridge.listChannels(),
          bridge.listCategories(),
          bridge.listYouTubePlaylists(),
          bridge.listLocalPlaylists(),
          bridge.listWatchHistory(100),
        ]);
        setSettings(s);
        setChannels(chs);
        setCategories(cats);
        setYoutubePlaylists(ytPl);
        setLocalPlaylists(locPl);
        setHistory(hist);
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  const historyMap = useMemo(() => {
    const map = new Map<string, WatchHistoryItem>();
    for (const h of history) {
      map.set(h.videoId, h);
    }
    return map;
  }, [history]);

  useEffect(() => {
    const nextActivation = channels
      .map((channel) => channel.activatesAt)
      .filter((activatesAt) => activatesAt > now)
      .sort((a, b) => a - b)[0];
    if (nextActivation === undefined) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, nextActivation - Date.now())
    );
    return () => window.clearTimeout(timer);
  }, [channels, now]);

  const feedScopeKey = `${settings.onboardingCompleted ? 1 : 0}\0${settings.categorisationEnabled ? 1 : 0}\0${settings.selectedCategoryId ?? ""}\0${settings.hideShorts ? 1 : 0}\0${visibleFeedChannelKey}`;

  useEffect(() => {
    if (booting) return;
    if (previousActiveChannelIds.current === feedScopeKey) return;
    previousActiveChannelIds.current = feedScopeKey;
    if (!settings.onboardingCompleted) return;
    void refreshFeed();
  }, [booting, feedScopeKey, refreshFeed, settings.onboardingCompleted]);

  useEffect(() => {
    if (tab !== "feed" || !feedHasMore || feedLoading) return;
    const node = feedSentinelRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadMoreFeed();
        }
      },
      { rootMargin: "420px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [feedHasMore, feedLoading, loadMoreFeed, tab, feed.length]);

  const categoryModeOptions = useMemo(
    () => buildCategoryModeOptions(categories, uncategorisedCount),
    [categories, uncategorisedCount]
  );
  const visibleCommandOptions = useMemo(
    () =>
      categoryModeOptions.filter((option) =>
        option.label.toLowerCase().includes(commandQuery.trim().toLowerCase())
      ),
    [categoryModeOptions, commandQuery]
  );
  const selectedCategory = categories.find(
    (category) => category.id === settings.selectedCategoryId
  );
  const selectedCategoryParent = selectedCategory?.parentId
    ? categories.find((category) => category.id === selectedCategory.parentId)
    : null;
  const categoryModeLabel =
    settings.selectedCategoryId === UNCATEGORISED_ID
      ? "UNCATEGORISED"
      : selectedCategory
        ? [selectedCategoryParent?.name, selectedCategory.name].filter(Boolean).join(" / ").toUpperCase()
        : "ALL CHANNELS";
  const selectedModeChannelCount = useMemo(() => {
    if (settings.selectedCategoryId === null) return activeChannels.length;
    if (settings.selectedCategoryId === UNCATEGORISED_ID) {
      return activeChannels.filter((channel) => !channel.categoryId).length;
    }
    const category = categories.find((item) => item.id === settings.selectedCategoryId);
    if (!category) return activeChannels.length;
    const childIds = new Set(
      category.parentId
        ? []
        : categories
            .filter((child) => child.parentId === category.id)
            .map((child) => child.id)
    );
    return activeChannels.filter(
      (channel) =>
        channel.categoryId === category.id ||
        Boolean(channel.categoryId && childIds.has(channel.categoryId))
    ).length;
  }, [activeChannels, categories, settings.selectedCategoryId]);

  const filteredFeed = feed;

  const pushToSessionHistory = useCallback((prevVideo: VideoFeedItem | null, nextId: string) => {
    if (!prevVideo || prevVideo.videoId === nextId) return;
    setSessionHistory((prev) => [
      prevVideo,
      ...prev.filter((v) => v.videoId !== prevVideo.videoId),
    ].slice(0, 50));
  }, []);

  const handlePlayVideo = useCallback(
    (video: VideoFeedItem, nextQueue?: VideoFeedItem[], audioOnly = false) => {
      cancelScheduledPrefetch();
      pushToSessionHistory(activeVideoRef.current, video.videoId);
      const hist = historyMap.get(video.videoId);
      const resumeSec = hist
        ? calculateWatchProgress(hist.positionMs, hist.durationMs).resumeSeconds
        : 0;
      setInitialPositionSec(resumeSec);
      setStartAudioOnly(audioOnly);
      setActiveVideo(video);
      setPlayerMinimized(false);
      if (nextQueue) {
        setQueue(nextQueue);
      }
    },
    [historyMap, pushToSessionHistory]
  );

  const openChannelProfile = useCallback((channelId: string, name?: string) => {
    if (!channelId) return;
    if (activeVideoRef.current) {
      setPlayerMinimized(true);
    }
    setSelectedChannelProfile({ channelId, name });
    setTab("channels");
  }, []);

  const selectCategoryMode = useCallback(async (categoryId: string | null) => {
    const next = await bridge.setSelectedCategoryId(categoryId);
    setSettings(next);
    setSelectedChannelId("all");
    setSelectedChannelProfile(null);
    setTab("feed");
    setCommandPaletteOpen(false);
    setCommandQuery("");
  }, []);

  const runCategoryModeOption = useCallback(
    (option: CategoryModeOption) => {
      if (option.kind === "manage") {
        setSelectedChannelProfile(null);
        setFocusCategoryManager(true);
        setTab("settings");
        setCommandPaletteOpen(false);
        setCommandQuery("");
      } else {
        void selectCategoryMode(option.mode);
      }
    },
    [selectCategoryMode]
  );

  const commandInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (commandPaletteOpen) commandInputRef.current?.focus();
  }, [commandPaletteOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        settings.categorisationEnabled &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        setCommandPaletteOpen(true);
        setCommandQuery("");
        setCommandIndex(0);
        return;
      }
      if (!commandPaletteOpen) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setCommandPaletteOpen(false);
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const direction = event.key === "ArrowDown" ? 1 : -1;
        setCommandIndex((index) =>
          visibleCommandOptions.length
            ? (index + direction + visibleCommandOptions.length) % visibleCommandOptions.length
            : 0
        );
      } else if (event.key === "Enter") {
        event.preventDefault();
        const option = visibleCommandOptions[commandIndex];
        if (option) runCategoryModeOption(option);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    commandIndex,
    commandPaletteOpen,
    runCategoryModeOption,
    settings.categorisationEnabled,
    visibleCommandOptions,
  ]);

  useEffect(() => {
    try {
      localStorage.setItem(
        "selecttube_category_section_collapsed",
        String(categorySectionCollapsed)
      );
      localStorage.setItem(
        "selecttube_collapsed_categories",
        JSON.stringify(collapsedCategories)
      );
    } catch {
      // Ignore unavailable local storage.
    }
  }, [categorySectionCollapsed, collapsedCategories]);

  // Direct Link Curation Gate (Video, Playlist, or Channel URL pasted in top bar)
  const handleOpenLink = useCallback(
    async (link: ParsedYouTubeLink) => {
      if (link.type === "channel") {
        openChannelProfile(link.query);
        return;
      }

      if (link.type === "playlist") {
        if (activeVideoRef.current) {
          setPlayerMinimized(true);
        }
        setSelectedChannelProfile(null);
        setPendingPlaylistId(link.playlistId);
        setTab("playlists");
        return;
      }

      // Video link: check if its channel is in curated active channels
      setLinkGate({ kind: "checking" });
      try {
        const info = await bridge.resolveVideoStream(link.videoId);
        const now = Date.now();
        const match = channels.find(
          (c) =>
            info.channelId &&
            c.channelId.toLowerCase() === info.channelId.toLowerCase()
        );

        if (match && match.activatesAt <= now) {
          setLinkGate({ kind: "none" });
          handlePlayVideo({
            videoId: info.videoId,
            title: info.title,
            channelName: info.channelName,
            channelId: info.channelId,
            thumbnailUrl: info.thumbnailUrl,
            publishedAt: "",
            durationSeconds: Math.floor(info.durationSeconds || 0),
            isShort: false,
          });
          return;
        }

        if (match && match.activatesAt > now) {
          setGateNow(now);
          setLinkGate({
            kind: "cooling_off",
            videoTitle: info.title,
            channelName: match.name || info.channelName,
            activatesAt: match.activatesAt,
          });
          return;
        }

        setLinkGate({
          kind: "not_allowed",
          videoTitle: info.title,
          channelId: info.channelId,
          channelName: info.channelName,
          thumbnailUrl: info.thumbnailUrl,
          adding: false,
        });
      } catch {
        setLinkGate({
          kind: "error",
          message: "Could not load that video link. Check the URL and try again.",
        });
      }
    },
    [channels, handlePlayVideo, openChannelProfile]
  );

  const handleConfirmAddGatedChannel = () => {
    if (linkGate.kind !== "not_allowed" || !linkGate.channelId) return;
    const { channelId, channelName } = linkGate;

    const exec = async () => {
      setLinkGate((prev) =>
        prev.kind === "not_allowed" ? { ...prev, adding: true } : prev
      );
      try {
        let avatar: string | null = null;
        let handle: string | null = null;
        try {
          const resolvedCh = await bridge.resolveChannel(channelId);
          avatar = resolvedCh.thumbnailUrl ?? null;
          handle = resolvedCh.handle ?? null;
        } catch {
          // proceed with basic metadata
        }
        await bridge.addChannel({
          channelId,
          name: channelName,
          handle,
          thumbnailUrl: avatar,
          immediate: false,
        });
        await refreshChannels();
        setLinkGate({ kind: "none" });
        flashAppToast(`"${channelName}" added to cooling-off`);
      } catch {
        setLinkGate({
          kind: "error",
          message: "Failed to add channel. Please try again.",
        });
      }
    };

    if (settings.hasPassword) {
      setUnlockError(null);
      setUnlockPassword("");
      setUnlockAction(() => exec);
    } else {
      void exec();
    }
  };

  const handleAddToQueue = (video: VideoFeedItem, playNext = false) => {
    if (!activeVideoRef.current) {
      handlePlayVideo(video);
      return;
    }
    setQueue((prev) => {
      const filtered = prev.filter((v) => v.videoId !== video.videoId);
      return playNext ? [video, ...filtered] : [...filtered, video];
    });
    flashAppToast(playNext ? "Playing next" : "Added to queue");
  };

  const handlePlayNext = useCallback(() => {
    setQueue((prev) => {
      if (prev.length === 0) return prev;
      const [next, ...rest] = prev;
      pushToSessionHistory(activeVideoRef.current, next.videoId);
      setInitialPositionSec(0);
      setStartAudioOnly(false);
      setActiveVideo(next);
      return rest;
    });
  }, [pushToSessionHistory]);

  const handlePlayPrevious = useCallback(() => {
    setSessionHistory((prevHist) => {
      if (prevHist.length === 0) return prevHist;
      const [prevVideo, ...restHist] = prevHist;
      const current = activeVideoRef.current;
      if (current && current.videoId !== prevVideo.videoId) {
        setQueue((q) => [current, ...q.filter((v) => v.videoId !== current.videoId)]);
      }
      setInitialPositionSec(0);
      setStartAudioOnly(false);
      setActiveVideo(prevVideo);
      return restHist;
    });
  }, []);

  const handleShuffleQueue = useCallback(() => {
    setQueue((prev) => {
      if (prev.length < 2) return prev;
      const copy = [...prev];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    });
  }, []);

  const handleClearQueue = useCallback(() => {
    setQueue([]);
  }, []);

  const openVideoContextMenu = useCallback((video: VideoFeedItem, e: React.MouseEvent) => {
    setVideoMenu({ video, x: e.clientX, y: e.clientY });
  }, []);

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await bridge.verifyLockPassword(unlockPassword);
    if (!ok) {
      setUnlockError("Incorrect password.");
      return;
    }
    const fn = unlockAction;
    setUnlockAction(null);
    setUnlockPassword("");
    setUnlockError(null);
    if (fn) await fn();
  };

  if (booting) {
    return (
      <div className="app-shell boot-shell">
        <Loader2 size={20} className="spin" color="var(--text-muted)" />
      </div>
    );
  }

  return (
    <div className="app-shell">
      <Titlebar
        theme={surfaceTheme}
        onToggleTheme={() => void handleCycleTheme()}
        onOpenLink={handleOpenLink}
      />

      {!settings.onboardingCompleted ? (
        <OnboardingView
          channels={channels}
          onChannelsChanged={refreshChannels}
          onComplete={async () => {
            const next = await bridge.updateSetting("onboarding_completed", "true");
            setSettings(next);
            await refreshFeed();
          }}
        />
      ) : (
        <div className="workspace">
          <aside className="sidebar">
            <nav className="nav-group">
              <button
                type="button"
                className={`nav-btn ${tab === "feed" ? "active" : ""}`}
                onClick={() => {
                  setSelectedChannelProfile(null);
                  setTab("feed");
                }}
              >
                <span className="nav-btn-left">
                  <Radio size={15} /> Feed
                </span>
                <span className="nav-count mono">{feed.length}</span>
              </button>

              <button
                type="button"
                className={`nav-btn ${tab === "search" ? "active" : ""}`}
                onClick={() => {
                  setSelectedChannelProfile(null);
                  setTab("search");
                }}
              >
                <span className="nav-btn-left">
                  <Search size={15} /> Search
                </span>
              </button>

              <button
                type="button"
                className={`nav-btn ${tab === "channels" ? "active" : ""}`}
                onClick={() => {
                  setSelectedChannelProfile(null);
                  setTab("channels");
                }}
              >
                <span className="nav-btn-left">
                  <Tv size={15} /> Channels
                </span>
                <span className="nav-count mono">
                  {activeChannels.length}
                  {pendingCount > 0 ? `+${pendingCount}` : ""}
                </span>
              </button>

              <button
                type="button"
                className={`nav-btn ${tab === "playlists" ? "active" : ""}`}
                onClick={() => {
                  setSelectedChannelProfile(null);
                  setTab("playlists");
                }}
              >
                <span className="nav-btn-left">
                  <ListVideo size={15} /> Playlists
                </span>
                <span className="nav-count mono">
                  {youtubePlaylists.length + localPlaylists.length}
                </span>
              </button>

              <button
                type="button"
                className={`nav-btn ${tab === "history" ? "active" : ""}`}
                onClick={() => {
                  setSelectedChannelProfile(null);
                  setTab("history");
                }}
              >
                <span className="nav-btn-left">
                  <History size={15} /> History
                </span>
                <span className="nav-count mono">{history.length}</span>
              </button>

              <button
                type="button"
                className={`nav-btn ${tab === "settings" ? "active" : ""}`}
                onClick={() => {
                  setSelectedChannelProfile(null);
                  setFocusCategoryManager(false);
                  setTab("settings");
                }}
              >
                <span className="nav-btn-left">
                  <Settings size={15} /> Settings
                </span>
              </button>
            </nav>

            {settings.categorisationEnabled && (
              <section className="sidebar-categories">
                <div className="sidebar-category-heading">
                  <button
                    type="button"
                    className="sidebar-category-title"
                    onClick={() => setCategorySectionCollapsed((collapsed) => !collapsed)}
                    aria-expanded={!categorySectionCollapsed}
                  >
                    <span>{categorySectionCollapsed ? "▸" : "▾"}</span>
                    <span>CATEGORIES</span>
                  </button>
                  <button
                    type="button"
                    className="sidebar-manage-link"
                    onClick={() => {
                      setSelectedChannelProfile(null);
                      setFocusCategoryManager(true);
                      setTab("settings");
                    }}
                  >
                    Manage
                  </button>
                </div>
                {!categorySectionCollapsed && (
                  <div className="sidebar-category-list">
                    <button
                      type="button"
                      className={`sidebar-category-row ${tab === "feed" && settings.selectedCategoryId === null ? "active" : ""}`}
                      onClick={() => void selectCategoryMode(null)}
                    >
                      <span>All Channels</span>
                      <span className="mono">{activeChannels.length}</span>
                    </button>
                    {categories
                      .filter((category) => !category.parentId)
                      .map((parent) => {
                        const children = categories.filter(
                          (category) => category.parentId === parent.id
                        );
                        const childIds = new Set(children.map((category) => category.id));
                        const count = activeChannels.filter(
                          (channel) =>
                            channel.categoryId === parent.id ||
                            Boolean(channel.categoryId && childIds.has(channel.categoryId))
                        ).length;
                        const expanded = !collapsedCategories[parent.id];
                        return (
                          <div key={parent.id}>
                            <div className="sidebar-category-parent">
                              <button
                                type="button"
                                className="sidebar-category-fold"
                                onClick={() => {
                                  setCollapsedCategories((state) => ({
                                    ...state,
                                    [parent.id]: !state[parent.id],
                                  }));
                                }}
                                aria-label={`${expanded ? "Collapse" : "Expand"} ${parent.name}`}
                              >
                                {children.length ? (expanded ? "▾" : "▸") : ""}
                              </button>
                              <button
                                type="button"
                                className={`sidebar-category-row ${tab === "feed" && settings.selectedCategoryId === parent.id ? "active" : ""}`}
                                onClick={() => void selectCategoryMode(parent.id)}
                              >
                                <span>{parent.name}</span>
                                <span className="mono">{count}</span>
                              </button>
                            </div>
                            {expanded &&
                              children.map((child) => (
                                <button
                                  type="button"
                                  key={child.id}
                                  className={`sidebar-category-row sidebar-category-child ${tab === "feed" && settings.selectedCategoryId === child.id ? "active" : ""}`}
                                  onClick={() => void selectCategoryMode(child.id)}
                                >
                                  <span>{child.name}</span>
                                  <span className="mono">
                                    {activeChannels.filter((channel) => channel.categoryId === child.id).length}
                                  </span>
                                </button>
                              ))}
                          </div>
                        );
                      })}
                    {uncategorisedCount > 0 && (
                      <button
                        type="button"
                        className={`sidebar-category-row ${tab === "feed" && settings.selectedCategoryId === UNCATEGORISED_ID ? "active" : ""}`}
                        onClick={() => void selectCategoryMode(UNCATEGORISED_ID)}
                      >
                        <span>Uncategorised</span>
                        <span className="mono">{uncategorisedCount}</span>
                      </button>
                    )}
                  </div>
                )}
              </section>
            )}

            {pendingCount > 0 && (
              <div className="sidebar-footer">
                <div className="status-dot-row">
                  <Clock size={11} />
                  <span>{pendingCount} channel(s) cooling off</span>
                </div>
              </div>
            )}
          </aside>

          <main className="main-pane">
            {tab === "feed" && (
              <div>
                <div className="page-header">
                  <div>
                    <h1 className="page-title">Subscription Feed</h1>
                    <p className="page-subtitle">
                      {settings.categorisationEnabled
                        ? `${categoryModeLabel} · Latest uploads & shuffled feed`
                        : selectedChannelId === "all"
                        ? "ALL CHANNELS · Latest uploads & shuffled feed"
                        : `${activeChannels.find((c) => c.channelId === selectedChannelId)?.name ?? "CHANNEL"} · Latest uploads & shuffled feed`}
                    </p>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {settings.categorisationEnabled && (
                      <button
                        type="button"
                        className="btn btn-sm category-shortcut"
                        onClick={() => {
                          setCommandQuery("");
                          setCommandIndex(0);
                          setCommandPaletteOpen(true);
                        }}
                      >
                        Ctrl K
                      </button>
                    )}
                    {!settings.categorisationEnabled && selectedChannelId !== "all" && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          const ch = activeChannels.find((c) => c.channelId === selectedChannelId);
                          openChannelProfile(selectedChannelId, ch?.name);
                        }}
                      >
                        <ExternalLink size={13} /> Open Channel
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void refreshFeed()}
                      disabled={feedLoading}
                    >
                      <RefreshCw size={14} className={feedLoading ? "spin" : ""} />
                      {feedLoading ? "Refreshing..." : "Refresh Feed"}
                    </button>
                  </div>
                </div>

                {feedErrors.length > 0 && (
                  <div className="error-banner" style={{ marginBottom: 14 }}>
                    Could not load {feedErrors.length} channel
                    {feedErrors.length === 1 ? "" : "s"}:{" "}
                    {feedErrors
                      .slice(0, 3)
                      .map((e) => e.channelName)
                      .join(", ")}
                    {feedErrors.length > 3 ? ` +${feedErrors.length - 3} more` : ""}
                  </div>
                )}

                {!settings.categorisationEnabled && activeChannels.length > 0 && (
                  <div className="pill-strip">
                    <button
                      type="button"
                      className={`pill ${selectedChannelId === "all" ? "active" : ""}`}
                      onClick={() => setSelectedChannelId("all")}
                    >
                      All Channels
                    </button>
                    {activeChannels.map((ch) => (
                      <button
                        type="button"
                        key={ch.channelId}
                        className={`pill ${selectedChannelId === ch.channelId ? "active" : ""}`}
                        onClick={() => setSelectedChannelId(ch.channelId)}
                        onDoubleClick={() => openChannelProfile(ch.channelId, ch.name)}
                        title="Click to filter · Double-click to open channel"
                      >
                        {ch.name}
                      </button>
                    ))}
                  </div>
                )}

                {filteredFeed.length === 0 ? (
                  <div className="empty-state">
                    <Tv size={26} />
                    <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text-primary)" }}>
                      {activeChannels.length === 0
                        ? "No active channels yet"
                        : settings.categorisationEnabled && selectedModeChannelCount === 0
                        ? "No channels in this mode"
                        : feedLoading
                        ? "Loading feed..."
                        : settings.categorisationEnabled
                        ? "No videos in this mode"
                        : "Feed is empty"}
                    </div>
                    <div style={{ fontSize: 12.5, maxWidth: 380 }}>
                      {activeChannels.length === 0
                        ? "Add channels in the Channels tab, or paste a channel link in the top bar."
                        : settings.categorisationEnabled && selectedModeChannelCount === 0
                        ? "Assign channels to this category in Settings, or choose another mode."
                        : "Click Refresh Feed to check for the latest uploads."}
                    </div>
                    <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                      {activeChannels.length === 0 ? (
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => setTab("channels")}
                        >
                          Manage Channels
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => void refreshFeed()}
                          >
                            <RefreshCw size={14} /> Refresh Feed
                          </button>
                          {settings.categorisationEnabled &&
                            settings.selectedCategoryId !== null && (
                              <button
                                type="button"
                                className="btn"
                                onClick={() => void selectCategoryMode(null)}
                              >
                                Show All Channels
                              </button>
                            )}
                        </>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="video-grid">
                      {filteredFeed.map((item) => {
                        const hist = historyMap.get(item.videoId);
                        const progress = calculateWatchProgress(
                          hist?.positionMs ?? 0,
                          hist?.durationMs ?? 0
                        );
                        return (
                          <div
                            key={item.videoId}
                            className="video-card"
                            role="button"
                            tabIndex={0}
                            onMouseEnter={() => scheduleVideoPrefetch(item.videoId)}
                            onMouseLeave={cancelScheduledPrefetch}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              openVideoContextMenu(item, e);
                            }}
                            onClick={() => handlePlayVideo(item)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                handlePlayVideo(item);
                              }
                            }}
                          >
                            <div className="thumb-wrap">
                              <img
                                src={item.thumbnailUrl}
                                alt={item.title}
                                loading="lazy"
                                className={progress.isWatched ? "thumb-dimmed" : undefined}
                              />
                              {item.durationSeconds ? (
                                <span className="thumb-badge mono">
                                  {formatPlayerTime(item.durationSeconds)}
                                </span>
                              ) : null}
                              <VideoThumbnailOverlay progress={progress} />
                            </div>
                            <div className="video-card-body">
                              <div className="video-card-title">{item.title}</div>
                              <div className="video-card-meta">
                                <button
                                  type="button"
                                  className="channel-inline-link"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openChannelProfile(item.channelId, item.channelName);
                                  }}
                                >
                                  {item.channelName}
                                  {item.textualDate
                                    ? ` · ${item.textualDate}`
                                    : item.publishedAt
                                    ? ` · ${formatRelativeDate(item.publishedAt)}`
                                    : ""}
                                </button>
                                <div
                                  className="video-card-actions"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    title="Play Next"
                                    onClick={() => handleAddToQueue(item, true)}
                                  >
                                    <ListStart size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    title="Add to Queue"
                                    onClick={() => handleAddToQueue(item, false)}
                                  >
                                    <ListPlus size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    title="More options"
                                    onClick={(e) => openVideoContextMenu(item, e)}
                                  >
                                    <MoreVertical size={14} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {feedHasMore && (
                      <>
                        <div ref={feedSentinelRef} className="feed-sentinel" />
                        {feedLoadingMore && (
                          <div className="feed-loading-more">
                            <Loader2 size={14} className="spin" />
                            <span>Loading more videos…</span>
                          </div>
                        )}
                      </>
                    )}
                    {!feedHasMore && !feedLoading && (
                      <div className="feed-end-footer mono">END OF FEED</div>
                    )}
                  </>
                )}
              </div>
            )}

            {tab === "search" && (
              <SearchView
                activeChannels={activeChannels}
                historyMap={historyMap}
                onPlayVideo={(v) => handlePlayVideo(v, undefined, false)}
                onAddToQueue={handleAddToQueue}
                onOpenChannel={openChannelProfile}
                onOpenVideoMenu={openVideoContextMenu}
                onGoToChannels={() => setTab("channels")}
              />
            )}

            {tab === "channels" &&
              (selectedChannelProfile ? (
                <ChannelDetailsView
                  channelId={selectedChannelProfile.channelId}
                  initialName={selectedChannelProfile.name}
                  channels={channels}
                  categories={categories}
                  categorisationEnabled={settings.categorisationEnabled}
                  hideShorts={settings.hideShorts}
                  hasPassword={settings.hasPassword}
                  historyMap={historyMap}
                  onBack={() => setSelectedChannelProfile(null)}
                  onRequireUnlock={(action) => {
                    setUnlockError(null);
                    setUnlockPassword("");
                    setUnlockAction(() => action);
                  }}
                  onChannelsChanged={async () => {
                    await refreshChannels();
                    await refreshFeed();
                  }}
                  onPlayVideo={(v, nextQ) => handlePlayVideo(v, nextQ, false)}
                  onAddToQueue={handleAddToQueue}
                  onOpenVideoMenu={openVideoContextMenu}
                  onOpenPlaylist={(playlistId) => {
                    setPendingPlaylistId(playlistId);
                    setSelectedChannelProfile(null);
                    setTab("playlists");
                  }}
                />
              ) : (
                <ChannelsView
                  channels={channels}
                  categories={categories}
                  categorisationEnabled={settings.categorisationEnabled}
                  hasPassword={settings.hasPassword}
                  onRequireUnlock={(action) => {
                    setUnlockError(null);
                    setUnlockPassword("");
                    setUnlockAction(() => action);
                  }}
                  onChannelsChanged={async () => {
                    await refreshChannels();
                    await refreshFeed();
                  }}
                  onOpenChannelDetails={openChannelProfile}
                />
              ))}

            {tab === "playlists" && (
              <PlaylistsView
                youtubePlaylists={youtubePlaylists}
                localPlaylists={localPlaylists}
                hasPassword={settings.hasPassword}
                initialPlaylistId={pendingPlaylistId}
                onInitialPlaylistConsumed={() => setPendingPlaylistId(null)}
                onRequireUnlock={(action) => {
                  setUnlockError(null);
                  setUnlockPassword("");
                  setUnlockAction(() => action);
                }}
                onRefreshPlaylists={refreshPlaylists}
                onPlayVideo={(v, nextQ) => handlePlayVideo(v, nextQ, false)}
                onOpenVideoMenu={openVideoContextMenu}
                historyMap={historyMap}
              />
            )}

            {tab === "history" && (
              <div>
                <div className="page-header">
                  <div>
                    <h1 className="page-title">Watch History</h1>
                    <p className="page-subtitle">
                      Saved on this device so you can pick up right where you left off.
                    </p>
                  </div>
                  {history.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={async () => {
                        await bridge.clearWatchHistory();
                        await refreshHistory();
                      }}
                    >
                      <Trash2 size={13} /> Clear History
                    </button>
                  )}
                </div>

                {history.length === 0 ? (
                  <div className="empty-state">
                    <History size={24} />
                    <div>No watch history yet.</div>
                  </div>
                ) : (
                  <div className="row-list">
                    {history.map((h) => {
                      const progress = calculateWatchProgress(h.positionMs, h.durationMs);
                      const showResumeBadge = h.positionMs > 5000 && !progress.isWatched;
                      const asVideo: VideoFeedItem = {
                        videoId: h.videoId,
                        title: h.title,
                        channelName: h.channelName,
                        channelId: h.channelId,
                        thumbnailUrl: h.thumbnailUrl,
                        publishedAt: "",
                        durationSeconds: Math.floor(h.durationMs / 1000),
                        isShort: false,
                      };
                      return (
                        <div
                          key={h.videoId}
                          className="list-row"
                          onContextMenu={(e) => {
                            e.preventDefault();
                            openVideoContextMenu(asVideo, e);
                          }}
                        >
                          <button
                            type="button"
                            style={{
                              flex: 1,
                              display: "flex",
                              alignItems: "center",
                              gap: 13,
                              textAlign: "left",
                              minWidth: 0,
                            }}
                            onMouseEnter={() => scheduleVideoPrefetch(h.videoId)}
                            onMouseLeave={cancelScheduledPrefetch}
                            onClick={() => handlePlayVideo(asVideo)}
                          >
                            <div className="history-thumb">
                              <img
                                src={h.thumbnailUrl}
                                alt={h.title}
                                className={progress.isWatched ? "thumb-dimmed" : undefined}
                              />
                              {h.durationMs > 0 && (
                                <span
                                  className="thumb-badge mono"
                                  style={{ right: 5, bottom: 5, fontSize: 10, padding: "1px 5px" }}
                                >
                                  {formatPlayerTime(h.durationMs / 1000)}
                                </span>
                              )}
                              <VideoThumbnailOverlay progress={progress} />
                            </div>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div
                                style={{
                                  fontSize: 13.5,
                                  fontWeight: 500,
                                  whiteSpace: "nowrap",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                }}
                              >
                                {h.title}
                              </div>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 8,
                                  flexWrap: "wrap",
                                  marginTop: 4,
                                  fontSize: 12,
                                  color: "var(--text-secondary)",
                                }}
                              >
                                <span>
                                  {h.channelName}
                                  {h.watchedAt ? ` · ${formatRelativeDate(new Date(h.watchedAt).toISOString())}` : ""}
                                </span>
                                {showResumeBadge && (
                                  <span className="pending-pill mono" style={{ fontSize: 10.5, padding: "1px 8px" }}>
                                    <Play size={10} /> Resume {formatPlayerTime(h.positionMs / 1000)}
                                  </span>
                                )}
                              </div>
                            </div>
                          </button>
                          <div className="channel-row-controls">
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              title="More options"
                              aria-label="More options"
                              onClick={(e) => openVideoContextMenu(asVideo, e)}
                            >
                              <MoreVertical size={14} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              title="Remove from history"
                              aria-label={`Remove ${h.title} from history`}
                              onClick={async () => {
                                await bridge.removeWatchHistoryItem(h.videoId);
                                await refreshHistory();
                              }}
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {tab === "settings" && (
              <SettingsView
                settings={settings}
                surfaceTheme={surfaceTheme}
                onSurfaceThemeChange={handleSurfaceThemeChange}
                frostBlur={frostBlur}
                onFrostBlurChange={handleFrostBlurChange}
                onSettingsUpdated={setSettings}
                focusCategoryManager={focusCategoryManager}
                onFeedRefresh={refreshFeed}
                categories={categories}
                channels={channels}
                onCategoriesChanged={async () => {
                  await refreshCategories();
                  await refreshFeed();
                }}
                onDataRestored={async () => {
                  await Promise.all([refreshCategories(), refreshPlaylists(), refreshFeed()]);
                }}
              />
            )}
          </main>

          {activeVideo && (
            <PlayerView
              video={activeVideo}
              queue={queue}
              canPlayPrevious={sessionHistory.length > 0}
              minimized={playerMinimized}
              defaultQuality={settings.defaultQuality}
              defaultSpeed={settings.defaultPlaybackSpeed}
              initialPositionSec={initialPositionSec}
              initialAudioOnly={startAudioOnly}
              localPlaylists={localPlaylists}
              onMinimize={() => setPlayerMinimized(true)}
              onExpand={() => setPlayerMinimized(false)}
              onClose={() => {
                setActiveVideo(null);
                setPlayerMinimized(false);
              }}
              onPlayFromQueue={(v) => {
                setQueue((prev) => prev.filter((item) => item.videoId !== v.videoId));
                handlePlayVideo(v);
              }}
              onRemoveFromQueue={(id) =>
                setQueue((prev) => prev.filter((item) => item.videoId !== id))
              }
              onPlayNext={handlePlayNext}
              onPlayPrevious={handlePlayPrevious}
              onShuffleQueue={handleShuffleQueue}
              onClearQueue={handleClearQueue}
              onOpenChannel={openChannelProfile}
              onLocalPlaylistUpdated={refreshPlaylists}
              onHistoryUpdated={refreshHistory}
            />
          )}
        </div>
      )}

      <VideoContextMenu
        target={videoMenu}
        localPlaylists={localPlaylists}
        onClose={() => setVideoMenu(null)}
        onPlay={(v) => handlePlayVideo(v, undefined, false)}
        onPlayAudioOnly={(v) => handlePlayVideo(v, undefined, true)}
        onPlayNext={(v) => handleAddToQueue(v, true)}
        onAddToQueue={(v) => handleAddToQueue(v, false)}
        onSaveToPlaylist={async (v, playlistId, playlistName) => {
          await bridge.addVideoToLocalPlaylist({
            playlistId,
            videoId: v.videoId,
            title: v.title,
            channelName: v.channelName,
            channelId: v.channelId,
            thumbnailUrl: v.thumbnailUrl,
            durationSeconds: Math.floor(v.durationSeconds || 0),
            addedAt: Date.now(),
          });
          await refreshPlaylists();
          flashAppToast(`Saved to ${playlistName}`);
        }}
        onOpenChannel={openChannelProfile}
        onCopyLink={(v) => {
          void navigator.clipboard?.writeText(`https://www.youtube.com/watch?v=${v.videoId}`);
          flashAppToast("Link copied");
        }}
      />

      {appToast && <div className="app-toast">{appToast}</div>}

      {availableUpdate?.available && (
        <UpdateModal
          update={availableUpdate}
          installing={installingUpdate}
          error={updateError}
          onDismiss={() => {
            setUpdateError(null);
            setAvailableUpdate(null);
          }}
          onInstall={async () => {
            setInstallingUpdate(true);
            setUpdateError(null);
            try {
              await bridge.installUpdate();
            } catch (err) {
              setInstallingUpdate(false);
              setUpdateError(
                err instanceof Error
                  ? err.message
                  : "Update failed. Please try again in a moment."
              );
            }
          }}
        />
      )}

      {/* Direct Link Curation Gate Modal */}
      {linkGate.kind !== "none" && (
        <div
          className="modal-overlay"
          onClick={() => {
            if (linkGate.kind !== "checking") setLinkGate({ kind: "none" });
          }}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            {linkGate.kind === "checking" && (
              <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "6px 0" }}>
                <Loader2 size={18} className="spin" />
                <span style={{ fontSize: 13.5 }}>Checking video &amp; channel...</span>
              </div>
            )}

            {linkGate.kind === "not_allowed" && (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
                  <Lock size={15} /> Channel Not in Curated List
                </div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>{linkGate.videoTitle}</div>
                <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                  <strong>{linkGate.channelName}</strong> is not in your approved channels. Add it
                  to start the cooling-off period before watching.
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setLinkGate({ kind: "none" })}
                  >
                    Cancel
                  </button>
                  {linkGate.channelId && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={linkGate.adding}
                      onClick={handleConfirmAddGatedChannel}
                    >
                      {linkGate.adding ? (
                        <Loader2 size={13} className="spin" />
                      ) : (
                        <Plus size={13} />
                      )}
                      Add Channel
                    </button>
                  )}
                </div>
              </>
            )}

            {linkGate.kind === "cooling_off" && (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
                  <Clock size={15} /> Channel Cooling Off
                </div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>{linkGate.videoTitle}</div>
                <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                  <strong>{linkGate.channelName}</strong> is still in its cooling-off period and
                  unlocks in{" "}
                  <span className="mono">{formatCountdown(linkGate.activatesAt - gateNow)}</span>.
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setLinkGate({ kind: "none" })}
                  >
                    OK
                  </button>
                </div>
              </>
            )}

            {linkGate.kind === "error" && (
              <>
                <div style={{ fontWeight: 600 }}>Couldn&apos;t Open Link</div>
                <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                  {linkGate.message}
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setLinkGate({ kind: "none" })}
                  >
                    OK
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {commandPaletteOpen && settings.categorisationEnabled && (
        <div
          className="modal-overlay command-palette-overlay"
          onClick={() => setCommandPaletteOpen(false)}
        >
          <div
            className="modal-card command-palette"
            role="dialog"
            aria-modal="true"
            aria-label="Switch feed mode"
            onClick={(event) => event.stopPropagation()}
          >
            <input
              ref={commandInputRef}
              className="input command-palette-input"
              value={commandQuery}
              onChange={(event) => {
                setCommandQuery(event.target.value);
                setCommandIndex(0);
              }}
              placeholder="Switch to a category or manage categories..."
              aria-label="Search feed modes"
            />
            <div className="command-palette-options">
              {visibleCommandOptions.length ? (
                visibleCommandOptions.map((option, index) => (
                  <button
                    type="button"
                    key={option.id}
                    className={`command-palette-option ${index === commandIndex ? "active" : ""}`}
                    onMouseEnter={() => setCommandIndex(index)}
                    onClick={() => runCategoryModeOption(option)}
                  >
                    <span>{option.label}</span>
                    {option.kind === "mode" &&
                      option.mode === settings.selectedCategoryId && (
                        <span className="mono command-palette-current">CURRENT</span>
                      )}
                  </button>
                ))
              ) : (
                <div className="command-palette-empty">No matching modes</div>
              )}
            </div>
            <div className="command-palette-hint mono">
              ↑↓ Navigate <span>↵ Select</span> <span>ESC Close</span>
            </div>
          </div>
        </div>
      )}

      {unlockAction && (
        <div className="modal-overlay" onClick={() => setUnlockAction(null)}>
          <form
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleUnlockSubmit}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
              <Lock size={15} /> Enter SelectTube Lock Password
            </div>
            <input
              type="password"
              autoFocus
              className="input"
              value={unlockPassword}
              onChange={(e) => setUnlockPassword(e.target.value)}
              placeholder="Password..."
            />
            {unlockError && <div className="error-banner">{unlockError}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setUnlockAction(null)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary btn-sm">
                Unlock
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default App;
