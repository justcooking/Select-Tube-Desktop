import React, { useEffect, useRef } from "react";
import {
  BookmarkPlus,
  Copy,
  Headphones,
  ListPlus,
  ListStart,
  Play,
  Tv,
} from "lucide-react";
import type { LocalPlaylist, VideoFeedItem } from "../types";

export interface VideoMenuTarget {
  video: VideoFeedItem;
  x: number;
  y: number;
}

interface VideoContextMenuProps {
  target: VideoMenuTarget | null;
  localPlaylists: LocalPlaylist[];
  onClose: () => void;
  onPlay: (video: VideoFeedItem) => void;
  onPlayAudioOnly: (video: VideoFeedItem) => void;
  onPlayNext: (video: VideoFeedItem) => void;
  onAddToQueue: (video: VideoFeedItem) => void;
  onSaveToPlaylist: (video: VideoFeedItem, playlistId: string, playlistName: string) => void;
  onOpenChannel?: (channelId: string, channelName: string) => void;
  onCopyLink: (video: VideoFeedItem) => void;
}

export const VideoContextMenu: React.FC<VideoContextMenuProps> = ({
  target,
  localPlaylists,
  onClose,
  onPlay,
  onPlayAudioOnly,
  onPlayNext,
  onAddToQueue,
  onSaveToPlaylist,
  onOpenChannel,
  onCopyLink,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!target) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [target, onClose]);

  if (!target) return null;

  const menuWidth = 232;
  const estHeight = 268 + Math.min(localPlaylists.length, 6) * 33;
  const left =
    typeof window !== "undefined"
      ? Math.min(target.x, Math.max(8, window.innerWidth - menuWidth - 12))
      : target.x;
  const top =
    typeof window !== "undefined"
      ? Math.min(target.y, Math.max(8, window.innerHeight - estHeight - 12))
      : target.y;

  const v = target.video;

  return (
    <div
      ref={menuRef}
      className="context-menu"
      style={{ left, top, width: menuWidth }}
      role="menu"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        role="menuitem"
        className="context-menu-item"
        onClick={() => {
          onPlay(v);
          onClose();
        }}
      >
        <Play size={14} />
        <span>Play</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="context-menu-item"
        onClick={() => {
          onPlayAudioOnly(v);
          onClose();
        }}
      >
        <Headphones size={14} />
        <span>Play Audio Only</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="context-menu-item"
        onClick={() => {
          onPlayNext(v);
          onClose();
        }}
      >
        <ListStart size={14} />
        <span>Play Next</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="context-menu-item"
        onClick={() => {
          onAddToQueue(v);
          onClose();
        }}
      >
        <ListPlus size={14} />
        <span>Add to Queue</span>
      </button>

      {v.channelId && onOpenChannel && (
        <button
          type="button"
          role="menuitem"
          className="context-menu-item"
          onClick={() => {
            onOpenChannel(v.channelId, v.channelName);
            onClose();
          }}
        >
          <Tv size={14} />
          <span>Go to Channel</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        className="context-menu-item"
        onClick={() => {
          onCopyLink(v);
          onClose();
        }}
      >
        <Copy size={14} />
        <span>Copy Video Link</span>
      </button>

      {localPlaylists.length > 0 && (
        <>
          <div className="context-menu-sep" />
          <div className="context-menu-label">
            <BookmarkPlus size={12} /> Save to Playlist
          </div>
          {localPlaylists.slice(0, 6).map((lp) => (
            <button
              key={lp.id}
              type="button"
              role="menuitem"
              className="context-menu-item"
              onClick={() => {
                onSaveToPlaylist(v, lp.id, lp.name);
                onClose();
              }}
            >
              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {lp.name}
              </span>
            </button>
          ))}
        </>
      )}
    </div>
  );
};
