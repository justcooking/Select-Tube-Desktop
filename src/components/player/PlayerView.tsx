import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BookmarkPlus,
  ChevronDown,
  Clock,
  Gauge,
  ListMusic,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type {
  LocalPlaylist,
  ResolvedVideoStream,
  SleepTimerState,
  StreamOption,
  VideoFeedItem,
} from "../../types";
import { bridge } from "../../lib/bridge";
import { formatCountdown, formatPlayerTime } from "../../lib/format";
import { PlayerScrubber } from "./PlayerScrubber";
import { PlaybackSpeedDial } from "./PlaybackSpeedDial";
import { MiniPlayer } from "./MiniPlayer";

interface PlayerViewProps {
  video: VideoFeedItem;
  queue: VideoFeedItem[];
  minimized: boolean;
  defaultQuality: string;
  defaultSpeed: number;
  initialPositionSec?: number;
  localPlaylists: LocalPlaylist[];
  onMinimize: () => void;
  onExpand: () => void;
  onClose: () => void;
  onPlayFromQueue: (video: VideoFeedItem) => void;
  onRemoveFromQueue: (videoId: string) => void;
  onPlayNext: () => void;
  onLocalPlaylistUpdated: () => void;
  onHistoryUpdated: () => void;
}

type PopoverType = "none" | "speed" | "quality" | "sleep" | "save";
type DrawerTab = "chapters" | "queue" | "info";

