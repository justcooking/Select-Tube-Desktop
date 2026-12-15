import React, { useState } from "react";
import { Download, Lock, RefreshCw, Shield, Upload } from "lucide-react";
import type { AppSettings, BackupBundle, YtDlpStatus } from "../types";
import { bridge } from "../lib/bridge";

interface SettingsViewProps {
  settings: AppSettings;
  ytDlpStatus: YtDlpStatus | null;
  onSettingsUpdated: (next: AppSettings) => void;
  onRecheckYtDlp: () => Promise<void>;
  onDataRestored: () => Promise<void>;
}

const DELAY_OPTIONS = [
  { label: "2 Hours (Default)", ms: 2 * 60 * 60 * 1000 },
  { label: "30 Minutes", ms: 30 * 60 * 1000 },
  { label: "1 Minute (Dev Test)", ms: 60 * 1000 },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  ytDlpStatus,
  onSettingsUpdated,
  onRecheckYtDlp,
  onDataRestored,
}) => {
  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const update = async (key: string, value: string) => {
    const next = await bridge.updateSetting(key, value);
    onSettingsUpdated(next);
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    try {
      const next = await bridge.setLockPassword(
        settings.hasPassword ? currentPw : null,
        newPw.trim() || null
      );
      onSettingsUpdated(next);
      setCurrentPw("");
      setNewPw("");
      setMessage(
        next.hasPassword ? "BCrypt lock password saved." : "Password lock removed."
      );
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExport = async () => {
    const bundle = await bridge.exportBackup();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `selecttube-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setMessage("Backup JSON exported.");
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const bundle = JSON.parse(text) as BackupBundle;
      await bridge.importBackup(bundle);
      await onDataRestored();
      setMessage("Backup imported successfully.");
    } catch {
      setMessage("Invalid backup JSON file.");
    } finally {
      e.target.value = "";
    }
  };

  return (
    <div style={{ maxWidth: 740 }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Playback defaults, cooling-off timer, BCrypt lock, and local engine diagnostics.
          </p>
        </div>
      </div>

      {message && (
        <div className="error-banner" style={{ marginBottom: 16 }}>
          {message}
        </div>
      )}

      <div className="panel">
        <div className="panel-title">Appearance & Feed</div>
        <div className="row-list">
          <div className="list-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>Surface Theme</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Cinema-Dark (Warm Obsidian) or Warm Parchment light ramp.
              </div>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                className={`btn btn-sm ${settings.theme === "dark" ? "btn-primary" : ""}`}
                onClick={() => update("theme", "dark")}
              >
                Cinema-Dark
              </button>
              <button
                className={`btn btn-sm ${settings.theme === "light" ? "btn-primary" : ""}`}
                onClick={() => update("theme", "light")}
              >
                Warm Parchment
              </button>
            </div>
          </div>

          <div className="list-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>Filter YouTube Shorts</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Hide /shorts/ items from subscription RSS feeds.
              </div>
            </div>
            <button
              className={`btn btn-sm ${settings.hideShorts ? "btn-primary" : ""}`}
              onClick={() => update("hide_shorts", settings.hideShorts ? "false" : "true")}
            >
              {settings.hideShorts ? "Hidden" : "Visible"}
            </button>
          </div>

          <div className="list-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>Preferred Stream Resolution</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                1080p uses adaptive Shaka DASH playback via local chunked proxy.
              </div>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              {["1080", "720", "480", "360"].map((q) => (
                <button
                  key={q}
                  className={`btn btn-sm mono ${settings.defaultQuality === q ? "btn-primary" : ""}`}
                  onClick={() => update("default_quality", q)}
                >
                  {q}p
                </button>
              ))}
            </div>
          </div>

          <div className="list-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>Channel Cooling-Off Delay</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Wait time before newly added channels appear in your feed.
              </div>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              {DELAY_OPTIONS.map((opt) => (
                <button
                  key={opt.ms}
                  className={`btn btn-sm ${settings.activationDelayMs === opt.ms ? "btn-primary" : ""}`}
                  onClick={() => update("activation_delay_ms", String(opt.ms))}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-title">
          <Lock size={12} style={{ display: "inline", marginRight: 6 }} />
          BCrypt Channel Lock
        </div>
        <p style={{ fontSize: 12.5, color: "var(--text-secondary)", marginBottom: 12 }}>
          Require a locally hashed (BCrypt cost 12) password before adding or removing channels.
          Leave new password empty to remove the lock.
        </p>
        <form onSubmit={handlePasswordSubmit} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {settings.hasPassword && (
            <input
              type="password"
              className="input"
              style={{ flex: 1, minWidth: 180 }}
              value={currentPw}
              onChange={(e) => setCurrentPw(e.target.value)}
              placeholder="Current password"
            />
          )}
          <input
            type="password"
            className="input"
            style={{ flex: 1, minWidth: 180 }}
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            placeholder={settings.hasPassword ? "New password (blank to clear)" : "Set lock password"}
          />
          <button type="submit" className="btn btn-primary">
            <Shield size={14} /> {settings.hasPassword ? "Update Lock" : "Enable Lock"}
          </button>
        </form>
      </div>

      <div className="panel">
        <div className="panel-title">Stream Engine & Backup</div>
        <div className="row-list">
          <div className="list-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>
                NewPipeExtractor Sidecar:{" "}
                <span className="mono">
                  {ytDlpStatus?.sidecarAvailable
                    ? `Active (127.0.0.1:${ytDlpStatus.sidecarPort})`
                    : "Not running"}
                </span>
              </div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                {ytDlpStatus?.sidecarAvailable
                  ? `JAR: ${ytDlpStatus.sidecarJarPath}`
                  : !ytDlpStatus?.javaAvailable
                  ? "Java 17+ not detected on PATH / JAVA_HOME."
                  : "Run `npm run build:sidecar` once, then restart SelectTube."}
              </div>
            </div>
            <button
              className="btn btn-sm"
              disabled={checking}
              onClick={async () => {
                setChecking(true);
                await onRecheckYtDlp();
                setChecking(false);
              }}
            >
              <RefreshCw size={13} /> Recheck
            </button>
          </div>

          <div className="list-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>
                yt-dlp Fallback:{" "}
                <span className="mono">
                  {ytDlpStatus?.available
                    ? `Ready (${ytDlpStatus.version})`
                    : "Not detected"}
                </span>
              </div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                {ytDlpStatus?.available
                  ? `Binary: ${ytDlpStatus.binaryPath}`
                  : "Optional backup: winget install yt-dlp.yt-dlp"}
              </div>
            </div>
          </div>

          <div className="list-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>Subscriptions & Playlists Backup</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Export or restore channels and local playlists as portable JSON.
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn btn-sm" onClick={handleExport}>
                <Download size={13} /> Export
              </button>
              <label className="btn btn-sm" style={{ cursor: "pointer" }}>
                <Upload size={13} /> Import
                <input
                  type="file"
                  accept="application/json"
                  style={{ display: "none" }}
                  onChange={handleImport}
                />
              </label>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
