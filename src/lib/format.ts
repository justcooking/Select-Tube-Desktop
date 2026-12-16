import type { ParsedYouTubeLink } from "../types";

export function formatPlayerTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "0:00";
  const rounded = Math.floor(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${minutes}:${pad(seconds)}`;
}

export function formatCountdown(remainingMs: number): string {
  const clamped = Math.max(0, Math.floor(remainingMs / 1000));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

export function formatRelativeDate(isoDate: string): string {
  if (!isoDate) return "";
  const time = Date.parse(isoDate);
  if (Number.isNaN(time)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (diffSec < 60) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

export function extractVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`);
    if (url.hostname.includes("youtu.be")) {
      const id = url.pathname.replace(/^\//, "").split("/")[0];
      return id && id.length === 11 ? id : null;
    }
    const v = url.searchParams.get("v");
    if (v && v.length === 11) return v;
    const shortsMatch = url.pathname.match(/\/shorts\/([A-Za-z0-9_-]{11})/);
    if (shortsMatch) return shortsMatch[1];
    const embedMatch = url.pathname.match(/\/embed\/([A-Za-z0-9_-]{11})/);
    if (embedMatch) return embedMatch[1];
  } catch {
    return null;
  }
  return null;
}

export function parseYouTubeLink(input: string): ParsedYouTubeLink | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) {
    return { type: "video", videoId: trimmed };
  }
  if (trimmed.startsWith("@") && trimmed.length >= 2 && !trimmed.includes(" ")) {
    return { type: "channel", query: trimmed };
  }
  if (trimmed.startsWith("UC") && trimmed.length >= 20 && !trimmed.includes(" ")) {
    return { type: "channel", query: trimmed };
  }
  if (/^(PL|OLAK5uy_|UU|LL|RD)[A-Za-z0-9_-]{10,}$/.test(trimmed)) {
    return { type: "playlist", playlistId: trimmed };
  }

  try {
    const url = new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`);
    const host = url.hostname.toLowerCase();
    if (!host.includes("youtube.com") && !host.includes("youtu.be")) {
      return null;
    }

    if (host.includes("youtu.be")) {
      const id = url.pathname.replace(/^\//, "").split("/")[0];
      if (id && id.length === 11) {
        return { type: "video", videoId: id };
      }
    }

    const path = url.pathname;
    if (path === "/playlist") {
      const list = url.searchParams.get("list");
      if (list) return { type: "playlist", playlistId: list };
    }

    const v = url.searchParams.get("v");
    if (v && v.length === 11) {
      return { type: "video", videoId: v };
    }

    const shortsMatch = path.match(/^\/shorts\/([A-Za-z0-9_-]{11})/);
    if (shortsMatch) return { type: "video", videoId: shortsMatch[1] };

    const embedMatch = path.match(/^\/(?:embed|v)\/([A-Za-z0-9_-]{11})/);
    if (embedMatch) return { type: "video", videoId: embedMatch[1] };

    if (
      path.startsWith("/@") ||
      path.startsWith("/channel/") ||
      path.startsWith("/c/") ||
      path.startsWith("/user/")
    ) {
      return { type: "channel", query: url.toString() };
    }
  } catch {
    return null;
  }

  return null;
}

export function parseTimestampToSeconds(ts: string): number | null {
  const parts = ts.split(":").map((p) => Number(p));
  if (parts.some((n) => !Number.isInteger(n) || n < 0)) return null;
  if (parts.length === 2) {
    const [m, s] = parts;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  if (parts.length === 3) {
    const [h, m, s] = parts;
    if (m >= 60 || s >= 60) return null;
    return h * 3600 + m * 60 + s;
  }
  return null;
}
