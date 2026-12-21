/* Off-drive backups test suite (run with: node scripts/backup-test.cjs)
 *
 * Covers the ZIP layer, consistent snapshot capture, manifest checksums,
 * tamper detection, nested-target and same-volume guards, retention buckets,
 * status labels, the cross-process snapshot lock, verified restore (all /
 * single db / settings / encrypted), the recovery CLI and BackupManager
 * config, scheduler and change-debounce behaviour.
 */
'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const assert = require('assert');
const { spawnSync, spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const zip = require('../electron/db/zip.cjs');
const backup = require('../electron/db/backup.cjs');
const lock = require('../electron/db/snapshot-lock.cjs');
const { BackupManager } = require('../electron/backup-manager.cjs');
const { PocketEngine } = require('../electron/db/engine.cjs');
const { FileStorage } = require('../electron/db/storage.cjs');

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketdb-backup-test-'));
const CLI = path.join(ROOT, 'electron', 'db', 'backup-cli.cjs');

let passed = 0;
const ok = (name, cond) => {
  assert.ok(cond, name);
  passed++;
  console.log('ok  ', name);
};
const section = (title) => console.log(`\n# ${title}`);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function walk(dir, base = '') {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${ent.name}` : ent.name;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) Object.assign(out, walk(full, rel));
    else if (ent.isFile()) out[rel] = sha256(fs.readFileSync(full));
  }
  return out;
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}

function sameTree(a, b) {
  const sig = (tree) => JSON.stringify(Object.keys(tree).sort().map((k) => [k, tree[k]]));
  return sig(a) === sig(b);
}

function sameDir(a, b) {
  return sameTree(walk(a), walk(b));
}

function waitUntil(predicate, timeoutMs = 4000, stepMs = 25) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      let value;
      try {
        value = predicate();
      } catch (err) {
        reject(err);
        return;
      }
      if (value) return resolve(value);
      if (Date.now() - start > timeoutMs) return reject(new Error('Timed out waiting for condition.'));
      setTimeout(check, stepMs);
    };
    check();
  });
}

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 30000,
  });
}

/* ================================================================== */
/* 1) ZIP writer / reader                                               */
/* ================================================================== */

async function testZip() {
  section('ZIP layer');
  const big = Buffer.from('pocketdb '.repeat(4000), 'utf8');
  const blob = crypto.randomBytes(2048); // incompressible → stored
  const entries = [
    { name: 'manifest.json', data: Buffer.from('{"hello":"world"}', 'utf8'), mtime: new Date('2026-03-01T10:00:00Z') },
    { name: 'data/db-one/empty.txt', data: Buffer.alloc(0) },
    { name: 'data/db-one/notes.ndjson', data: big },
    { name: 'data/db-one/blob.bin', data: blob },
    { name: 'data/db-one/unicode-é.txt', data: Buffer.from('héllo ✓', 'utf8') },
  ];
  const buf = zip.buildZip(entries);
  const map = zip.readZip(buf);
  ok('buildZip/readZip roundtrips every entry', map.size === entries.length);
  for (const e of entries) {
    assert.ok(map.get(e.name), `missing ${e.name}`);
    assert.ok(map.get(e.name).equals(e.data), `content mismatch for ${e.name}`);
  }
  ok('deflate keeps large repetitive data small', map.get('data/db-one/notes.ndjson').length === big.length &&
    buf.length < big.length);
  ok('incompressible data still roundtrips (stored)', map.get('data/db-one/blob.bin').equals(blob));
  const listed = zip.listZipEntries(buf);
  ok('listZipEntries lists names in order', listed.map((x) => x.name).join(',') === entries.map((e) => e.name).join(','));
  ok('readZipEntry finds one entry', zip.readZipEntry(buf, 'manifest.json').toString('utf8') === '{"hello":"world"}');
  ok('readZipEntry returns null for unknown names', zip.readZipEntry(buf, 'nope.txt') === null);
  ok('crc32 of "123456789" is standard 0xcbf43926', zip.crc32(Buffer.from('123456789')) === 0xcbf43926);

  // Duplicate / unsafe entry names are rejected.
  assert.throws(() => zip.buildZip([{ name: 'a.txt', data: '1' }, { name: 'a.txt', data: '2' }]), /Duplicate ZIP entry/);
  for (const bad of ['../evil.txt', '/abs.txt', 'a\\b.txt', 'a//b.txt', 'C:/x.txt', './a.txt', '']) {
    assert.throws(() => zip.buildZip([{ name: bad, data: 'x' }]), /Unsafe ZIP entry name|non-empty/);
  }
  ok('unsafe and duplicate entry names rejected', true);

  // CRC corruption: flip a byte inside the stored payload of the blob entry.
  const meta = listed.find((m) => m.name === 'data/db-one/blob.bin');
  const off = meta.localOffset;
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const corrupt = Buffer.from(buf);
  corrupt[dataStart + 10] ^= 0xff;
  assert.throws(() => zip.readZip(corrupt), /CRC32 mismatch|size mismatch|inflate/);
  ok('payload corruption is caught by CRC/size checks', true);

  // Corrupt deflate stream.
  const bigMeta = listed.find((m) => m.name === 'data/db-one/notes.ndjson');
  const bigStart = bigMeta.localOffset + 30 + buf.readUInt16LE(bigMeta.localOffset + 26) + buf.readUInt16LE(bigMeta.localOffset + 28);
  const corruptDeflate = Buffer.from(buf);
  corruptDeflate[bigStart + Math.floor(bigMeta.compSize / 2)] ^= 0x55;
  assert.throws(() => zip.readZip(corruptDeflate), /Corrupt ZIP archive|cannot inflate|CRC32 mismatch|size mismatch/);
  ok('corrupt deflate stream is rejected', true);

  // Truncation / garbage / zip64 / multi-disk markers.
  assert.throws(() => zip.readZip(buf.slice(0, buf.length - 10)), /Corrupt ZIP archive|Not a valid ZIP/);
  let garbageThrew = false;
  try { zip.readZip(Buffer.from('this is not a zip file, just plain text at all, really not')); } catch { garbageThrew = true; }
  ok('truncated and garbage archives are rejected', garbageThrew);
  const zip64 = Buffer.from(buf);
  zip64.writeUInt32LE(0xffffffff, zip64.length - 22 + 16);
  assert.throws(() => zip.readZip(zip64), /ZIP64 archives are not supported/);
  const multi = Buffer.from(buf);
  multi.writeUInt16LE(3, multi.length - 22 + 4);
  assert.throws(() => zip.readZip(multi), /Multi-disk ZIP archives are not supported/);
  ok('zip64 and multi-disk archives are rejected', true);

  // Async file writer/reader + fsync path.
  const zipFile = path.join(TEST_ROOT, 'roundtrip.zip');
  const stats = await zip.writeZipFile(zipFile, entries);
  ok('writeZipFile reports entry count and size', stats.entries === entries.length && stats.size === buf.length);
  const fromFile = zip.readZipFile(zipFile);
  ok('readZipFile roundtrips from disk', fromFile.size === entries.length && fromFile.get('data/db-one/notes.ndjson').equals(big));
  ok('readZipEntryFile reads one entry', zip.readZipEntryFile(zipFile, 'manifest.json').toString('utf8') === '{"hello":"world"}');
}

/* ================================================================== */
/* 2) Build a rich database + settings, then createBackup               */
/* ================================================================== */

const dataDir = path.join(TEST_ROOT, 'data');
const userData = path.join(TEST_ROOT, 'user-data');
const targetDir = path.join(TEST_ROOT, 'external-target');

function seedRichData() {
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(targetDir, { recursive: true });
  const savedQueries = [{ id: 'q1', name: 'Active users', query: JSON.stringify({ filter: { status: 'active' } }) }];
  const connections = [{ id: 'c1', name: 'Local', color: '#10b981', favorite: true, uri: 'pocketdb:///tmp/data' }];
  const meta = { colors: { alpha: '#6366f1', beta: '#f59e0b' }, favorites: ['alpha'] };
  fs.writeFileSync(path.join(userData, 'pocketdb-saved-queries.json'), JSON.stringify(savedQueries, null, 2));
  fs.writeFileSync(path.join(userData, 'pocketdb-connections.json'), JSON.stringify(connections, null, 2));
  fs.writeFileSync(path.join(userData, 'pocketdb-database-meta.json'), JSON.stringify(meta, null, 2));

  const eng = new PocketEngine(dataDir);
  // A second + third database (the engine also seeds a demo database on first run).
  eng.createDatabase('alpha');
  eng.createCollection('alpha', 'users');
  eng.insertMany('alpha', 'users', [
    { _id: 'u1', name: 'Ada', email: 'ada@x.io', status: 'active' },
    { _id: 'u2', name: 'Grace', email: 'grace@x.io', status: 'active' },
    { _id: 'u3', name: 'Linus', email: 'linus@x.io', status: 'idle' },
  ]);
  eng.createIndex('alpha', 'users', 'email', { unique: true });
  eng.setSchema('alpha', 'users', { required: ['name', 'email'], properties: { status: { type: 'string', enum: ['active', 'idle'] } } });
  eng.updateOne('alpha', 'users', { _id: 'u3' }, { $set: { status: 'active' } }); // writes history sidecar
  eng.deleteOne('alpha', 'users', { _id: 'u2' }); // writes trash sidecar
  eng.saveView('alpha', { name: 'active_users', coll: 'users', pipeline: [{ $match: { status: 'active' } }] });
  eng.putFile('alpha', { filename: 'readme.txt', data: Buffer.from('hello file', 'utf8'), metadata: { tag: 'test' } });
  eng.createWebProject('alpha', { name: 'Demo web app' });

  eng.createDatabase('beta');
  eng.createCollection('beta', 'notes');
  eng.insertMany('beta', 'notes', [{ _id: 'n1', title: 'First note' }, { _id: 'n2', title: 'Second note' }]);
  eng.createCollection('beta', 'empty-coll');
}

let mainArchive;
let mainManifest;

async function testCreateBackup() {
  section('Consistent snapshot + archive creation');
  seedRichData();
  const before = walk(dataDir);
  const now = Date.parse('2026-03-01T10:00:00.000Z');
  const res = await backup.createBackup({
    dataDir,
    settingsDir: userData,
    targetDir,
    appVersion: '1.4.0',
    trigger: 'manual',
    now,
    retention: { keepHourly: 10, keepDaily: 10, keepWeekly: 10 },
  });
  mainArchive = res.path;
  ok('archive named from UTC timestamp', res.fileName === 'PocketDB-backup-20260301-100000.zip');
  ok('result reports ok/id/createdAt', res.ok === true && res.id === '20260301-100000' && res.createdAt === '2026-03-01T10:00:00.000Z');
  ok('verification passed during creation', res.verification.ok === true && res.verification.filesChecked === res.totals.files);
  ok('live data was not modified by backup', sameTree(walk(dataDir), before));
  ok('temp archive was renamed into place (no leftovers)', fs.readdirSync(targetDir).join(',') === res.fileName);
  ok('data-directory lock cleaned up', !fs.existsSync(lock.snapshotLockPath(dataDir)));

  const entries = zip.readZipFile(mainArchive);
  mainManifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
  ok('manifest format/version/trigger/appVersion', mainManifest.format === 'pocketdb-backup' &&
    mainManifest.formatVersion === 1 && mainManifest.trigger === 'manual' && mainManifest.appVersion === '1.4.0');
  const dbNames = mainManifest.databases.map((d) => d.name);
  ok('manifest lists every database', dbNames.includes('alpha') && dbNames.includes('beta') && dbNames.includes('pocketdb-demo'));
  const alphaFiles = [...entries.keys()].filter((k) => k.startsWith('data/alpha/'));
  ok('archive contains collection files for alpha', alphaFiles.includes('data/alpha/users.ndjson') &&
    alphaFiles.includes('data/alpha/_files.ndjson'));
  ok('archive contains sidecars (index, schema, history, views, trash, web project)',
    alphaFiles.includes('data/alpha/users.ndjson.idx.json') &&
    alphaFiles.includes('data/alpha/users.ndjson.schema.json') &&
    alphaFiles.includes('data/alpha/users.ndjson.hist.json') &&
    alphaFiles.some((k) => k.includes('view')) &&
    alphaFiles.includes('data/alpha/_files.ndjson') &&
    alphaFiles.some((k) => k.includes('_web_projects')));
  ok('empty collections are captured', entries.has('data/beta/empty-coll.ndjson'));
  ok('manifest includes all three settings files', mainManifest.settings.map((s) => s.name).sort().join(',') ===
    'pocketdb-connections.json,pocketdb-database-meta.json,pocketdb-saved-queries.json');

  // Every manifest entry matches the bytes inside the ZIP and on disk.
  let allMatch = true;
  for (const f of mainManifest.files) {
    const inZip = entries.get(f.path);
    const disk = fs.readFileSync(path.join(dataDir, ...f.path.split('/').slice(1)));
    if (!inZip || inZip.length !== f.size || sha256(inZip) !== f.sha256 || !inZip.equals(disk)) allMatch = false;
  }
  for (const s of mainManifest.settings) {
    const inZip = entries.get(s.path);
    const disk = fs.readFileSync(path.join(userData, s.name));
    if (!inZip || sha256(inZip) !== s.sha256 || !inZip.equals(disk)) allMatch = false;
  }
  ok('every manifest size/sha256 matches ZIP + disk bytes', allMatch);
  ok('manifest totals add up', mainManifest.totals.files === mainManifest.files.length + mainManifest.settings.length &&
    mainManifest.totals.databases === mainManifest.databases.length &&
    mainManifest.totals.settingsFiles === 3 && mainManifest.totals.dataFiles === mainManifest.files.length &&
    mainManifest.totals.documents > 0 && mainManifest.totals.bytes > 0);

  const info = backup.inspectArchive(mainArchive);
  ok('inspectArchive returns the manifest', info.manifest.id === mainManifest.id && info.size === res.size);

  const verified = backup.verifyArchive(mainArchive, { extract: true });
  ok('verifyArchive re-hashes, extracts and reads back', verified.ok === true && verified.extracted === true &&
    verified.filesChecked === mainManifest.totals.files && verified.documents === mainManifest.totals.documents &&
    verified.warnings.length === 0);
  const listed = backup.listManagedArchives(targetDir);
  ok('listManagedArchives reports newest first with metadata', listed.length === 1 && listed[0].fileName === res.fileName &&
    listed[0].trigger === 'manual' && listed[0].databaseCount === mainManifest.databases.length &&
    listed[0].totals.files === mainManifest.totals.files);

  // Unknown files next to archives are ignored by listing/pruning.
  fs.writeFileSync(path.join(targetDir, 'notes.txt'), 'not an archive');
  fs.writeFileSync(path.join(targetDir, 'PocketDB-backup-20260101-000000.zip'), 'not really a zip');
  ok('unknown/malformed files are not listed as archives', backup.listManagedArchives(targetDir).length === 1);
  fs.rmSync(path.join(targetDir, 'notes.txt'));
  fs.rmSync(path.join(targetDir, 'PocketDB-backup-20260101-000000.zip'));

  // Missing settings are skipped, and a second backup in the same second gets a -2 suffix.
  const sparseSettings = path.join(TEST_ROOT, 'sparse-settings');
  fs.mkdirSync(sparseSettings, { recursive: true });
  fs.writeFileSync(path.join(sparseSettings, 'pocketdb-connections.json'), '[]');
  const second = await backup.createBackup({
    dataDir, settingsDir: sparseSettings, targetDir, appVersion: '1.4.0', trigger: 'auto', now,
    retention: { keepHourly: 10, keepDaily: 10, keepWeekly: 10 },
  });
  ok('same-second archive gets -2 suffix', second.fileName === 'PocketDB-backup-20260301-100000-2.zip' &&
    second.id === '20260301-100000-2' && second.trigger === 'auto');
  const secondManifest = backup.inspectArchive(second.path).manifest;
  ok('missing settings files are simply skipped', secondManifest.settings.length === 1 &&
    secondManifest.settings[0].name === 'pocketdb-connections.json');
  fs.rmSync(second.path);
}

/* ================================================================== */
/* 3) Tamper detection                                                  */
/* ================================================================== */

async function testTamperDetection() {
  section('Tamper detection');
  const entries = zip.readZipFile(mainArchive);

  const rebuild = (mutator) => {
    const list = [...entries.entries()].map(([name, data]) => ({ name, data }));
    mutator(list);
    const dest = path.join(TEST_ROOT, `tampered-${crypto.randomBytes(4).toString('hex')}.zip`);
    fs.writeFileSync(dest, zip.buildZip(list));
    return dest;
  };

  const changedData = rebuild((list) => {
    const f = list.find((e) => e.name === 'data/alpha/users.ndjson');
    f.data = Buffer.concat([f.data, Buffer.from('{"_id":"evil","name":"Mallory"}\n')]);
  });
  assert.throws(() => backup.verifyArchive(changedData), /Checksum verification failed.*(size mismatch|SHA-256)/);
  assert.throws(() => backup.restoreArchive({ archivePath: changedData, dataDir: path.join(TEST_ROOT, 'never') }),
    /Checksum verification failed/);
  ok('modified database bytes are rejected (size/SHA-256 mismatch)', true);

  // Same size, different bytes: flip a byte inside a settings file (fixed length).
  const flipped = rebuild((list) => {
    const f = list.find((e) => e.name === 'settings/pocketdb-connections.json');
    const copy = Buffer.from(f.data);
    copy[copy.indexOf('Local'.charCodeAt(0))] ^= 0x01;
    f.data = copy;
  });
  assert.throws(() => backup.verifyArchive(flipped), /Checksum verification failed.*SHA-256 mismatch/);
  ok('same-size byte tampering caught by SHA-256', true);

  const missing = rebuild((list) => {
    const idx = list.findIndex((e) => e.name === 'data/beta/notes.ndjson');
    list.splice(idx, 1);
  });
  assert.throws(() => backup.verifyArchive(missing), /incomplete.*missing/);
  ok('missing manifest entry is rejected', true);

  const extra = rebuild((list) => list.push({ name: 'data/alpha/injected.txt', data: Buffer.from('x') }));
  assert.throws(() => backup.verifyArchive(extra), /unexpected entry/);
  ok('unexpected extra entry is rejected', true);

  const badManifest = rebuild((list) => {
    const f = list.find((e) => e.name === 'manifest.json');
    const manifest = JSON.parse(f.data.toString('utf8'));
    manifest.format = 'something-else';
    f.data = Buffer.from(JSON.stringify(manifest));
  });
  assert.throws(() => backup.verifyArchive(badManifest), /Not a PocketDB backup archive/);
  ok('wrong format marker is rejected', true);

  const badSha = rebuild((list) => {
    const f = list.find((e) => e.name === 'manifest.json');
    const manifest = JSON.parse(f.data.toString('utf8'));
    manifest.files[0].sha256 = 'not-a-sha';
    f.data = Buffer.from(JSON.stringify(manifest));
  });
  assert.throws(() => backup.verifyArchive(badSha), /Invalid checksum in manifest/);
  ok('malformed manifest checksum is rejected', true);

  const unsafeManifest = rebuild((list) => {
    const f = list.find((e) => e.name === 'manifest.json');
    const manifest = JSON.parse(f.data.toString('utf8'));
    manifest.files[0].path = 'data/alpha/../../escape.txt';
    f.data = Buffer.from(JSON.stringify(manifest));
  });
  assert.throws(() => backup.verifyArchive(unsafeManifest), /Unsafe file path in manifest/);
  ok('path traversal in manifest is rejected', true);

  const garbage = path.join(TEST_ROOT, 'garbage.zip');
  fs.writeFileSync(garbage, 'definitely not a zip archive');
  assert.throws(() => backup.inspectArchive(garbage), /Not a valid backup archive/);
  assert.throws(() => backup.verifyArchive(garbage), /Invalid backup archive/);
  assert.throws(() => backup.inspectArchive(path.join(TEST_ROOT, 'missing.zip')), /Backup archive not found/);
  ok('non-ZIP and missing archives are rejected', true);

  // Plain ZIP without a manifest.
  const noManifest = path.join(TEST_ROOT, 'nomanifest.zip');
  fs.writeFileSync(noManifest, zip.buildZip([{ name: 'data/alpha/users.ndjson', data: 'x' }]));
  assert.throws(() => backup.inspectArchive(noManifest), /manifest\.json is missing/);
  ok('ZIP without manifest is rejected', true);

  // A valid CRC archive whose NDJSON has a corrupt line verifies with a warning.
  const dataDirWarn = path.join(TEST_ROOT, 'warn-data');
  fs.mkdirSync(path.join(dataDirWarn, 'wdb'), { recursive: true });
  fs.writeFileSync(path.join(dataDirWarn, 'wdb', 'items.ndjson'),
    '{"_id":"1","n":1}\n{not json at all}\n{"_id":"2","n":2}\n');
  const warnTarget = path.join(TEST_ROOT, 'warn-target');
  fs.mkdirSync(warnTarget, { recursive: true });
  const warnRes = await backup.createBackup({ dataDir: dataDirWarn, targetDir: warnTarget, now: Date.parse('2026-03-02T00:00:00Z') });
  ok('NDJSON warnings are surfaced, not fatal', warnRes.verification.warnings.some((w) => /Corrupt NDJSON/.test(w)));
}

/* ================================================================== */
/* 4) Path guards + same-volume detection                               */
/* ================================================================== */

async function testPathGuards() {
  section('Path + volume guards');
  assert.throws(() => backup.assertTargetOutsideDataDir(dataDir, dataDir), /inside the data directory/);
  assert.throws(() => backup.assertTargetOutsideDataDir(dataDir, path.join(dataDir, 'backups')), /inside the data directory/);
  backup.assertTargetOutsideDataDir(dataDir, targetDir);
  backup.assertTargetOutsideDataDir(dataDir, `${dataDir}-sibling`);
  ok('target inside / equal to data dir rejected; sibling allowed', true);
  ok('pathInside semantics', backup.pathInside(dataDir, path.join(dataDir, 'x', 'y')) === true &&
    backup.pathInside(dataDir, dataDir) === true &&
    backup.pathInside(dataDir, `${dataDir}-other`) === false &&
    backup.pathInside(dataDir, path.dirname(dataDir)) === false);

  const nestedTarget = path.join(dataDir, 'nested-backups');
  fs.mkdirSync(nestedTarget, { recursive: true });
  await assert.rejects(
    () => backup.createBackup({ dataDir, targetDir: nestedTarget, now: Date.parse('2026-03-02T00:00:00Z') }),
    /inside the data directory/
  );
  ok('createBackup refuses a target inside the data directory', fs.readdirSync(nestedTarget).length === 0);
  fs.rmSync(nestedTarget, { recursive: true, force: true });

  ok('same volume detected on the real temp drive', backup.isSameVolume(dataDir, targetDir) === true);
  const root = path.parse(process.cwd()).root;
  const driveA = path.join(root, 'driveA', 'data');
  const driveA2 = path.join(root, 'driveA', 'backup');
  const driveB = path.join(root, 'driveB', 'backup');
  const fakeStat = (p) => {
    const low = path.resolve(p).toLowerCase();
    if (low.startsWith(path.join(root, 'drivea').toLowerCase())) return { dev: 111, isDirectory: () => true };
    if (low.startsWith(path.join(root, 'driveb').toLowerCase())) return { dev: 222, isDirectory: () => true };
    const err = new Error(`ENOENT: ${p}`);
    err.code = 'ENOENT';
    throw err;
  };
  ok('injected statSync: same dev → true', backup.isSameVolume(driveA, driveA2, { statSync: fakeStat }) === true);
  ok('injected statSync: different dev → false', backup.isSameVolume(driveA, driveB, { statSync: fakeStat }) === false);
  ok('same volume for missing target uses nearest existing ancestor', backup.isSameVolume(driveA, path.join(root, 'driveA', 'missing', 'deeper'), { statSync: fakeStat }) === true);
  ok('cloud-synced folder detection', backup.looksLikeCloudFolder(path.join('C:', 'Users', 'me', 'OneDrive', 'PocketDB Backups')) &&
    backup.looksLikeCloudFolder('/home/me/Dropbox/Backups') &&
    backup.looksLikeCloudFolder('/mnt/Google Drive/Backups') &&
    !backup.looksLikeCloudFolder(path.join(root, 'Backups')));
  ok('target online check', backup.isTargetOnline(targetDir) === true && backup.isTargetOnline(path.join(TEST_ROOT, 'no-such-dir')) === false);

  // Only real database folders are listed: restore leftovers, hidden and
  // invalid folder names never surface as databases in the studio.
  const listDir = path.join(TEST_ROOT, 'list-filter-data');
  for (const name of ['real-db', 'real-db.pocketdb-old-123', '.hidden', 'bad.name']) {
    fs.mkdirSync(path.join(listDir, name), { recursive: true });
  }
  ok('listDatabases ignores restore leftovers, hidden and invalid folders',
    new FileStorage(listDir).listDatabases().join(',') === 'real-db');
}

/* ================================================================== */
/* 5) Retention buckets + pruning                                       */
/* ================================================================== */

async function testRetention() {
  section('Retention (hourly / daily / weekly)');
  const mk = (iso, tag = iso) => ({ id: tag, fileName: `${tag}.zip`, path: path.join(TEST_ROOT, tag), createdAt: new Date(iso).toISOString() });
  const names = (list) => list.map((a) => a.id).sort();

  // 30 hourly-spaced archives with default retention keep the newest 24 hourly buckets.
  const hourly = [];
  const base = Date.parse('2026-03-01T00:00:00Z');
  for (let i = 0; i < 30; i++) hourly.push(mk(new Date(base + i * 3600000).toISOString(), `h${i}`));
  const keptDefault = backup.selectArchivesToKeep(hourly, backup.DEFAULT_RETENTION);
  ok('default keepHourly=24 keeps the newest 24 hourly archives', keptDefault.length === 24 &&
    keptDefault.some((a) => a.id === 'h29') && keptDefault.some((a) => a.id === 'h6') &&
    !keptDefault.some((a) => a.id === 'h5'));

  // Hourly buckets: only the newest archive per hour is kept, union with overall newest.
  const sameHour = [
    { id: 'a', createdAt: '2026-03-01T10:05:00Z' },
    { id: 'b', createdAt: '2026-03-01T10:25:00Z' },
    { id: 'c', createdAt: '2026-03-01T09:05:00Z' },
    { id: 'd', createdAt: '2026-03-01T08:05:00Z' },
  ];
  const keptHourly = backup.selectArchivesToKeep(sameHour, { keepHourly: 2, keepDaily: 0, keepWeekly: 0 });
  ok('hourly buckets keep newest per hour', names(keptHourly).join(',') === 'b,c');

  // Daily buckets: newest in each distinct day.
  const daily = [
    { id: 'd1', createdAt: '2026-03-10T08:00:00Z' },
    { id: 'd2', createdAt: '2026-03-10T20:00:00Z' },
    { id: 'd3', createdAt: '2026-03-09T23:00:00Z' },
    { id: 'd4', createdAt: '2026-03-08T12:00:00Z' },
    { id: 'd5', createdAt: '2026-03-07T12:00:00Z' },
  ];
  const keptDaily = backup.selectArchivesToKeep(daily, { keepHourly: 0, keepDaily: 2, keepWeekly: 0 });
  ok('daily buckets keep newest per day', names(keptDaily).join(',') === 'd2,d3');

  // Weekly buckets across ISO weeks.
  const weekly = [
    { id: 'w1', createdAt: '2026-03-16T10:00:00Z' }, // week 12
    { id: 'w2', createdAt: '2026-03-15T10:00:00Z' }, // week 11 (Sunday)
    { id: 'w3', createdAt: '2026-03-09T10:00:00Z' }, // week 11
    { id: 'w4', createdAt: '2026-03-02T10:00:00Z' }, // week 10
    { id: 'w5', createdAt: '2026-02-23T10:00:00Z' }, // week 9
  ];
  const keptWeekly = backup.selectArchivesToKeep(weekly, { keepHourly: 0, keepDaily: 0, keepWeekly: 2 });
  ok('weekly buckets keep newest per ISO week (newest always kept)', names(keptWeekly).join(',') === 'w1,w2');

  // Union across tiers.
  const union = [
    { id: 'u1', createdAt: '2026-03-10T11:30:00Z' }, // newest overall (hour 11, day 10, week 11)
    { id: 'u2', createdAt: '2026-03-10T11:10:00Z' }, // same hour/day/week — dropped
    { id: 'u3', createdAt: '2026-03-10T09:00:00Z' }, // previous hour bucket
    { id: 'u4', createdAt: '2026-03-09T12:00:00Z' }, // previous day bucket
    { id: 'u5', createdAt: '2026-03-03T12:00:00Z' }, // previous week bucket
    { id: 'u6', createdAt: '2026-02-20T12:00:00Z' }, // older hour/day/week — dropped
  ];
  const keptUnion = backup.selectArchivesToKeep(union, { keepHourly: 2, keepDaily: 2, keepWeekly: 2 });
  ok('retention is the union of hourly, daily and weekly keeps', names(keptUnion).join(',') === 'u1,u3,u4,u5');
  ok('selectArchivesToKeep([]) is empty', backup.selectArchivesToKeep([], backup.DEFAULT_RETENTION).length === 0);

  // Integration: pruneBackups on real archives leaves unknown files alone and protects the new archive.
  const pruneTarget = path.join(TEST_ROOT, 'prune-target');
  const tinyData = path.join(TEST_ROOT, 'prune-data');
  fs.mkdirSync(pruneTarget, { recursive: true });
  fs.mkdirSync(path.join(tinyData, 'db1'), { recursive: true });
  fs.writeFileSync(path.join(tinyData, 'db1', 'things.ndjson'), '{"_id":"1","v":1}\n');
  fs.writeFileSync(path.join(pruneTarget, 'keep-me.txt'), 'user file');
  fs.writeFileSync(path.join(pruneTarget, 'PocketDB-backup-not-a-date.zip'), 'not ours');
  const t0 = Date.parse('2026-03-01T00:00:00Z');
  const created = [];
  for (let i = 0; i < 4; i++) {
    const r = await backup.createBackup({
      dataDir: tinyData, targetDir: pruneTarget, now: t0 + i * 3600000, trigger: 'auto',
      retention: { keepHourly: 100, keepDaily: 100, keepWeekly: 100 },
    });
    created.push(r.fileName);
  }
  ok('four hourly archives created', backup.listManagedArchives(pruneTarget).length === 4);
  const prune = backup.pruneBackups({ targetDir: pruneTarget, retention: { keepHourly: 2, keepDaily: 0, keepWeekly: 0 } });
  const remaining = fs.readdirSync(pruneTarget).sort();
  ok('prune keeps newest archive in each of the last 2 hourly buckets', prune.deleted.length === 2 &&
    remaining.filter((n) => backup.ARCHIVE_RE.test(n)).length === 2 &&
    remaining.includes(created[3]) && remaining.includes(created[2]) &&
    !remaining.includes(created[0]) && !remaining.includes(created[1]));
  ok('prune leaves unknown files untouched', remaining.includes('keep-me.txt') &&
    remaining.includes('PocketDB-backup-not-a-date.zip'));
  ok('prune result lists deleted paths', prune.kept.length === 2 && prune.failed.length === 0);
}

/* ================================================================== */
/* 6) Status labels + BackupManager                                     */
/* ================================================================== */

function testComputeStatus() {
  section('Status computation');
  const now = Date.parse('2026-03-10T12:00:00Z');
  const ago = (ms) => new Date(now - ms).toISOString();

  let s = backup.computeBackupStatus({ config: { auto: 'off' }, now, online: false });
  ok('no target → Backups off', s.state === 'unconfigured' && s.label === 'Backups off' && s.warning === null);

  s = backup.computeBackupStatus({ config: { targetDir: '/mnt/usb', auto: 'off' }, now, online: false, lastBackupAt: now - 3600000 });
  ok('offline target → Target offline', s.state === 'offline' && s.label === 'Target offline');

  s = backup.computeBackupStatus({ config: { targetDir: '/mnt/usb', auto: 'off' }, now, online: true, lastError: 'disk full' });
  ok('recorded error → Backup failed', s.state === 'failed' && s.label === 'Backup failed' && s.detail === 'disk full');

  s = backup.computeBackupStatus({ config: { targetDir: '/mnt/usb', auto: 'off' }, now, online: true });
  ok('target ready, never backed up → No backup yet', s.state === 'never' && s.label === 'No backup yet');

  s = backup.computeBackupStatus({ config: { targetDir: '/mnt/usb', auto: 'off' }, now, online: true, lastBackupAt: now - 90000 });
  ok('recent backup → Backed up <x> ago', s.state === 'ok' && s.label === 'Backed up 1m ago');
  s = backup.computeBackupStatus({ config: { targetDir: '/mnt/usb', auto: 'off' }, now, online: true, lastBackupAt: now - 3 * 3600000 - 1000 });
  ok('hours-ago label', s.state === 'ok' && s.label === 'Backed up 3h ago');
  s = backup.computeBackupStatus({ config: { targetDir: '/mnt/usb', auto: 'off' }, now, online: true, lastBackupAt: now - 2 * 86400000 - 5000 });
  ok('days-ago label', s.state === 'ok' && s.label === 'Backed up 2d ago');
  s = backup.computeBackupStatus({ config: { targetDir: '/mnt/usb', auto: 'off' }, now, online: true, lastBackupAt: now - 500 });
  ok('seconds-ago label', s.state === 'ok' && s.label === 'Backed up just now');

  s = backup.computeBackupStatus({
    config: { targetDir: '/mnt/usb', auto: 'off' }, now, online: true, lastBackupAt: now - 3600000,
    sameVolume: true,
  });
  ok('same-volume warning is attached without changing the label', s.state === 'ok' && /same drive/i.test(s.warning));

  s = backup.computeBackupStatus({ config: { targetDir: '/Users/me/OneDrive/Backups', auto: 'off' }, now, online: true, sameVolume: false });
  ok('cloud-synced target flagged', s.cloudSynced === true && s.sameVolume === false);

  // Overdue only applies to interval / both modes.
  const overdueCfg = { targetDir: '/mnt/usb', auto: 'interval', intervalMinutes: 60, configuredAt: ago(3 * 3600000) };
  s = backup.computeBackupStatus({ config: overdueCfg, now, online: true, lastBackupAt: now - 90 * 60000 });
  ok('interval mode with stale backup → Backup overdue', s.state === 'overdue' && s.label === 'Backup overdue' &&
    s.nextBackupAt === (now - 90 * 60000) + 3600000);
  s = backup.computeBackupStatus({ config: overdueCfg, now, online: true, lastBackupAt: now - 30 * 60000 });
  ok('interval mode within interval is ok with nextBackupAt', s.state === 'ok' && s.nextBackupAt === (now - 30 * 60000) + 3600000);
  // Grace period (2 min) avoids flapping right at the boundary.
  s = backup.computeBackupStatus({ config: overdueCfg, now, online: true, lastBackupAt: now - 61 * 60000 });
  ok('2-minute grace period before overdue', s.state === 'ok');
  s = backup.computeBackupStatus({ config: overdueCfg, now, online: true, lastBackupAt: now - 63 * 60000 });
  ok('overdue after interval + grace', s.state === 'overdue');
  s = backup.computeBackupStatus({ config: overdueCfg, now, online: true, lastBackupAt: now - 20 * 60000, lastError: null, graceMs: 0 });
  ok('graceMs is configurable', s.state === 'ok');
  s = backup.computeBackupStatus({ config: { ...overdueCfg, auto: 'off' }, now, online: true, lastBackupAt: now - 90 * 60000 });
  ok('manual-only mode never goes overdue', s.state === 'ok' && s.nextBackupAt === null);
  s = backup.computeBackupStatus({ config: { ...overdueCfg, auto: 'change' }, now, online: true, lastBackupAt: now - 90 * 60000 });
  ok('change-only mode never goes overdue', s.state === 'ok' && s.nextBackupAt === null);
  s = backup.computeBackupStatus({
    config: { ...overdueCfg, auto: 'both', overdueAfterMinutes: 120 }, now, online: true, lastBackupAt: now - 100 * 60000,
  });
  ok('explicit overdueAfterMinutes overrides interval for overdue', s.state === 'ok');
  s = backup.computeBackupStatus({
    config: { ...overdueCfg, auto: 'both', overdueAfterMinutes: 30 }, now, online: true, lastBackupAt: now - 60 * 60000,
  });
  ok('explicit overdueAfterMinutes triggers overdue earlier', s.state === 'overdue');
  s = backup.computeBackupStatus({
    config: { ...overdueCfg, auto: 'interval', configuredAt: ago(3 * 3600000) }, now, online: true,
  });
  ok('never-backed-up overdue reports Backup overdue', s.state === 'overdue');
  ok('relativeAgo formatting', backup.relativeAgo(5 * 1000) === 'just now' && backup.relativeAgo(5 * 60000) === '5m ago' &&
    backup.relativeAgo(5 * 3600000) === '5h ago' && backup.relativeAgo(5 * 86400000) === '5d ago');
}

async function testManager() {
  section('BackupManager config, scheduler, restore + delete');
  const mgrUserData = path.join(TEST_ROOT, 'mgr-user-data');
  const mgrData = path.join(TEST_ROOT, 'mgr-data');
  const mgrTarget = path.join(TEST_ROOT, 'mgr-target');
  fs.mkdirSync(mgrUserData, { recursive: true });
  fs.mkdirSync(mgrTarget, { recursive: true });
  fs.mkdirSync(path.join(mgrData, 'appdb'), { recursive: true });
  const originalNotes = '{"_id":"1","title":"one"}\n{"_id":"2","title":"two"}\n';
  fs.writeFileSync(path.join(mgrData, 'appdb', 'notes.ndjson'), originalNotes);
  fs.writeFileSync(path.join(mgrUserData, 'pocketdb-saved-queries.json'), '[{"id":"q1","name":"Mine"}]');

  let clock = Date.parse('2026-04-01T08:00:00Z');
  let msTick = 0; // every read of the clock is 1 ms later → distinct createdAt within a second
  const advance = (ms) => {
    clock += ms;
    msTick = 0;
  };
  const events = [];
  let activeData = mgrData;
  const manager = new BackupManager({
    userDataDir: mgrUserData,
    getActiveDataDir: () => activeData,
    appVersion: '1.4.0',
    onActivity: (ev) => events.push(ev),
    now: () => clock + msTick++,
  });

  let st = manager.getStatus();
  ok('initial manager status is Backups off', st.status.state === 'unconfigured' && st.status.label === 'Backups off' &&
    st.archiveCount === 0 && st.config.auto === 'off');

  // Validation.
  for (const bad of [
    { auto: 'sometimes' },
    { intervalMinutes: 0 },
    { intervalMinutes: -5 },
    { changeDelayMinutes: -1 },
    { overdueAfterMinutes: 0 },
    { retention: { keepHourly: 0, keepDaily: 0, keepWeekly: 0 } },
    { retention: { keepHourly: -1 } },
    { retention: { keepHourly: 1.5 } },
    { targetDir: 'relative/path' },
    { targetDir: path.join(mgrData, 'inside') },
    { targetDir: mgrData },
  ]) {
    assert.throws(() => manager.updateConfig(bad), /./, `expected rejection for ${JSON.stringify(bad)}`);
  }
  ok('invalid config patches are rejected without persisting', manager.getConfig().targetDir === null &&
    manager.getConfig().auto === 'off' && manager.getConfig().intervalMinutes === 60);

  // Configure a target.
  st = manager.updateConfig({ targetDir: mgrTarget });
  ok('target set → No backup yet + same-volume flagged', st.status.state === 'never' && st.status.label === 'No backup yet' &&
    st.status.sameVolume === true && st.status.online === true);
  const cfgFile = path.join(mgrUserData, 'pocketdb-backup-config.json');
  ok('config is persisted to userData', fs.existsSync(cfgFile) && JSON.parse(fs.readFileSync(cfgFile, 'utf8')).targetDir === mgrTarget);

  // Manual backup.
  const res = await manager.create({ trigger: 'manual' });
  ok('manual backup creates archive and records history', res.ok === true && manager.getConfig().lastBackupId === res.id &&
    manager.getConfig().lastBackupFileName === res.fileName && manager.getConfig().lastBackupAt === Date.parse(res.createdAt) &&
    manager.getConfig().lastBackupError === null && manager.getConfig().lastAttemptAt === null);
  st = manager.getStatus();
  ok('status becomes Backed up just now with archiveCount', st.status.state === 'ok' && st.status.label === 'Backed up just now' &&
    st.archiveCount === 1);
  ok('backup activity event emitted', events.some((e) => e.op === 'backup' && e.detail.includes(res.fileName)));

  // Versioned archives one hour apart.
  advance(3600000);
  const r1 = await manager.create({ trigger: 'manual' });
  advance(3600000);
  const r2 = await manager.create({ trigger: 'manual' });
  ok('archives are versioned per UTC second', r1.fileName === 'PocketDB-backup-20260401-090000.zip' &&
    r2.fileName === 'PocketDB-backup-20260401-100000.zip');
  ok('successive hourly backups are all kept', manager.listArchives().length === 3);
  ok('listArchives is newest-first', manager.listArchives().map((a) => a.fileName).join(',') ===
    [r2.fileName, r1.fileName, res.fileName].join(','));

  // Concurrent calls are serialised into distinct archives; two archives in
  // the same hour bucket are thinned to the newest by retention.
  advance(3600000);
  const [c1, c2] = await Promise.all([manager.create({ trigger: 'manual' }), manager.create({ trigger: 'manual' })]);
  ok('concurrent backups are serialised into distinct archives', c1.ok === true && c2.ok === true &&
    c1.fileName === 'PocketDB-backup-20260401-110000.zip' && c2.fileName === 'PocketDB-backup-20260401-110000-2.zip');
  ok('same-hour versions are thinned to the newest by hourly retention', manager.listArchives().length === 4 &&
    manager.listArchives()[0].fileName === c2.fileName && !fs.existsSync(c1.path) && fs.existsSync(c2.path));

  // Test restore / verify.
  const tested = manager.testRestore({});
  ok('testRestore() without args verifies the newest archive', tested.ok === true && tested.extracted === true &&
    tested.id === c2.id && tested.warnings.length === 0);
  ok('testRestore(fileName) verifies a specific archive', manager.testRestore({ fileName: res.fileName }).id === res.id);
  ok('verify() alias works', manager.verify({ fileName: res.fileName }).ok === true);
  assert.throws(() => manager.testRestore({ fileName: '../escape.zip' }), /Invalid backup file name/);
  assert.throws(() => manager.testRestore({ archivePath: path.join(TEST_ROOT, 'missing.zip') }), /Backup archive not found/);
  ok('testRestore rejects bad names / missing paths', true);

  // External archive path (copied from another machine).
  const externalZip = path.join(TEST_ROOT, 'external-copy.zip');
  fs.copyFileSync(res.path, externalZip);
  ok('testRestore accepts an arbitrary archive path', manager.testRestore({ archivePath: externalZip }).ok === true);

  // Live restore of all databases + settings.
  fs.writeFileSync(path.join(mgrData, 'appdb', 'notes.ndjson'), '{"_id":"1","title":"corrupted"}\n');
  fs.mkdirSync(path.join(mgrData, 'ghost'), { recursive: true });
  fs.writeFileSync(path.join(mgrData, 'ghost', 'x.ndjson'), '{"_id":"z"}\n');
  fs.writeFileSync(path.join(mgrUserData, 'pocketdb-saved-queries.json'), '[]');
  const restored = manager.restore({ fileName: res.fileName, restoreSettings: true });
  ok('restore replaces databases and app settings from the archive', fs.readFileSync(path.join(mgrData, 'appdb', 'notes.ndjson'), 'utf8') === originalNotes &&
    restored.restoredDatabases.join(',') === 'appdb' && restored.restoredSettings.join(',') === 'pocketdb-saved-queries.json');
  ok('restore preserves databases that are not in the archive', fs.readFileSync(path.join(mgrData, 'ghost', 'x.ndjson'), 'utf8') === '{"_id":"z"}\n');
  ok('restore with restoreSettings replaces settings files', fs.readFileSync(path.join(mgrUserData, 'pocketdb-saved-queries.json'), 'utf8').includes('Mine'));
  ok('restore activity event emitted', events.some((e) => e.op === 'restore' && e.detail.includes(res.id)));

  // Restore from an external archive path through the manager, skipping settings.
  fs.writeFileSync(path.join(mgrUserData, 'pocketdb-saved-queries.json'), '[{"id":"q2","name":"Keep"}]');
  fs.writeFileSync(path.join(mgrData, 'appdb', 'notes.ndjson'), '{"_id":"1","title":"changed again"}\n');
  const restoredExt = manager.restore({ archivePath: externalZip });
  ok('restore from external path works and keeps settings by default', fs.readFileSync(path.join(mgrData, 'appdb', 'notes.ndjson'), 'utf8') === originalNotes &&
    restoredExt.restoredSettings.length === 0 && fs.readFileSync(path.join(mgrUserData, 'pocketdb-saved-queries.json'), 'utf8').includes('Keep'));

  // Delete archives (middle first, then the newest).
  assert.throws(() => manager.deleteArchive({ fileName: '../x.zip' }), /Invalid backup file name/);
  assert.throws(() => manager.deleteArchive({ fileName: 'PocketDB-backup-20990101-000000.zip' }), /Backup archive not found/);
  const deleted = manager.deleteArchive({ fileName: r1.fileName });
  ok('deleteArchive removes the file', deleted.ok === true && !fs.existsSync(r1.path) && manager.listArchives().length === 3);
  const prevLast = manager.getConfig().lastBackupFileName;
  ok('deleting a non-newest archive keeps the last-backup record', prevLast === c2.fileName);
  manager.deleteArchive({ fileName: prevLast });
  ok('deleting the newest archive updates lastBackup to the remaining newest', manager.getConfig().lastBackupFileName === r2.fileName &&
    manager.getConfig().lastBackupId === r2.id && manager.listArchives().length === 2);

  // Config reload from disk.
  const manager2 = new BackupManager({ userDataDir: mgrUserData, getActiveDataDir: () => mgrData, now: () => clock });
  ok('config persists across manager instances', manager2.getConfig().targetDir === mgrTarget &&
    manager2.getConfig().lastBackupFileName === r2.fileName && manager2.getStatus().archiveCount === 2);

  // Offline target handling.
  const offlineTarget = path.join(TEST_ROOT, 'mgr-target-offline');
  fs.mkdirSync(offlineTarget, { recursive: true });
  manager.updateConfig({ targetDir: offlineTarget, auto: 'off' });
  ok('changing target resets history', manager.getConfig().lastBackupAt === null && manager.getConfig().lastBackupFileName === null &&
    manager.getStatus().status.state === 'never');
  fs.rmSync(offlineTarget, { recursive: true, force: true });
  st = manager.getStatus();
  ok('removed target → Target offline with 0 archives', st.status.state === 'offline' && st.status.label === 'Target offline' && st.archiveCount === 0);
  await assert.rejects(() => manager.create({ trigger: 'manual' }), /offline or unavailable/);
  ok('failed backup records lastBackupError', manager.getConfig().lastBackupError !== null &&
    /offline or unavailable/.test(manager.getConfig().lastBackupError));
  assert.throws(() => manager.testRestore({}), /offline or unavailable/);
  ok('offline status wins over failed error banner', manager.getStatus().status.state === 'offline');
  manager.updateConfig({ auto: 'off' });
  ok('settings change clears the previous error', manager.getConfig().lastBackupError === null);

  // Failure while target is online → Backup failed label, then recovery.
  const failUserData = path.join(TEST_ROOT, 'mgr-fail-user');
  const failTarget = path.join(TEST_ROOT, 'mgr-fail-target');
  fs.mkdirSync(failUserData, { recursive: true });
  fs.mkdirSync(failTarget, { recursive: true });
  let failDataDir = path.join(TEST_ROOT, 'does-not-exist-yet');
  const failMgr = new BackupManager({
    userDataDir: failUserData, getActiveDataDir: () => failDataDir, now: () => clock,
  });
  failMgr.updateConfig({ targetDir: failTarget });
  await assert.rejects(() => failMgr.create({ trigger: 'manual' }), /Data directory not found|Data directory is not readable/);
  st = failMgr.getStatus();
  ok('online target + failed backup → Backup failed', st.status.state === 'failed' && st.status.label === 'Backup failed');
  // Fix the data dir and succeed: the error clears.
  fs.mkdirSync(path.join(failDataDir, 'recovered'), { recursive: true });
  fs.writeFileSync(path.join(failDataDir, 'recovered', 'items.ndjson'), '{"_id":"1"}\n');
  const okRes = await failMgr.create({ trigger: 'manual' });
  ok('successful retry clears the error and goes ok', okRes.ok === true && failMgr.getConfig().lastBackupError === null &&
    failMgr.getStatus().status.state === 'ok');

  // Interval scheduler.
  const schedUserData = path.join(TEST_ROOT, 'mgr-sched-user');
  const schedTarget = path.join(TEST_ROOT, 'mgr-sched-target');
  const schedData = path.join(TEST_ROOT, 'mgr-sched-data');
  fs.mkdirSync(schedUserData, { recursive: true });
  fs.mkdirSync(schedTarget, { recursive: true });
  fs.mkdirSync(path.join(schedData, 'sdb'), { recursive: true });
  fs.writeFileSync(path.join(schedData, 'sdb', 'c.ndjson'), '{"_id":"1"}\n');
  let schedClock = Date.parse('2026-05-01T00:00:00Z');
  const schedEvents = [];
  const sched = new BackupManager({
    userDataDir: schedUserData, getActiveDataDir: () => schedData, onActivity: (e) => schedEvents.push(e), now: () => schedClock,
  });
  sched.updateConfig({ targetDir: schedTarget, auto: 'interval', intervalMinutes: 5 });
  ok('autoEnabledAt set when auto mode enabled', sched.getConfig().autoEnabledAt === new Date(schedClock).toISOString() &&
    sched.getConfig().configuredAt === new Date(schedClock).toISOString());
  ok('tick before interval is a no-op', (await sched.tick(schedClock + 60000)) === null && sched.listArchives().length === 0);
  ok('tick just before the interval is still a no-op', (await sched.tick(schedClock + 5 * 60000 - 100)) === null);
  schedClock += 6 * 60000; // 6 minutes after enabling auto
  const schedRes = await sched.tick(schedClock);
  ok('tick after interval runs a scheduled backup', schedRes && schedRes.ok === true && schedRes.trigger === 'auto' &&
    sched.listArchives().length === 1 && sched.getStatus().status.state === 'ok');
  ok('scheduled backup emits activity', schedEvents.some((e) => e.op === 'backup' && e.detail.includes('auto')));
  schedClock += 60000;
  ok('tick right after a successful backup is a no-op', (await sched.tick(schedClock)) === null);
  sched.updateConfig({ auto: 'change' });
  schedClock += 10 * 60000;
  ok('tick in change-only mode is a no-op', (await sched.tick(schedClock)) === null);
  sched.updateConfig({ auto: 'off' });
  schedClock += 10 * 60000;
  ok('tick in off mode is a no-op', (await sched.tick(schedClock)) === null);

  // startScheduler timer fires tick.
  sched.updateConfig({ auto: 'interval', intervalMinutes: 1 });
  schedClock += 2 * 3600000; // a new hour bucket, and 1-minute interval is due
  const beforeCount = sched.listArchives().length;
  sched.startScheduler(25);
  await waitUntil(() => sched.listArchives().length > beforeCount, 3000);
  ok('startScheduler runs due backups on its timer', sched.listArchives().length === beforeCount + 1);
  sched.dispose();

  // Change-triggered debounced backup.
  const changeUserData = path.join(TEST_ROOT, 'mgr-change-user');
  const changeTarget = path.join(TEST_ROOT, 'mgr-change-target');
  const changeData = path.join(TEST_ROOT, 'mgr-change-data');
  fs.mkdirSync(changeUserData, { recursive: true });
  fs.mkdirSync(changeTarget, { recursive: true });
  fs.mkdirSync(path.join(changeData, 'cdb'), { recursive: true });
  fs.writeFileSync(path.join(changeData, 'cdb', 'c.ndjson'), '{"_id":"1","v":1}\n');
  let changeClock = Date.parse('2026-06-01T00:00:00Z');
  const changer = new BackupManager({
    userDataDir: changeUserData, getActiveDataDir: () => changeData, now: () => changeClock,
  });
  changer.updateConfig({ targetDir: changeTarget, auto: 'off', changeDelayMinutes: 0 });
  changer.notifyDataChanged();
  await sleep(80);
  ok('notifyDataChanged does nothing when auto is off', changer.listArchives().length === 0);
  changer.updateConfig({ auto: 'change', changeDelayMinutes: 0 });
  changeClock += 3600000; // next hour bucket so retention keeps both versions
  fs.writeFileSync(path.join(changeData, 'cdb', 'c.ndjson'), '{"_id":"1","v":2}\n');
  for (let i = 0; i < 5; i++) {
    changeClock += 50;
    changer.notifyDataChanged();
  }
  await waitUntil(() => changer.listArchives().length === 1, 4000);
  const changeArchive = changer.listArchives()[0];
  ok('change burst results in exactly one backup with trigger "change"', changeArchive.trigger === 'change' &&
    changer.getConfig().lastBackupId === changeArchive.id);
  await sleep(120);
  ok('no duplicate change backup after debounce fires', changer.listArchives().length === 1);
  // After the quiet window, another change triggers another backup.
  changeClock += 3600000;
  changer.notifyDataChanged();
  await waitUntil(() => changer.listArchives().length === 2, 4000);
  ok('a later change triggers another backup', changer.listArchives().length === 2);

  // Validation of a pending delayed timer with changeDelayMinutes > 0.
  changer.updateConfig({ changeDelayMinutes: 0.02 }); // 1.2 s
  changeClock += 3600000;
  const beforeDelayed = changer.listArchives().length;
  changer.notifyDataChanged();
  await sleep(150);
  ok('delayed change backup waits for the quiet period', changer.listArchives().length === beforeDelayed);
  await waitUntil(() => changer.listArchives().length === beforeDelayed + 1, 5000);
  ok('delayed change backup fires after the quiet period', true);
  changer.dispose();
  changer.updateConfig({ auto: 'change' });
  changeClock += 10000;
  changer.notifyDataChanged();
  await sleep(80);
  ok('disposed manager ignores triggers', (await changer.tick(changeClock + 10 * 60000)) === null &&
    changer.listArchives().length === beforeDelayed + 1);

  // Missing data dir for change mode silently does nothing.
  activeData = null;
  manager.notifyDataChanged();
  ok('manager without an active data dir skips triggers', (await manager.tick(clock + 10 * 60000)) === null);
  manager.dispose();
  manager2.dispose();
  failMgr.dispose();
  sched.dispose();
}

/* ================================================================== */
/* 7) Cross-process snapshot lock barrier                               */
/* ================================================================== */

async function testLockBarrier() {
  section('Snapshot lock barrier');
  const lockDir = path.join(TEST_ROOT, 'lock-data');
  fs.mkdirSync(lockDir, { recursive: true });
  const lockPath = lock.snapshotLockPath(lockDir);

  // withSnapshotLock creates/touches/removes the lock even when fn throws.
  let sawLock = false;
  const ret = lock.withSnapshotLock(lockDir, () => {
    sawLock = fs.existsSync(lockPath) && fs.readFileSync(lockPath, 'utf8').startsWith(String(process.pid));
    return 42;
  });
  ok('withSnapshotLock holds the lock during fn and returns its value', ret === 42 && sawLock && !fs.existsSync(lockPath));
  assert.throws(() => lock.withSnapshotLock(lockDir, () => { throw new Error('inside'); }), /inside/);
  ok('withSnapshotLock releases the lock when fn throws', !fs.existsSync(lockPath));

  // Fresh external lock blocks a writer (in-process wait with short timeout).
  fs.writeFileSync(lockPath, 'other-process\n');
  assert.throws(() => lock.waitForNoSnapshotLock(lockDir, { timeoutMs: 60 }), /Timed out waiting for an in-progress backup/);
  ok('waitForNoSnapshotLock times out while a fresh lock is held', true);

  // Stale lock (older than 2 minutes) is ignored immediately.
  const old = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(lockPath, old, old);
  const t0 = Date.now();
  const storage = new FileStorage(lockDir);
  storage.writeDocuments('lockdb', 'items', [{ _id: '1', v: 'stale-ok' }]);
  const staleElapsed = Date.now() - t0;
  ok('stale lock is ignored by writers', staleElapsed < 500 && storage.readDocuments('lockdb', 'items')[0].v === 'stale-ok');
  fs.rmSync(lockPath, { force: true });
  ok('readDocuments does not require the lock after release', lock.withSnapshotLock(lockDir, () => true));

  // Real cross-process barrier: parent holds the lock, child FileStorage write waits.
  fs.writeFileSync(lockPath, 'parent-holds\n');
  const childScript = `
    const { FileStorage } = require(${JSON.stringify(path.join(ROOT, 'electron', 'db', 'storage.cjs'))});
    const s = new FileStorage(process.argv[1]);
    console.log('CHILD_READY');
    const t = Date.now();
    s.writeDocuments('lockdb', 'items', [{ _id: '2', v: 'from-child' }]);
    console.log('CHILD_ELAPSED=' + (Date.now() - t));
  `;
  const child = spawn(process.execPath, ['-e', childScript, lockDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let errOut = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { errOut += d.toString(); });
  const exitPromise = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  await waitUntil(() => out.includes('CHILD_READY'), 8000);
  const releaseAt = Date.now();
  await sleep(400);
  fs.rmSync(lockPath, { force: true }); // release the lock after the child is waiting
  const code = await exitPromise;
  assert.strictEqual(code, 0, `child writer failed: ${errOut}`);
  const elapsed = Number((out.match(/CHILD_ELAPSED=(\d+)/) || [])[1] || 0);
  const heldMs = Date.now() - releaseAt; // >= 400
  ok('another process waits for the backup lock before writing', elapsed >= 300 && elapsed >= heldMs - 80 && elapsed < 5000);
  const docs = new FileStorage(lockDir).readDocuments('lockdb', 'items');
  ok('cross-process write landed intact after the lock', docs.length === 1 && docs[0].v === 'from-child');

  // Same barrier for sidecar writes.
  fs.writeFileSync(lockPath, 'parent-holds\n');
  const sidecarScript = `
    const { FileStorage } = require(${JSON.stringify(path.join(ROOT, 'electron', 'db', 'storage.cjs'))});
    const s = new FileStorage(process.argv[1]);
    console.log('CHILD_READY');
    const t = Date.now();
    s.writeSidecar('lockdb', 'x.ndjson.idx.json', { fields: [] });
    console.log('CHILD_ELAPSED=' + (Date.now() - t));
  `;
  const child2 = spawn(process.execPath, ['-e', sidecarScript, lockDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out2 = '';
  let err2 = '';
  child2.stdout.on('data', (d) => { out2 += d.toString(); });
  child2.stderr.on('data', (d) => { err2 += d.toString(); });
  const exit2 = new Promise((resolve) => child2.on('exit', (code) => resolve(code)));
  await waitUntil(() => out2.includes('CHILD_READY'), 8000);
  const releaseAt2 = Date.now();
  await sleep(400);
  fs.rmSync(lockPath, { force: true });
  assert.strictEqual(await exit2, 0, `sidecar child failed: ${err2}`);
  const elapsed2 = Number((out2.match(/CHILD_ELAPSED=(\d+)/) || [])[1] || 0);
  const heldMs2 = Date.now() - releaseAt2;
  ok('sidecar writes also wait for the backup lock', elapsed2 >= 300 && elapsed2 >= heldMs2 - 80 && elapsed2 < 5000);
}

/* ================================================================== */
/* 8) Restore (all / single db / settings / encrypted)                  */
/* ================================================================== */

async function testRestore() {
  section('Restore + encrypted byte roundtrip');
  const liveTree = walk(dataDir);

  // Full restore into a fresh directory.
  const freshDir = path.join(TEST_ROOT, 'restore-fresh');
  const restored = backup.restoreArchive({ archivePath: mainArchive, dataDir: freshDir });
  ok('full restore reports databases and file count', restored.ok === true && restored.restoredDatabases.length === mainManifest.databases.length &&
    restored.filesRestored === mainManifest.files.length && restored.restoredSettings.length === 0 &&
    restored.warnings.length === 0);
  ok('fresh restore reproduces every database file byte-for-byte', sameTree(walk(freshDir), liveTree));
  ok('restore leaves no staging/aside folders behind', fs.readdirSync(path.dirname(freshDir)).every((n) => !n.startsWith('.pocketdb-restore') && !n.includes('.pocketdb-old')));
  ok('restored data opens in a new PocketEngine', (() => {
    const e = new PocketEngine(freshDir);
    return e.find('alpha', 'users').total === 2 && e.find('beta', 'notes').total === 2;
  })());

  // Single-database restore leaves other databases alone.
  const singleDir = path.join(TEST_ROOT, 'restore-single');
  copyDir(dataDir, singleDir);
  fs.writeFileSync(path.join(singleDir, 'beta', 'notes.ndjson'), '{"_id":"changed"}\n');
  fs.writeFileSync(path.join(singleDir, 'alpha', 'extra.ndjson'), '{"_id":"extra"}\n');
  fs.mkdirSync(path.join(singleDir, 'unrelated-db'), { recursive: true });
  fs.writeFileSync(path.join(singleDir, 'unrelated-db', 'u.ndjson'), '{"_id":"keep"}\n');
  fs.writeFileSync(path.join(singleDir, 'alpha', 'users.ndjson'), '{"_id":"broken"}\n');
  const single = backup.restoreArchive({ archivePath: mainArchive, dataDir: singleDir, db: 'alpha' });
  ok('single-db restore only swaps the requested database', single.restoredDatabases.join(',') === 'alpha' &&
    fs.readFileSync(path.join(singleDir, 'alpha', 'users.ndjson'), 'utf8') === fs.readFileSync(path.join(dataDir, 'alpha', 'users.ndjson'), 'utf8') &&
    !fs.existsSync(path.join(singleDir, 'alpha', 'extra.ndjson')));
  ok('single-db restore leaves other databases/dirs untouched', fs.readFileSync(path.join(singleDir, 'beta', 'notes.ndjson'), 'utf8') === '{"_id":"changed"}\n' &&
    fs.readFileSync(path.join(singleDir, 'unrelated-db', 'u.ndjson'), 'utf8') === '{"_id":"keep"}\n');
  await assert.rejects(async () => backup.restoreArchive({ archivePath: mainArchive, dataDir: singleDir, db: 'no-such-db' }),
    /does not contain a database named/);
  await assert.rejects(async () => backup.restoreArchive({ archivePath: mainArchive, dataDir: singleDir, db: '../alpha' }),
    /Invalid database name/);
  await assert.rejects(async () => backup.restoreArchive({ archivePath: mainArchive, dataDir: singleDir, db: 'alpha', restoreSettings: true }),
    /settings directory is required/);
  ok('invalid restore db/settings args are rejected', true);

  // Restore settings.
  const settingsDir = path.join(TEST_ROOT, 'restore-settings');
  fs.mkdirSync(settingsDir, { recursive: true });
  fs.writeFileSync(path.join(settingsDir, 'pocketdb-saved-queries.json'), '[]');
  fs.writeFileSync(path.join(settingsDir, 'pocketdb-connections.json'), '[]');
  fs.writeFileSync(path.join(settingsDir, 'pocketdb-database-meta.json'), '{}');
  const withSettings = backup.restoreArchive({ archivePath: mainArchive, dataDir: freshDir, settingsDir, restoreSettings: true });
  let settingsMatch = true;
  for (const name of ['pocketdb-saved-queries.json', 'pocketdb-connections.json', 'pocketdb-database-meta.json']) {
    if (!fs.readFileSync(path.join(settingsDir, name)).equals(fs.readFileSync(path.join(userData, name)))) settingsMatch = false;
  }
  ok('restoring settings restores saved queries, connections and metadata', withSettings.restoredSettings.length === 3 && settingsMatch);
  ok('restored settings are valid JSON', (() => {
    try {
      JSON.parse(fs.readFileSync(path.join(settingsDir, 'pocketdb-connections.json'), 'utf8'));
      return true;
    } catch { return false; }
  })());

  // A backup with only one settings file restores only that one.
  const partialTarget = path.join(TEST_ROOT, 'partial-target');
  fs.mkdirSync(partialTarget, { recursive: true });
  const partialSettingsSrc = path.join(TEST_ROOT, 'partial-settings-src');
  fs.mkdirSync(partialSettingsSrc, { recursive: true });
  fs.writeFileSync(path.join(partialSettingsSrc, 'pocketdb-connections.json'), '[{"id":"only"}]');
  const partial = await backup.createBackup({
    dataDir: freshDir, settingsDir: partialSettingsSrc, targetDir: partialTarget, now: Date.parse('2026-03-03T00:00:00Z'),
  });
  const partialSettingsDest = path.join(TEST_ROOT, 'partial-settings-dest');
  fs.mkdirSync(partialSettingsDest, { recursive: true });
  fs.writeFileSync(path.join(partialSettingsDest, 'pocketdb-saved-queries.json'), '[{"id":"untouched"}]');
  const partialRestore = backup.restoreArchive({
    archivePath: partial.path, dataDir: freshDir, settingsDir: partialSettingsDest, restoreSettings: true,
  });
  ok('only settings present in the archive are restored', partialRestore.restoredSettings.join(',') === 'pocketdb-connections.json' &&
    fs.readFileSync(path.join(partialSettingsDest, 'pocketdb-connections.json'), 'utf8') === '[{"id":"only"}]' &&
    fs.readFileSync(path.join(partialSettingsDest, 'pocketdb-saved-queries.json'), 'utf8') === '[{"id":"untouched"}]');

  // Restore an archive where a database exists only (fresh machine without settings dir files).
  const freshSettings = path.join(TEST_ROOT, 'fresh-settings');
  const freshHard = path.join(TEST_ROOT, 'fresh-hard');
  const hard = backup.restoreArchive({ archivePath: mainArchive, dataDir: freshHard, settingsDir: freshSettings, restoreSettings: true });
  ok('fresh-machine restore creates missing settings dir and files', fs.existsSync(path.join(freshSettings, 'pocketdb-connections.json')) &&
    hard.restoredSettings.length === 3 && !fs.existsSync(lock.snapshotLockPath(freshHard)));

  /* ---- encrypted database byte-for-byte roundtrip ---- */
  const encData = path.join(TEST_ROOT, 'enc-data');
  const encTarget = path.join(TEST_ROOT, 'enc-target');
  fs.mkdirSync(encTarget, { recursive: true });
  const enc = new PocketEngine(encData, { passphrase: 'correct horse battery staple' });
  enc.createDatabase('vault');
  enc.createCollection('vault', 'secrets');
  enc.insertMany('vault', 'secrets', [
    { _id: 's1', label: 'door code', value: '1234' },
    { _id: 's2', label: 'launch code', value: '0000' },
  ]);
  enc.createIndex('vault', 'secrets', 'label', { unique: true });
  const rawUsers = fs.readFileSync(path.join(encData, 'vault', 'secrets.ndjson'));
  ok('engine writes PDBENC1-encrypted files', rawUsers.slice(0, 7).toString('ascii') === 'PDBENC1');
  const encRes = await backup.createBackup({
    dataDir: encData, targetDir: encTarget, appVersion: '1.4.0', now: Date.parse('2026-03-04T00:00:00Z'),
  });
  ok('encrypted backup is flagged in result and manifest', encRes.encrypted === true);
  const encEntries = zip.readZipFile(encRes.path);
  const encManifest = JSON.parse(encEntries.get('manifest.json').toString('utf8'));
  ok('manifest flags encrypted databases', encManifest.encrypted === true &&
    encManifest.databases.find((d) => d.name === 'vault').encrypted === true &&
    encManifest.databases.every((d) => d.documents === 0));
  ok('encrypted bytes are stored unchanged in the archive', encEntries.get('data/vault/secrets.ndjson').equals(rawUsers));
  const encVerified = backup.verifyArchive(encRes.path, { extract: true });
  ok('encrypted archive verifies with byte checks + throw-away read-back', encVerified.ok === true && encVerified.encrypted === true &&
    encVerified.encryptedFiles > 0 && encVerified.extracted === true && encVerified.filesChecked === encManifest.totals.files);
  const encRestoreDir = path.join(TEST_ROOT, 'enc-restore');
  backup.restoreArchive({ archivePath: encRes.path, dataDir: encRestoreDir });
  ok('restored encrypted files are byte-identical', walk(encRestoreDir)['vault/secrets.ndjson'] === sha256(rawUsers) &&
    walk(encRestoreDir)['vault/secrets.ndjson.idx.json'] === walk(encData)['vault/secrets.ndjson.idx.json']);
  const encRestored = new PocketEngine(encRestoreDir, { passphrase: 'correct horse battery staple' });
  const secrets = encRestored.find('vault', 'secrets').documents;
  ok('restored encrypted database decrypts with the passphrase', secrets.length === 2 && secrets.some((d) => d.value === '1234'));
  assert.throws(() => new PocketEngine(encRestoreDir, { passphrase: 'wrong passphrase' }).find('vault', 'secrets'),
    /Wrong passphrase/);
  ok('restored encrypted database rejects a wrong passphrase', true);
}

/* ================================================================== */
/* 9) Recovery CLI                                                      */
/* ================================================================== */

async function testCli() {
  section('Recovery CLI');
  const info = runCli(['info', mainArchive, '--json']);
  assert.strictEqual(info.status, 0, info.stderr);
  const infoJson = JSON.parse(info.stdout);
  ok('cli info --json reports the manifest', infoJson.manifest.id === mainManifest.id && infoJson.manifest.totals.files === mainManifest.totals.files);
  const infoText = runCli(['info', mainArchive]);
  ok('cli info prints a human summary', infoText.status === 0 && infoText.stdout.includes(`PocketDB backup ${mainManifest.id}`) &&
    infoText.stdout.includes('settings:') && infoText.stdout.includes('db alpha'));

  const ver = runCli(['verify', mainArchive, '--json']);
  assert.strictEqual(ver.status, 0, ver.stderr);
  const verJson = JSON.parse(ver.stdout);
  ok('cli verify --json passes with extraction', verJson.ok === true && verJson.extracted === true &&
    verJson.filesChecked === mainManifest.totals.files);
  const verText = runCli(['verify', mainArchive]);
  ok('cli verify prints VERIFIED summary', verText.status === 0 && verText.stdout.includes(`VERIFIED ${mainManifest.id}`) &&
    verText.stdout.includes('throw-away extraction + read-back passed'));
  const noExtract = runCli(['verify', mainArchive, '--no-extract', '--json']);
  ok('cli verify --no-extract skips extraction', noExtract.status === 0 && JSON.parse(noExtract.stdout).extracted === false);

  const garbage = path.join(TEST_ROOT, 'garbage.zip');
  const badVer = runCli(['verify', garbage]);
  ok('cli verify fails with non-zero exit on a bad archive', badVer.status === 1 && /Error:/.test(badVer.stderr));
  const badInfo = runCli(['info', path.join(TEST_ROOT, 'missing.zip')]);
  ok('cli info fails on a missing archive', badInfo.status === 1 && /not found/i.test(badInfo.stderr));
  const unknown = runCli(['frobnicate']);
  ok('cli unknown command exits 2', unknown.status === 2 && /Unknown command/.test(unknown.stderr));
  const help = runCli(['--help']);
  ok('cli --help prints usage', help.status === 0 && help.stdout.includes('backup-cli restore') && help.stdout.includes('--restore-settings'));

  const cliRestoreDir = path.join(TEST_ROOT, 'cli-restore');
  const cliRestore = runCli(['restore', mainArchive, '--data', cliRestoreDir, '--json']);
  assert.strictEqual(cliRestore.status, 0, cliRestore.stderr);
  const cliRestoreJson = JSON.parse(cliRestore.stdout);
  ok('cli restore --data restores all databases', cliRestoreJson.ok === true &&
    cliRestoreJson.restoredDatabases.length === mainManifest.databases.length &&
    sameDir(cliRestoreDir, dataDir));

  const cliSingleDir = path.join(TEST_ROOT, 'cli-restore-single');
  const cliSingle = runCli(['restore', mainArchive, '--data', cliSingleDir, '--db', 'beta', '--json']);
  assert.strictEqual(cliSingle.status, 0, cliSingle.stderr);
  ok('cli restore --db restores one database', JSON.parse(cliSingle.stdout).restoredDatabases.join(',') === 'beta' &&
    fs.existsSync(path.join(cliSingleDir, 'beta', 'notes.ndjson')) && !fs.existsSync(path.join(cliSingleDir, 'alpha')));
  const cliMissingDb = runCli(['restore', mainArchive, '--data', cliSingleDir, '--db', 'nope']);
  ok('cli restore rejects a db missing from the archive', cliMissingDb.status === 1 && /does not contain a database/.test(cliMissingDb.stderr));
  const cliNoTarget = runCli(['restore', mainArchive]);
  ok('cli restore without --data/--fresh fails', cliNoTarget.status === 1 && /--data <dir> or --fresh/.test(cliNoTarget.stderr));

  // Fresh-machine flow with --fresh and default user-data redirected by env.
  const cliUserData = path.join(TEST_ROOT, 'cli-user-data');
  fs.mkdirSync(cliUserData, { recursive: true });
  fs.writeFileSync(path.join(cliUserData, 'pocketdb-saved-queries.json'), '[{"id":"old"}]');
  const env = { POCKETDB_USER_DATA_DIR: cliUserData };
  const fresh = runCli(['restore', mainArchive, '--fresh', '--restore-settings', '--json'], env);
  assert.strictEqual(fresh.status, 0, fresh.stderr);
  const freshJson = JSON.parse(fresh.stdout);
  ok('cli restore --fresh targets <userData>/pocketdb-data', path.resolve(freshJson.dataDir) === path.resolve(cliUserData, 'pocketdb-data') &&
    sameDir(path.join(cliUserData, 'pocketdb-data'), dataDir));
  ok('cli restore --fresh --restore-settings restores settings', freshJson.restoredSettings.length === 3 &&
    fs.readFileSync(path.join(cliUserData, 'pocketdb-saved-queries.json'), 'utf8').includes('Active users'));
  const freshText = runCli(['restore', mainArchive, '--data', path.join(TEST_ROOT, 'cli-restore-text'), '--settings', path.join(TEST_ROOT, 'cli-settings-text')]);
  ok('cli restore with --settings prints restored summary and implies restore-settings', freshText.status === 0 &&
    freshText.stdout.includes('RESTORED backup') && freshText.stdout.includes('settings    pocketdb-'));
  // --data + --fresh together rejected; CLI restore with --data overwriting existing data is safe.
  const both = runCli(['restore', mainArchive, '--fresh', '--data', cliRestoreDir]);
  ok('cli restore rejects --fresh with --data', both.status === 1 && /either --data/.test(both.stderr));

  // list command.
  const listJson = runCli(['list', targetDir, '--json']);
  assert.strictEqual(listJson.status, 0, listJson.stderr);
  const listed = JSON.parse(listJson.stdout);
  ok('cli list --json lists managed archives', Array.isArray(listed) && listed.length >= 1 &&
    listed.some((a) => a.fileName === path.basename(mainArchive)));
  const listText = runCli(['list', targetDir]);
  ok('cli list prints human summary', listText.status === 0 && listText.stdout.includes(path.basename(mainArchive)) &&
    listText.stdout.includes('PocketDB backup archive(s) in'));
  const listOffline = runCli(['list', path.join(TEST_ROOT, 'no-such-target')]);
  ok('cli list fails on an offline folder', listOffline.status === 1 && /offline or unavailable/.test(listOffline.stderr));
  const noTarget = runCli(['list'], { POCKETDB_USER_DATA_DIR: path.join(TEST_ROOT, 'empty-user-data') });
  ok('cli list without folder/config explains itself', noTarget.status === 1 && /no backup target is configured/i.test(noTarget.stderr));

  // Config-based listing (mirrors the desktop app).
  const appUserData = path.join(TEST_ROOT, 'cli-app-user');
  fs.mkdirSync(appUserData, { recursive: true });
  fs.writeFileSync(path.join(appUserData, 'pocketdb-backup-config.json'), JSON.stringify({ targetDir }));
  const listFromCfg = runCli(['list', '--json'], { POCKETDB_USER_DATA_DIR: appUserData });
  ok('cli list without a folder uses the configured target', listFromCfg.status === 0 &&
    JSON.parse(listFromCfg.stdout).some((a) => a.fileName === path.basename(mainArchive)));

  // parseArgs export + encrypted archive verification via CLI.
  const { parseArgs } = require('../electron/db/backup-cli.cjs');
  const parsed = parseArgs(['restore', 'a.zip', '--data', 'out dir', '--restore-settings', '--db=alpha']);
  ok('cli parseArgs handles flags, values and positional args', parsed.positional.join(',') === 'restore,a.zip' &&
    parsed.flags.data === 'out dir' && parsed.flags['restore-settings'] === true && parsed.flags.db === 'alpha');
  const encTarget = path.join(TEST_ROOT, 'enc-target');
  const encArchive = fs.readdirSync(encTarget).find((n) => backup.ARCHIVE_RE.test(n));
  const encCli = runCli(['verify', path.join(encTarget, encArchive), '--json']);
  ok('cli verifies encrypted archives too', encCli.status === 0 && JSON.parse(encCli.stdout).encrypted === true);
}

/* ================================================================== */
/* Run                                                                  */
/* ================================================================== */

(async () => {
  try {
    await testZip();
    await testCreateBackup();
    await testTamperDetection();
    await testPathGuards();
    await testRetention();
    testComputeStatus();
    await testManager();
    await testLockBarrier();
    await testRestore();
    await testCli();
    console.log(`\n${passed} backup checks passed.`);
    try { fs.rmSync(TEST_ROOT, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
    process.exit(0);
  } catch (err) {
    console.error('\nBACKUP TEST FAILED:', err && err.stack ? err.stack : err);
    try { fs.rmSync(TEST_ROOT, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
    process.exit(1);
  }
})();
