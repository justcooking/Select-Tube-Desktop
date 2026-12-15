export interface Channel {
  channelId: string;
  name: string;
  handle?: string | null;
  thumbnailUrl?: string | null;
  addedAt: number;
  activatesAt: number;
}

export interface ResolvedChannel {
  channelId: string;
  name: string;
  handle?: string | null;
  thumbnailUrl?: string | null;
}

export interface VideoFeedItem {
  videoId: string;
  title: string;
  channelName: string;
  channelId: string;
  thumbnailUrl: string;
  publishedAt: string;
  durationSeconds?: number | null;
  isShort: boolean;
}

export interface VideoChapter {
  title: string;
  startSeconds: number;
  endSeconds: number;
}

export interface ByteRange {
  start: number;
  end: number;
}

export interface AudioTrack {
  id: string;
  url: string;
  mimeType: string;
  codecs: string;
  bitrate: number;
  initRange?: ByteRange | null;
  indexRange?: ByteRange | null;
}

export interface StreamOption {
  id: string;
  label: string;
  height: number;
  width?: number | null;
  fps?: number | null;
  bitrate?: number | null;
  mimeType?: string | null;
  codecs?: string | null;
  initRange?: ByteRange | null;
  indexRange?: ByteRange | null;
  videoUrl: string;
  audioUrl?: string | null;
  isMuxed: boolean;
  ext: string;
}

export interface ResolvedVideoStream {
  videoId: string;
  title: string;
  channelName: string;
  channelId: string;
  thumbnailUrl: string;
  durationSeconds: number;
  uploadDate?: string | null;
  description?: string | null;
  chapters: VideoChapter[];
  streams: StreamOption[];
  audioTracks?: AudioTrack[];
}

export interface YouTubePlaylist {
  playlistId: string;
  name: string;
  channelName?: string | null;
  thumbnailUrl?: string | null;
  videoCount: number;
  addedAt: number;
}

export interface ResolvedPlaylist {
  playlistId: string;
  name: string;
  channelName?: string | null;
  thumbnailUrl?: string | null;
  videos: VideoFeedItem[];
}

export interface LocalPlaylist {
  id: string;
  name: string;
  createdAt: number;
  videoCount: number;
}

export interface LocalPlaylistVideo {
  playlistId: string;
  videoId: string;
  title: string;
  channelName: string;
  channelId: string;
  thumbnailUrl: string;
  durationSeconds: number;
  addedAt: number;
}

export interface WatchHistoryItem {
  videoId: string;
  title: string;
  channelName: string;
  channelId: string;
  thumbnailUrl: string;
  positionMs: number;
  durationMs: number;
  watchedAt: number;
}

export interface AppSettings {
  onboardingCompleted: boolean;
  theme: "dark" | "light";
  hideShorts: boolean;
  defaultQuality: string;
  activationDelayMs: number;
  hasPassword: boolean;
  defaultPlaybackSpeed: number;
}

export interface YtDlpStatus {
  available: boolean;
  version?: string | null;
  binaryPath: string;
  sidecarAvailable?: boolean;
  sidecarPort?: number | null;
  sidecarJarPath?: string | null;
  javaAvailable?: boolean;
}

export interface BackupBundle {
  version: number;
  exportedAt: number;
  channels: Channel[];
  playlists: YouTubePlaylist[];
  localPlaylists: LocalPlaylist[];
  localPlaylistVideos: LocalPlaylistVideo[];
}

export type NavTab = "feed" | "channels" | "playlists" | "history" | "settings";

export interface SleepTimerState {
  mode: "off" | "duration" | "end_of_video";
  endsAtMs: number | null;
}
