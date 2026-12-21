/**
 * PocketDB — Minimal, dependency-free ZIP writer/reader.
 *
 * Backups are single `.zip` archives with deflate-compressed entries. This
 * module implements just enough of the ZIP format (PKWARE APPNOTE, classic
 * 32-bit layout, no zip64 / encryption) to create and verify those archives
 * offline, in Node and in Electron's main process, without adding a runtime
 * dependency.
 *
 * Writer: buildZip(entries) -> Buffer, writeZipFile(file, entries) -> stats.
 * Reader: readZip(buffer|file), readZipEntry(buffer|file, name), all entries
 *         are CRC32-checked and size-checked before being returned.
 */
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const zlib = require('zlib');
const { promisify } = require('util');

const deflateRawAsync = promisify(zlib.deflateRaw);

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const DOS_EPOCH_YEAR = 1980;
const U32_MAX = 0xffffffff;
const U16_MAX = 0xffff;

/* ------------------------------- CRC32 -------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/* ---------------------------- helpers --------------------------------- */

function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.min(2107, Math.max(DOS_EPOCH_YEAR, d.getUTCFullYear()));
  const time =
    ((d.getUTCHours() & 0x1f) << 11) |
    ((d.getUTCMinutes() & 0x3f) << 5) |
    ((d.getUTCSeconds() >> 1) & 0x1f);
  const day =
    (((year - DOS_EPOCH_YEAR) & 0x7f) << 9) |
    (((d.getUTCMonth() + 1) & 0x0f) << 5) |
    (d.getUTCDate() & 0x1f);
  return { time, date: day };
}

function assertZipName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 1024) {
    throw new Error('ZIP entry name must be a non-empty string (max 1024 chars).');
  }
  if (name.includes('\0') || name.includes('\\') || name.startsWith('/')) {
    throw new Error(`Unsafe ZIP entry name: "${name}"`);
  }
  const parts = name.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..' || /^[A-Za-z]:/.test(p))) {
    throw new Error(`Unsafe ZIP entry name: "${name}"`);
  }
  return name;
}

function normalizeEntries(entries) {
  if (!Array.isArray(entries)) throw new Error('ZIP entries must be an array.');
  const seen = new Set();
  return entries.map((entry) => {
    const name = assertZipName(entry && entry.name);
    if (seen.has(name)) throw new Error(`Duplicate ZIP entry: "${name}"`);
    seen.add(name);
    const raw = entry.data == null ? Buffer.alloc(0) : entry.data;
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    return { name, data, mtime: entry.mtime instanceof Date ? entry.mtime : new Date() };
  });
}

function localHeader(meta) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(SIG_LOCAL, 0);
  header.writeUInt16LE(20, 4); // version needed to extract (2.0)
  header.writeUInt16LE(FLAG_UTF8, 6);
  header.writeUInt16LE(meta.method, 8);
  header.writeUInt16LE(meta.time, 10);
  header.writeUInt16LE(meta.date, 12);
  header.writeUInt32LE(meta.crc, 14);
  header.writeUInt32LE(meta.compSize, 18);
  header.writeUInt32LE(meta.size, 22);
  header.writeUInt16LE(meta.nameBuf.length, 26);
  header.writeUInt16LE(0, 28); // extra length
  return header;
}

function centralHeader(meta) {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(SIG_CENTRAL, 0);
  header.writeUInt16LE(20, 4); // version made by
  header.writeUInt16LE(20, 6); // version needed
  header.writeUInt16LE(FLAG_UTF8, 8);
  header.writeUInt16LE(meta.method, 10);
  header.writeUInt16LE(meta.time, 12);
  header.writeUInt16LE(meta.date, 14);
  header.writeUInt32LE(meta.crc, 16);
  header.writeUInt32LE(meta.compSize, 20);
  header.writeUInt32LE(meta.size, 24);
  header.writeUInt16LE(meta.nameBuf.length, 28);
  header.writeUInt16LE(0, 30); // extra length
  header.writeUInt16LE(0, 32); // comment length
  header.writeUInt16LE(0, 34); // disk number start
  header.writeUInt16LE(0, 36); // internal attributes
  header.writeUInt32LE(0, 38); // external attributes
  header.writeUInt32LE(meta.offset, 42);
  return header;
}

function eocdRecord(count, cdSize, cdOffset) {
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4); // this disk
  eocd.writeUInt16LE(0, 6); // cd start disk
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20); // comment length
  return eocd;
}

