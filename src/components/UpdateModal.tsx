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
        className="modal-card update-modal-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-modal-title"
      >
        <div className="update-modal-header">
          <div className="update-modal-title-group">
            <div className="update-badge-icon">
              <Sparkles size={16} />
            </div>
            <div>
              <h2
                id="update-modal-title"
                style={{ fontSize: 15.5, fontWeight: 600, margin: 0, letterSpacing: "-0.01em" }}
              >
                New Update Available
              </h2>
              <div className="update-version-pill mono">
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

        <ul className="update-notes-list">
          {notes.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>

        {error && <div className="error-banner">{error}</div>}

        <div className="update-modal-actions">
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
                <Download size={14} /> Update &amp; Restart
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
