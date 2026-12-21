/**
 * PocketDB — Cross-process snapshot / backup pause lock.
 *
 * Off-drive archives must capture a collection and all of its sidecars from
 * the same logical moment. The backup writer takes this lock for the short
 * synchronous read of the data directory, and FileStorage waits for the lock
 * to clear before it starts a write (from this process or any other PocketDB
 * process sharing the directory: studio, HTTP bridge, CLI scripts).
 *
 * The lock lives at `<dataDir>/.pocketdb-backup.lock` (hidden dot-file, never
 * treated as a database or captured into archives). Stale locks left by a
 * crashed process are ignored / removed after SNAPSHOT_LOCK_STALE_MS.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SNAPSHOT_LOCK_NAME = '.pocketdb-backup.lock';
const SNAPSHOT_LOCK_STALE_MS = 2 * 60 * 1000;
const SNAPSHOT_LOCK_WAIT_MS = 30 * 1000;
const SNAPSHOT_LOCK_POLL_MS = 10;

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* thread not blockable — polling loop still runs */
  }
}

function snapshotLockPath(dataDir) {
  return path.join(dataDir, SNAPSHOT_LOCK_NAME);
}

function ageOf(lockPath) {
  try {
    return Date.now() - fs.statSync(lockPath).mtimeMs;
  } catch {
    return null;
  }
}

/** Refresh the mtime so long captures are not mistaken for a crashed one. */
function touchSnapshotLock(dataDir) {
  try {
    const now = new Date();
    fs.utimesSync(snapshotLockPath(dataDir), now, now);
  } catch {
    /* no lock held (direct capture in tests) — best effort */
  }
}

/**
 * Wait (up to SNAPSHOT_LOCK_WAIT_MS) for any active backup capture to finish.
 * Called by FileStorage before a write starts so the capture reads an
 * internally consistent snapshot of collections + sidecars.
 */
function waitForNoSnapshotLock(dataDir, { timeoutMs = SNAPSHOT_LOCK_WAIT_MS } = {}) {
  const lockPath = snapshotLockPath(dataDir);
  if (!fs.existsSync(lockPath)) return;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const age = ageOf(lockPath);
    if (age == null) return; // vanished
    if (age > SNAPSHOT_LOCK_STALE_MS) return; // stale lock from a crash
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for an in-progress backup to finish reading the data directory.');
    }
    sleepSync(SNAPSHOT_LOCK_POLL_MS);
  }
}

/**
 * Hold the backup pause lock around fn() synchronously. Not re-entrant.
 */
function withSnapshotLock(dataDir, fn) {
  fs.mkdirSync(dataDir, { recursive: true });
  const lockPath = snapshotLockPath(dataDir);
  const deadline = Date.now() + 5000;
  let fd;
  for (;;) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const age = ageOf(lockPath);
      if (age == null) continue; // vanished — retry immediately
      if (age > SNAPSHOT_LOCK_STALE_MS) {
        try {
          fs.rmSync(lockPath, { force: true });
        } catch {
          /* raced with the owner or another waiter */
        }
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error('Timed out waiting for another backup to finish.');
      }
      sleepSync(25);
    }
  }
  try {
    try {
      fs.writeFileSync(fd, `${process.pid} ${new Date().toISOString()}\n`);
    } catch {
      /* best effort diagnostics */
    }
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* already closed */
    }
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      /* best effort */
    }
  }
}

module.exports = {
  SNAPSHOT_LOCK_NAME,
  SNAPSHOT_LOCK_STALE_MS,
  SNAPSHOT_LOCK_WAIT_MS,
  snapshotLockPath,
  touchSnapshotLock,
  waitForNoSnapshotLock,
  withSnapshotLock,
};
