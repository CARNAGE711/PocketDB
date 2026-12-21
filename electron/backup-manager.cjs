/**
 * PocketDB — Off-drive backup manager (Phase 1).
 *
 * Owns the persisted backup configuration, scheduled / after-change triggers,
 * status calculation for the status bar, and the IPC-facing operations
 * (Backup now, Test restore, list/verify/restore/delete archives).
 *
 * Config lives at <userData>/pocketdb-backup-config.json so it survives
 * launches even while an external drive is unplugged. The heavy lifting
 * (consistent capture, ZIP, manifest, retention, verified restore) lives in
 * ./db/backup.cjs and is shared with the standalone recovery CLI.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const {
  DEFAULT_RETENTION,
  ARCHIVE_RE,
  assertTargetOutsideDataDir,
  pathInside,
  createBackup,
  restoreArchive,
  verifyArchive,
  listManagedArchives,
  isTargetOnline,
  isSameVolume,
  computeBackupStatus,
  formatBytes,
} = require('./db/backup.cjs');

const CONFIG_FILE_NAME = 'pocketdb-backup-config.json';
const AUTO_MODES = ['off', 'interval', 'change', 'both'];

const DEFAULT_CONFIG = {
  targetDir: null,
  auto: 'off',
  intervalMinutes: 60,
  changeDelayMinutes: 2,
  overdueAfterMinutes: null,
  retention: { ...DEFAULT_RETENTION },
  lastBackupAt: null,
  lastBackupId: null,
  lastBackupFileName: null,
  lastBackupError: null,
  lastBackupErrorAt: null,
  lastAttemptAt: null,
  autoEnabledAt: null,
  configuredAt: null,
};

function cloneDefaults() {
  return { ...DEFAULT_CONFIG, retention: { ...DEFAULT_RETENTION } };
}

function readJsonFile(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function normalizeStoredConfig(raw) {
  const base = cloneDefaults();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const merged = { ...base, ...raw };
  merged.retention = { ...base.retention, ...(raw.retention || {}) };
  if (!AUTO_MODES.includes(merged.auto)) merged.auto = 'off';
  if (typeof merged.targetDir !== 'string' || !merged.targetDir.trim()) merged.targetDir = null;
  const intOr = (v, fallback, min = 1) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min ? n : fallback;
  };
  merged.intervalMinutes = intOr(merged.intervalMinutes, base.intervalMinutes, 1);
  merged.changeDelayMinutes = intOr(merged.changeDelayMinutes, base.changeDelayMinutes, 0);
  merged.overdueAfterMinutes = Number(merged.overdueAfterMinutes) > 0 ? Number(merged.overdueAfterMinutes) : null;
  merged.retention = {
    keepHourly: intOr(merged.retention.keepHourly, base.retention.keepHourly, 0),
    keepDaily: intOr(merged.retention.keepDaily, base.retention.keepDaily, 0),
    keepWeekly: intOr(merged.retention.keepWeekly, base.retention.keepWeekly, 0),
  };
  return merged;
}

class BackupManager {
  constructor({
    userDataDir,
    getActiveDataDir = () => null,
    appVersion = '0.0.0',
    onActivity = null,
    now = () => Date.now(),
  }) {
    if (!userDataDir) throw new Error('BackupManager requires userDataDir.');
    this.userDataDir = userDataDir;
    this.configPath = path.join(userDataDir, CONFIG_FILE_NAME);
    this.getActiveDataDir = getActiveDataDir;
    this.appVersion = appVersion;
    this.onActivity = onActivity;
    this._now = now;
    this._queue = Promise.resolve();
    this._busy = false;
    this._lastFinishedAt = 0;
    this._changeTimer = null;
    this._tickTimer = null;
    this._disposed = false;
    this._config = normalizeStoredConfig(readJsonFile(this.configPath, null));
  }

  /* ------------------------------ config --------------------------- */

  getConfig() {
    return {
      ...this._config,
      retention: { ...this._config.retention },
    };
  }

  _persist() {
    try {
      writeJsonAtomic(this.configPath, this._config);
    } catch (err) {
      console.error('[pocketdb] could not persist backup config:', err.message);
    }
  }

  _validatePatch(patch = {}) {
    const next = {};
    const cfg = this._config;
    const activeDataDir = this.getActiveDataDir();

    if (patch.targetDir !== undefined) {
      if (patch.targetDir == null || String(patch.targetDir).trim() === '') {
        next.targetDir = null;
      } else {
        if (typeof patch.targetDir !== 'string') throw new Error('Backup folder must be a path.');
        const dir = path.resolve(patch.targetDir.trim());
        if (!path.isAbsolute(patch.targetDir.trim())) {
          throw new Error('Backup folder must be an absolute path.');
        }
        assertTargetOutsideDataDir(activeDataDir, dir);
        next.targetDir = dir;
      }
    }

    if (patch.auto !== undefined) {
      if (!AUTO_MODES.includes(patch.auto)) {
        throw new Error(`Invalid automatic backup mode "${patch.auto}".`);
      }
      next.auto = patch.auto;
    }

    if (patch.intervalMinutes !== undefined) {
      const n = Number(patch.intervalMinutes);
      if (!Number.isFinite(n) || n < 1) throw new Error('Backup interval must be at least 1 minute.');
      if (n > 7 * 24 * 60) throw new Error('Backup interval cannot exceed 7 days.');
      next.intervalMinutes = n;
    }

    if (patch.changeDelayMinutes !== undefined) {
      const n = Number(patch.changeDelayMinutes);
      if (!Number.isFinite(n) || n < 0) throw new Error('Change delay cannot be negative.');
      if (n > 24 * 60) throw new Error('Change delay cannot exceed 24 hours.');
      next.changeDelayMinutes = n;
    }

    if (patch.overdueAfterMinutes !== undefined) {
      if (patch.overdueAfterMinutes == null || patch.overdueAfterMinutes === '') {
        next.overdueAfterMinutes = null;
      } else {
        const n = Number(patch.overdueAfterMinutes);
        if (!Number.isFinite(n) || n < 1) throw new Error('Overdue threshold must be at least 1 minute (or empty for automatic).');
        next.overdueAfterMinutes = n;
      }
    }

    if (patch.retention !== undefined) {
      if (!patch.retention || typeof patch.retention !== 'object') {
        throw new Error('Retention must be an object with keepHourly / keepDaily / keepWeekly.');
      }
      const merged = { ...cfg.retention };
      for (const key of ['keepHourly', 'keepDaily', 'keepWeekly']) {
        if (patch.retention[key] === undefined) continue;
        const n = Number(patch.retention[key]);
        if (!Number.isInteger(n) || n < 0) throw new Error(`Retention "${key}" must be a whole number of backups (0 or more).`);
        if (n > 10000) throw new Error(`Retention "${key}" is too large.`);
        merged[key] = n;
      }
      if (merged.keepHourly + merged.keepDaily + merged.keepWeekly < 1) {
        throw new Error('Keep at least one backup tier (hourly, daily or weekly).');
      }
      next.retention = merged;
    }

    return next;
  }

  /** Patch whitelisted settings; persists and resets schedule baselines. */
  updateConfig(patch = {}) {
    const clean = this._validatePatch(patch);
    const cfg = this._config;
    const now = this._now();
    const nowIso = new Date(now).toISOString();
    const targetChanged = clean.targetDir !== undefined && clean.targetDir !== cfg.targetDir;
    const autoChanged = clean.auto !== undefined && clean.auto !== cfg.auto;
    const prevAuto = cfg.auto;
    Object.assign(cfg, clean);

    // Any settings change invalidates a previous failure banner/backoff.
    cfg.lastBackupError = null;
    cfg.lastBackupErrorAt = null;
    cfg.lastAttemptAt = null;

    if (targetChanged) {
      cfg.configuredAt = cfg.targetDir ? nowIso : null;
      cfg.lastBackupAt = null;
      cfg.lastBackupId = null;
      cfg.lastBackupFileName = null;
      cfg.autoEnabledAt = cfg.targetDir && cfg.auto !== 'off' ? nowIso : null;
    } else if (autoChanged) {
      if (cfg.auto !== 'off' && (prevAuto === 'off' || cfg.autoEnabledAt == null)) {
        cfg.autoEnabledAt = nowIso;
      }
      if (cfg.auto === 'off') cfg.autoEnabledAt = null;
    } else if (cfg.auto !== 'off' && cfg.autoEnabledAt == null) {
      cfg.autoEnabledAt = nowIso;
    }

    this._persist();
    return this.getStatus();
  }

  /* ------------------------------ status --------------------------- */

  _countArchives(targetDir) {
    if (!targetDir || !isTargetOnline(targetDir)) return 0;
    try {
      return fs.readdirSync(targetDir).filter((name) => ARCHIVE_RE.test(name)).length;
    } catch {
      return 0;
    }
  }

  getStatus(now = this._now()) {
    const cfg = this._config;
    const activeDataDir = this.getActiveDataDir();
    const online = isTargetOnline(cfg.targetDir);
    const sameVolume = cfg.targetDir && activeDataDir
      ? isSameVolume(activeDataDir, cfg.targetDir)
      : null;
    const status = computeBackupStatus({
      config: cfg,
      now,
      online,
      sameVolume,
      lastBackupAt: cfg.lastBackupAt,
      lastError: cfg.lastBackupError,
    });
    if (cfg.targetDir && activeDataDir && pathInside(activeDataDir, cfg.targetDir)) {
      status.insideDataDir = true;
      status.warning =
        'Backup folder is inside your data directory — choose a folder outside it (external drive, USB stick, NAS or cloud-synced folder).';
    }
    return {
      config: this.getConfig(),
      status,
      archiveCount: this._countArchives(cfg.targetDir),
    };
  }

  /* ------------------------------ listing -------------------------- */

  listArchives() {
    const target = this._config.targetDir;
    if (!target) return [];
    return listManagedArchives(target);
  }

  _emit(op, detail, extra = {}) {
    if (typeof this.onActivity !== 'function') return;
    try {
      this.onActivity({ op, db: 'all databases', detail, ...extra });
    } catch {
      /* activity must never break a backup */
    }
  }

  /* ------------------------------ creating ------------------------- */

  get isBusy() {
    return this._busy;
  }

  _enqueue(task) {
    const run = this._queue.then(() => task(), () => task());
    this._queue = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * Run one backup (manual / auto / change). Serialised: concurrent callers
   * wait for the previous backup to finish. Records success/error in config.
   */
  create({ trigger = 'manual' } = {}) {
    return this._enqueue(async () => {
      const cfg = this._config;
      const targetForRun = cfg.targetDir;
      const startedAt = this._now();
      this._busy = true;
      cfg.lastAttemptAt = startedAt;
      this._persist();
      try {
        const dataDir = this.getActiveDataDir();
        if (!dataDir) throw new Error('Not connected — open a connection first.');
        const result = await createBackup({
          dataDir,
          settingsDir: this.userDataDir,
          targetDir: targetForRun,
          appVersion: this.appVersion,
          trigger,
          now: startedAt,
          retention: cfg.retention,
        });
        // Config may have been edited while the archive was being written:
        // only record the result if it still belongs to the same target.
        if (this._config.targetDir === targetForRun) {
          this._config.lastBackupAt = Date.parse(result.createdAt) || this._now();
          this._config.lastBackupId = result.id;
          this._config.lastBackupFileName = result.fileName;
          this._config.lastBackupError = null;
          this._config.lastBackupErrorAt = null;
          this._config.lastAttemptAt = null;
          this._persist();
        }
        this._emit(
          'backup',
          `${result.fileName} · ${formatBytes(result.size)} · ${result.totals.files} files` +
            (trigger === 'manual' ? '' : ` · ${trigger}`)
        );
        return result;
      } catch (err) {
        if (this._config.targetDir === targetForRun) {
          this._config.lastBackupError = err.message || String(err);
          this._config.lastBackupErrorAt = this._now();
          this._persist();
        }
        this._emit('backup', `backup failed (${trigger}): ${err.message || err}`);
        throw err;
      } finally {
        this._busy = false;
        this._lastFinishedAt = this._now();
      }
    });
  }

  /* ------------------------------ verify --------------------------- */

  _resolveArchivePath({ fileName, archivePath } = {}) {
    if (archivePath) {
      const resolved = path.resolve(String(archivePath));
      if (!fs.existsSync(resolved)) throw new Error(`Backup archive not found: ${resolved}`);
      return resolved;
    }
    const target = this._config.targetDir;
    if (!target) throw new Error('Choose a backup folder first.');
    if (!isTargetOnline(target)) throw new Error(`Backup target is offline or unavailable: ${target}`);
    if (fileName) {
      const base = path.basename(String(fileName));
      if (base !== fileName || !ARCHIVE_RE.test(base)) throw new Error(`Invalid backup file name "${fileName}".`);
      return path.join(target, base);
    }
    const archives = listManagedArchives(target);
    if (archives.length === 0) throw new Error('No backups to test yet — run Backup now first.');
    return archives[0].path;
  }

  /** Test restore: verify latest (or a chosen) archive in a throw-away folder. */
  testRestore({ fileName, archivePath } = {}) {
    const resolved = this._resolveArchivePath({ fileName, archivePath });
    return verifyArchive(resolved, { extract: true });
  }

  verify({ fileName, archivePath } = {}) {
    return this.testRestore({ fileName, archivePath });
  }

  /* ------------------------------ delete --------------------------- */

  deleteArchive({ fileName } = {}) {
    const target = this._config.targetDir;
    if (!target) throw new Error('Choose a backup folder first.');
    if (typeof fileName !== 'string' || !ARCHIVE_RE.test(fileName)) {
      throw new Error(`Invalid backup file name "${fileName}".`);
    }
    const full = path.resolve(target, fileName);
    if (path.dirname(full) !== path.resolve(target)) {
      throw new Error('Refusing to delete a file outside the backup folder.');
    }
    if (!fs.existsSync(full)) throw new Error(`Backup archive not found: ${fileName}`);
    fs.rmSync(full, { force: true });

    // If the deleted file was the newest successful backup, reflect the
    // newest remaining archive in the status (or none).
    if (this._config.lastBackupFileName === fileName) {
      const remaining = listManagedArchives(target);
      const newest = remaining[0] || null;
      this._config.lastBackupAt = newest ? Date.parse(newest.createdAt) || null : null;
      this._config.lastBackupId = newest ? newest.id : null;
      this._config.lastBackupFileName = newest ? newest.fileName : null;
      if (!newest) {
        this._config.lastBackupError = null;
        this._config.lastBackupErrorAt = null;
      }
      this._persist();
    }
    return { ok: true, fileName };
  }

  /* ------------------------------ restore -------------------------- */

  restore({ fileName, archivePath, db = null, restoreSettings = false } = {}) {
    const dataDir = this.getActiveDataDir();
    if (!dataDir) throw new Error('Not connected — open a connection first.');
    const resolved = this._resolveArchivePath({ fileName, archivePath });
    const result = restoreArchive({
      archivePath: resolved,
      dataDir,
      settingsDir: this.userDataDir,
      db,
      restoreSettings: Boolean(restoreSettings),
    });
    this._emit(
      'restore',
      `backup ${result.archiveId} → ${result.restoredDatabases.length} database(s)` +
        (result.restoredSettings.length ? ` + settings` : '')
    );
    return result;
  }

  /* --------------------------- triggers ---------------------------- */

  /**
   * Called from the main-process timer. Fires a scheduled backup when due.
   * Returns a promise for the started backup, or null when nothing was due.
   */
  tick(now = this._now()) {
    if (this._disposed || this._busy) return Promise.resolve(null);
    const cfg = this._config;
    const auto = cfg.auto;
    if (!cfg.targetDir || (auto !== 'interval' && auto !== 'both')) return Promise.resolve(null);
    const dataDir = this.getActiveDataDir();
    if (!dataDir) return Promise.resolve(null);
    if (!isTargetOnline(cfg.targetDir)) return Promise.resolve(null);
    const intervalMs = Math.max(1, Number(cfg.intervalMinutes) || 60) * 60000;
    const msOf = (v) => {
      if (v == null || v === '') return 0;
      if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
      const t = Date.parse(v);
      return Number.isNaN(t) ? 0 : t;
    };
    const reference = Math.max(
      msOf(cfg.lastBackupAt),
      msOf(cfg.lastAttemptAt),
      msOf(cfg.autoEnabledAt),
      msOf(cfg.configuredAt)
    );
    if (now - reference < intervalMs) return Promise.resolve(null);
    return this.create({ trigger: 'auto' }).catch(() => null);
  }

  /**
   * Called when the data directory changes. In "change" / "both" modes this
   * arms a quiet-period timer so a burst of writes results in one backup.
   */
  notifyDataChanged(now = this._now()) {
    if (this._disposed) return;
    const cfg = this._config;
    if (cfg.auto !== 'change' && cfg.auto !== 'both') return;
    if (!cfg.targetDir || !this.getActiveDataDir()) return;
    if (this._busy || now - this._lastFinishedAt < 5000) return; // ignore our own lock churn
    if (this._changeTimer) clearTimeout(this._changeTimer);
    const delayMs = Math.max(0, Number(cfg.changeDelayMinutes) || 0) * 60000;
    this._changeTimer = setTimeout(() => {
      this._changeTimer = null;
      if (this._disposed || this._busy) return;
      const current = this._config;
      if (current.auto !== 'change' && current.auto !== 'both') return;
      if (!current.targetDir || !this.getActiveDataDir()) return;
      if (!isTargetOnline(current.targetDir)) return;
      this.create({ trigger: 'change' }).catch(() => {});
    }, delayMs);
    if (this._changeTimer.unref) this._changeTimer.unref();
  }

  /** Start the periodic scheduler tick (in the Electron main process). */
  startScheduler(intervalMs = 30000) {
    if (this._tickTimer) return;
    this._tickTimer = setInterval(() => {
      this.tick().catch(() => {});
    }, intervalMs);
    if (this._tickTimer.unref) this._tickTimer.unref();
  }

  dispose() {
    this._disposed = true;
    if (this._tickTimer) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
    if (this._changeTimer) {
      clearTimeout(this._changeTimer);
      this._changeTimer = null;
    }
  }
}

module.exports = {
  BackupManager,
  CONFIG_FILE_NAME,
  AUTO_MODES,
  DEFAULT_CONFIG,
};