export const PlayerView: React.FC<PlayerViewProps> = ({
  video,
  queue,
  minimized,
  defaultQuality,
  defaultSpeed,
  initialPositionSec = 0,
  localPlaylists,
  onMinimize,
  onExpand,
  onClose,
  onPlayFromQueue,
  onRemoveFromQueue,
  onPlayNext,
  onLocalPlaylistUpdated,
  onHistoryUpdated,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [resolved, setResolved] = useState<ResolvedVideoStream | null>(null);
  const [selectedStream, setSelectedStream] = useState<StreamOption | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isEnded, setIsEnded] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedTime, setBufferedTime] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(defaultSpeed || 1.0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPipWindow, setIsPipWindow] = useState(false);

  const [popover, setPopover] = useState<PopoverType>("none");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("chapters");
  const [hudText, setHudText] = useState<string | null>(null);
  const [sleepTimer, setSleepTimer] = useState<SleepTimerState>({ mode: "off", endsAtMs: null });
  const [sleepTick, setSleepTick] = useState(Date.now());
  const [savedToast, setSavedToast] = useState<string | null>(null);

  const hudTimeoutRef = useRef<number | null>(null);
  const pendingSeekRef = useRef<number>(initialPositionSec);

  const flashHud = useCallback((msg: string) => {
    setHudText(msg);
    if (hudTimeoutRef.current) window.clearTimeout(hudTimeoutRef.current);
    hudTimeoutRef.current = window.setTimeout(() => setHudText(null), 900);
  }, []);

  // Resolve video streams via Rust + yt-dlp when videoId changes
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setResolved(null);
    setSelectedStream(null);
    setIsEnded(false);
    setCurrentTime(0);
    setDuration(0);
    setBufferedTime(0);
    pendingSeekRef.current = initialPositionSec;

    bridge
      .resolveVideoStream(video.videoId)
      .then((data) => {
        if (cancelled) return;
        setResolved(data);
        setDuration(data.durationSeconds || 0);
        const preferredHeight = Number(defaultQuality) || 1080;
        const match =
          data.streams.find((s) => s.height <= preferredHeight) ??
          data.streams[data.streams.length - 1] ??
          null;
        setSelectedStream(match);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [video.videoId, defaultQuality, initialPositionSec]);

  // Background pre-fetch of the next video in the queue for instant playback transitions
  useEffect(() => {
    const nextId = queue[0]?.videoId;
    if (!nextId || !resolved || nextId === video.videoId) return;
    void bridge.prefetchVideoStream(nextId);
  }, [queue[0]?.videoId, resolved, video.videoId]);

  // Apply playback speed & volume to media elements
  useEffect(() => {
    const v = videoRef.current;
    const a = audioRef.current;
    if (v) {
      v.playbackRate = speed;
      v.volume = selectedStream?.audioUrl ? 0 : volume;
      v.muted = selectedStream?.audioUrl ? true : muted;
    }
    if (a && selectedStream?.audioUrl) {
      a.playbackRate = speed;
      a.volume = volume;
      a.muted = muted;
    }
  }, [speed, volume, muted, selectedStream]);

  // Persist watch history every 5 seconds while playing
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

  // Sleep timer tick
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
      if (a && selectedStream?.audioUrl) {
        a.currentTime = v.currentTime;
        await a.play();
      }
      setIsPlaying(true);
    } catch {
      // ignore autoplay block
    }
  }, [selectedStream]);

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
      if (audioRef.current && selectedStream?.audioUrl) {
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
  }, [isEnded, isPlaying, selectedStream, syncPlay, syncPause, flashHud]);

  const seekTo = useCallback(
    (seconds: number) => {
      const v = videoRef.current;
      const a = audioRef.current;
      if (!v) return;
      const maxDur = v.duration || duration || 0;
      const clamped = Math.min(maxDur, Math.max(0, seconds));
      v.currentTime = clamped;
      if (a && selectedStream?.audioUrl) {
        a.currentTime = clamped;
      }
      setCurrentTime(clamped);
      if (isEnded && clamped < maxDur - 0.5) {
        setIsEnded(false);
      }
    },
    [duration, selectedStream, isEnded]
  );

  const handleQualitySwitch = (option: StreamOption) => {
    const resumeAt = videoRef.current?.currentTime ?? currentTime;
    pendingSeekRef.current = resumeAt;
    setSelectedStream(option);
    setPopover("none");
    flashHud(`Quality · ${option.label}`);
  };

  const toggleFullscreen = useCallback(async () => {
    const next = !isFullscreen;
    setIsFullscreen(next);
    await bridge.windowControls.setFullscreen(next);
  }, [isFullscreen]);

  const togglePipWindow = useCallback(async () => {
    const next = !isPipWindow;
    setIsPipWindow(next);
    await bridge.setPipMode(next);
  }, [isPipWindow]);

  // Cleanup PiP or fullscreen when player closes
  useEffect(() => {
    return () => {
      if (isPipWindow) {
        bridge.setPipMode(false).catch(() => {});
      }
      if (isFullscreen) {
        bridge.windowControls.setFullscreen(false).catch(() => {});
      }
    };
  }, [isPipWindow, isFullscreen]);

  // Keyboard shortcuts when player is open (not minimized)
  useEffect(() => {
    if (minimized) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

      if (e.code === "Space" || e.key.toLowerCase() === "k") {
        e.preventDefault();
        togglePlay();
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
    togglePlay,
    seekTo,
    flashHud,
    toggleFullscreen,
    togglePipWindow,
    onMinimize,
    popover,
    isPipWindow,
    isFullscreen,
  ]);

  // Media Session API hooks into Windows media keys & lock-screen controls
  useEffect(() => {
    if (!("mediaSession" in navigator) || !resolved) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: resolved.title,
      artist: resolved.channelName,
      artwork: [{ src: resolved.thumbnailUrl, sizes: "512x288", type: "image/jpeg" }],
    });
    navigator.mediaSession.setActionHandler("play", () => syncPlay());
    navigator.mediaSession.setActionHandler("pause", () => syncPause());
    navigator.mediaSession.setActionHandler("nexttrack", queue.length > 0 ? onPlayNext : null);
  }, [resolved, syncPlay, syncPause, queue.length, onPlayNext]);

  const activeChapter = useMemo(() => {
    if (!resolved?.chapters?.length) return null;
    return (
      resolved.chapters.find(
        (c) => currentTime >= c.startSeconds && currentTime < c.endSeconds
      ) ?? null
    );
  }, [resolved, currentTime]);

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
    setSavedToast(`Saved to ${playlistName}`);
    setTimeout(() => setSavedToast(null), 1800);
  };

  const sleepRemainingMs =
    sleepTimer.mode === "duration" && sleepTimer.endsAtMs
      ? Math.max(0, sleepTimer.endsAtMs - sleepTick)
      : 0;

  const progressRatio = duration > 0 ? currentTime / duration : 0;

  return (
    <>
      <div
        ref={stageRef}
        className={`player-backdrop ${minimized ? "minimized" : ""} ${
          isPipWindow ? "pip-window" : ""
        }`}
      >
        {/* Top bar (hidden in borderless PiP window & fullscreen) */}
        {!isPipWindow && !isFullscreen && (
          <div className="player-topbar">
            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
              <button className="btn btn-ghost btn-sm" onClick={onMinimize} title="Minimize to Mini-Player (P)">
                <ChevronDown size={16} />
                Mini
              </button>
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 13.5,
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {resolved?.title ?? video.title}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                  {resolved?.channelName ?? video.channelName}
                  {activeChapter ? ` · ${activeChapter.title}` : ""}
                </div>
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {savedToast && <span className="pending-pill">{savedToast}</span>}
              <button
                className="btn btn-sm"
                onClick={() => setDrawerOpen((o) => !o)}
              >
                <ListMusic size={14} />
                {drawerOpen ? "Hide Panel" : "Chapters / Queue"}
              </button>
              <button className="btn btn-ghost btn-sm" onClick={onClose} title="Close Player">
                <X size={15} />
              </button>
            </div>
          </div>
        )}

        <div className="player-stage-layout">
          <div className="player-video-column">
            <div
              className="video-viewport"
              onClick={() => {
                if (popover !== "none") {
                  setPopover("none");
                } else if (!loading && !error) {
                  togglePlay();
                }
              }}
              onDoubleClick={toggleFullscreen}
            >
              {isPipWindow && (
                <div
                  data-tauri-drag-region
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    height: 36,
                    zIndex: 25,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "flex-end",
                    padding: "0 8px",
                    gap: 4,
                    background: "linear-gradient(to bottom, rgba(0,0,0,0.75), transparent)",
                  }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    className="ctrl-btn"
                    onClick={togglePipWindow}
                    title="Exit Always-on-Top PiP"
                  >
                    <ArrowLeft size={14} />
                  </button>
                  <button className="ctrl-btn" onClick={onClose} title="Close">
                    <X size={14} />
                  </button>
                </div>
              )}

              {loading && (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 10,
                    color: "#a1a1aa",
                  }}
                >
                  <Loader2 size={24} className="spin" />
                  <span style={{ fontSize: 12.5 }}>Resolving direct stream via yt-dlp...</span>
                </div>
              )}

              {error && !loading && (
                <div
                  style={{
                    maxWidth: 460,
                    padding: 20,
                    textAlign: "center",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 12,
                    color: "#ededed",
                  }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div style={{ fontSize: 14, fontWeight: 600 }}>Playback Error</div>
                  <div style={{ fontSize: 12.5, color: "#a1a1aa" }}>{error}</div>
                  <button className="btn btn-sm" onClick={onClose}>
                    Return to Feed
                  </button>
                </div>
              )}

              {selectedStream && (
                <>
                  <video
                    ref={videoRef}
                    src={selectedStream.videoUrl}
                    playsInline
                    onLoadedMetadata={(e) => {
                      const el = e.currentTarget;
                      if (Number.isFinite(el.duration) && el.duration > 0) {
                        setDuration(el.duration);
                      }
                      if (pendingSeekRef.current > 0) {
                        el.currentTime = pendingSeekRef.current;
                        if (audioRef.current && selectedStream.audioUrl) {
                          audioRef.current.currentTime = pendingSeekRef.current;
                        }
                        pendingSeekRef.current = 0;
                      }
                      el.playbackRate = speed;
                      el.volume = selectedStream.audioUrl ? 0 : volume;
                      el.muted = selectedStream.audioUrl ? true : muted;
                      syncPlay();
                    }}
                    onTimeUpdate={(e) => {
                      const v = e.currentTarget;
                      setCurrentTime(v.currentTime);
                      if (v.buffered.length > 0) {
                        setBufferedTime(v.buffered.end(v.buffered.length - 1));
                      }
                      // Keep adaptive split audio track locked in sync
                      const a = audioRef.current;
                      if (a && selectedStream.audioUrl && !v.paused) {
                        const drift = Math.abs(a.currentTime - v.currentTime);
                        if (drift > 0.18) {
                          a.currentTime = v.currentTime;
                        }
                        if (a.paused) {
                          a.play().catch(() => {});
                        }
                      }
                    }}
                    onWaiting={() => {
                      if (audioRef.current && selectedStream.audioUrl) {
                        audioRef.current.pause();
                      }
                    }}
                    onPlaying={() => {
                      setIsPlaying(true);
                      if (audioRef.current && selectedStream.audioUrl) {
                        audioRef.current.currentTime = videoRef.current?.currentTime ?? 0;
                        audioRef.current.play().catch(() => {});
                      }
                    }}
                    onPause={() => {
                      setIsPlaying(false);
                      if (audioRef.current && selectedStream.audioUrl) {
                        audioRef.current.pause();
                      }
                    }}
                    onEnded={() => {
                      setIsPlaying(false);
                      setIsEnded(true);
                      audioRef.current?.pause();
                      persistProgress();
                      if (sleepTimer.mode === "end_of_video") {
                        setSleepTimer({ mode: "off", endsAtMs: null });
                        flashHud("Sleep Timer · Stopped after video");
                      }
                    }}
                  />

                  {selectedStream.audioUrl && (
                    <audio ref={audioRef} src={selectedStream.audioUrl} preload="auto" />
                  )}
                </>
              )}

              {hudText && <div className="gesture-hud mono">{hudText}</div>}

              {/* Zero-recommendation monochrome Ended Overlay */}
              {isEnded && (
                <div className="ended-overlay" onClick={(e) => e.stopPropagation()}>
                  <div style={{ fontSize: 11, letterSpacing: "0.14em", textTransform: "uppercase", color: "#a1a1aa" }}>
                    Finished Watching
                  </div>
                  <div style={{ fontSize: 17, fontWeight: 600, maxWidth: 460 }}>
                    {resolved?.title ?? video.title}
                  </div>
                  <div style={{ display: "flex", gap: 10, marginTop: 4 }}>
                    <button
                      className="btn btn-primary"
                      onClick={() => {
                        seekTo(0);
                        syncPlay();
                      }}
                    >
                      <RotateCcw size={14} /> Replay
                    </button>
                    {queue.length > 0 && (
                      <button className="btn" onClick={onPlayNext}>
                        <SkipForward size={14} /> Play Next in Queue
                      </button>
                    )}
                    <button className="btn btn-ghost" onClick={onClose}>
                      Back to Feed
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Popovers */}
            {popover === "speed" && (
              <PlaybackSpeedDial
                speed={speed}
                onChange={(next) => {
                  setSpeed(next);
                  flashHud(`${next.toFixed(2)}x`);
                }}
              />
            )}

            {popover === "quality" && resolved && (
              <div className="player-popover" style={{ width: 210 }}>
                <div className="panel-title" style={{ marginBottom: 8 }}>
                  Stream Quality
                </div>
                <div className="row-list">
                  {resolved.streams.map((opt) => (
                    <button
                      key={opt.id}
                      className={`chapter-row ${selectedStream?.id === opt.id ? "active" : ""}`}
                      onClick={() => handleQualitySwitch(opt)}
                    >
                      <span>{opt.label}</span>
                      <span className="mono" style={{ fontSize: 11, color: "#a1a1aa" }}>
                        {opt.isMuxed ? "Muxed" : "Split"}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {popover === "sleep" && (
              <div className="player-popover" style={{ width: 220 }}>
                <div className="panel-title" style={{ marginBottom: 8 }}>
                  Sleep Timer
                </div>
                <div className="row-list">
                  {[15, 30, 45, 60].map((mins) => (
                    <button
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
                </div>
              </div>
            )}

            {popover === "save" && (
              <div className="player-popover" style={{ width: 240 }}>
                <div className="panel-title" style={{ marginBottom: 8 }}>
                  Save to Local Playlist
                </div>
                {localPlaylists.length === 0 ? (
                  <div style={{ fontSize: 12, color: "#a1a1aa" }}>
                    Create a local playlist in the Playlists tab first.
                  </div>
                ) : (
                  <div className="row-list">
                    {localPlaylists.map((lp) => (
                      <button
                        key={lp.id}
                        className="chapter-row"
                        onClick={() => handleSaveToLocalPlaylist(lp.id, lp.name)}
                      >
                        <span>{lp.name}</span>
                        <span className="mono" style={{ fontSize: 11, color: "#a1a1aa" }}>
                          {lp.videoCount}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Bottom Controls Chrome */}
            {!isPipWindow && (
              <div className="player-controls">
                <PlayerScrubber
                  currentTime={currentTime}
                  duration={duration}
                  bufferedTime={bufferedTime}
                  chapters={resolved?.chapters ?? []}
                  onSeek={seekTo}
                />

                <div className="controls-row">
                  <div className="controls-group">
                    <button className="ctrl-btn" onClick={togglePlay} title="Play / Pause (Space)">
                      {isPlaying ? <Pause size={17} /> : <Play size={17} />}
                    </button>
                    {queue.length > 0 && (
                      <button className="ctrl-btn" onClick={onPlayNext} title="Play Next">
                        <SkipForward size={16} />
                      </button>
                    )}

                    <button
                      className="ctrl-btn"
                      onClick={() => setMuted((m) => !m)}
                      title="Mute (M)"
                    >
                      {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={muted ? 0 : volume}
                      onChange={(e) => {
                        setMuted(false);
                        setVolume(Number(e.target.value));
                      }}
                      style={{ width: 72, accentColor: "#ededed", cursor: "pointer" }}
                    />

                    <span className="mono" style={{ fontSize: 12, color: "#a1a1aa", marginLeft: 6 }}>
                      {formatPlayerTime(currentTime)} / {formatPlayerTime(duration)}
                    </span>
                  </div>

                  <div className="controls-group">
                    <button
                      className={`ctrl-btn mono ${popover === "speed" ? "active" : ""}`}
                      onClick={() => setPopover((p) => (p === "speed" ? "none" : "speed"))}
                      title="Hardware Speed Dial (< / >)"
                    >
                      <Gauge size={14} />
                      {speed.toFixed(2)}x
                    </button>

                    <button
                      className={`ctrl-btn mono ${popover === "quality" ? "active" : ""}`}
                      onClick={() => setPopover((p) => (p === "quality" ? "none" : "quality"))}
                      title="Stream Quality"
                    >
                      <SlidersHorizontal size={14} />
                      {selectedStream ? `${selectedStream.height}p` : "Auto"}
                    </button>

                    <button
                      className={`ctrl-btn ${sleepTimer.mode !== "off" || popover === "sleep" ? "active" : ""}`}
                      onClick={() => setPopover((p) => (p === "sleep" ? "none" : "sleep"))}
                      title="Sleep Timer"
                    >
                      <Clock size={14} />
                      {sleepTimer.mode === "duration" && (
                        <span className="mono">{formatCountdown(sleepRemainingMs)}</span>
                      )}
                      {sleepTimer.mode === "end_of_video" && <span>End</span>}
                    </button>

                    <button
                      className={`ctrl-btn ${popover === "save" ? "active" : ""}`}
                      onClick={() => setPopover((p) => (p === "save" ? "none" : "save"))}
                      title="Save to Local Playlist"
                    >
                      <BookmarkPlus size={15} />
                    </button>

                    <button
                      className="ctrl-btn"
                      onClick={togglePipWindow}
                      title="Always-on-Top PiP Window (Shift+P)"
                    >
                      <PictureInPicture2 size={15} />
                    </button>

                    <button
                      className="ctrl-btn"
                      onClick={toggleFullscreen}
                      title="Fullscreen (F)"
                    >
                      {isFullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Side Drawer: Chapters / Queue / Info */}
          {drawerOpen && !isPipWindow && !isFullscreen && (
            <aside className="player-drawer">
              <div className="drawer-tabs">
                <button
                  className={`drawer-tab ${drawerTab === "chapters" ? "active" : ""}`}
                  onClick={() => setDrawerTab("chapters")}
                >
                  Chapters ({resolved?.chapters.length ?? 0})
                </button>
                <button
                  className={`drawer-tab ${drawerTab === "queue" ? "active" : ""}`}
                  onClick={() => setDrawerTab("queue")}
                >
                  Queue ({queue.length})
                </button>
                <button
                  className={`drawer-tab ${drawerTab === "info" ? "active" : ""}`}
                  onClick={() => setDrawerTab("info")}
                >
                  Info
                </button>
              </div>

              <div className="drawer-body">
                {drawerTab === "chapters" && (
                  <>
                    {!resolved?.chapters.length ? (
                      <div style={{ fontSize: 12.5, color: "var(--text-muted)", padding: 12 }}>
                        No chapters found for this video.
                      </div>
                    ) : (
                      resolved.chapters.map((ch, idx) => {
                        const active =
                          currentTime >= ch.startSeconds && currentTime < ch.endSeconds;
                        return (
                          <button
                            key={idx}
                            className={`chapter-row ${active ? "active" : ""}`}
                            onClick={() => seekTo(ch.startSeconds)}
                          >
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                              {ch.title}
                            </span>
                            <span className="mono" style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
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
                    {queue.length === 0 ? (
                      <div style={{ fontSize: 12.5, color: "var(--text-muted)", padding: 12 }}>
                        Queue is empty. Add videos from your feed or playlists.
                      </div>
                    ) : (
                      queue.map((item) => (
                        <div key={item.videoId} className="list-row" style={{ padding: "8px 10px" }}>
                          <button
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
                            className="btn btn-ghost btn-sm"
                            onClick={() => onRemoveFromQueue(item.videoId)}
                            title="Remove from Queue"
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
                      {resolved?.channelName ?? video.channelName}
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
                      {resolved?.description || "No description available."}
                    </div>
                  </div>
                )}
              </div>
            </aside>
          )}
        </div>
      </div>

      {minimized && (
        <MiniPlayer
          title={resolved?.title ?? video.title}
          channelName={resolved?.channelName ?? video.channelName}
          thumbnailUrl={resolved?.thumbnailUrl ?? video.thumbnailUrl}
          isPlaying={isPlaying}
          progressRatio={progressRatio}
          onTogglePlay={togglePlay}
          onExpand={onExpand}
          onClose={onClose}
        />
      )}
    </>
  );
};
