import React from "react";
import { Download, Loader2, Sparkles, X } from "lucide-react";
import type { UpdateInfo } from "../types";

export function parseUpdateNotes(body?: string | null): string[] {
  if (!body || !body.trim()) {
    return ["Improvements, bug fixes, and a smoother viewing experience."];
  }
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((line) =>
      line
        .replace(/^[-*•]\s+/, "")
        .replace(/^\d+\.\s+/, "")
        .replace(/\*\*(.*?)\*\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .trim()
    )
    .filter((line) => line.length > 0);

  return lines.length > 0
    ? lines
    : ["Improvements, bug fixes, and a smoother viewing experience."];
}

interface UpdateModalProps {
  update: UpdateInfo;
  installing: boolean;
  error?: string | null;
  onInstall: () => void;
  onDismiss: () => void;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  update,
  installing,
  error,
  onInstall,
  onDismiss,
}) => {
  const notes = parseUpdateNotes(update.body);

  return (
    <div
      className="modal-overlay"
      onClick={() => {
        if (!installing) onDismiss();
      }}
    >
      <div
        className="modal-card"
        style={{ maxWidth: 440 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-modal-title"
      >
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 8,
                background: "var(--surface-2)",
                border: "1px solid var(--hairline-strong)",
                display: "grid",
                placeItems: "center",
                flexShrink: 0,
              }}
            >
              <Sparkles size={16} />
            </div>
            <div>
              <h2
                id="update-modal-title"
                style={{ fontSize: 15, fontWeight: 600, margin: 0 }}
              >
                New Update Available
              </h2>
              <div
                className="mono"
                style={{ fontSize: 11.5, color: "var(--text-secondary)", marginTop: 2 }}
              >
                v{update.currentVersion} → v{update.version}
              </div>
            </div>
          </div>
          {!installing && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onDismiss}
              aria-label="Close update dialog"
            >
              <X size={15} />
            </button>
          )}
        </div>

        <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
          Here&apos;s what changed in this update:
        </div>

        <ul
          style={{
            margin: 0,
            padding: "12px 14px 12px 28px",
            borderRadius: 8,
            background: "var(--surface-2)",
            border: "1px solid var(--hairline)",
            display: "flex",
            flexDirection: "column",
            gap: 7,
            fontSize: 12.5,
            lineHeight: 1.45,
            color: "var(--text-primary)",
            maxHeight: 220,
            overflowY: "auto",
          }}
        >
          {notes.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>

        {error && <div className="error-banner">{error}</div>}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onDismiss}
            disabled={installing}
          >
            Later
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onInstall}
            disabled={installing}
          >
            {installing ? (
              <>
                <Loader2 size={14} className="spin" /> Updating…
              </>
            ) : (
              <>
                <Download size={14} /> Update & Restart
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
