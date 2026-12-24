import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import shakaModule from "shaka-player/dist/shaka-player.compiled.js";
import type {
  ShakaNamespace,
  ShakaPlayerInstance,
  ShakaTrack,
} from "shaka-player/dist/shaka-player.compiled.js";
import {
  AlertCircle,
  ArrowLeft,
  AudioLines,
  Ban,
  BookmarkPlus,
  ChevronDown,
  Clock,
  FolderPlus,
  Gauge,
  Headphones,
  Languages,
  ListMusic,
  Loader2,
  Lock,
  Maximize,
  Minimize,
  MoreHorizontal,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Subtitles,
  Trash2,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from "lucide-react";
import type {
  AudioTrack,
  LocalPlaylist,
  ResolvedVideoStream,
  SleepTimerState,
  StreamOption,
  SubtitleTrack,
  VideoChapter,
  VideoFeedItem,
} from "../../types";
import { bridge } from "../../lib/bridge";
import { translateError, type ErrorKind, type UserFacingError } from "../../lib/errors";
import { buildDashManifest } from "../../lib/dashManifest";
import { getOrCreateAudioGraph } from "../../lib/audioGraph";
import {
  formatCountdown,
  formatPlayerTime,
  parseTimestampToSeconds,
} from "../../lib/format";
import { PlayerScrubber } from "./PlayerScrubber";
import { PlaybackSpeedDial } from "./PlaybackSpeedDial";
import { MiniPlayer } from "./MiniPlayer";
import { AudioOnlyStage } from "./AudioOnlyStage";
import { FullscreenTitlePill } from "./FullscreenTitlePill";

const shaka: ShakaNamespace =
  (shakaModule as unknown as { default?: ShakaNamespace }).default ?? shakaModule;

let shakaPolyfillsInstalled = false;
function ensureShakaPolyfills(): boolean {
  try {
    if (!shakaPolyfillsInstalled) {
      shaka.polyfill.installAll();
      shakaPolyfillsInstalled = true;
    }
    return shaka.Player.isBrowserSupported();
  } catch {
    return false;
  }
}

function qualityBadge(opt: StreamOption): string | null {
  const fpsTag = opt.fps && opt.fps >= 50 ? `${opt.fps}fps` : null;
  if (opt.height >= 2160) return fpsTag ? `4K ${fpsTag}` : "4K";
  if (opt.height >= 1440) return fpsTag ? `2K ${fpsTag}` : "2K";
  if (opt.height >= 720) return fpsTag ? `HD ${fpsTag}` : "HD";
  return fpsTag;
}

function audioTrackDisplayLabel(track: AudioTrack): string {
  const trimmed = track.label?.trim();
  if (trimmed) return trimmed;
  if (track.languageCode?.trim()) return track.languageCode.trim().toUpperCase();
  return "Default";
}

function renderPlayerErrorIcon(kind: ErrorKind): React.ReactNode {
  switch (kind) {
    case "upcoming":
      return <Clock size={20} />;
    case "restricted":
      return <Lock size={20} />;
    case "unavailable":
      return <Ban size={20} />;
    case "network":
      return <WifiOff size={20} />;
    default:
      return <AlertCircle size={20} />;
  }
}

const INLINE_TIMESTAMP_RE = /\b((?:\d{1,2}:)?[0-5]?\d:[0-5]\d)\b/g;
const CHAPTER_START_RE =
  /^\s*[-•*]?\s*(?:\[|\()?((\d{1,2}:)?[0-5]?\d:[0-5]\d)(?:\]|\))?\s*[-–—:]?\s*(.+)$/;
const CHAPTER_END_RE =
  /^\s*(.+?)\s*[-–—:]?\s*(?:\[|\()?((\d{1,2}:)?[0-5]?\d:[0-5]\d)(?:\]|\))?\s*$/;

function parseChaptersFromDescription(
  description: string | null | undefined,
  durationSec: number
): VideoChapter[] {
  if (!description) return [];
  const found = new Map<number, string>();
  for (const rawLine of description.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const mStart = CHAPTER_START_RE.exec(line);
    if (mStart) {
      const sec = parseTimestampToSeconds(mStart[1]);
      const title = mStart[3].replace(/^[-–—:\s]+/, "").trim();
      if (sec !== null && title && (durationSec <= 0 || sec < durationSec) && !found.has(sec)) {
        found.set(sec, title);
        continue;
      }
    }
    const mEnd = CHAPTER_END_RE.exec(line);
    if (mEnd) {
      const title = mEnd[1].replace(/^[-–—:\s]+/, "").trim();
      const sec = parseTimestampToSeconds(mEnd[2]);
      if (sec !== null && title && (durationSec <= 0 || sec < durationSec) && !found.has(sec)) {
        found.set(sec, title);
      }
    }
  }
  if (found.size < 2) return [];
  const sorted = [...found.entries()].sort((a, b) => a[0] - b[0]);
  return sorted.map(([start, title], idx) => {
    const end = idx + 1 < sorted.length ? sorted[idx + 1][0] : durationSec;
    return { title, startSeconds: start, endSeconds: Math.max(start, end) };
  });
}

const DescriptionWithTimestamps: React.FC<{
  text: string;
  durationSec: number;
  onSeek: (sec: number) => void;
}> = ({ text, durationSec, onSeek }) => {
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const regex = new RegExp(INLINE_TIMESTAMP_RE.source, "g");

  while ((match = regex.exec(text)) !== null) {
    const ts = match[1];
    const startIdx = match.index;
    const sec = parseTimestampToSeconds(ts);
    const valid = sec !== null && (durationSec <= 0 || sec <= durationSec);
    if (startIdx > lastIndex) {
      parts.push(text.slice(lastIndex, startIdx));
    }
    if (valid && sec !== null) {
      parts.push(
        <button
          key={`${startIdx}-${ts}`}
          type="button"
          className="timestamp-link mono"
          onClick={() => onSeek(sec)}
        >
          {ts}
        </button>
      );
    } else {
      parts.push(ts);
    }
    lastIndex = startIdx + ts.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return <>{parts}</>;
};

interface PlayerViewProps {
  video: VideoFeedItem;
  queue: VideoFeedItem[];
  canPlayPrevious: boolean;
  minimized: boolean;
  defaultQuality: string;
  defaultSpeed: number;
  initialPositionSec?: number;
  initialAudioOnly?: boolean;
  localPlaylists: LocalPlaylist[];
  onMinimize: () => void;
  onExpand: () => void;
  onClose: () => void;
  onPlayFromQueue: (video: VideoFeedItem) => void;
  onRemoveFromQueue: (videoId: string) => void;
  onPlayNext: () => void;
  onPlayPrevious: () => void;
  onShuffleQueue: () => void;
  onClearQueue: () => void;
  onOpenChannel?: (channelId: string, channelName?: string) => void;
  onLocalPlaylistUpdated: () => void;
  onHistoryUpdated: () => void;
}

type PopoverType = "none" | "speed" | "quality" | "audio" | "subtitles" | "more";
type DrawerTab = "chapters" | "queue" | "info";

const FS_IDLE_HIDE_MS = 2200;

export const PlayerView: React.FC<PlayerViewProps> = ({
  video,
  queue,
  canPlayPrevious,
  minimized,
  defaultQuality,
  defaultSpeed,
  initialPositionSec = 0,
  initialAudioOnly = false,
  localPlaylists,
  onMinimize,
  onExpand,
  onClose,
  onPlayFromQueue,
  onRemoveFromQueue,
  onPlayNext,
  onPlayPrevious,
  onShuffleQueue,
  onClearQueue,
  onOpenChannel,
  onLocalPlaylistUpdated,
  onHistoryUpdated,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const shakaPlayerRef = useRef<ShakaPlayerInstance | null>(null);
  const manifestUrlRef = useRef<string | null>(null);

  const [resolved, setResolved] = useState<ResolvedVideoStream | null>(null);
  const [selectedStream, setSelectedStream] = useState<StreamOption | null>(null);
  const [selectedAudioTrack, setSelectedAudioTrack] = useState<AudioTrack | null>(null);
  const [selectedSubtitle, setSelectedSubtitle] = useState<SubtitleTrack | null>(null);
  const [dashFailed, setDashFailed] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<UserFacingError | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isEnded, setIsEnded] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedTime, setBufferedTime] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(defaultSpeed || 1.0);
  const [audioOnly, setAudioOnly] = useState(initialAudioOnly);
  const [skipSilence, setSkipSilence] = useState(false);
  const [isSkippingNow, setIsSkippingNow] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPipWindow, setIsPipWindow] = useState(false);
  const [fsControlsVisible, setFsControlsVisible] = useState(true);

  const [popover, setPopover] = useState<PopoverType>("none");
  // Default closed in Cinema Dock mode so the video owns the viewport; user opens on demand
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("chapters");
  const [hudText, setHudText] = useState<string | null>(null);
  const [sleepTimer, setSleepTimer] = useState<SleepTimerState>({ mode: "off", endsAtMs: null });
  const [sleepTick, setSleepTick] = useState(Date.now());
  const [savedToast, setSavedToast] = useState<string | null>(null);

  const [showSaveQueueModal, setShowSaveQueueModal] = useState(false);
  const [saveQueueTab, setSaveQueueTab] = useState<"new" | "existing">("new");
  const [saveQueueName, setSaveQueueName] = useState("");
  const [includeCurrentInSave, setIncludeCurrentInSave] = useState(true);
  const [savingQueue, setSavingQueue] = useState(false);

  const hudTimeoutRef = useRef<number | null>(null);
  const fsIdleTimerRef = useRef<number | null>(null);
  const pointerOverControlsRef = useRef<boolean>(false);
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const pendingSeekRef = useRef<number>(initialPositionSec);
  const hasPlayedRef = useRef<boolean>(false);
  const recoveryAttemptsRef = useRef<number>(0);
  const recoveringRef = useRef<boolean>(false);
  const forceRefreshNextRef = useRef<boolean>(false);
  const selectedStreamRef = useRef<StreamOption | null>(null);
  const selectedAudioRef = useRef<AudioTrack | null>(null);
  const speedRef = useRef<number>(speed);
  const volumeRef = useRef<number>(volume);
  const mutedRef = useRef<boolean>(muted);

  selectedStreamRef.current = selectedStream;
  selectedAudioRef.current = selectedAudioTrack;
  speedRef.current = speed;
  volumeRef.current = volume;
  mutedRef.current = muted;

  useEffect(() => {
    setAudioOnly(initialAudioOnly);
  }, [initialAudioOnly, video.videoId]);

  const clearFsIdleTimer = useCallback(() => {
    if (fsIdleTimerRef.current !== null) {
      window.clearTimeout(fsIdleTimerRef.current);
      fsIdleTimerRef.current = null;
    }
  }, []);

  const scheduleFsHide = useCallback(() => {
    clearFsIdleTimer();
    if (!isFullscreen || !isPlaying || popover !== "none" || pointerOverControlsRef.current) {
      return;
    }
    fsIdleTimerRef.current = window.setTimeout(() => {
      if (!pointerOverControlsRef.current) {
        setFsControlsVisible(false);
      }
    }, FS_IDLE_HIDE_MS);
  }, [clearFsIdleTimer, isFullscreen, isPlaying, popover]);

  const wakeFsControls = useCallback(() => {
    if (!isFullscreen) return;
    setFsControlsVisible(true);
    scheduleFsHide();
  }, [isFullscreen, scheduleFsHide]);

  useEffect(() => {
    if (!isFullscreen) {
      clearFsIdleTimer();
      pointerOverControlsRef.current = false;
      setFsControlsVisible(true);
      return;
    }
    if (!isPlaying || isEnded || loading || Boolean(error) || audioOnly || popover !== "none") {
      clearFsIdleTimer();
      setFsControlsVisible(true);
      return;
    }
    scheduleFsHide();
    return clearFsIdleTimer;
  }, [
    isFullscreen,
    isPlaying,
    isEnded,
    loading,
    error,
    audioOnly,
    popover,
    clearFsIdleTimer,
    scheduleFsHide,
  ]);

  const handleStageMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!isFullscreen) return;
      const last = lastPointerPosRef.current;
      if (last && last.x === e.clientX && last.y === e.clientY) return;
      lastPointerPosRef.current = { x: e.clientX, y: e.clientY };
      wakeFsControls();
    },
    [isFullscreen, wakeFsControls]
  );

  const handleStageMouseLeave = useCallback(() => {
    if (!isFullscreen) return;
    pointerOverControlsRef.current = false;
    if (isPlaying && !isEnded && !loading && !error && !audioOnly && popover === "none") {
      clearFsIdleTimer();
      setFsControlsVisible(false);
    }
  }, [isFullscreen, isPlaying, isEnded, loading, error, audioOnly, popover, clearFsIdleTimer]);

  const flashHud = useCallback((msg: string) => {
    setHudText(msg);
    if (hudTimeoutRef.current) window.clearTimeout(hudTimeoutRef.current);
    hudTimeoutRef.current = window.setTimeout(() => setHudText(null), 900);
  }, []);

  const chapters = useMemo(() => {
    if (!resolved) return [];
    if (resolved.chapters && resolved.chapters.length > 0) return resolved.chapters;
    return parseChaptersFromDescription(resolved.description, duration || resolved.durationSeconds || 0);
  }, [resolved, duration]);

  const audioTracks = useMemo(() => {
    const raw = resolved?.audioTracks ?? [];
    const byLabel = new Map<string, AudioTrack>();
    for (const track of raw) {
      const key = audioTrackDisplayLabel(track).toLowerCase();
      if (!byLabel.has(key)) {
        byLabel.set(key, track);
      }
    }
    return [...byLabel.values()];
  }, [resolved]);

  const subtitles = resolved?.subtitles ?? [];

  const dashManifest = useMemo(() => {
    if (!resolved || dashFailed) return null;
    if (!ensureShakaPolyfills()) return null;
    return buildDashManifest(resolved);
  }, [resolved, dashFailed]);

  const useDashMode = Boolean(
    dashManifest &&
      selectedStream &&
      dashManifest.videoStreamIds.has(selectedStream.id) &&
      (!selectedAudioTrack || dashManifest.audioTrackIds.has(selectedAudioTrack.id))
  );

  const legacyAudioUrl = selectedAudioTrack?.url ?? selectedStream?.audioUrl ?? null;
  const useLegacySplitAudio = Boolean(
    !useDashMode && selectedStream && !selectedStream.isMuxed && legacyAudioUrl
  );

  const isLocalProxyStream = Boolean(
    useDashMode || selectedStream?.videoUrl.startsWith("http://127.0.0.1:")
  );

  const getActiveAudioElement = useCallback((): HTMLMediaElement | null => {
    return useLegacySplitAudio && audioRef.current ? audioRef.current : videoRef.current;
  }, [useLegacySplitAudio]);

  const triggerMidVideoRecovery = useCallback(() => {
    if (recoveringRef.current || recoveryAttemptsRef.current >= 2) {
      return false;
    }
    recoveryAttemptsRef.current += 1;
    recoveringRef.current = true;
    const resumeAt = videoRef.current?.currentTime ?? 0;
    if (Number.isFinite(resumeAt) && resumeAt > 0) {
      pendingSeekRef.current = resumeAt;
    }
    forceRefreshNextRef.current = true;
    flashHud("Reconnecting...");
    setReloadToken((t) => t + 1);
    return true;
  }, [flashHud]);

  const triggerMidVideoRecoveryRef = useRef(triggerMidVideoRecovery);
  triggerMidVideoRecoveryRef.current = triggerMidVideoRecovery;

  useEffect(() => {
    hasPlayedRef.current = false;
    recoveryAttemptsRef.current = 0;
    recoveringRef.current = false;
    forceRefreshNextRef.current = false;
  }, [video.videoId]);

  useEffect(() => {
    let cancelled = false;
    const forceRefresh = forceRefreshNextRef.current;
    forceRefreshNextRef.current = false;

    if (!forceRefresh) {
      setLoading(true);
      setResolved(null);
      setSelectedStream(null);
      setSelectedAudioTrack(null);
      setSelectedSubtitle(null);
      setCurrentTime(0);
      setDuration(0);
      setBufferedTime(0);
      pendingSeekRef.current = initialPositionSec;
    }
    setError(null);
    setDashFailed(false);
    setIsEnded(false);

    bridge
      .resolveVideoStream(video.videoId, forceRefresh)
      .then((data) => {
        if (cancelled) return;
        recoveringRef.current = false;
        setResolved(data);
        setDuration(data.durationSeconds || 0);
        const preferredHeight =
          (forceRefresh ? selectedStreamRef.current?.height : undefined) ??
          (Number(defaultQuality) || 1080);
        const match =
          data.streams.find((s) => s.height <= preferredHeight) ??
          data.streams[data.streams.length - 1] ??
          null;
        setSelectedStream(match);

        const prevAudioLabel = forceRefresh ? selectedAudioRef.current?.label : null;
        const defaultAudio =
          (prevAudioLabel
            ? data.audioTracks?.find((a) => a.label === prevAudioLabel)
            : undefined) ??
          data.audioTracks?.find((a) => a.isOriginal) ??
          data.audioTracks?.[0] ??
          null;
        setSelectedAudioTrack(defaultAudio);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        recoveringRef.current = false;
        setError(translateError(err, "playback"));
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [video.videoId, defaultQuality, initialPositionSec, reloadToken]);

  useEffect(() => {
    const nextId = queue[0]?.videoId;
    if (!nextId || !resolved || nextId === video.videoId) return;
    void bridge.prefetchVideoStream(nextId);
  }, [queue[0]?.videoId, resolved, video.videoId]);

  const selectShakaVariant = useCallback(
    (player: ShakaPlayerInstance, stream: StreamOption, audio: AudioTrack | null) => {
      const tracks: ShakaTrack[] = player.getVariantTracks();
      if (!tracks.length) return;
      const exactBoth =
        audio
          ? tracks.find(
              (t) => t.originalVideoId === stream.id && t.originalAudioId === audio.id
            ) ??
            tracks.find(
              (t) => t.height === stream.height && t.originalAudioId === audio.id
            )
          : undefined;
      const fallback =
        exactBoth ??
        tracks.find((t) => t.originalVideoId === stream.id) ??
        tracks.find((t) => t.height === stream.height) ??
        tracks[0];
      if (fallback) {
        player.selectVariantTrack(fallback, true);
      }
    },
    []
  );

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!useDashMode || !dashManifest || !videoEl) {
      if (shakaPlayerRef.current) {
        const old = shakaPlayerRef.current;
        shakaPlayerRef.current = null;
        void old.destroy().catch(() => {});
      }
      if (manifestUrlRef.current) {
        URL.revokeObjectURL(manifestUrlRef.current);
        manifestUrlRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const player = new shaka.Player();
    shakaPlayerRef.current = player;

    const onShakaError = () => {
      if (cancelled) return;
      if (hasPlayedRef.current && triggerMidVideoRecoveryRef.current()) {
        return;
      }
      setDashFailed(true);
    };
    player.addEventListener("error", onShakaError);

    const blob = new Blob([dashManifest.xml], { type: "application/dash+xml" });
    const manifestUrl = URL.createObjectURL(blob);
    manifestUrlRef.current = manifestUrl;

    (async () => {
      try {
        await player.attach(videoEl);
        if (cancelled) return;

        player.configure({
          abr: {
            enabled: false,
            defaultBandwidthEstimate: 50_000_000,
          },
          streaming: {
            bufferingGoal: 20,
            rebufferingGoal: 1.5,
            bufferBehind: 20,
            stallThreshold: 3,
            stallSkip: 0.1,
            retryParameters: {
              maxAttempts: 4,
              baseDelay: 300,
              backoffFactor: 1.8,
              timeout: 25_000,
            },
          },
        });

        const startAt = pendingSeekRef.current > 0 ? pendingSeekRef.current : null;
        await player.load(manifestUrl, startAt, "application/dash+xml");
        if (cancelled) return;

        pendingSeekRef.current = 0;
        if (selectedStreamRef.current) {
          selectShakaVariant(player, selectedStreamRef.current, selectedAudioRef.current);
        }

        videoEl.playbackRate = speedRef.current;
        videoEl.volume = volumeRef.current;
        videoEl.muted = mutedRef.current;

        try {
          await videoEl.play();
          if (!cancelled) setIsPlaying(true);
        } catch {
          // ignore autoplay restriction
        }
      } catch {
        if (!cancelled) {
          setDashFailed(true);
        }
      }
    })();

    return () => {
      cancelled = true;
      player.removeEventListener("error", onShakaError);
      if (shakaPlayerRef.current === player) {
        shakaPlayerRef.current = null;
      }
      void player.destroy().catch(() => {});
      if (manifestUrlRef.current === manifestUrl) {
        manifestUrlRef.current = null;
      }
      URL.revokeObjectURL(manifestUrl);
    };
  }, [useDashMode, dashManifest, selectShakaVariant]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const applyTrackMode = () => {
      for (let i = 0; i < v.textTracks.length; i++) {
        v.textTracks[i].mode = selectedSubtitle ? "showing" : "disabled";
      }
    };
    applyTrackMode();
    const id = window.setTimeout(applyTrackMode, 120);
    return () => window.clearTimeout(id);
  }, [selectedSubtitle, selectedStream, useDashMode]);

  useEffect(() => {
    if (!skipSilence || !isPlaying || !isLocalProxyStream) {
      setIsSkippingNow(false);
      if (videoRef.current) videoRef.current.playbackRate = speed;
      if (audioRef.current && useLegacySplitAudio) audioRef.current.playbackRate = speed;
      return;
    }

    const activeMedia = getActiveAudioElement();
    if (!activeMedia) return;

    const graph = getOrCreateAudioGraph(activeMedia);
    if (!graph) return;

    let silentTicks = 0;
    let skipping = false;
    const id = window.setInterval(() => {
      const v = videoRef.current;
      const a = audioRef.current;
      if (!v || v.paused || v.ended) return;

      graph.analyser.getByteTimeDomainData(graph.timeData);
      let sumSq = 0;
      for (let i = 0; i < graph.timeData.length; i++) {
        const norm = (graph.timeData[i] - 128) / 128;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / graph.timeData.length);

      if (rms < 0.014) {
        silentTicks += 1;
        if (!skipping && silentTicks >= 3) {
          skipping = true;
          const boost = Math.min(3.0, Math.max(speedRef.current * 1.85, 2.25));
          v.playbackRate = boost;
          if (a && useLegacySplitAudio) a.playbackRate = boost;
          setIsSkippingNow(true);
        }
      } else if (rms >= 0.018) {
        silentTicks = 0;
        if (skipping) {
          skipping = false;
          v.playbackRate = speedRef.current;
          if (a && useLegacySplitAudio) a.playbackRate = speedRef.current;
          setIsSkippingNow(false);
        }
      }
    }, 80);

    return () => {
      window.clearInterval(id);
      setIsSkippingNow(false);
      if (videoRef.current) videoRef.current.playbackRate = speedRef.current;
      if (audioRef.current && useLegacySplitAudio) audioRef.current.playbackRate = speedRef.current;
    };
  }, [skipSilence, isPlaying, speed, useLegacySplitAudio, isLocalProxyStream, getActiveAudioElement]);

  useEffect(() => {
    const v = videoRef.current;
    const a = audioRef.current;
    if (v) {
      if (!isSkippingNow) v.playbackRate = speed;
      v.volume = useLegacySplitAudio ? 0 : volume;
      v.muted = useLegacySplitAudio ? true : muted;
    }
    if (a && useLegacySplitAudio) {
      if (!isSkippingNow) a.playbackRate = speed;
      a.volume = volume;
      a.muted = muted;
    }
  }, [speed, volume, muted, useLegacySplitAudio, isSkippingNow]);

  const persistProgress = useCallback(() => {
    const v = videoRef.current;
    if (!v || !resolved) return;
    const posMs = Math.floor((v.currentTime || 0) * 1000);
    const durMs = Math.floor((v.duration || resolved.durationSeconds || 0) * 1000);
    if (posMs < 1500 && durMs <= 0) return;

    bridge
      .upsertWatchHistory({
        videoId: resolved.videoId,
        title: resolved.title,
        channelName: resolved.channelName,
        channelId: resolved.channelId,
        thumbnailUrl: resolved.thumbnailUrl,
        positionMs: posMs,
        durationMs: durMs,
        watchedAt: Date.now(),
      })
      .then(() => onHistoryUpdated())
      .catch(() => {});
  }, [resolved, onHistoryUpdated]);

  useEffect(() => {
    if (!isPlaying) return;
    const id = window.setInterval(persistProgress, 5000);
    return () => window.clearInterval(id);
  }, [isPlaying, persistProgress]);

  useEffect(() => {
    if (sleepTimer.mode !== "duration" || !sleepTimer.endsAtMs) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setSleepTick(now);
      if (sleepTimer.endsAtMs && now >= sleepTimer.endsAtMs) {
        videoRef.current?.pause();
        audioRef.current?.pause();
        setSleepTimer({ mode: "off", endsAtMs: null });
        flashHud("Sleep Timer · Paused");
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [sleepTimer, flashHud]);

  const syncPlay = useCallback(async () => {
    const v = videoRef.current;
    const a = audioRef.current;
    if (!v) return;
    try {
      setIsEnded(false);
      await v.play();
      if (a && useLegacySplitAudio) {
        a.currentTime = v.currentTime;
        await a.play();
      }
      setIsPlaying(true);
    } catch {
      // ignore autoplay block
    }
  }, [useLegacySplitAudio]);

  const syncPause = useCallback(() => {
    videoRef.current?.pause();
    audioRef.current?.pause();
    setIsPlaying(false);
    persistProgress();
  }, [persistProgress]);

  const togglePlay = useCallback(() => {
    if (isEnded) {
      if (videoRef.current) {
        videoRef.current.currentTime = 0;
      }
      if (audioRef.current && useLegacySplitAudio) {
        audioRef.current.currentTime = 0;
      }
      syncPlay();
      return;
    }
    if (isPlaying) {
      syncPause();
      flashHud("Paused");
    } else {
      syncPlay();
      flashHud("Playing");
    }
  }, [isEnded, isPlaying, useLegacySplitAudio, syncPlay, syncPause, flashHud]);

  const seekTo = useCallback(
    (seconds: number) => {
      const v = videoRef.current;
      const a = audioRef.current;
      if (!v) return;
      const maxDur = v.duration || duration || 0;
      const safeMax = maxDur > 0.3 ? maxDur - 0.15 : maxDur;
      const clamped = Math.min(safeMax, Math.max(0, seconds));
      v.currentTime = clamped;
      if (a && useLegacySplitAudio) {
        a.currentTime = clamped;
      }
      setCurrentTime(clamped);
      if (isEnded && clamped < maxDur - 0.5) {
        setIsEnded(false);
      }
    },
    [duration, useLegacySplitAudio, isEnded]
  );

  const handlePreviousTrack = useCallback(() => {
    const pos = videoRef.current?.currentTime ?? 0;
    if (pos > 3 || !canPlayPrevious) {
      seekTo(0);
      syncPlay();
      flashHud("Restarted");
      return;
    }
    onPlayPrevious();
  }, [canPlayPrevious, seekTo, syncPlay, flashHud, onPlayPrevious]);

  const handleQualitySwitch = (option: StreamOption) => {
    const inDash = Boolean(
      dashManifest &&
        dashManifest.videoStreamIds.has(option.id) &&
        (!selectedAudioTrack || dashManifest.audioTrackIds.has(selectedAudioTrack.id))
    );
    if (useDashMode && inDash && shakaPlayerRef.current) {
      selectShakaVariant(shakaPlayerRef.current, option, selectedAudioTrack);
      setSelectedStream(option);
      setPopover("none");
      flashHud(`Quality · ${option.height}p`);
      return;
    }

    const resumeAt = videoRef.current?.currentTime ?? 0;
    pendingSeekRef.current = resumeAt;
    setSelectedStream(option);
    setPopover("none");
    flashHud(`Quality · ${option.height}p`);
  };

  const handleAudioSwitch = (track: AudioTrack) => {
    const label = audioTrackDisplayLabel(track);
    const inDash = Boolean(
      dashManifest &&
        selectedStream &&
        dashManifest.videoStreamIds.has(selectedStream.id) &&
        dashManifest.audioTrackIds.has(track.id)
    );
    if (useDashMode && inDash && shakaPlayerRef.current && selectedStream) {
      selectShakaVariant(shakaPlayerRef.current, selectedStream, track);
      setSelectedAudioTrack(track);
      setPopover("none");
      flashHud(`Audio · ${label}`);
      return;
    }

    const resumeAt = videoRef.current?.currentTime ?? 0;
    pendingSeekRef.current = resumeAt;
    setSelectedAudioTrack(track);
    setPopover("none");
    flashHud(`Audio · ${label}`);
  };

  const handleSubtitleSwitch = (sub: SubtitleTrack | null) => {
    setSelectedSubtitle(sub);
    setPopover("none");
    flashHud(sub ? `Subtitles · ${sub.displayName}` : "Subtitles Off");
  };

  const toggleSubtitlesShortcut = useCallback(() => {
    if (!subtitles.length) return;
    if (selectedSubtitle) {
      setSelectedSubtitle(null);
      flashHud("Subtitles Off");
    } else {
      const preferred =
        subtitles.find((s) => s.languageCode.toLowerCase().startsWith("en") && !s.isAutoGenerated) ??
        subtitles.find((s) => s.languageCode.toLowerCase().startsWith("en")) ??
        subtitles[0];
      setSelectedSubtitle(preferred);
      flashHud(`Subtitles · ${preferred.displayName}`);
    }
  }, [subtitles, selectedSubtitle, flashHud]);

  const toggleFullscreen = useCallback(async () => {
    const next = !isFullscreen;
    setIsFullscreen(next);
    setFsControlsVisible(true);
    if (next) setDrawerOpen(false);
    await bridge.windowControls.setFullscreen(next);
  }, [isFullscreen]);

  const togglePipWindow = useCallback(async () => {
    const next = !isPipWindow;
    setIsPipWindow(next);
    await bridge.setPipMode(next);
  }, [isPipWindow]);

  useEffect(() => {
    return () => {
      clearFsIdleTimer();
      if (isPipWindow) {
        bridge.setPipMode(false).catch(() => {});
      }
      if (isFullscreen) {
        bridge.windowControls.setFullscreen(false).catch(() => {});
      }
    };
  }, [isPipWindow, isFullscreen, clearFsIdleTimer]);

  useEffect(() => {
    if (minimized || showSaveQueueModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

      if (e.code === "Space" || e.key.toLowerCase() === "k") {
        e.preventDefault();
        togglePlay();
      } else if (e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        if (queue.length > 0) onPlayNext();
      } else if (e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        handlePreviousTrack();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) + 5);
        flashHud("+5s");
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) - 5);
        flashHud("-5s");
      } else if (e.key.toLowerCase() === "l") {
        e.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) + 10);
        flashHud("+10s");
      } else if (e.key.toLowerCase() === "j") {
        e.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) - 10);
        flashHud("-10s");
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setMuted(false);
        setVolume((v) => {
          const next = Math.min(1, Number((v + 0.1).toFixed(2)));
          flashHud(`Volume ${Math.round(next * 100)}%`);
          return next;
        });
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setVolume((v) => {
          const next = Math.max(0, Number((v - 0.1).toFixed(2)));
          flashHud(`Volume ${Math.round(next * 100)}%`);
          return next;
        });
      } else if (e.key.toLowerCase() === "m") {
        e.preventDefault();
        setMuted((m) => {
          flashHud(!m ? "Muted" : "Unmuted");
          return !m;
        });
      } else if (e.key.toLowerCase() === "c") {
        e.preventDefault();
        toggleSubtitlesShortcut();
      } else if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === ">") {
        e.preventDefault();
        setSpeed((s) => {
          const next = Math.min(3, Number((s + 0.25).toFixed(2)));
          flashHud(`${next.toFixed(2)}x`);
          return next;
        });
      } else if (e.key === "<") {
        e.preventDefault();
        setSpeed((s) => {
          const next = Math.max(0.25, Number((s - 0.25).toFixed(2)));
          flashHud(`${next.toFixed(2)}x`);
          return next;
        });
      } else if (e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        togglePipWindow();
      } else if (e.key.toLowerCase() === "p") {
        e.preventDefault();
        onMinimize();
      } else if (e.key === "Escape") {
        if (popover !== "none") {
          setPopover("none");
        } else if (drawerOpen) {
          setDrawerOpen(false);
        } else if (isPipWindow) {
          togglePipWindow();
        } else if (isFullscreen) {
          toggleFullscreen();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    minimized,
    showSaveQueueModal,
    togglePlay,
    handlePreviousTrack,
    onPlayNext,
    queue.length,
    seekTo,
    flashHud,
    toggleSubtitlesShortcut,
    toggleFullscreen,
    togglePipWindow,
    onMinimize,
    popover,
    drawerOpen,
    isPipWindow,
    isFullscreen,
  ]);

  useEffect(() => {
    if (!("mediaSession" in navigator) || !resolved) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: resolved.title,
      artist: resolved.channelName,
      artwork: [{ src: resolved.thumbnailUrl, sizes: "512x288", type: "image/jpeg" }],
    });
    navigator.mediaSession.setActionHandler("play", () => syncPlay());
    navigator.mediaSession.setActionHandler("pause", () => syncPause());
    navigator.mediaSession.setActionHandler("previoustrack", () => handlePreviousTrack());
    navigator.mediaSession.setActionHandler("nexttrack", queue.length > 0 ? onPlayNext : null);
  }, [resolved, syncPlay, syncPause, handlePreviousTrack, queue.length, onPlayNext]);

  const activeChapter = useMemo(() => {
    if (!chapters.length) return null;
    return (
      chapters.find(
        (c) => currentTime >= c.startSeconds && currentTime < c.endSeconds
      ) ?? null
    );
  }, [chapters, currentTime]);

  const showToast = (msg: string) => {
    setSavedToast(msg);
    setTimeout(() => setSavedToast(null), 2000);
  };

  const handleSaveToLocalPlaylist = async (playlistId: string, playlistName: string) => {
    await bridge.addVideoToLocalPlaylist({
      playlistId,
      videoId: video.videoId,
      title: resolved?.title ?? video.title,
      channelName: resolved?.channelName ?? video.channelName,
      channelId: resolved?.channelId ?? video.channelId,
      thumbnailUrl: resolved?.thumbnailUrl ?? video.thumbnailUrl,
      durationSeconds: Math.floor(duration || video.durationSeconds || 0),
      addedAt: Date.now(),
    });
    onLocalPlaylistUpdated();
    setPopover("none");
    showToast(`Saved to ${playlistName}`);
  };

  const buildQueueItemsToSave = () => {
    const items: VideoFeedItem[] = [];
    if (includeCurrentInSave) {
      items.push({
        videoId: video.videoId,
        title: resolved?.title ?? video.title,
        channelName: resolved?.channelName ?? video.channelName,
        channelId: resolved?.channelId ?? video.channelId,
        thumbnailUrl: resolved?.thumbnailUrl ?? video.thumbnailUrl,
        publishedAt: video.publishedAt,
        durationSeconds: Math.floor(duration || video.durationSeconds || 0),
        isShort: video.isShort,
      });
    }
    for (const qItem of queue) {
      if (!items.some((i) => i.videoId === qItem.videoId)) {
        items.push(qItem);
      }
    }
    return items;
  };

  const handleSaveQueueToNew = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = saveQueueName.trim();
    const items = buildQueueItemsToSave();
    if (!name || items.length === 0) return;
    setSavingQueue(true);
    try {
      const created = await bridge.createLocalPlaylist(name);
      for (const item of items) {
        await bridge.addVideoToLocalPlaylist({
          playlistId: created.id,
          videoId: item.videoId,
          title: item.title,
          channelName: item.channelName,
          channelId: item.channelId,
          thumbnailUrl: item.thumbnailUrl,
          durationSeconds: Math.floor(item.durationSeconds || 0),
          addedAt: Date.now(),
        });
      }
      onLocalPlaylistUpdated();
      setShowSaveQueueModal(false);
      setSaveQueueName("");
      showToast(`Saved ${items.length} video${items.length === 1 ? "" : "s"} to ${created.name}`);
    } finally {
      setSavingQueue(false);
    }
  };

  const handleSaveQueueToExisting = async (playlistId: string, playlistName: string) => {
    const items = buildQueueItemsToSave();
    if (items.length === 0) return;
    setSavingQueue(true);
    try {
      for (const item of items) {
        await bridge.addVideoToLocalPlaylist({
          playlistId,
          videoId: item.videoId,
          title: item.title,
          channelName: item.channelName,
          channelId: item.channelId,
          thumbnailUrl: item.thumbnailUrl,
          durationSeconds: Math.floor(item.durationSeconds || 0),
          addedAt: Date.now(),
        });
      }
      onLocalPlaylistUpdated();
      setShowSaveQueueModal(false);
      showToast(`Added ${items.length} video${items.length === 1 ? "" : "s"} to ${playlistName}`);
    } finally {
      setSavingQueue(false);
    }
  };

  const sleepRemainingMs =
    sleepTimer.mode === "duration" && sleepTimer.endsAtMs
      ? Math.max(0, sleepTimer.endsAtMs - sleepTick)
      : 0;

  const progressRatio = duration > 0 ? currentTime / duration : 0;
  const activeChannelId = resolved?.channelId || video.channelId;
  const activeChannelName = resolved?.channelName ?? video.channelName;
  const showAudioDesk = Boolean(audioOnly && !loading && !error && selectedStream);

  const fsControlsHidden = Boolean(
    isFullscreen &&
      !isPipWindow &&
      !fsControlsVisible &&
      isPlaying &&
      !isEnded &&
      !loading &&
      !error &&
      !audioOnly &&
      popover === "none" &&
      !drawerOpen
  );

  const handleControlsPointerEnter = () => {
    pointerOverControlsRef.current = true;
    clearFsIdleTimer();
    if (isFullscreen) setFsControlsVisible(true);
  };

  const handleControlsPointerLeave = () => {
    pointerOverControlsRef.current = false;
    scheduleFsHide();
  };

  const drawerBadgeCount = chapters.length + queue.length;

  return (
    <>
      <div
        ref={stageRef}
        className={`player-backdrop cinema-dock ${minimized ? "minimized" : ""} ${
          isPipWindow ? "pip-window" : ""
        } ${isFullscreen && !isPipWindow ? "fullscreen" : ""} ${
          fsControlsHidden ? "fs-controls-hidden" : ""
        }`}
        onMouseMove={handleStageMouseMove}
        onMouseLeave={handleStageMouseLeave}
      >
        <div className="player-stage-layout">
          <div className="player-video-column">
            {/* Floating Cinema Top Pill (hidden in PiP; auto-hides in Fullscreen) */}
            {!isPipWindow && (
              <div
                className="cinema-top-bar"
                onMouseEnter={handleControlsPointerEnter}
                onMouseLeave={handleControlsPointerLeave}
              >
                <div className="cinema-top-left">
                  <button
                    type="button"
                    className="cinema-pill-btn"
                    onClick={onMinimize}
                    title="Minimize to Mini-Player (P)"
                  >
                    <ChevronDown size={15} />
                    <span>Mini</span>
                  </button>
                  {!showAudioDesk && (
                    <FullscreenTitlePill
                      title={resolved?.title ?? video.title}
                      channelName={activeChannelName}
                      channelId={activeChannelId}
                      isFullscreen={isFullscreen}
                      controlsHidden={fsControlsHidden}
                      onOpenChannel={onOpenChannel}
                    />
                  )}
                </div>

                <div className="cinema-top-right">
                  {savedToast && <span className="pending-pill">{savedToast}</span>}
                  {!isFullscreen && (
                    <button
                      type="button"
                      className={`cinema-pill-btn${drawerOpen ? " active" : ""}`}
                      onClick={() => setDrawerOpen((o) => !o)}
                      aria-expanded={drawerOpen}
                    >
                      <ListMusic size={14} />
                      <span>Drawer</span>
                      {drawerBadgeCount > 0 && (
                        <span className="cinema-count-badge mono">{drawerBadgeCount}</span>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    className="cinema-icon-btn"
                    onClick={onClose}
                    title="Close Player"
                    aria-label="Close Player"
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>
            )}

            <div
              className="video-viewport"
              onClick={() => {
                if (popover !== "none") {
                  setPopover("none");
                } else if (drawerOpen) {
                  setDrawerOpen(false);
                } else if (!loading && !error) {
                  togglePlay();
                }
              }}
              onDoubleClick={toggleFullscreen}
            >
              {isPipWindow && (
                <div
                  data-tauri-drag-region
                  className="player-pip-bar"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="ctrl-btn"
                    onClick={togglePipWindow}
                    title="Exit Always-on-Top PiP"
                    aria-label="Exit Always-on-Top PiP"
                  >
                    <ArrowLeft size={14} />
                  </button>
                  <button
                    type="button"
                    className="ctrl-btn"
                    onClick={onClose}
                    title="Close"
                    aria-label="Close"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}

              {loading && (
                <div className="player-loading-pill">
                  <Loader2 size={16} className="spin" />
                  <span>Loading stream...</span>
                </div>
              )}

              {error && !loading && (
                <div className="player-error-card" onClick={(e) => e.stopPropagation()}>
                  <div
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: "50%",
                      background: "rgba(255, 255, 255, 0.08)",
                      border: "1px solid rgba(255, 255, 255, 0.14)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      color: "#f4f4f6",
                      marginBottom: 4,
                    }}
                    aria-hidden="true"
                  >
                    {renderPlayerErrorIcon(error.kind)}
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 600 }}>{error.title}</div>
                  <div style={{ fontSize: 12.5, color: "#a1a1aa", lineHeight: 1.5 }}>
                    {error.message}
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                    {error.canRetry && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          recoveryAttemptsRef.current = 0;
                          forceRefreshNextRef.current = true;
                          setReloadToken((t) => t + 1);
                        }}
                      >
                        <RotateCcw size={13} /> Retry
                      </button>
                    )}
                    <button type="button" className="btn btn-sm" onClick={onClose}>
                      Return to Feed
                    </button>
                  </div>
                </div>
              )}

              {selectedStream && (
                <>
                  <video
                    key={
                      useDashMode
                        ? `dash-${video.videoId}`
                        : `direct-${video.videoId}-${selectedStream.id}`
                    }
                    ref={videoRef}
                    crossOrigin={isLocalProxyStream ? "anonymous" : undefined}
                    src={useDashMode ? undefined : selectedStream.videoUrl}
                    playsInline
                    style={
                      audioOnly
                        ? {
                            opacity: 0,
                            pointerEvents: "none",
                            position: "absolute",
                            width: 1,
                            height: 1,
                          }
                        : undefined
                    }
                    onLoadedMetadata={(e) => {
                      const el = e.currentTarget;
                      if (Number.isFinite(el.duration) && el.duration > 0) {
                        setDuration(el.duration);
                      }
                      if (!useDashMode) {
                        if (pendingSeekRef.current > 0) {
                          el.currentTime = pendingSeekRef.current;
                          if (audioRef.current && useLegacySplitAudio) {
                            audioRef.current.currentTime = pendingSeekRef.current;
                          }
                          pendingSeekRef.current = 0;
                        }
                        el.playbackRate = speed;
                        el.volume = useLegacySplitAudio ? 0 : volume;
                        el.muted = useLegacySplitAudio ? true : muted;
                        syncPlay();
                      }
                    }}
                    onError={(e) => {
                      if (!useDashMode) {
                        const mediaErr = e.currentTarget.error;
                        if (mediaErr && mediaErr.code === 1) return;
                        if (!triggerMidVideoRecoveryRef.current()) {
                          setError({
                            title: "Playback Interrupted",
                            message: "Playback was interrupted. Click Retry to resume.",
                            kind: "network",
                            canRetry: true,
                          });
                        }
                      }
                    }}
                    onTimeUpdate={(e) => {
                      const v = e.currentTarget;
                      setCurrentTime(v.currentTime);
                      if (v.buffered.length > 0) {
                        let bufEnd = v.buffered.end(v.buffered.length - 1);
                        for (let i = 0; i < v.buffered.length; i++) {
                          if (
                            v.currentTime >= v.buffered.start(i) - 0.5 &&
                            v.currentTime <= v.buffered.end(i) + 0.5
                          ) {
                            bufEnd = v.buffered.end(i);
                            break;
                          }
                        }
                        setBufferedTime(bufEnd);
                      }
                      const a = audioRef.current;
                      if (a && useLegacySplitAudio && !v.paused && !v.seeking) {
                        const drift = Math.abs(a.currentTime - v.currentTime);
                        if (drift > 0.35) {
                          a.currentTime = v.currentTime;
                        }
                        if (a.paused && a.readyState >= 2) {
                          a.play().catch(() => {});
                        }
                      }
                    }}
                    onSeeking={() => {
                      if (audioRef.current && useLegacySplitAudio) {
                        audioRef.current.pause();
                      }
                    }}
                    onSeeked={(e) => {
                      const a = audioRef.current;
                      const v = e.currentTarget;
                      if (a && useLegacySplitAudio) {
                        a.currentTime = v.currentTime;
                        if (!v.paused) {
                          a.play().catch(() => {});
                        }
                      }
                    }}
                    onWaiting={() => {
                      if (audioRef.current && useLegacySplitAudio) {
                        audioRef.current.pause();
                      }
                    }}
                    onPlaying={() => {
                      hasPlayedRef.current = true;
                      recoveryAttemptsRef.current = 0;
                      setIsPlaying(true);
                      if (audioRef.current && useLegacySplitAudio) {
                        audioRef.current.currentTime = videoRef.current?.currentTime ?? 0;
                        audioRef.current.play().catch(() => {});
                      }
                    }}
                    onPause={() => {
                      setIsPlaying(false);
                      if (audioRef.current && useLegacySplitAudio) {
                        audioRef.current.pause();
                      }
                    }}
                    onEnded={() => {
                      setIsPlaying(false);
                      audioRef.current?.pause();
                      persistProgress();
                      if (sleepTimer.mode === "end_of_video") {
                        setSleepTimer({ mode: "off", endsAtMs: null });
                        setIsEnded(true);
                        flashHud("Sleep Timer · Stopped after video");
                      } else if (queue.length > 0) {
                        onPlayNext();
                      } else {
                        setIsEnded(true);
                      }
                    }}
                  >
                    {selectedSubtitle && (
                      <track
                        key={selectedSubtitle.url}
                        kind="subtitles"
                        src={selectedSubtitle.url}
                        srcLang={selectedSubtitle.languageCode || "en"}
                        label={selectedSubtitle.displayName}
                        default
                      />
                    )}
                  </video>

                  {useLegacySplitAudio && legacyAudioUrl && (
                    <audio
                      key={legacyAudioUrl}
                      ref={audioRef}
                      crossOrigin={
                        legacyAudioUrl.startsWith("http://127.0.0.1:") ? "anonymous" : undefined
                      }
                      src={legacyAudioUrl}
                      preload="auto"
                      onLoadedMetadata={(e) => {
                        const a = e.currentTarget;
                        const v = videoRef.current;
                        a.playbackRate = speedRef.current;
                        a.volume = volumeRef.current;
                        a.muted = mutedRef.current;
                        if (v) {
                          a.currentTime = v.currentTime;
                          if (!v.paused) {
                            a.play().catch(() => {});
                          }
                        }
                      }}
                    />
                  )}

                  {showAudioDesk && (
                    <AudioOnlyStage
                      title={resolved?.title ?? video.title}
                      channelName={activeChannelName}
                      channelId={activeChannelId}
                      thumbnailUrl={resolved?.thumbnailUrl ?? video.thumbnailUrl}
                      chapterTitle={activeChapter?.title ?? null}
                      speed={speed}
                      audioLangTag={
                        selectedAudioTrack?.languageCode?.split("-")[0] ?? null
                      }
                      skipSilence={skipSilence}
                      isPlaying={isPlaying}
                      canAnalyseAudio={isLocalProxyStream}
                      getMediaElement={getActiveAudioElement}
                      onShowVideo={() => {
                        setAudioOnly(false);
                        flashHud("Video Restored");
                      }}
                      onMinimize={onMinimize}
                      onOpenChannel={onOpenChannel}
                    />
                  )}
                </>
              )}

              {hudText && <div className="gesture-hud mono">{hudText}</div>}

              {isEnded && (
                <div className="ended-overlay" onClick={(e) => e.stopPropagation()}>
                  <div className="ended-card">
                    <div
                      className="mono"
                      style={{
                        fontSize: 10.5,
                        letterSpacing: "0.16em",
                        textTransform: "uppercase",
                        color: "#a1a1aa",
                      }}
                    >
                      Finished Watching
                    </div>
                    <div style={{ fontSize: 17, fontWeight: 600, lineHeight: 1.35 }}>
                      {resolved?.title ?? video.title}
                    </div>
                    <div
                      style={{
                        display: "flex",
                        gap: 8,
                        marginTop: 6,
                        flexWrap: "wrap",
                        justifyContent: "center",
                      }}
                    >
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => {
                          seekTo(0);
                          syncPlay();
                        }}
                      >
                        <RotateCcw size={14} /> Replay
                      </button>
                      {queue.length > 0 && (
                        <button type="button" className="btn" onClick={onPlayNext}>
                          <SkipForward size={14} /> Play Next in Queue
                        </button>
                      )}
                      <button type="button" className="btn btn-ghost" onClick={onClose}>
                        Back to Feed
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {popover === "speed" && (
              <div
                onMouseEnter={handleControlsPointerEnter}
                onMouseLeave={handleControlsPointerLeave}
              >
                <PlaybackSpeedDial
                  speed={speed}
                  onChange={(next) => {
                    setSpeed(next);
                    flashHud(`${next.toFixed(2)}x`);
                  }}
                />
              </div>
            )}

            {popover === "quality" && resolved && (
              <div
                className="player-popover"
                style={{ width: 204 }}
                onMouseEnter={handleControlsPointerEnter}
                onMouseLeave={handleControlsPointerLeave}
              >
                <div className="panel-title" style={{ marginBottom: 8 }}>
                  Video Quality
                </div>
                <div className="row-list">
                  {resolved.streams.map((opt) => {
                    const badge = qualityBadge(opt);
                    return (
                      <button
                        type="button"
                        key={opt.id}
                        className={`chapter-row ${selectedStream?.id === opt.id ? "active" : ""}`}
                        onClick={() => handleQualitySwitch(opt)}
                      >
                        <span className="mono">{opt.height}p</span>
                        {badge && (
                          <span className="mono" style={{ fontSize: 11, color: "#a1a1aa" }}>
                            {badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {popover === "audio" && audioTracks.length > 1 && (
              <div
                className="player-popover"
                style={{ width: 244, maxHeight: 300, overflowY: "auto" }}
                onMouseEnter={handleControlsPointerEnter}
                onMouseLeave={handleControlsPointerLeave}
              >
                <div className="panel-title" style={{ marginBottom: 8 }}>
                  Audio Track
                </div>
                <div className="row-list">
                  {audioTracks.map((track) => (
                    <button
                      type="button"
                      key={track.id}
                      className={`chapter-row ${selectedAudioTrack?.id === track.id ? "active" : ""}`}
                      onClick={() => handleAudioSwitch(track)}
                    >
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {audioTrackDisplayLabel(track)}
                      </span>
                      {track.isOriginal && (
                        <span
                          className="mono"
                          style={{ fontSize: 10.5, color: "#a1a1aa", flexShrink: 0 }}
                        >
                          Original
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {popover === "subtitles" && (
              <div
                className="player-popover"
                style={{ width: 244, maxHeight: 300, overflowY: "auto" }}
                onMouseEnter={handleControlsPointerEnter}
                onMouseLeave={handleControlsPointerLeave}
              >
                <div className="panel-title" style={{ marginBottom: 8 }}>
                  Subtitles / CC
                </div>
                <div className="row-list">
                  <button
                    type="button"
                    className={`chapter-row ${selectedSubtitle === null ? "active" : ""}`}
                    onClick={() => handleSubtitleSwitch(null)}
                  >
                    <span>Off</span>
                  </button>
                  {subtitles.length === 0 ? (
                    <div style={{ fontSize: 12, color: "#a1a1aa", padding: "6px 8px" }}>
                      No captions available for this video.
                    </div>
                  ) : (
                    subtitles.map((sub) => (
                      <button
                        type="button"
                        key={`${sub.languageCode}-${sub.displayName}`}
                        className={`chapter-row ${
                          selectedSubtitle?.url === sub.url ? "active" : ""
                        }`}
                        onClick={() => handleSubtitleSwitch(sub)}
                      >
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {sub.displayName}
                        </span>
                        {sub.isAutoGenerated && (
                          <span
                            className="mono"
                            style={{ fontSize: 10.5, color: "#a1a1aa", flexShrink: 0 }}
                          >
                            Auto
                          </span>
                        )}
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}

            {popover === "more" && (
              <div
                className="player-popover cinema-more-popover"
                style={{ width: 256 }}
                onMouseEnter={handleControlsPointerEnter}
                onMouseLeave={handleControlsPointerLeave}
              >
                <div className="panel-title" style={{ marginBottom: 8 }}>
                  Playback Options
                </div>
                <div className="row-list">
                  <button
                    type="button"
                    className={`chapter-row ${audioOnly ? "active" : ""}`}
                    onClick={() => {
                      setAudioOnly((prev) => {
                        const next = !prev;
                        flashHud(next ? "Audio Only" : "Video Mode");
                        return next;
                      });
                      setPopover("none");
                    }}
                  >
                    <span className="cinema-menu-item">
                      <Headphones size={14} /> Audio-Only Mode
                    </span>
                    <span className="mono" style={{ fontSize: 10.5, color: "#a1a1aa" }}>
                      {audioOnly ? "ON" : "OFF"}
                    </span>
                  </button>

                  <button
                    type="button"
                    className="chapter-row"
                    onClick={() => {
                      void togglePipWindow();
                      setPopover("none");
                    }}
                  >
                    <span className="cinema-menu-item">
                      <PictureInPicture2 size={14} /> Always-on-Top PiP
                    </span>
                    <span className="mono" style={{ fontSize: 10.5, color: "#a1a1aa" }}>
                      Shift+P
                    </span>
                  </button>

                  <div className="cinema-popover-sep" />
                  <div className="panel-title" style={{ marginBottom: 4, marginTop: 2 }}>
                    Sleep Timer
                  </div>
                  {[15, 30, 45, 60].map((mins) => (
                    <button
                      type="button"
                      key={mins}
                      className="chapter-row"
                      onClick={() => {
                        setSleepTimer({ mode: "duration", endsAtMs: Date.now() + mins * 60_000 });
                        setPopover("none");
                        flashHud(`Sleep in ${mins}m`);
                      }}
                    >
                      <span>{mins} minutes</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`chapter-row ${sleepTimer.mode === "end_of_video" ? "active" : ""}`}
                    onClick={() => {
                      setSleepTimer({ mode: "end_of_video", endsAtMs: null });
                      setPopover("none");
                      flashHud("Stop at end of video");
                    }}
                  >
                    <span>End of current video</span>
                  </button>
                  {sleepTimer.mode !== "off" && (
                    <button
                      type="button"
                      className="chapter-row"
                      onClick={() => {
                        setSleepTimer({ mode: "off", endsAtMs: null });
                        setPopover("none");
                        flashHud("Sleep Timer Off");
                      }}
                    >
                      <span style={{ color: "#a1a1aa" }}>Cancel timer</span>
                    </button>
                  )}

                  <div className="cinema-popover-sep" />
                  <div className="panel-title" style={{ marginBottom: 4, marginTop: 2 }}>
                    Save to Playlist
                  </div>
                  {localPlaylists.length === 0 ? (
                    <div style={{ fontSize: 12, color: "#a1a1aa", padding: "4px 8px" }}>
                      No local playlists yet.
                    </div>
                  ) : (
                    localPlaylists.map((lp) => (
                      <button
                        type="button"
                        key={lp.id}
                        className="chapter-row"
                        onClick={() => handleSaveToLocalPlaylist(lp.id, lp.name)}
                      >
                        <span className="cinema-menu-item">
                          <BookmarkPlus size={13} /> {lp.name}
                        </span>
                        <span className="mono" style={{ fontSize: 11, color: "#a1a1aa" }}>
                          {lp.videoCount}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* Floating Cinema Control Dock */}
            {!isPipWindow && (
              <div
                className="cinema-dock-wrap"
                onMouseEnter={handleControlsPointerEnter}
                onMouseLeave={handleControlsPointerLeave}
              >
                <div className="cinema-dock-bar">
                  <PlayerScrubber
                    currentTime={currentTime}
                    duration={duration}
                    bufferedTime={bufferedTime}
                    chapters={chapters}
                    onSeek={seekTo}
                  />

                  <div className="controls-row">
                    <div className="controls-group">
                      <button
                        type="button"
                        className="ctrl-btn"
                        onClick={handlePreviousTrack}
                        title="Previous / Restart (Shift+B)"
                        aria-label="Previous or restart"
                      >
                        <SkipBack size={16} />
                      </button>
                      <button
                        type="button"
                        className="ctrl-btn cinema-play-btn"
                        onClick={togglePlay}
                        title="Play / Pause (Space)"
                        aria-label={isPlaying ? "Pause" : "Play"}
                      >
                        {isPlaying ? <Pause size={17} /> : <Play size={17} />}
                      </button>
                      {queue.length > 0 && (
                        <button
                          type="button"
                          className="ctrl-btn"
                          onClick={onPlayNext}
                          title="Play Next (Shift+N)"
                          aria-label="Play Next"
                        >
                          <SkipForward size={16} />
                        </button>
                      )}

                      <button
                        type="button"
                        className="ctrl-btn"
                        onClick={() => setMuted((m) => !m)}
                        title="Mute (M)"
                        aria-label={muted || volume === 0 ? "Unmute" : "Mute"}
                      >
                        {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
                      </button>
                      <input
                        type="range"
                        className="player-volume-slider"
                        aria-label="Volume"
                        min={0}
                        max={1}
                        step={0.05}
                        value={muted ? 0 : volume}
                        onChange={(e) => {
                          setMuted(false);
                          setVolume(Number(e.target.value));
                        }}
                      />

                      <span className="mono cinema-time-readout">
                        {formatPlayerTime(currentTime)} / {formatPlayerTime(duration)}
                      </span>
                    </div>

                    <div className="controls-group">
                      <button
                        type="button"
                        className={`ctrl-btn ${skipSilence ? "active" : ""}`}
                        aria-pressed={skipSilence}
                        aria-label="Skip Silence"
                        onClick={() => {
                          setSkipSilence((prev) => {
                            const next = !prev;
                            flashHud(next ? "Skip Silence · On" : "Skip Silence · Off");
                            return next;
                          });
                        }}
                        title={skipSilence ? "Skip Silence (On)" : "Skip Silence (Off)"}
                      >
                        <AudioLines size={14} />
                        {isSkippingNow && <span className="silence-pulse-dot" />}
                      </button>

                      <button
                        type="button"
                        className={`ctrl-btn mono ${popover === "speed" ? "active" : ""}`}
                        onClick={() => setPopover((p) => (p === "speed" ? "none" : "speed"))}
                        title="Playback Speed (< / >)"
                      >
                        <Gauge size={14} />
                        {speed.toFixed(2)}x
                      </button>

                      {audioTracks.length > 1 && (
                        <button
                          type="button"
                          className={`ctrl-btn ${popover === "audio" ? "active" : ""}`}
                          onClick={() => setPopover((p) => (p === "audio" ? "none" : "audio"))}
                          title="Audio Language"
                        >
                          <Languages size={14} />
                          <span
                            style={{
                              maxWidth: 54,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {selectedAudioTrack?.languageCode?.split("-")[0]?.toUpperCase() ||
                              (selectedAudioTrack
                                ? audioTrackDisplayLabel(selectedAudioTrack)
                                : "Audio")}
                          </span>
                        </button>
                      )}

                      <button
                        type="button"
                        className={`ctrl-btn ${
                          selectedSubtitle !== null || popover === "subtitles" ? "active" : ""
                        }`}
                        onClick={() =>
                          setPopover((p) => (p === "subtitles" ? "none" : "subtitles"))
                        }
                        title="Subtitles / Captions (C)"
                        aria-label="Subtitles and Captions"
                      >
                        <Subtitles size={15} />
                      </button>

                      <button
                        type="button"
                        className={`ctrl-btn mono ${popover === "quality" ? "active" : ""}`}
                        onClick={() => setPopover((p) => (p === "quality" ? "none" : "quality"))}
                        title="Video Quality"
                      >
                        <SlidersHorizontal size={14} />
                        {selectedStream ? `${selectedStream.height}p` : "Auto"}
                      </button>

                      {sleepTimer.mode !== "off" && (
                        <button
                          type="button"
                          className="ctrl-btn active mono"
                          onClick={() => setPopover((p) => (p === "more" ? "none" : "more"))}
                          title="Sleep Timer Active"
                        >
                          <Clock size={13} />
                          {sleepTimer.mode === "duration"
                            ? formatCountdown(sleepRemainingMs)
                            : "End"}
                        </button>
                      )}

                      <button
                        type="button"
                        className={`ctrl-btn ${popover === "more" ? "active" : ""}`}
                        onClick={() => setPopover((p) => (p === "more" ? "none" : "more"))}
                        title="More Playback Options (Audio-Only, PiP, Sleep, Save)"
                        aria-label="More Playback Options"
                      >
                        <MoreHorizontal size={16} />
                      </button>

                      <button
                        type="button"
                        className="ctrl-btn"
                        onClick={toggleFullscreen}
                        title="Fullscreen (F)"
                        aria-label={isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
                      >
                        {isFullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Slide-over Frosted Glass Drawer (Chapters / Queue / Info) */}
          {drawerOpen && !isPipWindow && !isFullscreen && (
            <aside className="player-drawer cinema-drawer">
              <div className="drawer-tabs">
                <button
                  type="button"
                  className={`drawer-tab ${drawerTab === "chapters" ? "active" : ""}`}
                  onClick={() => setDrawerTab("chapters")}
                >
                  Chapters ({chapters.length})
                </button>
                <button
                  type="button"
                  className={`drawer-tab ${drawerTab === "queue" ? "active" : ""}`}
                  onClick={() => setDrawerTab("queue")}
                >
                  Queue ({queue.length})
                </button>
                <button
                  type="button"
                  className={`drawer-tab ${drawerTab === "info" ? "active" : ""}`}
                  onClick={() => setDrawerTab("info")}
                >
                  Info
                </button>
              </div>

              <div className="drawer-body">
                {drawerTab === "chapters" && (
                  <>
                    {!chapters.length ? (
                      <div style={{ fontSize: 12.5, color: "var(--text-muted)", padding: 12 }}>
                        No chapters found for this video.
                      </div>
                    ) : (
                      chapters.map((ch, idx) => {
                        const active =
                          currentTime >= ch.startSeconds && currentTime < ch.endSeconds;
                        return (
                          <button
                            type="button"
                            key={idx}
                            className={`chapter-row ${active ? "active" : ""}`}
                            onClick={() => seekTo(ch.startSeconds)}
                          >
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                              {ch.title}
                            </span>
                            <span
                              className="mono"
                              style={{ fontSize: 11.5, color: "var(--text-secondary)" }}
                            >
                              {formatPlayerTime(ch.startSeconds)}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </>
                )}

                {drawerTab === "queue" && (
                  <>
                    <div className="queue-toolbar">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={queue.length < 2}
                        onClick={() => {
                          onShuffleQueue();
                          flashHud("Queue Shuffled");
                        }}
                        title="Shuffle Queue"
                      >
                        <Shuffle size={12} /> Shuffle
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setSaveQueueTab("new");
                          setIncludeCurrentInSave(true);
                          setShowSaveQueueModal(true);
                        }}
                        title="Save Queue as Local Playlist"
                      >
                        <FolderPlus size={12} /> Save
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={queue.length === 0}
                        onClick={onClearQueue}
                        title="Clear Queue"
                      >
                        Clear
                      </button>
                    </div>

                    {queue.length === 0 ? (
                      <div style={{ fontSize: 12.5, color: "var(--text-muted)", padding: 12 }}>
                        Queue is empty. Hover any video card to Play Next or Add to Queue.
                      </div>
                    ) : (
                      queue.map((item, idx) => (
                        <div key={item.videoId} className="list-row" style={{ padding: "8px 10px" }}>
                          <span
                            className="mono"
                            style={{ fontSize: 11, color: "var(--text-muted)", width: 16 }}
                          >
                            {idx + 1}
                          </span>
                          <button
                            type="button"
                            style={{ flex: 1, minWidth: 0, textAlign: "left" }}
                            onClick={() => onPlayFromQueue(item)}
                          >
                            <div
                              style={{
                                fontSize: 12.5,
                                fontWeight: 500,
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                            >
                              {item.title}
                            </div>
                            <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                              {item.channelName}
                            </div>
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => onRemoveFromQueue(item.videoId)}
                            title="Remove from Queue"
                            aria-label={`Remove ${item.title} from queue`}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))
                    )}
                  </>
                )}

                {drawerTab === "info" && (
                  <div style={{ padding: 6, display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                      {resolved?.title ?? video.title}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                      {activeChannelId && onOpenChannel ? (
                        <button
                          type="button"
                          className="channel-inline-link"
                          onClick={() => onOpenChannel(activeChannelId, activeChannelName)}
                        >
                          {activeChannelName}
                        </button>
                      ) : (
                        activeChannelName
                      )}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--text-secondary)",
                        whiteSpace: "pre-wrap",
                        lineHeight: 1.55,
                        userSelect: "text",
                      }}
                    >
                      {resolved?.description ? (
                        <DescriptionWithTimestamps
                          text={resolved.description}
                          durationSec={duration}
                          onSeek={(sec) => {
                            seekTo(sec);
                            flashHud(formatPlayerTime(sec));
                          }}
                        />
                      ) : (
                        "No description available."
                      )}
                    </div>
                  </div>
                )}
              </div>
            </aside>
          )}
        </div>
      </div>

      {showSaveQueueModal && (
        <div className="modal-overlay" onClick={() => setShowSaveQueueModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
              <FolderPlus size={15} /> Save Queue as Playlist
            </div>

            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 12.5,
                color: "var(--text-secondary)",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={includeCurrentInSave}
                onChange={(e) => setIncludeCurrentInSave(e.target.checked)}
              />
              Include currently playing video ({buildQueueItemsToSave().length} total)
            </label>

            {localPlaylists.length > 0 && (
              <div className="glass-segment" style={{ width: "100%" }}>
                <button
                  type="button"
                  className={`btn btn-sm ${saveQueueTab === "new" ? "btn-primary" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => setSaveQueueTab("new")}
                >
                  New Playlist
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${saveQueueTab === "existing" ? "btn-primary" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => setSaveQueueTab("existing")}
                >
                  Existing ({localPlaylists.length})
                </button>
              </div>
            )}

            {saveQueueTab === "new" || localPlaylists.length === 0 ? (
              <form
                onSubmit={handleSaveQueueToNew}
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
              >
                <input
                  type="text"
                  autoFocus
                  className="input"
                  value={saveQueueName}
                  onChange={(e) => setSaveQueueName(e.target.value)}
                  placeholder="Playlist name (e.g. Watch Queue)"
                />
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setShowSaveQueueModal(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={
                      savingQueue ||
                      !saveQueueName.trim() ||
                      buildQueueItemsToSave().length === 0
                    }
                  >
                    Save
                  </button>
                </div>
              </form>
            ) : (
              <div className="row-list" style={{ maxHeight: 220, overflowY: "auto" }}>
                {localPlaylists.map((lp) => (
                  <button
                    key={lp.id}
                    type="button"
                    className="list-row"
                    disabled={savingQueue || buildQueueItemsToSave().length === 0}
                    onClick={() => handleSaveQueueToExisting(lp.id, lp.name)}
                    style={{ textAlign: "left" }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 500 }}>{lp.name}</span>
                    <span className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      {lp.videoCount}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {minimized && (
        <MiniPlayer
          title={resolved?.title ?? video.title}
          channelName={activeChannelName}
          thumbnailUrl={resolved?.thumbnailUrl ?? video.thumbnailUrl}
          isPlaying={isPlaying}
          progressRatio={progressRatio}
          hasNext={queue.length > 0}
          onTogglePlay={togglePlay}
          onPlayNext={onPlayNext}
          onExpand={onExpand}
          onClose={onClose}
        />
      )}
    </>
  );
};
