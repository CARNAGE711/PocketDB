/**
 * PocketDB — Off-drive backups (Phase 1).
 *
 * Every backup is a single versioned `.zip` archive written to a folder the
 * user chooses (external drive, USB stick, NAS folder, cloud-synced folder):
 *
 *   PocketDB-backup-<YYYYMMDD-HHmmss>[-n].zip
 *     manifest.json                 format, timestamps, per-file SHA-256
 *     data/<db>/<files…>            every database folder, byte-for-byte
 *                                   (NDJSON collections + ALL sidecars:
 *                                   indexes, schema, history, views, trash,
 *                                   files, web projects, …)
 *     settings/<file>.json          app settings: saved queries, connections,
 *                                   database metadata (colors/favorites)
 *
 * Consistency: the payload is captured in ONE synchronous turn of the event
 * loop while holding a cross-process snapshot lock (`.pocketdb-backup.lock`),
 * so no PocketDB write can interleave between a collection and its sidecars.
 * The archive is written to a temp file in the target folder, verified
 * (checksums + a throw-away restore test) and then renamed into place.
 *
 * This module has no Electron imports: the renderer's IPC layer and the
 * standalone recovery CLI (electron/db/backup-cli.cjs) share it.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { writeZipFile, readZipFile, readZipEntryFile } = require('./zip.cjs');
const {
  SNAPSHOT_LOCK_NAME,
  SNAPSHOT_LOCK_STALE_MS,
  touchSnapshotLock,
  withSnapshotLock,
} = require('./snapshot-lock.cjs');

const BACKUP_FORMAT = 'pocketdb-backup';
const BACKUP_FORMAT_VERSION = 1;
const ARCHIVE_PREFIX = 'PocketDB-backup-';
const ARCHIVE_RE = /^PocketDB-backup-(\d{8}-\d{6}(?:-\d+)?)\.zip$/;
const MANIFEST_NAME = 'manifest.json';
const ENC_MAGIC = 'PDBENC1';
const DB_NAME_RE = /^[\w-]{1,64}$/;

/** App settings included in every archive (relative to the user-data dir). */
const SETTINGS_FILES = [
  'pocketdb-saved-queries.json',
  'pocketdb-connections.json',
  'pocketdb-database-meta.json',
];

const DEFAULT_RETENTION = { keepHourly: 24, keepDaily: 14, keepWeekly: 8 };

/* ------------------------------------------------------------------ */
/* Small helpers                                                        */
/* ------------------------------------------------------------------ */

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isEncryptedBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= ENC_MAGIC.length &&
    buf.slice(0, ENC_MAGIC.length).toString('ascii') === ENC_MAGIC;
}

function formatArchiveId(date) {
  const iso = (date instanceof Date ? date : new Date(date)).toISOString();
  return (
    iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10) +
    '-' + iso.slice(11, 13) + iso.slice(14, 16) + iso.slice(17, 19)
  );
}

