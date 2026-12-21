/**
 * BackupDialog — off-drive backups (Phase 1).
 *
 * One archive folder (external drive, USB stick, NAS or cloud-synced folder)
 * holds versioned `PocketDB-backup-<timestamp>.zip` files. Each backup covers
 * every database (collections + all sidecars) and app settings, is checked
 * with SHA-256 checksums and a throw-away restore test, and is pruned with an
 * hourly / daily / weekly retention policy. From here the user can choose the
 * target, configure automatic backups, run Backup now / Test restore, inspect
 * or delete versions, and restore from any archive (including an arbitrary
 * `.zip` copied from another machine).
 */
import {
  AlertTriangle, Archive, ArchiveRestore, CheckCircle2, Clock, CloudOff, CloudUpload,
  FolderOpen, HardDriveDownload, Loader2, RefreshCw, ShieldAlert, ShieldCheck, Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { formatBytes } from '../lib/utils.js';
import { Banner, Button, Modal } from './ui.jsx';

function draftFromConfig(cfg) {
  return {
    auto: cfg?.auto || 'off',
    intervalMinutes: String(cfg?.intervalMinutes ?? 60),
    changeDelayMinutes: String(cfg?.changeDelayMinutes ?? 2),
    keepHourly: String(cfg?.retention?.keepHourly ?? 24),
    keepDaily: String(cfg?.retention?.keepDaily ?? 14),
    keepWeekly: String(cfg?.retention?.keepWeekly ?? 8),
  };
}

function statusAppearance(state) {
  switch (state) {
    case 'ok':
      return { Icon: ShieldCheck, cls: 'text-emerald-300', ring: 'border-emerald-500/30 bg-emerald-500/5' };
    case 'overdue':
    case 'failed':
      return { Icon: ShieldAlert, cls: 'text-amber-300', ring: 'border-amber-500/30 bg-amber-500/5' };
    case 'offline':
      return { Icon: CloudOff, cls: 'text-rose-300', ring: 'border-rose-500/30 bg-rose-500/5' };
    case 'never':
      return { Icon: ShieldCheck, cls: 'text-brand-300', ring: 'border-ink-700 bg-ink-900' };
    default:
      return { Icon: Archive, cls: 'text-slate-500', ring: 'border-ink-700 bg-ink-900' };
  }
}

const TRIGGER_LABEL = { manual: 'manual', auto: 'scheduled', change: 'after changes' };

export default function BackupDialog({ onClose, onChanged, onRestored }) {
  const [resp, setResp] = useState(null); // { config, status, archiveCount }
  const [archives, setArchives] = useState([]);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [testResult, setTestResult] = useState(null);
  const [confirm, setConfirm] = useState(null); // `restore:<file>` | `delete:<file>`
  const [restoreSettings, setRestoreSettings] = useState(false);
  const [externalArchive, setExternalArchive] = useState(null);

  const refresh = useCallback(async ({ resetDraft = false } = {}) => {
    const [nextResp, list] = await Promise.all([
      api.getBackupStatus(),
      api.listBackups().catch(() => []),
    ]);
    setResp(nextResp);
    setArchives(Array.isArray(list) ? list : []);
    if (resetDraft) setDraft(draftFromConfig(nextResp.config));
    else setDraft((prev) => prev || draftFromConfig(nextResp.config));
    return nextResp;
  }, []);

  useEffect(() => {
    refresh().catch((e) => setError(e.message));
  }, [refresh]);

  const changed = () => {
    try {
      onChanged?.();
    } catch {
      /* footer refresh is best effort */
    }
  };

  const config = resp?.config || null;
  const status = resp?.status || null;
  const look = statusAppearance(status?.state);
  const StatusIcon = look.Icon;
  const targetDir = config?.targetDir || '';

  /* --------------------------- actions --------------------------- */

  const chooseTarget = async () => {
    setError(null);
    setNotice(null);
    setBusy('target');
    try {
      const dir = await api.pickBackupTarget();
      if (!dir) return;
      const next = await api.configureBackup({ targetDir: dir });
      setResp(next);
      setDraft(draftFromConfig(next.config));
      const list = await api.listBackups().catch(() => []);
      setArchives(Array.isArray(list) ? list : []);
      setTestResult(null);
      changed();
      setNotice(`Backup folder set to ${dir}`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const clearTarget = async () => {
    setError(null);
    setNotice(null);
    setBusy('target');
    try {
      const next = await api.configureBackup({ targetDir: null });
      setResp(next);
      setDraft(draftFromConfig(next.config));
      setArchives([]);
      setTestResult(null);
      changed();
      setNotice('Backup folder removed. Backups are off.');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const saveSettings = async () => {
    if (!draft) return;
    setError(null);
    setNotice(null);
    setBusy('save');
    try {
      const next = await api.configureBackup({
        auto: draft.auto,
        intervalMinutes: Number(draft.intervalMinutes),
        changeDelayMinutes: Number(draft.changeDelayMinutes),
        retention: {
          keepHourly: Number(draft.keepHourly),
          keepDaily: Number(draft.keepDaily),
          keepWeekly: Number(draft.keepWeekly),
        },
      });
      setResp(next);
      setDraft(draftFromConfig(next.config));
      changed();
      setNotice(
        next.config.auto === 'off'
          ? 'Backup settings saved — automatic backups are off.'
          : 'Backup settings saved — automatic backups are on.'
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const backupNow = async () => {
    setError(null);
    setNotice(null);
    setTestResult(null);
    setBusy('create');
    try {
      const res = await api.createBackup();
      await refresh({ resetDraft: true });
      changed();
      setNotice(
        `Backup created: ${res.fileName} · ${formatBytes(res.size)} · verified ${res.verification.filesChecked} file(s)` +
          (res.pruned ? ` · pruned ${res.pruned} old` : '')
      );
      if (res.pruneError) setError(res.pruneError);
    } catch (e) {
      await refresh().catch(() => {});
      changed();
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const testRestore = async (fileName) => {
    setError(null);
    setNotice(null);
    setTestResult(null);
    setBusy(fileName ? `test:${fileName}` : 'test');
    try {
      const res = await api.testBackupRestore(fileName ? { fileName } : {});
      setTestResult(res);
      changed();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const doRestore = async (opts) => {
    setError(null);
    setNotice(null);
    setBusy('restore');
    try {
      const res = await api.restoreBackup({ ...opts, restoreSettings });
      setConfirm(null);
      setExternalArchive(null);
      await refresh().catch(() => {});
      changed();
      onRestored?.(res);
      setNotice(
        `Restored ${res.restoredDatabases.length} database(s) from backup ${res.archiveId}` +
          (res.restoredSettings.length ? ' + app settings' : '') +
          ` (${res.filesRestored} data file(s)).`
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const restoreArchive = async (file) => {
    if (confirm !== `restore:${file.fileName}`) {
      setConfirm(`restore:${file.fileName}`);
      return;
    }
    setConfirm(null);
    await doRestore({ fileName: file.fileName });
  };

  const removeArchive = async (file) => {
    if (confirm !== `delete:${file.fileName}`) {
      setConfirm(`delete:${file.fileName}`);
      return;
    }
    setConfirm(null);
    setError(null);
    setNotice(null);
    setBusy(`delete:${file.fileName}`);
    try {
      await api.deleteBackup(file.fileName);
      await refresh({ resetDraft: true });
      changed();
      setNotice(`Deleted ${file.fileName}`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const pickArchiveToRestore = async () => {
    setError(null);
    setNotice(null);
    setBusy('pick');
    try {
      const archivePath = await api.pickBackupArchive();
      if (archivePath) setExternalArchive(archivePath);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const anyBusy = Boolean(busy);
  const draftDirty = Boolean(
    draft &&
      config &&
      (draft.auto !== config.auto ||
        draft.intervalMinutes !== String(config.intervalMinutes) ||
        draft.changeDelayMinutes !== String(config.changeDelayMinutes) ||
        draft.keepHourly !== String(config.retention.keepHourly) ||
        draft.keepDaily !== String(config.retention.keepDaily) ||
        draft.keepWeekly !== String(config.retention.keepWeekly))
  );
  const showInterval = draft && (draft.auto === 'interval' || draft.auto === 'both');
  const showChange = draft && (draft.auto === 'change' || draft.auto === 'both');

  return (
    <Modal
      title="Off-drive backups"
      subtitle="Versioned ZIP archives on an external drive, USB stick, NAS or cloud-synced folder"
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button variant="subtle" onClick={() => testRestore()} disabled={anyBusy || !targetDir}>
            {busy === 'test' ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />} Test restore
          </Button>
          <Button variant="primary" onClick={backupNow} disabled={anyBusy}>
            {busy === 'create' ? <Loader2 size={13} className="animate-spin" /> : <HardDriveDownload size={13} />} Backup now
          </Button>
        </>
      }
    >
      {error && (
        <div className="mb-3">
          <Banner onClose={() => setError(null)}>{error}</Banner>
        </div>
      )}
      {notice && (
        <div className="mb-3">
          <Banner kind="ok" onClose={() => setNotice(null)}>{notice}</Banner>
        </div>
      )}

      {/* current status + target */}
      <div className={`rounded-lg border p-3 ${look.ring}`}>
        <div className="flex items-center gap-2">
          <StatusIcon size={16} className={`shrink-0 ${look.cls}`} />
          <span className="text-sm font-medium text-slate-100">{status?.label || 'Loading…'}</span>
          {status?.state === 'ok' && status?.sameVolume && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wide text-amber-300">
              same drive
            </span>
          )}
          {status?.cloudSynced && (
            <span className="ml-auto flex items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wide text-sky-300">
              <CloudUpload size={9} /> cloud-synced folder
            </span>
          )}
        </div>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
          {status?.detail || 'Choose a folder for your backups.'}
        </p>

        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-md border border-ink-700 bg-ink-900/70 px-2.5 py-1.5">
          <FolderOpen size={12} className="shrink-0 text-slate-500" />
          <code className="min-w-0 flex-1 break-all font-mono text-[10.5px] text-slate-300">
            {targetDir || 'No backup folder chosen'}
          </code>
          <Button variant="subtle" className="!px-2 !py-1 !text-[10px]" onClick={chooseTarget} disabled={anyBusy}>
            {busy === 'target' ? <Loader2 size={10} className="animate-spin" /> : <FolderOpen size={10} />} Choose folder…
          </Button>
          {targetDir && (
            <Button variant="ghost" className="!px-2 !py-1 !text-[10px]" onClick={clearTarget} disabled={anyBusy}>
              Remove
            </Button>
          )}
        </div>

        {status?.warning && (
          <div className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-amber-200">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <span>{status.warning}</span>
          </div>
        )}
        {status?.cloudSynced && !status?.warning && (
          <p className="mt-2 text-[10px] leading-relaxed text-slate-600">
            OneDrive / Google Drive / Dropbox folders work — each backup is a finished ZIP archive,
            never a live sync of the database files.
          </p>
        )}
      </div>

      {/* automatic backups + retention */}
      {draft && (
        <div className="mt-3 rounded-lg border border-ink-700 bg-ink-900 p-3">
          <div className="flex items-center gap-2">
            <Clock size={14} className="text-slate-500" />
            <span className="text-xs font-medium text-slate-300">Automatic backups</span>
            {config?.lastBackupAt && (
              <span className="ml-auto font-mono text-[10px] text-slate-600">
                last {new Date(config.lastBackupAt).toLocaleString()}
              </span>
            )}
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-500">
            <select
              aria-label="Automatic backup mode"
              value={draft.auto}
              disabled={anyBusy}
              onChange={(e) => setDraft((d) => ({ ...d, auto: e.target.value }))}
              className="rounded border border-ink-600 bg-ink-850 px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-brand-500 disabled:opacity-50"
            >
              <option value="off">Off</option>
              <option value="interval">On a schedule</option>
              <option value="change">After changes</option>
              <option value="both">Schedule + after changes</option>
            </select>

            {showInterval && (
              <>
                <span>every</span>
                <input
                  type="number"
                  min="1"
                  aria-label="Backup interval in minutes"
                  value={draft.intervalMinutes}
                  disabled={anyBusy}
                  onChange={(e) => setDraft((d) => ({ ...d, intervalMinutes: e.target.value }))}
                  className="w-16 rounded border border-ink-600 bg-ink-850 px-2 py-1 text-slate-200 outline-none focus:border-brand-500 disabled:opacity-50"
                />
                <span>min</span>
              </>
            )}

            {showChange && (
              <>
                <span>wait</span>
                <input
                  type="number"
                  min="0"
                  aria-label="Quiet period after changes in minutes"
                  value={draft.changeDelayMinutes}
                  disabled={anyBusy}
                  onChange={(e) => setDraft((d) => ({ ...d, changeDelayMinutes: e.target.value }))}
                  className="w-14 rounded border border-ink-600 bg-ink-850 px-2 py-1 text-slate-200 outline-none focus:border-brand-500 disabled:opacity-50"
                />
                <span>min after the last change</span>
              </>
            )}
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-ink-800 pt-2.5 font-mono text-[10px] text-slate-500">
            <span>Keep hourly</span>
            <input
              type="number"
              min="0"
              aria-label="Keep hourly backups"
              value={draft.keepHourly}
              disabled={anyBusy}
              onChange={(e) => setDraft((d) => ({ ...d, keepHourly: e.target.value }))}
              className="w-14 rounded border border-ink-600 bg-ink-850 px-2 py-1 text-slate-200 outline-none focus:border-brand-500 disabled:opacity-50"
            />
            <span>· daily</span>
            <input
              type="number"
              min="0"
              aria-label="Keep daily backups"
              value={draft.keepDaily}
              disabled={anyBusy}
              onChange={(e) => setDraft((d) => ({ ...d, keepDaily: e.target.value }))}
              className="w-14 rounded border border-ink-600 bg-ink-850 px-2 py-1 text-slate-200 outline-none focus:border-brand-500 disabled:opacity-50"
            />
            <span>· weekly</span>
            <input
              type="number"
              min="0"
              aria-label="Keep weekly backups"
              value={draft.keepWeekly}
              disabled={anyBusy}
              onChange={(e) => setDraft((d) => ({ ...d, keepWeekly: e.target.value }))}
              className="w-14 rounded border border-ink-600 bg-ink-850 px-2 py-1 text-slate-200 outline-none focus:border-brand-500 disabled:opacity-50"
            />
            <Button
              variant="subtle"
              className="ml-auto !px-2 !py-1 !text-[10px]"
              onClick={saveSettings}
              disabled={anyBusy || !draftDirty}
            >
              {busy === 'save' ? <Loader2 size={10} className="animate-spin" /> : null} Save settings
            </Button>
          </div>

          <p className="mt-2 text-[10px] leading-relaxed text-slate-600">
            Retention keeps the newest archive plus the newest archive in each of the last hourly,
            daily and weekly (UTC) buckets — older versions are pruned after a successful backup.
            {status?.nextBackupAt && status.state !== 'overdue' ? (
              <> Next scheduled backup ≈ {new Date(status.nextBackupAt).toLocaleString()}.</>
            ) : null}
          </p>
        </div>
      )}

      {/* test restore result */}
      {testResult && (
        <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={14} className="shrink-0 text-emerald-300" />
            <span className="text-xs font-medium text-emerald-200">
              Test restore passed — {testResult.id}
            </span>
            <span className="ml-auto font-mono text-[10px] text-slate-500">
              {testResult.durationMs} ms
            </span>
          </div>
          <p className="mt-1 font-mono text-[10px] leading-relaxed text-slate-500">
            {testResult.filesChecked} file(s) verified & extracted to a temporary folder, then re-hashed:{' '}
            {testResult.dataFiles} data · {testResult.settingsFiles} settings · {testResult.documents} document(s)
            {testResult.encrypted ? ` · ${testResult.encryptedFiles} encrypted file(s)` : ''}.
            The live data directory was not touched.
          </p>
          {testResult.warnings?.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4 font-mono text-[10px] text-amber-300">
              {testResult.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* archive versions */}
      <div className="mt-3 rounded-lg border border-ink-700 bg-ink-900 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Archive size={14} className="text-brand-300" />
          <span className="text-xs font-medium text-slate-300">Versions</span>
          <span className="rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[9px] text-slate-500">
            {archives.length} in folder
          </span>
          <label
            className="ml-auto flex cursor-pointer items-center gap-1.5 font-mono text-[10px] text-slate-500"
            title="Include saved queries, connections and database colors/favorites when restoring"
          >
            <input
              type="checkbox"
              checked={restoreSettings}
              onChange={(e) => setRestoreSettings(e.target.checked)}
              disabled={anyBusy}
              className="h-3.5 w-3.5 accent-brand-500"
            />
            restore app settings too
          </label>
          <Button
            variant="subtle"
            className="!px-2 !py-1 !text-[10px]"
            onClick={pickArchiveToRestore}
            disabled={anyBusy}
            title="Restore from any PocketDB-backup ZIP (e.g. copied from another machine)"
          >
            {busy === 'pick' ? <Loader2 size={10} className="animate-spin" /> : <ArchiveRestore size={10} />} Restore from file…
          </Button>
          {targetDir && (
            <Button
              variant="ghost"
              className="!px-2 !py-1 !text-[10px]"
              onClick={() => refresh({ resetDraft: true }).catch((e) => setError(e.message))}
              disabled={anyBusy}
              title="Re-read the backup folder (e.g. after plugging the drive back in)"
            >
              <RefreshCw size={10} /> Refresh
            </Button>
          )}
        </div>

        {externalArchive && (
          <div className="mt-2.5 rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5">
            <p className="text-[11px] leading-relaxed text-amber-200">
              Restore databases from this archive? The live database folders it contains will be replaced
              with the archive's contents{restoreSettings ? ' (and app settings restored)' : ''}.
            </p>
            <p className="mt-1 break-all font-mono text-[10px] text-amber-200/80">{externalArchive}</p>
            <div className="mt-2 flex items-center gap-2">
              <Button
                variant="danger"
                className="!px-2 !py-1 !text-[10px]"
                disabled={anyBusy}
                onClick={() => doRestore({ archivePath: externalArchive })}
              >
                {busy === 'restore' ? <Loader2 size={10} className="animate-spin" /> : <ArchiveRestore size={10} />} Restore archive
              </Button>
              <Button variant="ghost" className="!px-2 !py-1 !text-[10px]" onClick={() => setExternalArchive(null)} disabled={anyBusy}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        {archives.length === 0 ? (
          <p className="py-5 text-center text-[11px] leading-relaxed text-slate-600">
            <Archive size={24} className="mx-auto mb-2 text-slate-700" />
            No backups yet — choose a folder above and click <span className="text-slate-400">Backup now</span>{' '}
            to create the first verified archive.
          </p>
        ) : (
          <div className="mt-2.5 max-h-64 space-y-1.5 overflow-y-auto pr-1">
            {archives.map((file) => {
              const isConfirmRestore = confirm === `restore:${file.fileName}`;
              const isConfirmDelete = confirm === `delete:${file.fileName}`;
              return (
                <div
                  key={file.fileName}
                  className="rounded-md border border-ink-800 bg-ink-850 px-2.5 py-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Archive size={13} className="shrink-0 text-brand-300" />
                    <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-slate-300" title={file.path}>
                      {file.fileName}
                    </span>
                    <span className="shrink-0 font-mono text-[9px] uppercase tracking-wide text-slate-600">
                      {TRIGGER_LABEL[file.trigger] || file.trigger}
                    </span>
                    {file.encrypted && (
                      <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] text-amber-300">
                        encrypted
                      </span>
                    )}
                    <button
                      onClick={() => restoreArchive(file)}
                      disabled={anyBusy}
                      title={
                        isConfirmRestore
                          ? 'Click again to confirm — the archived database folders replace the live ones'
                          : 'Restore all databases from this backup'
                      }
                      className={`flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                        isConfirmRestore
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'text-slate-400 hover:bg-ink-700 hover:text-brand-300'
                      }`}
                    >
                      <ArchiveRestore size={10} /> {isConfirmRestore ? 'Sure?' : 'Restore'}
                    </button>
                    <button
                      onClick={() => testRestore(file.fileName)}
                      disabled={anyBusy}
                      title="Verify checksums and test-extract this archive"
                      aria-label={`Test restore ${file.fileName}`}
                      className="flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[10px] text-slate-500 transition-colors hover:bg-ink-700 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {busy === `test:${file.fileName}` ? (
                        <Loader2 size={10} className="animate-spin" />
                      ) : (
                        <ShieldCheck size={10} />
                      )}{' '}
                      Test
                    </button>
                    <button
                      onClick={() => removeArchive(file)}
                      disabled={anyBusy}
                      title={isConfirmDelete ? 'Click again to delete this backup file' : 'Delete this backup file'}
                      aria-label={isConfirmDelete ? `Confirm delete ${file.fileName}` : `Delete ${file.fileName}`}
                      className={`shrink-0 rounded p-1 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                        isConfirmDelete
                          ? 'bg-rose-500/20 text-rose-300'
                          : 'text-slate-600 hover:bg-ink-700 hover:text-rose-400'
                      }`}
                    >
                      {busy === `delete:${file.fileName}` ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Trash2 size={12} />
                      )}
                    </button>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pl-5 font-mono text-[9.5px] text-slate-600">
                    <span>{new Date(file.createdAt).toLocaleString()}</span>
                    <span>{formatBytes(file.size)}</span>
                    <span>
                      {file.databaseCount} db · {file.totals?.files ?? '?'} file(s)
                      {file.totals?.documents != null ? ` · ${file.totals.documents} doc(s)` : ''}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <p className="mt-3 text-[10.5px] leading-relaxed text-slate-600">
        Every archive is a single versioned <span className="font-mono text-slate-500">PocketDB-backup-&lt;UTC timestamp&gt;.zip</span>{' '}
        holding all databases (collections + indexes, schema, history, views, trash, files, web
        projects) and app settings (saved queries, connections, database colors/favorites), with a{' '}
        <span className="font-mono text-slate-500">manifest.json</span> of per-file SHA-256 checksums.
        Restore on another machine with the CLI:{' '}
        <span className="break-all font-mono text-slate-500">
          node &lt;PocketDB&gt;/resources/mcp/db/backup-cli.cjs restore &lt;archive.zip&gt; --data &lt;dataDir&gt;
        </span>
        .
      </p>
    </Modal>
  );
}
