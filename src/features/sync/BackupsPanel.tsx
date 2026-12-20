import React, { useEffect, useState } from "react";
import { api } from "../../lib/tauri.ts";
import { getSupabase } from "../../lib/supabase.ts";
import { useEntitlementStore } from "../entitlements/entitlementStore.ts";
import { usePlan } from "../plan/planStore.ts";
import {
  BackupItem,
  deleteBackupZip,
  downloadBackupZip,
  listBackups,
  uploadBackupZip,
} from "./api.ts";

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const BackupsPanel: React.FC = () => {
  const { has } = useEntitlementStore();
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null);

  const fetchList = async () => {
    const supabase = getSupabase();
    if (!supabase) return;
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;
    try {
      const items = await listBackups(user.id);
      setBackups(items);
    } catch (e) {
      console.error("Failed to load backups:", e);
    }
  };

  useEffect(() => {
    if (has("sync")) {
      void fetchList();
    }
  }, [has]);

  if (!has("sync")) {
    return null;
  }

  const handleBackupNow = async () => {
    setLoading(true);
    setActionMessage("Creating backup archive…");
    try {
      const supabase = getSupabase();
      if (!supabase) throw new Error("Supabase is not configured");
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Not signed in");

      const zipBytes = await api.createBackupZip();
      setActionMessage("Uploading backup to cloud storage…");
      await uploadBackupZip(user.id, new Uint8Array(zipBytes));

      setActionMessage("Backup completed successfully.");
      await fetchList();
      setTimeout(() => setActionMessage(null), 3000);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setActionMessage(`Backup failed: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  const handleRestore = async (filename: string) => {
    setLoading(true);
    setActionMessage("Downloading backup…");
    try {
      const supabase = getSupabase();
      if (!supabase) throw new Error("Supabase is not configured");
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Not signed in");

      const bytes = await downloadBackupZip(user.id, filename);
      setActionMessage("Restoring database from backup…");
      await api.restoreBackupZip(Array.from(bytes));
      // The restored plan replaces the one in memory; its old position and clock mean nothing now.
      usePlan.getState().resetClock();
      void usePlan.getState().load();

      setActionMessage("Restore complete. Data has been reloaded.");
      setConfirmRestore(null);
      setTimeout(() => setActionMessage(null), 4000);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setActionMessage(`Restore failed: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (filename: string) => {
    const supabase = getSupabase();
    if (!supabase) return;
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;
    try {
      await deleteBackupZip(user.id, filename);
      await fetchList();
    } catch (e) {
      console.error("Failed to delete backup:", e);
    }
  };

  return (
    <div className="rounded-xl border border-outline-variant p-5 bg-surface-container-low/60">
      <div className="flex items-center justify-between gap-3 mb-4">
        <div>
          <h4 className="font-body-ui text-sm font-semibold text-on-surface">
            Cloud Backups
          </h4>
          <p className="font-body-ui text-xs text-on-surface-variant mt-0.5">
            Full snapshots of your Bible study database, songs, and presentation slides.
          </p>
        </div>
        <button
          disabled={loading}
          onClick={() => void handleBackupNow()}
          className="btn-primary px-3 py-1.5 font-body-ui text-xs font-semibold rounded-lg disabled:opacity-50 shrink-0"
        >
          {loading ? "Backing up…" : "Back up now"}
        </button>
      </div>

      {actionMessage && (
        <div className="mb-4 font-body-ui text-xs font-medium px-3 py-2 rounded-md bg-primary/10 text-primary">
          {actionMessage}
        </div>
      )}

      {confirmRestore && (
        <div className="mb-4 p-3 rounded-lg border border-error/30 bg-error/10 text-xs">
          <div className="font-semibold text-on-surface mb-1">
            Confirm Restore
          </div>
          <p className="text-on-surface-variant mb-3">
            Restoring from this backup will replace current local bookmarks, notes, songs, and
            slides with the backup snapshot. Continue?
          </p>
          <div className="flex gap-2">
            <button
              disabled={loading}
              onClick={() => void handleRestore(confirmRestore)}
              className="px-2.5 py-1 rounded bg-error text-on-error font-medium hover:opacity-90"
            >
              Confirm Restore
            </button>
            <button
              disabled={loading}
              onClick={() => setConfirmRestore(null)}
              className="ctl px-2.5 py-1 rounded font-medium"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {backups.length === 0 ? (
        <div className="font-body-ui text-xs text-on-surface-variant py-3 text-center border-t border-outline-variant">
          No cloud backups yet. Click &quot;Back up now&quot; to create a restore point.
        </div>
      ) : (
        <div className="divide-y divide-outline-variant border-t border-outline-variant">
          {backups.slice(0, 10).map((b) => (
            <div key={b.name} className="py-2.5 flex items-center justify-between text-xs">
              <div>
                <div className="font-body-ui font-medium text-on-surface">
                  {new Date(b.created_at).toLocaleString()}
                </div>
                <div className="font-metadata-mono text-on-surface-variant text-[11px]">{formatBytes(b.size)}</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  disabled={loading}
                  onClick={() => setConfirmRestore(b.name)}
                  className="text-primary hover:underline font-medium"
                >
                  Restore
                </button>
                <button
                  disabled={loading}
                  onClick={() => void handleDelete(b.name)}
                  className="text-on-surface-variant hover:text-error transition-colors"
                  title="Delete backup"
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