function formatBytes(n) {
  const num = Number(n) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(num < 10240 ? 1 : 0)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function isTargetOnline(targetDir) {
  if (!targetDir) return false;
  try {
    return fs.statSync(targetDir).isDirectory();
  } catch {
    return false;
  }
}

function normalizePathForCompare(p) {
  const resolved = path.resolve(String(p));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function samePath(a, b) {
  if (!a || !b) return false;
  return normalizePathForCompare(a) === normalizePathForCompare(b);
}

/** True when `child` is `parent` itself or lives anywhere underneath it. */
function pathInside(parent, child) {
  if (!parent || !child) return false;
  const rel = path.relative(path.resolve(String(parent)), path.resolve(String(child)));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Refuse a backup target inside the live data directory: archives written
 * there would look like database folders and end up inside later backups.
 */
function assertTargetOutsideDataDir(dataDir, targetDir) {
  if (!dataDir || !targetDir) return;
  if (pathInside(dataDir, targetDir)) {
    throw new Error(
      `Backup folder cannot be inside the data directory (${targetDir}). ` +
        'Choose an external drive, USB stick, NAS or cloud-synced folder.'
    );
  }
}

function looksLikeCloudFolder(p) {
  return /(^|[\\/])(onedrive|dropbox|google ?drive|googledrive|icloud|nextcloud|box)([\\/]|$)/i.test(String(p || ''));
}

function nearestExistingPath(target, statSync = fs.statSync) {
  let cur = path.resolve(String(target || ''));
  for (let i = 0; i < 64; i++) {
    try {
      statSync(cur);
      return cur;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return null;
      cur = parent;
    }
  }
  return null;
}

/**
 * True when the two paths live on the same filesystem/volume. Uses the
 * existing ancestor of each path and compares stat.dev (volume serial on
 * Windows, device id on POSIX). Injectable statSync for tests.
 */
function isSameVolume(a, b, { statSync = fs.statSync } = {}) {
  if (!a || !b) return null;
  try {
    const pa = nearestExistingPath(a, statSync);
    const pb = nearestExistingPath(b, statSync);
    if (!pa || !pb) return null;
    const sa = statSync(pa);
    const sb = statSync(pb);
    if (sa && sb && sa.dev !== undefined && sb.dev !== undefined) {
      return sa.dev === sb.dev;
    }
  } catch {
    return null;
  }
  if (process.platform === 'win32') {
    return path.parse(path.resolve(a)).root.toLowerCase() === path.parse(path.resolve(b)).root.toLowerCase();
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Snapshot lock (pauses other PocketDB processes while files are read)  */
/* ------------------------------------------------------------------ */
/* The cross-process lock helpers live in ./snapshot-lock.cjs so both the
 * backup writer and FileStorage (write barrier) share the same protocol. */

/* ------------------------------------------------------------------ */
/* Snapshot capture (synchronous, whole-tick consistent)                 */
/* ------------------------------------------------------------------ */

function isIgnoredDataFile(name) {
  return !name || name.startsWith('.') || name.includes('.tmp-') || name.endsWith('.lock');
}

function walkDataFiles(root, rel, out) {
  const dir = rel ? path.join(root, ...rel.split('/')) : root;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    const childRel = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      walkDataFiles(root, childRel, out);
    } else if (ent.isFile() && !isIgnoredDataFile(ent.name)) {
      out.push(childRel);
    }
  }
}

function analyzeNdjson(buf, { maxReportedLines = 5 } = {}) {
  const lines = buf.toString('utf8').split(/\r?\n/);
  let documents = 0;
  let corrupt = 0;
  const corruptLines = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    try {
      JSON.parse(trimmed);
      documents++;
    } catch {
      corrupt++;
      if (corruptLines.length < maxReportedLines) corruptLines.push(i + 1);
    }
  }
  return { documents, corrupt, corruptLines };
}

/**
 * Read every database file + settings file in ONE synchronous turn.
 * Caller must wrap this in withSnapshotLock. Returns { manifest, entries }.
 */
function captureSnapshot({ dataDir, settingsDir, id, now, trigger, appVersion, platform }) {
  const nowDate = new Date(now);
  let rootEntries;
  try {
    rootEntries = fs.readdirSync(dataDir, { withFileTypes: true });
  } catch (err) {
    throw new Error(`Data directory is not readable: ${dataDir} (${err.message})`);
  }
  const dbNames = rootEntries
    .filter((d) => d.isDirectory() && DB_NAME_RE.test(d.name) && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));

  const dataEntries = [];
  const manifestFiles = [];
  const dbSummaries = [];
  let anyEncrypted = false;
  let totalCollections = 0;
  let totalDocs = 0;

  for (const db of dbNames) {
    touchSnapshotLock(dataDir); // keep long captures from looking stale
    const dbRoot = path.join(dataDir, db);
    const rels = [];
    walkDataFiles(dbRoot, '', rels);
    rels.sort((a, b) => a.localeCompare(b));
    let dbCollections = 0;
    let dbDocs = 0;
    let dbEncrypted = false;
    let lastTouch = Date.now();
    for (const rel of rels) {
      const abs = path.join(dbRoot, ...rel.split('/'));
      const stat = fs.statSync(abs);
      const buf = fs.readFileSync(abs);
      if (Date.now() - lastTouch > 10000) {
        // A big database may take a while to read: keep the lock fresh so
        // other processes keep waiting instead of treating it as stale.
        touchSnapshotLock(dataDir);
        lastTouch = Date.now();
      }
      const encrypted = isEncryptedBuffer(buf);
      if (encrypted) {
        dbEncrypted = true;
        anyEncrypted = true;
      }
      const zipPath = `data/${db}/${rel}`;
      manifestFiles.push({
        path: zipPath,
        size: buf.length,
        sha256: sha256(buf),
        mtimeMs: Math.round(stat.mtimeMs),
      });
      if (rel.endsWith('.ndjson')) {
        dbCollections++;
        if (!encrypted) dbDocs += analyzeNdjson(buf).documents;
      }
      dataEntries.push({ name: zipPath, data: buf, mtime: stat.mtime });
    }
    totalCollections += dbCollections;
    totalDocs += dbDocs;
    dbSummaries.push({
      name: db,
      files: rels.length,
      collections: dbCollections,
      documents: dbDocs,
      encrypted: dbEncrypted,
    });
  }

  const settingsEntries = [];
  const settingsManifest = [];
  if (settingsDir) {
    for (const name of SETTINGS_FILES) {
      const abs = path.join(settingsDir, name);
      let buf;
      let stat;
      try {
        stat = fs.statSync(abs);
        if (!stat.isFile()) continue;
        buf = fs.readFileSync(abs);
      } catch {
        continue; // setting file not created yet
      }
      const zipPath = `settings/${name}`;
      settingsManifest.push({ name, path: zipPath, size: buf.length, sha256: sha256(buf) });
      settingsEntries.push({ name: zipPath, data: buf, mtime: stat.mtime });
    }
  }

  const dataBytes = manifestFiles.reduce((sum, f) => sum + f.size, 0);
  const settingsBytes = settingsManifest.reduce((sum, f) => sum + f.size, 0);
  const manifest = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    id,
    createdAt: nowDate.toISOString(),
    appVersion: String(appVersion || '0.0.0'),
    trigger: trigger || 'manual',
    platform: platform || process.platform,
    encrypted: anyEncrypted,
    databases: dbSummaries,
    settings: settingsManifest,
    files: manifestFiles,
    totals: {
      databases: dbNames.length,
      collections: totalCollections,
      documents: totalDocs,
      files: manifestFiles.length + settingsManifest.length,
      dataFiles: manifestFiles.length,
      settingsFiles: settingsManifest.length,
      bytes: dataBytes + settingsBytes,
    },
  };
  const entries = [
    { name: MANIFEST_NAME, data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'), mtime: nowDate },
    ...dataEntries,
    ...settingsEntries,
  ];
  return { manifest, entries };
}

/* ------------------------------------------------------------------ */
/* Manifest validation                                                   */
/* ------------------------------------------------------------------ */

function assertSafeManifestPath(p) {
  if (typeof p !== 'string' || !p || p.length > 1024) throw new Error('Invalid file path in manifest.');
  if (p.includes('\\') || p.includes('\0') || p.startsWith('/')) {
    throw new Error(`Unsafe file path in manifest: "${p}"`);
  }
  const parts = p.split('/');
  for (const seg of parts) {
    if (!seg || seg === '.' || seg === '..' || /^[A-Za-z]:/.test(seg)) {
      throw new Error(`Unsafe file path in manifest: "${p}"`);
    }
  }
  return parts;
}

function assertSha(sha, what) {
  if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) {
    throw new Error(`Invalid checksum in manifest for ${what}.`);
  }
}

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Not a PocketDB backup archive (manifest is not an object).');
  }
  if (manifest.format !== BACKUP_FORMAT) {
    throw new Error(`Not a PocketDB backup archive (format "${manifest.format}").`);
  }
  if (Number(manifest.formatVersion) !== BACKUP_FORMAT_VERSION) {
    throw new Error(`Unsupported backup format version ${manifest.formatVersion}.`);
  }
  if (typeof manifest.id !== 'string' || !ARCHIVE_RE.test(`${ARCHIVE_PREFIX}${manifest.id}.zip`)) {
    throw new Error('Invalid archive id in manifest.');
  }
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt))) {
    throw new Error('Invalid creation timestamp in manifest.');
  }
  if (!Array.isArray(manifest.files) || !Array.isArray(manifest.databases) || !Array.isArray(manifest.settings)) {
    throw new Error('Incomplete manifest (files, databases and settings are required).');
  }
  const dbNames = new Set();
  for (const db of manifest.databases) {
    const name = typeof db === 'string' ? db : db && db.name;
    if (typeof name !== 'string' || !DB_NAME_RE.test(name)) {
      throw new Error(`Invalid database name in manifest: "${name}".`);
    }
    if (dbNames.has(name)) throw new Error(`Duplicate database "${name}" in manifest.`);
    dbNames.add(name);
  }
  const seenFiles = new Set();
  for (const f of manifest.files) {
    if (!f || typeof f !== 'object') throw new Error('Invalid file entry in manifest.');
    const parts = assertSafeManifestPath(f.path);
    if (parts[0] !== 'data' || parts.length < 3 || !DB_NAME_RE.test(parts[1])) {
      throw new Error(`Invalid data path in manifest: "${f.path}"`);
    }
    if (!dbNames.has(parts[1])) {
      throw new Error(`Manifest is missing database "${parts[1]}" for "${f.path}".`);
    }
    if (!Number.isInteger(f.size) || f.size < 0) throw new Error(`Invalid size in manifest for "${f.path}".`);
    assertSha(f.sha256, f.path);
    if (seenFiles.has(f.path)) throw new Error(`Duplicate file "${f.path}" in manifest.`);
    seenFiles.add(f.path);
  }
  const seenSettings = new Set();
  for (const s of manifest.settings) {
    if (!s || typeof s !== 'object') throw new Error('Invalid settings entry in manifest.');
    if (!SETTINGS_FILES.includes(s.name)) throw new Error(`Unknown settings file "${s.name}" in manifest.`);
    if (s.path !== `settings/${s.name}`) throw new Error(`Invalid settings path "${s.path}" in manifest.`);
    if (!Number.isInteger(s.size) || s.size < 0) throw new Error(`Invalid size in manifest for "${s.path}".`);
    assertSha(s.sha256, s.path);
    if (seenSettings.has(s.name)) throw new Error(`Duplicate settings file "${s.name}" in manifest.`);
    seenSettings.add(s.name);
  }
  return manifest;
}

