import React, { useState } from "react";
import { Link2, Minus, Moon, Play, Square, Sun, X } from "lucide-react";
import { bridge } from "../lib/bridge";
import { extractVideoId } from "../lib/format";

interface TitlebarProps {
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onOpenDirectVideo: (videoId: string) => void;
}

export const Titlebar: React.FC<TitlebarProps> = ({
  theme,
  onToggleTheme,
  onOpenDirectVideo,
}) => {
  const [urlInput, setUrlInput] = useState("");
  const [hintError, setHintError] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const id = extractVideoId(urlInput);
    if (!id) {
      setHintError(true);
      setTimeout(() => setHintError(false), 1600);
      return;
    }
    setUrlInput("");
    onOpenDirectVideo(id);
  };

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-brand" data-tauri-drag-region>
        <div className="brand-mark">
          <Play size={10} fill="currentColor" />
        </div>
        <span>SelectTube</span>
      </div>

      <div className="titlebar-center">
        <form
          className="quick-url-form"
          onSubmit={handleSubmit}
          style={hintError ? { borderColor: "var(--text-primary)" } : undefined}
        >
          <Link2 size={13} color="var(--text-muted)" />
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder={
              hintError
                ? "Paste a valid YouTube video URL or 11-char ID"
                : "Open specific YouTube video URL intentionally..."
            }
          />
        </form>
      </div>

      <div className="titlebar-actions">
        <button
          className="win-btn"
          onClick={onToggleTheme}
          title={theme === "dark" ? "Switch to Warm Parchment Light" : "Switch to Cinema-Dark"}
        >
          {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
        </button>
        <button
          className="win-btn"
          onClick={() => bridge.windowControls.minimize()}
          title="Minimize"
        >
          <Minus size={14} />
        </button>
        <button
          className="win-btn"
          onClick={() => bridge.windowControls.toggleMaximize()}
          title="Maximize"
        >
          <Square size={12} />
        </button>
        <button
          className="win-btn close"
          onClick={() => bridge.windowControls.close()}
          title="Close"
        >
          <X size={15} />
        </button>
      </div>
    </header>
  );
};
