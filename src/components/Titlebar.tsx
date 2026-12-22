import React, { useState } from "react";
import { Link2, Minus, Moon, Square, Sun, X } from "lucide-react";
import type { ParsedYouTubeLink, SurfaceTheme } from "../types";
import { bridge } from "../lib/bridge";
import { parseYouTubeLink } from "../lib/format";
import { BrandLogo } from "./BrandLogo";

interface TitlebarProps {
  theme: SurfaceTheme;
  onToggleTheme: () => void;
  onOpenLink: (link: ParsedYouTubeLink) => void;
}

const NEXT_THEME_LABEL: Record<SurfaceTheme, string> = {
  dark: "Cinema-Dark · Click for Pure OLED",
  oled: "Pure OLED · Click for Warm Parchment",
  light: "Warm Parchment · Click for Cinema-Dark",
};

export const Titlebar: React.FC<TitlebarProps> = ({
  theme,
  onToggleTheme,
  onOpenLink,
}) => {
  const [urlInput, setUrlInput] = useState("");
  const [hintError, setHintError] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseYouTubeLink(urlInput);
    if (!parsed) {
      setHintError(true);
      setTimeout(() => setHintError(false), 1600);
      return;
    }
    setUrlInput("");
    onOpenLink(parsed);
  };

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-brand" data-tauri-drag-region>
        <BrandLogo size={22} />
        <span>SelectTube</span>
      </div>

      <div className="titlebar-center">
        <form
          className={`quick-url-form${hintError ? " is-error" : ""}`}
          onSubmit={handleSubmit}
        >
          <Link2 size={13} color="var(--text-muted)" />
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder={
              hintError
                ? "Paste a valid YouTube video, channel, or playlist URL"
                : "Open a YouTube video, channel, or playlist link..."
            }
          />
        </form>
      </div>

      <div className="titlebar-actions">
        <button
          type="button"
          className="win-btn"
          onClick={onToggleTheme}
          title={NEXT_THEME_LABEL[theme]}
          aria-label={NEXT_THEME_LABEL[theme]}
        >
          {theme === "light" ? (
            <Sun size={14} />
          ) : theme === "oled" ? (
            <Moon size={14} fill="currentColor" />
          ) : (
            <Moon size={14} />
          )}
        </button>
        <span className="titlebar-divider" aria-hidden="true" />
        <button
          type="button"
          className="win-btn"
          onClick={() => bridge.windowControls.minimize()}
          title="Minimize"
          aria-label="Minimize"
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          className="win-btn"
          onClick={() => bridge.windowControls.toggleMaximize()}
          title="Maximize"
          aria-label="Maximize"
        >
          <Square size={11} />
        </button>
        <button
          type="button"
          className="win-btn close"
          onClick={() => bridge.windowControls.close()}
          title="Close"
          aria-label="Close"
        >
          <X size={15} />
        </button>
      </div>
    </header>
  );
};