/* ------------------------------------------------------------------ */
/* Reading, listing, verification                                        */
/* ------------------------------------------------------------------ */

/** Read + validate just the manifest (used for listing/retention). */
function inspectArchive(archivePath) {
  if (!fs.existsSync(archivePath)) throw new Error(`Backup archive not found: ${archivePath}`);
  let raw;
  try {
    raw = readZipEntryFile(archivePath, MANIFEST_NAME);
  } catch (err) {
    throw new Error(`Not a valid backup archive: ${err.message}`);
  }
  if (!raw) throw new Error('Not a PocketDB backup archive (manifest.json is missing).');
  let manifest;
  try {
    manifest = JSON.parse(raw.toString('utf8'));
  } catch (err) {
    throw new Error(`Not a PocketDB backup archive (manifest.json is unreadable: ${err.message}).`);
  }
  validateManifest(manifest);
  return { manifest, size: fs.statSync(archivePath).size };
}

/**
 * Load the whole archive and check every manifest entry (existence, size,
 * SHA-256), plus reject unexpected entries and unsafe paths.
 */
function loadVerifiedArchive(archivePath) {
  if (!fs.existsSync(archivePath)) throw new Error(`Backup archive not found: ${archivePath}`);
  let entriesMap;
  try {
    entriesMap = readZipFile(archivePath);
  } catch (err) {
    throw new Error(`Invalid backup archive: ${err.message}`);
  }
  const manifestBuf = entriesMap.get(MANIFEST_NAME);
  if (!manifestBuf) throw new Error('Not a PocketDB backup archive (manifest.json is missing).');
  let manifest;
  try {
    manifest = JSON.parse(manifestBuf.toString('utf8'));
  } catch (err) {
    throw new Error(`Not a PocketDB backup archive (manifest.json is unreadable: ${err.message}).`);
  }
  validateManifest(manifest);

  const expected = new Map();
  for (const f of manifest.files) expected.set(f.path, f);
  for (const s of manifest.settings) expected.set(s.path, s);

  for (const name of entriesMap.keys()) {
    if (name === MANIFEST_NAME) continue;
    if (!expected.has(name)) throw new Error(`Archive contains an unexpected entry "${name}".`);
  }
  for (const [rel, meta] of expected) {
    const buf = entriesMap.get(rel);
    if (!buf) throw new Error(`Archive is incomplete — "${rel}" is missing.`);
    if (buf.length !== meta.size) {
      throw new Error(`Checksum verification failed for "${rel}" (size mismatch).`);
    }
    if (sha256(buf) !== meta.sha256) {
      throw new Error(`Checksum verification failed for "${rel}" (SHA-256 mismatch).`);
    }
  }
  return { manifest, entriesMap, expected };
}