/* ------------------------------- writer ------------------------------- */

/** Prepare a compressed entry from a raw entry (sync, used by buildZip). */
function prepareEntry(entry) {
  const data = entry.data;
  const { time, date } = dosDateTime(entry.mtime);
  const crc = crc32(data);
  let method = METHOD_STORE;
  let payload = data;
  if (data.length > 0) {
    const deflated = zlib.deflateRawSync(data);
    if (deflated.length < data.length) {
      method = METHOD_DEFLATE;
      payload = deflated;
    }
  }
  if (data.length > U32_MAX || payload.length > U32_MAX) {
    throw new Error(`ZIP entry "${entry.name}" is too large for a non-zip64 archive.`);
  }
  return {
    name: entry.name,
    nameBuf: Buffer.from(entry.name, 'utf8'),
    method,
    time,
    date,
    crc,
    size: data.length,
    compSize: payload.length,
    data: payload,
    offset: 0,
  };
}

async function prepareEntryAsync(entry) {
  const data = entry.data;
  const { time, date } = dosDateTime(entry.mtime);
  const crc = crc32(data);
  let method = METHOD_STORE;
  let payload = data;
  if (data.length > 0) {
    const deflated = await deflateRawAsync(data);
    if (deflated.length < data.length) {
      method = METHOD_DEFLATE;
      payload = deflated;
    }
  }
  if (data.length > U32_MAX || payload.length > U32_MAX) {
    throw new Error(`ZIP entry "${entry.name}" is too large for a non-zip64 archive.`);
  }
  return {
    name: entry.name,
    nameBuf: Buffer.from(entry.name, 'utf8'),
    method,
    time,
    date,
    crc,
    size: data.length,
    compSize: payload.length,
    data: payload,
    offset: 0,
  };
}

function layoutZip(prepared) {
  if (prepared.length > 0xffff) {
    throw new Error('Too many files for a non-zip64 archive (max 65535).');
  }
  let offset = 0;
  const parts = [];
  for (const meta of prepared) {
    meta.offset = offset;
    const header = localHeader(meta);
    parts.push(header, meta.nameBuf, meta.data);
    offset += header.length + meta.nameBuf.length + meta.data.length;
    if (offset > U32_MAX) {
      throw new Error('Archive is too large for a non-zip64 ZIP (max 4 GB).');
    }
  }
  const cdOffset = offset;
  const centralParts = [];
  let cdSize = 0;
  for (const meta of prepared) {
    const header = centralHeader(meta);
    centralParts.push(header, meta.nameBuf);
    cdSize += header.length + meta.nameBuf.length;
  }
  const eocd = eocdRecord(prepared.length, cdSize, cdOffset);
  return { parts, centralParts, eocd };
}

/** Build a complete ZIP archive synchronously. */
function buildZip(entries) {
  const normalized = normalizeEntries(entries);
  const prepared = normalized.map(prepareEntry);
  const { parts, centralParts, eocd } = layoutZip(prepared);
  return Buffer.concat([...parts, ...centralParts, eocd]);
}

async function writeAll(fh, buf) {
  let written = 0;
  while (written < buf.length) {
    const { bytesWritten } = await fh.write(buf, written, buf.length - written);
    if (!bytesWritten) throw new Error('Short write while creating ZIP archive.');
    written += bytesWritten;
  }
}

/**
 * Write a ZIP archive to disk asynchronously (compression off the main
 * thread), flushing the file with fsync before closing. Returns file stats.
 */
async function writeZipFile(filePath, entries) {
  const normalized = normalizeEntries(entries);
  const prepared = [];
  for (const entry of normalized) {
    prepared.push(await prepareEntryAsync(entry));
  }
  const { parts, centralParts, eocd } = layoutZip(prepared);
  const fh = await fsp.open(filePath, 'w');
  try {
    for (const part of parts) await writeAll(fh, part);
    for (const part of centralParts) await writeAll(fh, part);
    await writeAll(fh, eocd);
    await fh.sync();
  } finally {
    await fh.close();
  }
  const stat = await fsp.stat(filePath);
  return { path: filePath, size: stat.size, entries: prepared.length };
}

/* ------------------------------- reader ------------------------------- */

