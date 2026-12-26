// Minimal, dependency-free ZIP reader.
// Reads the central directory of APK / AAB / AAR files and extracts single
// entries on demand, so large archives never have to be loaded into memory.

import fs from 'node:fs';
import zlib from 'node:zlib';

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

function readAt(fd, position, length) {
  const buf = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const n = fs.readSync(fd, buf, read, length - read, position + read);
    if (n === 0) break;
    read += n;
  }
  return read === length ? buf : buf.subarray(0, read);
}

function u64(buf, offset) {
  const value = buf.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ZIP offset too large');
  return Number(value);
}

/**
 * Open a ZIP archive from a file path or an in-memory Buffer.
 * @param {string|Buffer} source
 */
export function openZip(source) {
  const isBuffer = Buffer.isBuffer(source);
  const fd = isBuffer ? null : fs.openSync(source, 'r');
  try {
    return readZip(source, isBuffer, fd);
  } catch (err) {
    if (fd !== null) fs.closeSync(fd); // a broken archive must not leave the file open
    // Reads past the end of a damaged archive surface as RangeErrors from Buffer; say what is wrong instead.
    if (err instanceof RangeError) throw new Error('Corrupt ZIP archive (its directory points outside the file)');
    throw err;
  }
}

function readZip(source, isBuffer, fd) {
  const size = isBuffer ? source.length : fs.fstatSync(fd).size;
  const read = (pos, len) =>
    isBuffer ? source.subarray(pos, Math.min(pos + len, size)) : readAt(fd, pos, len);

  // The End Of Central Directory record sits in the last 22..(22 + 65535) bytes.
  const tailLen = Math.min(size, 22 + 0xffff);
  const tail = read(size - tailLen, tailLen);
  let eocd = -1;
  // The real record's comment runs exactly to the end of the file; the same four bytes inside
  // an archive comment do not. Fall back to the last signature if none fits (a truncated comment).
  let fallback = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== SIG_EOCD) continue;
    if (i + 22 + tail.readUInt16LE(i + 20) === tail.length) { eocd = i; break; }
    if (fallback < 0) fallback = i;
  }
  if (eocd < 0) eocd = fallback;
  if (eocd < 0) throw new Error('Not a ZIP archive (no end-of-central-directory record)');

  let count = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);

  // ZIP64: very large AABs may need the 64-bit directory.
  const locatorPos = eocd - 20;
  if (locatorPos >= 0 && tail.readUInt32LE(locatorPos) === SIG_ZIP64_LOCATOR) {
    const zip64EocdOffset = u64(tail, locatorPos + 8);
    const rec = read(zip64EocdOffset, 56);
    if (rec.readUInt32LE(0) === SIG_ZIP64_EOCD) {
      count = u64(rec, 32);
      cdSize = u64(rec, 40);
      cdOffset = u64(rec, 48);
    }
  }

  const cd = read(cdOffset, cdSize);
  const entries = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (cd.readUInt32LE(p) !== SIG_CENTRAL) throw new Error('Corrupt ZIP central directory');
    const method = cd.readUInt16LE(p + 10);
    let compressedSize = cd.readUInt32LE(p + 20);
    let uncompressedSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    let localHeaderOffset = cd.readUInt32LE(p + 42);
    const name = cd.toString('utf8', p + 46, p + 46 + nameLen);

    // ZIP64 extended information extra field.
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = cd.readUInt16LE(e);
      const len = cd.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (uncompressedSize === 0xffffffff) { uncompressedSize = u64(cd, q); q += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = u64(cd, q); q += 8; }
        if (localHeaderOffset === 0xffffffff) { localHeaderOffset = u64(cd, q); q += 8; }
      }
      e += 4 + len;
    }

    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }

  /** Offset of the entry's data inside the archive (needed for zip alignment). */
  function dataOffset(entry) {
    if (entry._dataOffset !== undefined) return entry._dataOffset;
    const lh = read(entry.localHeaderOffset, 30);
    if (lh.length < 30 || lh.readUInt32LE(0) !== SIG_LOCAL) throw new Error(`Corrupt local header for ${entry.name}`);
    entry._dataOffset = entry.localHeaderOffset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
    return entry._dataOffset;
  }

  /** Return the uncompressed bytes of an entry. */
  function extract(entry) {
    const raw = read(dataOffset(entry), entry.compressedSize);
    if (entry.method === 0) return Buffer.from(raw);
    if (entry.method === 8) return zlib.inflateRawSync(raw);
    throw new Error(`Unsupported compression method ${entry.method} for ${entry.name}`);
  }

  function close() {
    if (fd !== null) fs.closeSync(fd);
  }

  return { entries, dataOffset, extract, close };
}