function safeExtractPath(root, rel) {
  const dest = path.resolve(root, ...rel.split('/'));
  const rootResolved = path.resolve(root);
  if (dest !== rootResolved && !dest.startsWith(rootResolved + path.sep)) {
    throw new Error(`Unsafe path in archive: "${rel}"`);
  }
  return dest;
}

/**
 * Verify an archive: ZIP CRCs, manifest checksums, semantic JSON checks and
 * (by default) a throw-away extraction into a temp folder with read-back
 * hashes. Never touches the live data directory.
 */
function analyzeLoadedArchive(manifest, entriesMap, expected, { extract = true, tempRoot = os.tmpdir() } = {}) {
  const started = Date.now();
  const warnings = [];
  let warningOverflow = 0;
  const warn = (message) => {
    if (warnings.length < 40) warnings.push(message);
    else warningOverflow++;
  };

  let documents = 0;
  let encryptedFiles = 0;
  let bytesVerified = 0;

  for (const [rel] of expected) {
    const buf = entriesMap.get(rel);
    bytesVerified += buf.length;
    if (isEncryptedBuffer(buf)) {
      // Encrypted-at-rest data stays encrypted inside backups: byte checks
      // already passed, semantic checks are impossible without the key.
      if (rel.startsWith('data/')) encryptedFiles++;
      continue;
    }
    if (rel.endsWith('.ndjson')) {
      const info = analyzeNdjson(buf);
      documents += info.documents;
      for (const line of info.corruptLines) {
        warn(`Corrupt NDJSON in ${rel} at line ${line} (unreadable line was skipped).`);
      }
      if (info.corrupt > info.corruptLines.length) {
        warn(`Corrupt NDJSON in ${rel}: ${info.corrupt} unreadable lines in total.`);
      }
    } else if (rel.endsWith('.json')) {
      try {
        JSON.parse(buf.toString('utf8'));
      } catch (err) {
        warn(`Invalid JSON in ${rel}: ${err.message}`);
      }
    }
  }
  if (warningOverflow > 0) warnings.push(`… and ${warningOverflow} more warning(s).`);

  if (extract) {
    fs.mkdirSync(tempRoot, { recursive: true });
    const tempDir = fs.mkdtempSync(path.join(tempRoot, 'pocketdb-restore-test-'));
    try {
      // Write EVERY file (encrypted or plaintext) to the throw-away folder….
      for (const [rel] of expected) {
        const buf = entriesMap.get(rel);
        const dest = safeExtractPath(tempDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, buf);
      }
      // …then read every extracted file back from disk and re-check it.
      for (const [rel, meta] of expected) {
        const dest = safeExtractPath(tempDir, rel);
        let back;
        try {
          back = fs.readFileSync(dest);
        } catch {
          throw new Error(`Restore test failed — "${rel}" could not be written to disk.`);
        }
        if (back.length !== meta.size || sha256(back) !== meta.sha256) {
          throw new Error(`Restore test failed — extracted "${rel}" does not match its manifest checksum.`);
        }
      }
    } finally {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }

  return {
    ok: true,
    id: manifest.id,
    createdAt: manifest.createdAt,
    trigger: manifest.trigger || 'manual',
    appVersion: manifest.appVersion || '',
    platform: manifest.platform || '',
    encrypted: encryptedFiles > 0 || Boolean(manifest.encrypted),
    encryptedFiles,
    filesChecked: expected.size,
    dataFiles: manifest.files.length,
    settingsFiles: manifest.settings.length,
    databases: manifest.databases,
    settings: manifest.settings.map((s) => s.name),
    documents,
    totals: { ...(manifest.totals || {}), bytes: bytesVerified },
    bytesVerified,
    warnings,
    extracted: Boolean(extract),
    durationMs: Date.now() - started,
  };
}

function verifyArchive(archivePath, { extract = true, tempRoot = os.tmpdir() } = {}) {
  const { manifest, entriesMap, expected } = loadVerifiedArchive(archivePath);
  return analyzeLoadedArchive(manifest, entriesMap, expected, { extract, tempRoot });
}

/** Newest-first list of managed archives in a folder (malformed ones skipped). */
function listManagedArchives(targetDir) {
  if (!isTargetOnline(targetDir)) return [];
  let names;
  try {
    names = fs.readdirSync(targetDir);
  } catch {
    return [];
  }
  const archives = [];
  for (const fileName of names) {
    if (!ARCHIVE_RE.test(fileName)) continue;
    const full = path.join(targetDir, fileName);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile()) continue;
      const { manifest } = inspectArchive(full);
      archives.push({
        id: manifest.id,
        fileName,
        path: full,
        size: stat.size,
        createdAt: manifest.createdAt,
        trigger: manifest.trigger || 'manual',
        appVersion: manifest.appVersion || '',
        encrypted: Boolean(manifest.encrypted),
        databases: manifest.databases || [],
        databaseCount: (manifest.databases || []).length,
        totals: manifest.totals || null,
      });
    } catch {
      /* Not one of our archives (or damaged) — never listed or pruned. */
    }
  }
  archives.sort((a, b) => {
    const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    return diff !== 0 ? diff : b.fileName.localeCompare(a.fileName);
  });
  return archives;
}