function findEocd(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('Not a valid ZIP archive (file is too small).');
  }
  const minPos = Math.max(0, buf.length - 22 - 0xffff);
  for (let pos = buf.length - 22; pos >= minPos; pos--) {
    if (buf.readUInt32LE(pos) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) return pos;
    }
  }
  throw new Error('Not a valid ZIP archive (end-of-central-directory record not found).');
}

/**
 * Parse the central directory into entry metadata. Does not decompress.
 * @returns {Array<{name, method, flags, crc, compSize, size, localOffset, time, date}>}
 */
function listZipEntries(buf) {
  const eocdPos = findEocd(buf);
  const disk = buf.readUInt16LE(eocdPos + 4);
  const cdDisk = buf.readUInt16LE(eocdPos + 6);
  const countDisk = buf.readUInt16LE(eocdPos + 8);
  const count = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  if (disk !== 0 || cdDisk !== 0 || countDisk !== count) {
    throw new Error('Multi-disk ZIP archives are not supported.');
  }
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported.');
  }
  if (cdOffset + cdSize > eocdPos) {
    throw new Error('Corrupt ZIP archive (central directory out of bounds).');
  }
  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > cdOffset + cdSize || buf.readUInt32LE(pos) !== SIG_CENTRAL) {
      throw new Error('Corrupt ZIP archive (bad central directory header).');
    }
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const time = buf.readUInt16LE(pos + 12);
    const date = buf.readUInt16LE(pos + 14);
    const crc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const size = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const diskStart = buf.readUInt16LE(pos + 34);
    const localOffset = buf.readUInt32LE(pos + 42);
    if (compSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('ZIP64 archives are not supported.');
    }
    if (flags & 0x0001) throw new Error('Encrypted ZIP entries are not supported.');
    if (diskStart !== 0) throw new Error('Multi-disk ZIP archives are not supported.');
    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error('Corrupt ZIP archive (central directory entry truncated).');
    }
    const name = buf.slice(nameStart, nameEnd).toString(flags & FLAG_UTF8 ? 'utf8' : 'latin1');
    entries.push({ name, flags, method, crc, compSize, size, localOffset, time, date });
    pos = nameEnd + extraLen + commentLen;
  }
  return entries;
}

/** Decompress + CRC-check one entry from a parsed ZIP buffer. */
function extractEntry(buf, meta) {
  const off = meta.localOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== SIG_LOCAL) {
    throw new Error(`Corrupt ZIP archive (bad local header for "${meta.name}").`);
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + meta.compSize;
  if (dataEnd > buf.length) {
    throw new Error(`Corrupt ZIP archive (entry "${meta.name}" is truncated).`);
  }
  const payload = buf.slice(dataStart, dataEnd);
  let data;
  if (meta.method === METHOD_STORE) {
    data = Buffer.from(payload);
  } else if (meta.method === METHOD_DEFLATE) {
    try {
      data = zlib.inflateRawSync(payload);
    } catch (err) {
      throw new Error(`Corrupt ZIP archive (cannot inflate "${meta.name}"): ${err.message}`);
    }
  } else {
    throw new Error(`Unsupported ZIP compression method ${meta.method} for "${meta.name}".`);
  }
  if (data.length !== meta.size) {
    throw new Error(`Corrupt ZIP archive (size mismatch for "${meta.name}").`);
  }
  if (crc32(data) !== meta.crc) {
    throw new Error(`Corrupt ZIP archive (CRC32 mismatch for "${meta.name}").`);
  }
  return data;
}

/** Extract every entry (validating CRC + size) into a Map<name, Buffer>. */
function readZip(buf) {
  const entries = listZipEntries(buf);
  const out = new Map();
  for (const meta of entries) {
    if (out.has(meta.name)) throw new Error(`Corrupt ZIP archive (duplicate entry "${meta.name}").`);
    out.set(meta.name, extractEntry(buf, meta));
  }
  return out;
}

/** Extract a single named entry, or null when it is not in the archive. */
function readZipEntry(buf, name) {
  const meta = listZipEntries(buf).find((entry) => entry.name === name);
  return meta ? extractEntry(buf, meta) : null;
}

function readZipFile(filePath) {
  return readZip(fs.readFileSync(filePath));
}

function readZipEntryFile(filePath, name) {
  return readZipEntry(fs.readFileSync(filePath), name);
}

module.exports = {
  crc32,
  buildZip,
  writeZipFile,
  readZip,
  readZipFile,
  readZipEntry,
  readZipEntryFile,
  listZipEntries,
};
