#!/usr/bin/env node
/**
 * PocketDB — backup verification & recovery CLI.
 *
 * Shares the exact archive format, manifest checksum checks and atomic
 * restore implementation with the desktop app (./backup.cjs) so a backup can
 * be inspected, tested or restored on a fresh machine with nothing but Node:
 *
 *   node backup-cli.cjs info <archive.zip>
 *   node backup-cli.cjs verify <archive.zip>
 *   node backup-cli.cjs restore <archive.zip> --data <freshDir> [--restore-settings]
 *   node backup-cli.cjs restore <archive.zip> --fresh --restore-settings
 *   node backup-cli.cjs list [backupDir]
 *
 * Inside an installed PocketDB this file lives at
 *   <PocketDB>/resources/mcp/db/backup-cli.cjs
 * On a fresh machine, copy one PocketDB-backup-*.zip and this folder's files
 * (or install PocketDB) and run the commands above.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  verifyArchive,
  inspectArchive,
  restoreArchive,
  listManagedArchives,
  formatBytes,
  relativeAgo,
} = require('./backup.cjs');

const HELP = `PocketDB backup CLI

Usage:
  backup-cli info <archive.zip> [--json]
      Show the manifest summary of a PocketDB backup archive.

  backup-cli verify <archive.zip> [--no-extract] [--json]
      Verify ZIP CRCs, manifest sizes/SHA-256 checksums and JSON/NDJSON
      semantics, then extract every file to a throw-away temp folder and
      re-hash it (Test restore). The live data directory is never touched.

  backup-cli restore <archive.zip> --data <dir> [options]
  backup-cli restore <archive.zip> --fresh [options]
      Restore databases from a verified archive. Files are staged and checked
      first; live database folders are swapped under the snapshot lock with
      automatic rollback on failure.

      --data <dir>          target data directory (created if missing)
      --fresh               use the default desktop data directory
                            (<userData>/pocketdb-data)
      --db <name>           restore only this database (default: all)
      --restore-settings    also restore saved queries, connections and
                            database metadata (colors / favorites)
      --settings <dir>      user-data folder holding pocketdb-*.json settings
                            (implies --restore-settings; defaults to the
                            PocketDB user-data folder, or $POCKETDB_USER_DATA_DIR)

  backup-cli list [backupDir] [--json]
      List managed PocketDB-backup-*.zip archives newest-first. Without a
      folder, uses the target configured in the desktop app.

Options:
  -h, --help     show this help
  --json         print machine-readable JSON where supported
  --no-extract   verify only (skip the throw-away extraction/read-back test)
`;

function defaultUserDataDir() {
  if (process.env.POCKETDB_USER_DATA_DIR) return path.resolve(process.env.POCKETDB_USER_DATA_DIR);
  const home = os.homedir();
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'PocketDB');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'PocketDB');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'PocketDB');
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h') {
      flags.help = true;
    } else if (arg === '-j') {
      flags.json = true;
    } else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function flagOn(value) {
  if (value === undefined || value === false || value === null) return false;
  if (value === true) return true;
  return !/^(0|false|no|off)$/i.test(String(value));
}

function requireArchive(positional) {
  const archive = positional[0];
  if (!archive) throw new Error('Missing <archive.zip> argument. Run with --help for usage.');
  const resolved = path.resolve(archive);
  if (!fs.existsSync(resolved)) throw new Error(`Backup archive not found: ${resolved}`);
  return resolved;
}

function printManifest(manifest, archivePath, size) {
  console.log(`PocketDB backup ${manifest.id}`);
  console.log(`  archive   ${archivePath}`);
  if (size != null) console.log(`  size      ${formatBytes(size)} (${size} bytes)`);
  console.log(`  created   ${manifest.createdAt}`);
  console.log(`  trigger   ${manifest.trigger || 'manual'}`);
  console.log(`  version   PocketDB ${manifest.appVersion || '?'} · ${manifest.platform || '?'}`);
  console.log(`  encrypted ${manifest.encrypted ? 'yes (PDBENC1 files kept encrypted)' : 'no'}`);
  const t = manifest.totals || {};
  console.log(`  contents  ${manifest.databases.length} database(s) · ${t.collections ?? '?'} collection(s) · ${t.documents ?? '?'} document(s)`);
  console.log(`            ${manifest.files.length} data file(s) · ${manifest.settings.length} settings file(s)`);
  const dbs = manifest.databases.map((d) => (typeof d === 'string' ? { name: d } : d));
  for (const db of dbs) {
    const extra = db.collections != null
      ? ` · ${db.collections} collection(s) · ${db.documents ?? 0} document(s)${db.encrypted ? ' · encrypted' : ''}`
      : '';
    console.log(`    db ${db.name}${extra}`);
  }
  if (manifest.settings.length > 0) {
    console.log(`    settings: ${manifest.settings.map((s) => s.name).join(', ')}`);
  }
}

function cmdInfo(positional, flags) {
  const archivePath = requireArchive(positional);
  const { manifest, size } = inspectArchive(archivePath);
  if (flags.json) {
    console.log(JSON.stringify({ archivePath, size, manifest }, null, 2));
    return 0;
  }
  printManifest(manifest, archivePath, size);
  return 0;
}

function cmdVerify(positional, flags) {
  const archivePath = requireArchive(positional);
  const result = verifyArchive(archivePath, { extract: !flagOn(flags['no-extract']) });
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  console.log(`VERIFIED ${result.id}`);
  console.log(`  archive    ${archivePath}`);
  console.log(`  created    ${result.createdAt} (${relativeAgo(Date.now() - Date.parse(result.createdAt))})`);
  console.log(`  files      ${result.filesChecked} checked (${result.dataFiles} data · ${result.settingsFiles} settings)`);
  console.log(`  bytes      ${formatBytes(result.bytesVerified)} verified`);
  console.log(`  documents  ${result.documents} (readable NDJSON)`);
  console.log(`  databases  ${result.databases.map((d) => (typeof d === 'string' ? d : d.name)).join(', ') || '(none)'}`);
  if (result.encrypted) console.log(`  encrypted  ${result.encryptedFiles} file(s) kept encrypted (byte-verified)`);
  console.log(`  restore    ${result.extracted ? 'throw-away extraction + read-back passed' : 'skipped (--no-extract)'}`);
  if (result.warnings.length > 0) {
    console.log(`  warnings   ${result.warnings.length}`);
    for (const w of result.warnings) console.log(`    - ${w}`);
  } else {
    console.log('  warnings   none');
  }
  console.log(`  duration   ${result.durationMs} ms`);
  return 0;
}

function cmdList(positional, flags) {
  let targetDir = positional[0];
  if (!targetDir) {
    const cfgFile = path.join(defaultUserDataDir(), 'pocketdb-backup-config.json');
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      targetDir = cfg.targetDir;
    } catch {
      /* no config yet */
    }
    if (!targetDir) {
      throw new Error('No backup folder given and no backup target is configured. Run with --help for usage.');
    }
  }
  const resolved = path.resolve(targetDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Backup folder is offline or unavailable: ${resolved}`);
  }
  const archives = listManagedArchives(resolved);
  if (flags.json) {
    console.log(JSON.stringify(archives, null, 2));
    return 0;
  }
  console.log(`${archives.length} PocketDB backup archive(s) in ${resolved}`);
  for (const a of archives) {
    console.log(
      `  ${a.fileName}  ${relativeAgo(Date.now() - Date.parse(a.createdAt))}  ` +
        `${formatBytes(a.size)}  ${a.databaseCount} db  ${a.totals?.files ?? '?'} file(s)` +
        `  ${a.trigger}${a.encrypted ? '  encrypted' : ''}`
    );
  }
  return 0;
}

function cmdRestore(positional, flags) {
  const archivePath = requireArchive(positional);
  const defaultUserData = defaultUserDataDir();
  const fresh = flagOn(flags.fresh);
  const dataFlag = typeof flags.data === 'string' ? flags.data : null;
  if (fresh && dataFlag) throw new Error('Use either --data <dir> or --fresh, not both.');
  const dataDir = fresh
    ? path.join(defaultUserData, 'pocketdb-data')
    : dataFlag
      ? path.resolve(dataFlag)
      : null;
  if (!dataDir) throw new Error('Restore needs a target data directory: pass --data <dir> or --fresh.');

  const settingsFlag = typeof flags.settings === 'string' ? flags.settings : null;
  const restoreSettings = flagOn(flags['restore-settings']) || Boolean(settingsFlag);
  const settingsDir = restoreSettings ? path.resolve(settingsFlag || defaultUserData) : null;
  const db = typeof flags.db === 'string' && flags.db.trim() ? flags.db.trim() : null;

  const result = restoreArchive({
    archivePath,
    dataDir,
    settingsDir,
    db,
    restoreSettings,
  });

  if (flags.json) {
    console.log(JSON.stringify({ ...result, dataDir, settingsDir }, null, 2));
    return 0;
  }
  console.log(`RESTORED backup ${result.archiveId} (created ${result.createdAt})`);
  console.log(`  data dir    ${dataDir}`);
  console.log(`  databases   ${result.restoredDatabases.join(', ') || '(none)'}`);
  console.log(`  files       ${result.filesRestored} data file(s) staged, verified and swapped in`);
  if (restoreSettings) {
    console.log(`  settings    ${result.restoredSettings.join(', ') || '(none in archive)'} → ${settingsDir}`);
  } else {
    console.log('  settings    kept as-is (pass --restore-settings to restore app settings)');
  }
  if (result.warnings.length > 0) {
    console.log(`  warnings    ${result.warnings.length}`);
    for (const w of result.warnings) console.log(`    - ${w}`);
  }
  return 0;
}

function main(argv) {
  const { positional, flags } = parseArgs(argv);
  const command = positional.shift();
  if (!command || flags.help || command === 'help') {
    console.log(HELP);
    return 0;
  }
  switch (command) {
    case 'info':
      return cmdInfo(positional, flags);
    case 'verify':
      return cmdVerify(positional, flags);
    case 'list':
      return cmdList(positional, flags);
    case 'restore':
      return cmdRestore(positional, flags);
    default:
      console.error(`Unknown command "${command}". Run with --help for usage.`);
      return 2;
  }
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  }
}

module.exports = { main, parseArgs, defaultUserDataDir };
