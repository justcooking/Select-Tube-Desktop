import React, { useEffect, useRef, useState } from "react";
import { Download, Lock, RefreshCw, Shield, Upload } from "lucide-react";
import type { AppSettings, BackupBundle, Category, Channel, UpdateInfo } from "../types";
import { bridge } from "../lib/bridge";
import { parseUpdateNotes } from "./UpdateModal";

interface SettingsViewProps {
  settings: AppSettings;
  onSettingsUpdated: (next: AppSettings) => void;
  onDataRestored: () => Promise<void>;
  focusCategoryManager: boolean;
  onFeedRefresh: () => Promise<void>;
  categories: Category[];
  channels: Channel[];
  onCategoriesChanged: () => Promise<void>;
}

const DELAY_OPTIONS = [
  { label: "2 Hours (Default)", ms: 2 * 60 * 60 * 1000 },
  { label: "30 Minutes", ms: 30 * 60 * 1000 },
  { label: "1 Minute", ms: 60 * 1000 },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onSettingsUpdated,
  onDataRestored,
  focusCategoryManager,
  onFeedRefresh,
  categories,
  channels,
  onCategoriesChanged,
}) => {
  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [newSubcategoryNames, setNewSubcategoryNames] = useState<Record<string, string>>({});
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [editedCategoryName, setEditedCategoryName] = useState("");
  const [deleteConfirmationId, setDeleteConfirmationId] = useState<string | null>(null);
  const categoryManagerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!focusCategoryManager || !settings.categorisationEnabled) return;
    const frame = window.requestAnimationFrame(() =>
      categoryManagerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
    );
    return () => window.cancelAnimationFrame(frame);
  }, [focusCategoryManager, settings.categorisationEnabled]);

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setMessage(null);
    try {
      const info = await bridge.checkForUpdate();
      setUpdateInfo(info);
      if (!info.available) {
        setMessage(`You are on the latest version (v${info.currentVersion}).`);
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    setInstallingUpdate(true);
    setMessage(null);
    try {
      await bridge.installUpdate();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
      setInstallingUpdate(false);
    }
  };

  const update = async (key: string, value: string) => {
    const next = await bridge.updateSetting(key, value);
    onSettingsUpdated(next);
  };

  const createCategory = async (name: string, parentId: string | null = null) => {
    try {
      await bridge.createCategory(name, parentId);
      setNewCategoryName("");
      setNewSubcategoryNames((values) => ({ ...values, [parentId ?? "root"]: "" }));
      await onCategoriesChanged();
      setMessage(null);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const deleteCategory = async (category: Category) => {
    try {
      await bridge.deleteCategory(category.id);
      setDeleteConfirmationId(null);
      await onCategoriesChanged();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const startRenameCategory = (category: Category) => {
    setEditingCategoryId(category.id);
    setEditedCategoryName(category.name);
  };

  const saveCategoryName = async (category: Category) => {
    const name = editedCategoryName.trim();
    if (!name || name === category.name) {
      setEditingCategoryId(null);
      return;
    }
    try {
      await bridge.renameCategory(category.id, name);
      setEditingCategoryId(null);
      await onCategoriesChanged();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const renderCategoryNameEditor = (category: Category) =>
    editingCategoryId === category.id ? (
      <form
        className="category-inline-editor"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          void saveCategoryName(category);
        }}
      >
        <input
          autoFocus
          className="input"
          value={editedCategoryName}
          onChange={(event) => setEditedCategoryName(event.target.value)}
          aria-label={`Rename ${category.name}`}
        />
        <button type="submit" className="btn btn-sm" disabled={!editedCategoryName.trim()}>
          Save
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setEditingCategoryId(null)}
        >
          Cancel
        </button>
      </form>
    ) : null;

  const renderCategoryActions = (category: Category) =>
    deleteConfirmationId === category.id ? (
      <>
        <span className="category-delete-confirmation">
          Delete category{category.parentId ? "" : " and its subcategories"}? Assigned channels become uncategorised.
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void deleteCategory(category);
          }}
        >
          Delete
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setDeleteConfirmationId(null);
          }}
        >
          Cancel
        </button>
      </>
    ) : (
      <>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            startRenameCategory(category);
          }}
        >
          Rename
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setDeleteConfirmationId(category.id);
          }}
        >
          Delete
        </button>
      </>
    );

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
        next.hasPassword ? "Lock password saved." : "Password lock removed."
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
    setMessage("Backup exported.");
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const bundle = JSON.parse(text) as BackupBundle;
      await bridge.importBackup(bundle);
      await onDataRestored();
      setMessage("Backup restored successfully.");
    } catch {
      setMessage("Invalid backup file.");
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
            Appearance, playback preferences, channel lock, and backups.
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
                Cinema-Dark or Warm Parchment light mode.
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
                Hide vertical short-form clips from your subscription feed.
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
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>Preferred Video Quality</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Default resolution used when starting playback.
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
        <div className="panel-title">Channel Categorisation</div>
        <div className="list-row">
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 500 }}>Enable Channel Categorisation</div>
            <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              Organise channels into categories and filter your feed. Turning this off keeps your saved categories.
            </div>
          </div>
          <button
            className={`btn btn-sm ${settings.categorisationEnabled ? "btn-primary" : ""}`}
            onClick={async () => {
              let next = await bridge.setCategorisationEnabled(!settings.categorisationEnabled);
              if (!settings.categorisationEnabled) {
                next = await bridge.setSelectedCategoryId(null);
              }
              onSettingsUpdated(next);
              await onFeedRefresh();
            }}
          >
            {settings.categorisationEnabled ? "Enabled" : "Disabled"}
          </button>
        </div>
      </div>

      {settings.categorisationEnabled && (
        <div className="panel category-manager" ref={categoryManagerRef}>
          <div className="panel-title">Manage Categories</div>
          <form
            className="category-create-row"
            onSubmit={(event) => {
              event.preventDefault();
              void createCategory(newCategoryName);
            }}
          >
            <input
              className="input"
              value={newCategoryName}
              onChange={(event) => setNewCategoryName(event.target.value)}
              placeholder="New top-level category"
            />
            <button type="submit" className="btn btn-sm" disabled={!newCategoryName.trim()}>
              Add Category
            </button>
          </form>
          {categories
            .filter((category) => !category.parentId)
            .map((parent) => {
              const children = categories.filter((category) => category.parentId === parent.id);
              return (
                <div className="category-manager-group" key={parent.id}>
                  <div className="category-manager-heading">
                    {renderCategoryNameEditor(parent) ?? <strong>{parent.name}</strong>}
                    <div className="category-manager-actions">
                      {renderCategoryActions(parent)}
                    </div>
                  </div>
                  <form
                    className="category-create-row"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void createCategory(newSubcategoryNames[parent.id] ?? "", parent.id);
                    }}
                  >
                    <input
                      className="input"
                      value={newSubcategoryNames[parent.id] ?? ""}
                      onChange={(event) =>
                        setNewSubcategoryNames((values) => ({
                          ...values,
                          [parent.id]: event.target.value,
                        }))
                      }
                      placeholder={`Add subcategory under ${parent.name}`}
                    />
                    <button
                      type="submit"
                      className="btn btn-sm"
                      disabled={!(newSubcategoryNames[parent.id] ?? "").trim()}
                    >
                      Add Subcategory
                    </button>
                  </form>
                  {[parent, ...children].map((category) => (
                    <React.Fragment key={category.id}>
                      {category.parentId && renderCategoryNameEditor(category)}
                      <details className="category-assignment">
                        <summary>
                          {category.parentId ? `↳ ${category.name}` : "Assign channels"}
                          {category.parentId && (
                            <span className="category-manager-actions">
                              {renderCategoryActions(category)}
                            </span>
                          )}
                        </summary>
                        {channels.map((channel) => {
                          const currentCategory = categories.find((item) => item.id === channel.categoryId);
                          return (
                            <label className="category-channel-row" key={channel.channelId}>
                              <input
                                type="checkbox"
                                checked={channel.categoryId === category.id}
                                onChange={async (event) => {
                                  await bridge.assignChannelCategory(
                                    channel.channelId,
                                    event.target.checked ? category.id : null
                                  );
                                  await onCategoriesChanged();
                                }}
                              />
                              <span>{channel.name}</span>
                              {channel.activatesAt > Date.now() && (
                                <span className="mono category-pending-badge">Pending</span>
                              )}
                              <span className="category-channel-current">
                                {currentCategory ? `Currently: ${currentCategory.name}` : "Uncategorised"}
                              </span>
                            </label>
                          );
                        })}
                      </details>
                    </React.Fragment>
                  ))}
                </div>
              );
            })}
          {categories.length === 0 && (
            <div className="category-manager-empty">Create a category to start organising channels.</div>
          )}
        </div>
      )}

      <div className="panel">
        <div className="panel-title">
          <Lock size={12} style={{ display: "inline", marginRight: 6 }} />
          Channel Lock
        </div>
        <p style={{ fontSize: 12.5, color: "var(--text-secondary)", marginBottom: 12 }}>
          Require a password before adding or removing channels. Leave the new password blank to
          remove the lock.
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
        <div className="panel-title">Data & Backup</div>
        <div className="row-list">
          <div className="list-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>Subscriptions & Playlists</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                Export or restore your channels and playlists as a portable backup file.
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

      <div className="panel">
        <div className="panel-title">App Updates</div>
        <div className="row-list">
          <div className="list-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 500 }}>
                  {updateInfo?.available && updateInfo.version
                    ? `Update available: v${updateInfo.version}`
                    : "Automatic In-App Updates"}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {updateInfo?.available
                    ? "Download and install the signed update, then restart automatically."
                    : "Check GitHub Releases for newer versions of SelectTube."}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleCheckUpdate}
                  disabled={checkingUpdate || installingUpdate}
                >
                  <RefreshCw size={13} className={checkingUpdate ? "spin" : ""} />
                  {checkingUpdate ? "Checking..." : "Check for Updates"}
                </button>
                {updateInfo?.available && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={handleInstallUpdate}
                    disabled={installingUpdate}
                  >
                    <Download size={13} />
                    {installingUpdate ? "Installing..." : "Update & Restart"}
                  </button>
                )}
              </div>
            </div>
            {updateInfo?.available && (
              <ul
                style={{
                  margin: 0,
                  padding: "10px 12px 10px 26px",
                  borderRadius: 7,
                  background: "var(--surface-2)",
                  border: "1px solid var(--hairline)",
                  fontSize: 12,
                  lineHeight: 1.45,
                  color: "var(--text-secondary)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 5,
                }}
              >
                {parseUpdateNotes(updateInfo.body).map((line, idx) => (
                  <li key={idx}>{line}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