/* ------------------------------------------------------------------ */
/* Retention (hourly / daily / weekly buckets, union kept)               */
/* ------------------------------------------------------------------ */

function isoWeekKey(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function normalizeRetention(retention = {}) {
  const pick = (key) => {
    const n = Number(retention[key]);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };
  return {
    keepHourly: pick('keepHourly'),
    keepDaily: pick('keepDaily'),
    keepWeekly: pick('keepWeekly'),
  };
}

/**
 * Pick archives to keep: the newest archive is always kept, plus the newest
 * archive in each of the last N hourly, daily and weekly (UTC) buckets.
 */
function selectArchivesToKeep(archives, retention = DEFAULT_RETENTION) {
  const sorted = [...archives].sort((a, b) => {
    const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    return diff !== 0 ? diff : String(b.path || b.id).localeCompare(String(a.path || a.id));
  });
  if (sorted.length === 0) return [];
  const cfg = normalizeRetention(retention);
  const keyOf = (a) => a.path || a.id;
  const keep = new Set([keyOf(sorted[0])]);
  const takeBuckets = (count, bucketFn) => {
    if (!count) return;
    const seen = new Set();
    for (const a of sorted) {
      const d = new Date(a.createdAt);
      if (Number.isNaN(d.getTime())) continue;
      const bucket = bucketFn(d);
      if (seen.has(bucket)) continue;
      seen.add(bucket);
      keep.add(keyOf(a));
      if (seen.size >= count) break;
    }
  };
  takeBuckets(cfg.keepHourly, (d) =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}-${String(d.getUTCHours()).padStart(2, '0')}`
  );
  takeBuckets(cfg.keepDaily, (d) =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
  );
  takeBuckets(cfg.keepWeekly, (d) => isoWeekKey(d));
  return sorted.filter((a) => keep.has(keyOf(a)));
}

/** Delete managed archives that retention no longer keeps. */
function pruneBackups({ targetDir, retention = DEFAULT_RETENTION, protectPath = null }) {
  const archives = listManagedArchives(targetDir);
  const kept = selectArchivesToKeep(archives, retention);
  const keptPaths = new Set(kept.map((a) => path.resolve(a.path)));
  if (protectPath) keptPaths.add(path.resolve(protectPath));
  const deleted = [];
  const failed = [];
  for (const archive of archives) {
    const full = path.resolve(archive.path);
    if (keptPaths.has(full)) continue;
    if (path.dirname(full) !== path.resolve(targetDir)) continue; // safety
    try {
      fs.rmSync(full, { force: true });
      deleted.push(full);
    } catch (err) {
      failed.push({ path: full, error: err.message });
    }
  }
  return {
    kept: kept.map((a) => a.path),
    deleted,
    failed,
  };
}

/* ------------------------------------------------------------------ */
/* Create backup                                                         */
/* ------------------------------------------------------------------ */

function nextArchiveId(targetDir, nowDate) {
  const base = formatArchiveId(nowDate);
  for (let n = 1; n < 1000; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    const fileName = `${ARCHIVE_PREFIX}${id}.zip`;
    if (!fs.existsSync(path.join(targetDir, fileName))) return { id, fileName };
  }
  throw new Error('Could not allocate a unique backup archive name.');
}

/**
 * Create, verify and prune: the full backup pipeline.
 * Returns a descriptor for the new archive.
 */
async function createBackup({
  dataDir,
  settingsDir,
  targetDir,
  appVersion = '0.0.0',
  trigger = 'manual',
  now = Date.now(),
  platform = process.platform,
  retention = DEFAULT_RETENTION,
}) {
  if (!dataDir) throw new Error('Not connected — open a connection first.');
  if (!fs.existsSync(dataDir)) throw new Error(`Data directory not found: ${dataDir}`);
  if (!targetDir) throw new Error('No backup folder chosen yet.');
  assertTargetOutsideDataDir(dataDir, targetDir);
  if (!isTargetOnline(targetDir)) {
    throw new Error(`Backup target is offline or unavailable: ${targetDir}`);
  }
  const nowDate = new Date(now);
  const { id, fileName } = nextArchiveId(targetDir, nowDate);
  const finalPath = path.join(targetDir, fileName);
  const tempPath = path.join(
    targetDir,
    `.pocketdb-tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.zip`
  );

  // Consistent capture + archive write + checksum/restore verification.
  const { manifest, entries } = withSnapshotLock(dataDir, () =>
    captureSnapshot({ dataDir, settingsDir, id, now, trigger, appVersion, platform })
  );
  let verification;
  try {
    await writeZipFile(tempPath, entries);
    verification = verifyArchive(tempPath, { extract: true });
    fs.renameSync(tempPath, finalPath);
  } catch (err) {
    try { fs.rmSync(tempPath, { force: true }); } catch { /* ignore */ }
    throw new Error(`Backup could not be written to "${targetDir}": ${err.message}`);
  }

  let pruned = 0;
  let pruneError = null;
  try {
    const prune = pruneBackups({ targetDir, retention, protectPath: finalPath });
    pruned = prune.deleted.length;
    if (prune.failed.length > 0) {
      pruneError = `${prune.failed.length} old archive(s) could not be pruned: ${prune.failed[0].error}`;
    }
  } catch (err) {
    pruneError = err.message;
  }

  const stat = fs.statSync(finalPath);
  return {
    ok: true,
    id: manifest.id,
    fileName,
    path: finalPath,
    size: stat.size,
    createdAt: manifest.createdAt,
    trigger: manifest.trigger,
    appVersion: manifest.appVersion,
    platform: manifest.platform,
    encrypted: Boolean(manifest.encrypted),
    databases: manifest.databases,
    settings: manifest.settings.map((s) => s.name),
    totals: manifest.totals,
    verification: {
      ok: true,
      filesChecked: verification.filesChecked,
      documents: verification.documents,
      warnings: verification.warnings,
      durationMs: verification.durationMs,
    },
    pruned,
    pruneError,
  };
}

/* ------------------------------------------------------------------ */
/* Restore (to live dirs or a fresh machine)                             */
/* ------------------------------------------------------------------ */

function movePathSync(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

/**
 * Restore databases (all, or a single `db`) and optionally app settings
 * from a verified archive. Extraction happens in a sibling staging folder
 * first; live folders are swapped only after every file is on disk, with
 * rollback if a swap fails.
 */
function restoreArchive({
  archivePath,
  dataDir,
  settingsDir = null,
  db = null,
  restoreSettings = false,
  now = Date.now(),
}) {
  if (!archivePath) throw new Error('No backup archive specified.');
  if (!dataDir) throw new Error('No target data directory specified.');
  const { manifest, entriesMap, expected } = loadVerifiedArchive(archivePath);
  const verification = analyzeLoadedArchive(manifest, entriesMap, expected, { extract: false });

  const manifestDbNames = manifest.databases.map((d) => (typeof d === 'string' ? d : d.name));
  let targetDbs;
  if (db != null) {
    if (typeof db !== 'string' || !DB_NAME_RE.test(db)) throw new Error(`Invalid database name "${db}".`);
    if (!manifestDbNames.includes(db)) {
      throw new Error(`Backup "${manifest.id}" does not contain a database named "${db}".`);
    }
    targetDbs = [db];
  } else {
    targetDbs = manifestDbNames;
  }

  const settingsToRestore = [];
  if (restoreSettings) {
    if (!settingsDir) throw new Error('A settings directory is required to restore app settings.');
    for (const s of manifest.settings) {
      settingsToRestore.push({ name: s.name, dest: path.join(settingsDir, s.name), data: entriesMap.get(s.path) });
    }
  }

  const resolvedDataDir = path.resolve(dataDir);
  fs.mkdirSync(resolvedDataDir, { recursive: true });
  const staging = path.join(
    path.dirname(resolvedDataDir),
    `.pocketdb-restore-${process.pid}-${now}-${crypto.randomBytes(4).toString('hex')}`
  );
  fs.mkdirSync(staging, { recursive: true });

  // 1) Extract the selected databases into staging (no live data touched).
  for (const name of targetDbs) fs.mkdirSync(path.join(staging, name), { recursive: true });
  try {
    for (const [rel, meta] of expected) {
      if (!rel.startsWith('data/')) continue;
      const parts = rel.split('/');
      const dbName = parts[1];
      if (!targetDbs.includes(dbName)) continue;
      const inner = parts.slice(2).join('/');
      const dest = safeExtractPath(path.join(staging, dbName), inner);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, entriesMap.get(rel));
      // Re-check the bytes just written before touching live data.
      const back = fs.readFileSync(dest);
      if (back.length !== meta.size || sha256(back) !== meta.sha256) {
        throw new Error(`Staged file "${rel}" failed checksum verification.`);
      }
    }
  } catch (err) {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
    throw err;
  }

  // Keep original settings in memory for rollback.
  const settingsOriginals = settingsToRestore.map((s) => {
    let original = null;
    try { original = fs.readFileSync(s.dest); } catch { /* not present */ }
    return { ...s, original };
  });

  const ts = Date.now();
  const swaps = [];
  const writtenSettings = [];
  // Pause other PocketDB processes (and this one) while the live folders and
  // settings are swapped so no write can land in a half-replaced set. Rollback
  // happens while the lock is still held.
  try {
    withSnapshotLock(resolvedDataDir, () => {
      try {
        // 2) Swap database folders synchronously.
        for (const name of targetDbs) {
          const dest = path.join(resolvedDataDir, name);
          const aside = path.join(resolvedDataDir, `${name}.pocketdb-old-${ts}`);
          let hadOld = false;
          if (fs.existsSync(dest)) {
            fs.renameSync(dest, aside);
            hadOld = true;
          }
          try {
            movePathSync(path.join(staging, name), dest);
          } catch (err) {
            if (hadOld && fs.existsSync(aside)) {
              try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* ignore */ }
              try { fs.renameSync(aside, dest); } catch { /* ignore */ }
            }
            throw err;
          }
          swaps.push({ dest, aside, hadOld });
        }

        // 3) Restore settings atomically (temp + rename per file).
        if (settingsOriginals.length > 0) {
          fs.mkdirSync(settingsDir, { recursive: true });
          for (const s of settingsOriginals) {
            const tmp = `${s.dest}.pocketdb-tmp-${ts}-${crypto.randomBytes(3).toString('hex')}`;
            fs.writeFileSync(tmp, s.data);
            fs.renameSync(tmp, s.dest);
            writtenSettings.push(s);
          }
        }
      } catch (err) {
        // Roll back settings, then database swaps (reverse order).
        for (const s of writtenSettings.reverse()) {
          try {
            if (s.original == null) fs.rmSync(s.dest, { force: true });
            else {
              const tmp = `${s.dest}.pocketdb-rollback-${ts}`;
              fs.writeFileSync(tmp, s.original);
              fs.renameSync(tmp, s.dest);
            }
          } catch { /* keep rolling back the rest */ }
        }
        for (const swap of swaps.reverse()) {
          try { fs.rmSync(swap.dest, { recursive: true, force: true }); } catch { /* ignore */ }
          try { if (swap.hadOld && fs.existsSync(swap.aside)) fs.renameSync(swap.aside, swap.dest); } catch { /* ignore */ }
        }
        throw new Error(`Restore failed and was rolled back: ${err.message}`);
      }
    });
  } catch (err) {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* best effort */ }
    throw err;
  }
  try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* best effort */ }

  // 4) Success — discard the replaced copies + staging.
  for (const swap of swaps) {
    try { if (swap.hadOld) fs.rmSync(swap.aside, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* best effort */ }

  return {
    ok: true,
    archiveId: manifest.id,
    createdAt: manifest.createdAt,
    restoredDatabases: targetDbs,
    restoredSettings: settingsToRestore.map((s) => s.name),
    filesRestored: [...expected.keys()].filter((rel) => {
      if (!rel.startsWith('data/')) return false;
      return targetDbs.includes(rel.split('/')[1]);
    }).length,
    warnings: verification.warnings,
  };
}

/* ------------------------------------------------------------------ */
/* Status computation (pure — clock/volume injected by the manager)      */
/* ------------------------------------------------------------------ */

function toMs(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function relativeAgo(ms) {
  const totalSec = Math.floor(Math.max(0, Number(ms) || 0) / 1000);
  if (totalSec < 60) return 'just now';
  const min = Math.floor(totalSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

/**
 * Compute the status-bar view of backups.
 *   state: unconfigured | offline | failed | overdue | never | ok
 *   label: 'Backups off' | 'Target offline' | 'Backup failed' |
 *          'Backup overdue' | 'No backup yet' | 'Backed up <x> ago'
 */
function computeBackupStatus({
  config,
  now,
  online = false,
  sameVolume = null,
  lastBackupAt = null,
  lastError = null,
  graceMs = 2 * 60 * 1000,
}) {
  const targetDir = config.targetDir || null;
  const auto = config.auto || 'off';
  const includesInterval = auto === 'interval' || auto === 'both';
  const base = {
    targetDir,
    auto,
    online: Boolean(online),
    sameVolume: sameVolume == null ? null : Boolean(sameVolume),
    cloudSynced: targetDir ? looksLikeCloudFolder(targetDir) : false,
  };
  if (!targetDir) {
    return {
      ...base,
      state: 'unconfigured',
      label: 'Backups off',
      detail: 'No backup folder chosen yet.',
      warning: null,
      lastBackupAt: null,
      nextBackupAt: null,
    };
  }
  const warning = sameVolume
    ? 'Backup target is on the same drive as your data directory — a disk failure could destroy both. Choose an external drive, USB stick, NAS, or a cloud-synced folder.'
    : null;
  if (!online) {
    return {
      ...base,
      warning,
      state: 'offline',
      label: 'Target offline',
      detail: `Backup target is offline or unavailable: ${targetDir}`,
      lastBackupAt: lastBackupAt ?? null,
      nextBackupAt: null,
    };
  }
  if (lastError) {
    return {
      ...base,
      warning,
      state: 'failed',
      label: 'Backup failed',
      detail: lastError,
      lastBackupAt: lastBackupAt ?? null,
      nextBackupAt: null,
    };
  }
  const intervalMinutes = Math.max(1, Number(config.intervalMinutes) || 60);
  const baseline = Math.max(
    lastBackupAt || 0,
    toMs(config.autoEnabledAt) || 0,
    toMs(config.configuredAt) || 0
  ) || now;
  let nextBackupAt = null;
  let overdue = false;
  if (includesInterval) {
    const minutes = Number(config.overdueAfterMinutes) > 0
      ? Number(config.overdueAfterMinutes)
      : intervalMinutes;
    if (now - baseline > minutes * 60000 + graceMs) overdue = true;
    nextBackupAt = baseline + intervalMinutes * 60000;
  }
  if (overdue) {
    return {
      ...base,
      warning,
      state: 'overdue',
      label: 'Backup overdue',
      detail: 'No successful automatic backup within the expected time window.',
      lastBackupAt: lastBackupAt ?? null,
      nextBackupAt,
    };
  }
  if (!lastBackupAt) {
    return {
      ...base,
      warning,
      state: 'never',
      label: 'No backup yet',
      detail: 'Target is ready — run Backup now or wait for the first automatic backup.',
      lastBackupAt: null,
      nextBackupAt,
    };
  }
  const elapsed = Math.max(0, now - lastBackupAt);
  return {
    ...base,
    warning,
    state: 'ok',
    label: `Backed up ${relativeAgo(elapsed)}`,
    detail: `Last backup ${relativeAgo(elapsed)}`,
    lastBackupAt,
    lastBackupAgoMs: elapsed,
    nextBackupAt,
  };
}

module.exports = {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  ARCHIVE_PREFIX,
  ARCHIVE_RE,
  MANIFEST_NAME,
  SNAPSHOT_LOCK_NAME,
  SNAPSHOT_LOCK_STALE_MS,
  SETTINGS_FILES,
  DEFAULT_RETENTION,
  sha256,
  isEncryptedBuffer,
  formatArchiveId,
  formatBytes,
  isTargetOnline,
  samePath,
  pathInside,
  assertTargetOutsideDataDir,
  looksLikeCloudFolder,
  isSameVolume,
  withSnapshotLock,
  captureSnapshot,
  validateManifest,
  inspectArchive,
  loadVerifiedArchive,
  verifyArchive,
  listManagedArchives,
  selectArchivesToKeep,
  pruneBackups,
  createBackup,
  restoreArchive,
  relativeAgo,
  computeBackupStatus,
};
