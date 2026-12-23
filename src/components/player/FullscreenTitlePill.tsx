import React, { useCallback, useEffect, useRef, useState } from "react";
import "./FullscreenTitlePill.css";

interface FullscreenTitlePillProps {
  title: string;
  channelName: string;
  channelId?: string | null;
  isFullscreen: boolean;
  controlsHidden: boolean;
  onOpenChannel?: (channelId: string, channelName?: string) => void;
}

const PILL_HEIGHT = 34;

export const FullscreenTitlePill: React.FC<FullscreenTitlePillProps> = ({
  title,
  channelName,
  channelId,
  controlsHidden,
  onOpenChannel,
}) => {
  const [expanded, setExpanded] = useState(false);

  const anchorRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const collapsedLayerRef = useRef<HTMLDivElement | null>(null);
  const collapsedTitleRef = useRef<HTMLSpanElement | null>(null);
  const expandedLayerRef = useRef<HTMLDivElement | null>(null);

  const collapsedWRef = useRef<number>(0);
  const resetTimerRef = useRef<number | null>(null);

  const clearResetTimer = useCallback(() => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  }, []);

  const collapseImmediate = useCallback(() => {
    clearResetTimer();
    setExpanded(false);
    const shell = shellRef.current;
    const collapsedLayer = collapsedLayerRef.current;
    if (shell) {
      shell.style.width = "";
      shell.style.height = "";
    }
    if (collapsedLayer) {
      collapsedLayer.style.width = "";
    }
  }, [clearResetTimer]);

  const handleEnter = useCallback(() => {
    clearResetTimer();

    const anchor = anchorRef.current;
    const shell = shellRef.current;
    const collapsedLayer = collapsedLayerRef.current;
    const titleEl = collapsedTitleRef.current;
    const expandedLayer = expandedLayerRef.current;
    if (!anchor || !shell || !collapsedLayer || !titleEl || !expandedLayer) return;

    // Live ground-truth check: if the rendered title isn't truncated, do nothing
    const titleTruncated = titleEl.scrollWidth > titleEl.clientWidth + 1;
    const rowTruncated = collapsedLayer.scrollWidth > collapsedLayer.clientWidth + 1;
    if (!titleTruncated && !rowTruncated) return;

    const anchorRect = anchor.getBoundingClientRect();
    const collapsedW = Math.ceil(anchorRect.width);
    if (collapsedW <= 0) return;
    collapsedWRef.current = collapsedW;

    // Clamp expanded card width so it never overlaps the right-side controls
    let maxExpandedW = Math.min(window.innerWidth * 0.72, 760);
    const topBar = anchor.closest(".cinema-top-bar") as HTMLElement | null;
    if (topBar) {
      const barRect = topBar.getBoundingClientRect();
      const topRight = topBar.querySelector(".cinema-top-right") as HTMLElement | null;
      const rightW = topRight ? topRight.getBoundingClientRect().width : 0;
      const availableFromAnchor = Math.floor(barRect.right - rightW - anchorRect.left - 16);
      if (availableFromAnchor > collapsedW) {
        maxExpandedW = Math.min(maxExpandedW, availableFromAnchor);
      }
    }

    expandedLayer.style.maxWidth = `${Math.max(collapsedW, Math.floor(maxExpandedW))}px`;

    const expandedRect = expandedLayer.getBoundingClientRect();
    const expandedW = Math.max(collapsedW, Math.ceil(expandedRect.width) + 2);
    const expandedH = Math.max(PILL_HEIGHT, Math.ceil(expandedRect.height) + 2);

    // Lock collapsed layer width so it never shifts while fading out
    collapsedLayer.style.width = `${Math.max(0, collapsedW - 2)}px`;

    // Lock start geometry in px (skip snap if re-entering mid-collapse)
    if (!shell.style.width) {
      shell.style.width = `${collapsedW}px`;
      shell.style.height = `${PILL_HEIGHT}px`;
      void shell.offsetHeight;
    }

    shell.style.width = `${expandedW}px`;
    shell.style.height = `${expandedH}px`;
    setExpanded(true);
  }, [clearResetTimer]);

  const handleLeave = useCallback(() => {
    clearResetTimer();
    const shell = shellRef.current;
    const collapsedLayer = collapsedLayerRef.current;

    if (!expanded) {
      collapseImmediate();
      return;
    }

    setExpanded(false);
    if (shell && collapsedWRef.current > 0) {
      shell.style.width = `${collapsedWRef.current}px`;
      shell.style.height = `${PILL_HEIGHT}px`;
    }

    resetTimerRef.current = window.setTimeout(() => {
      if (shell) {
        shell.style.width = "";
        shell.style.height = "";
      }
      if (collapsedLayer) {
        collapsedLayer.style.width = "";
      }
      resetTimerRef.current = null;
    }, 240);
  }, [clearResetTimer, collapseImmediate, expanded]);

  useEffect(() => {
    if (controlsHidden && expanded) {
      collapseImmediate();
    }
  }, [controlsHidden, expanded, collapseImmediate]);

  useEffect(() => {
    collapseImmediate();
  }, [title, channelName, collapseImmediate]);

  useEffect(() => clearResetTimer, [clearResetTimer]);

  const handleChannelClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (channelId && onOpenChannel) {
      onOpenChannel(channelId, channelName);
    }
  };

  return (
    <div
      ref={anchorRef}
      className="fs-title-anchor"
      onClick={(e) => e.stopPropagation()}
    >
      {/* In-flow invisible sizer keeps the flex slot locked at exact collapsed width */}
      <div className="fs-title-sizer" aria-hidden="true">
        <span className="cinema-title-text">{title}</span>
        <span className="cinema-sep">·</span>
        <span className="cinema-channel-text">{channelName}</span>
      </div>

      {/* Morphing glass shell */}
      <div
        ref={shellRef}
        className={`fs-title-shell ${expanded ? "expanded" : ""}`}
        style={{ zIndex: expanded ? 35 : 2 }}
        onMouseEnter={handleEnter}
        onMouseLeave={handleLeave}
      >
        {/* Layer 1: Collapsed single-line pill */}
        <div ref={collapsedLayerRef} className="fs-title-layer fs-title-layer-collapsed">
          <span ref={collapsedTitleRef} className="cinema-title-text">
            {title}
          </span>
          <span className="cinema-sep">·</span>
          {channelId && onOpenChannel ? (
            <button
              type="button"
              className="cinema-channel-link"
              onClick={handleChannelClick}
            >
              {channelName}
            </button>
          ) : (
            <span className="cinema-channel-text">{channelName}</span>
          )}
        </div>

        {/* Layer 2: Pre-laid-out expanded card (fixed width = zero text reflow) */}
        <div ref={expandedLayerRef} className="fs-title-layer fs-title-layer-expanded">
          <div className="fs-title-text-full">{title}</div>
          <div className="fs-title-channel-row">
            {channelId && onOpenChannel ? (
              <button
                type="button"
                className="cinema-channel-link"
                onClick={handleChannelClick}
              >
                {channelName}
              </button>
            ) : (
              <span className="cinema-channel-text">{channelName}</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
