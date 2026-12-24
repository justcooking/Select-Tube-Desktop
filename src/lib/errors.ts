export type ErrorKind = "upcoming" | "unavailable" | "restricted" | "network" | "generic";

export type ErrorContext =
  | "playback"
  | "channel"
  | "playlist"
  | "search"
  | "update"
  | "link"
  | "settings";

export interface UserFacingError {
  title: string;
  message: string;
  kind: ErrorKind;
  canRetry: boolean;
}

const QUOTED_COUNTDOWN_RE = /"([^"]*(?:premieres|begins|starts|live)[^"]*)"/i;
const PLAIN_COUNTDOWN_RE = /(Premieres in [^.\n"]+|Live event will begin in [^.\n"]+)/i;

function collectMessages(err: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  let depth = 0;

  while (current != null && depth < 6 && !seen.has(current)) {
    seen.add(current);
    if (typeof current === "string") {
      if (current.trim()) parts.push(current.trim());
      break;
    }
    if (current instanceof Error) {
      if (current.message?.trim()) parts.push(current.message.trim());
      current = (current as Error & { cause?: unknown }).cause;
    } else if (typeof current === "object") {
      const record = current as Record<string, unknown>;
      for (const key of ["error", "message", "details"]) {
        const val = record[key];
        if (typeof val === "string" && val.trim()) parts.push(val.trim());
      }
      current = record.cause;
    } else {
      break;
    }
    depth++;
  }

  return parts.join(" | ");
}

function extractPremiereDetail(raw: string): string | null {
  const match =
    QUOTED_COUNTDOWN_RE.exec(raw)?.[1] ?? PLAIN_COUNTDOWN_RE.exec(raw)?.[1] ?? null;
  if (!match) return null;

  const cleaned = match.trim().replace(/\.+$/, "");
  if (/^premieres\s+/i.test(cleaned)) {
    return `This video ${cleaned.charAt(0).toLowerCase()}${cleaned.slice(1)}.`;
  }
  return `${cleaned}.`;
}

function networkError(): UserFacingError {
  return {
    title: "Connection Issue",
    message: "Couldn't connect right now. Check your internet connection and try again.",
    kind: "network",
    canRetry: true,
  };
}

export function translateError(
  err: unknown,
  context: ErrorContext = "playback"
): UserFacingError {
  const raw = collectMessages(err);
  const lower = raw.toLowerCase();

  // 1. Scheduled Premiere / Upcoming Live
  if (
    lower.includes("live_stream_offline") ||
    lower.includes("premieres in") ||
    lower.includes("live event will begin") ||
    lower.includes("scheduled for")
  ) {
    const detail = extractPremiereDetail(raw);
    return {
      title: "Upcoming Premiere",
      message: detail ?? "This video hasn't premiered yet. Check back once it goes live.",
      kind: "upcoming",
      canRetry: true,
    };
  }

  // 2. Members-only / Paid content
  if (
    lower.includes("join_membership") ||
    lower.includes("members-only") ||
    lower.includes("members only") ||
    lower.includes("requires payment") ||
    lower.includes("paid content")
  ) {
    return {
      title: "Members-Only Video",
      message: "This video is only available to channel members.",
      kind: "restricted",
      canRetry: false,
    };
  }

  // 3. Age-restricted / Sign-in required
  if (
    lower.includes("age_restricted") ||
    lower.includes("age-restricted") ||
    lower.includes("confirm your age") ||
    lower.includes("login_required") ||
    lower.includes("sign in to confirm")
  ) {
    return {
      title: "Age-Restricted",
      message: "This video requires signing in to a YouTube account to verify age.",
      kind: "restricted",
      canRetry: false,
    };
  }

  // 4. Region-blocked
  if (
    lower.includes("geo_restricted") ||
    lower.includes("not available in your country") ||
    lower.includes("blocked it in your country")
  ) {
    return {
      title: "Unavailable in Your Region",
      message: "The uploader hasn't made this video available in your country.",
      kind: "restricted",
      canRetry: false,
    };
  }

  // 5. Private / Deleted / Unavailable
  if (
    lower.includes("private_video") ||
    lower.includes("video_unavailable") ||
    lower.includes("private video") ||
    lower.includes("removed by the uploader") ||
    lower.includes("this video is unavailable") ||
    lower.includes("account associated with this video has been terminated")
  ) {
    return {
      title: "Video Unavailable",
      message: "This video is private or no longer available.",
      kind: "unavailable",
      canRetry: false,
    };
  }

  // 6. Network / Connection / HTTP throttling
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("enotfound") ||
    lower.includes("econnrefused") ||
    lower.includes("etimedout") ||
    lower.includes("unable to resolve host") ||
    lower.includes("failed to connect") ||
    lower.includes("connection refused") ||
    lower.includes("network is unreachable") ||
    lower.includes("timed out") ||
    lower.includes("http 403") ||
    lower.includes("http 503") ||
    lower.includes("status code 403") ||
    lower.includes("status code 503")
  ) {
    return networkError();
  }

  // 7. Clean context-aware fallback (never leak Rust/SQLite/stack jargon)
  switch (context) {
    case "playback":
      return {
        title: "Can't Play Video",
        message: "Something went wrong while loading this video. Try again in a moment.",
        kind: "generic",
        canRetry: true,
      };
    case "channel":
      return {
        title: "Couldn't Load Channel",
        message: "Unable to load this channel right now. Check your connection and try again.",
        kind: "generic",
        canRetry: true,
      };
    case "playlist":
      return {
        title: "Couldn't Load Playlist",
        message: "This playlist may be private, unavailable, or temporarily unreachable.",
        kind: "generic",
        canRetry: true,
      };
    case "search":
      return {
        title: "Search Failed",
        message: "Couldn't complete the search right now. Check your connection and try again.",
        kind: "network",
        canRetry: true,
      };
    case "update":
      return {
        title: "Update Failed",
        message: "Couldn't download the update right now. Try again later.",
        kind: "network",
        canRetry: true,
      };
    case "link":
      return {
        title: "Couldn't Open Link",
        message: "That link couldn't be loaded. Make sure it's a valid, public YouTube link.",
        kind: "generic",
        canRetry: false,
      };
    case "settings":
      return {
        title: "Couldn't Save Setting",
        message: "Something went wrong while updating your settings. Try again.",
        kind: "generic",
        canRetry: true,
      };
  }
}
