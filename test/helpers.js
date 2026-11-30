// Builders for synthetic ELF and ZIP files used in tests.
import zlib from 'node:zlib';

/** Minimal little-endian ELF with the given PT_LOAD alignments. */
export function makeElf({ bits = 64, machine = 183, aligns = [16384, 16384] } = {}) {
  const is64 = bits === 64;
  const ehsize = is64 ? 64 : 52;
  const phentsize = is64 ? 56 : 32;
  const phdrs = [...aligns.map((a) => ({ type: 1, align: a })), { type: 2, align: 8 }]; // PT_LOAD..., PT_DYNAMIC
  const buf = Buffer.alloc(ehsize + phentsize * phdrs.length);
  buf.writeUInt32BE(0x7f454c46, 0);
  buf[4] = is64 ? 2 : 1;
  buf[5] = 1; // little endian
  buf[6] = 1;
  buf.writeUInt16LE(3, 16); // ET_DYN
  buf.writeUInt16LE(machine, 18);
  if (is64) {
    buf.writeBigUInt64LE(BigInt(ehsize), 32); // e_phoff
    buf.writeUInt16LE(ehsize, 52);
    buf.writeUInt16LE(phentsize, 54);
    buf.writeUInt16LE(phdrs.length, 56);
  } else {
    buf.writeUInt32LE(ehsize, 28);
    buf.writeUInt16LE(ehsize, 40);
    buf.writeUInt16LE(phentsize, 42);
    buf.writeUInt16LE(phdrs.length, 44);
  }
  phdrs.forEach((ph, i) => {
    const o = ehsize + i * phentsize;
    buf.writeUInt32LE(ph.type, o);
    if (is64) buf.writeBigUInt64LE(BigInt(ph.align), o + 48);
    else buf.writeUInt32LE(ph.align, o + 28);
  });
  return buf;
}

/**
 * Minimal ZIP writer.
 * entries: [{ name, data, compress?: boolean, alignTo?: number }]
 * alignTo pads the local header's extra field so stored data starts on that boundary.
 */
export function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const method = e.compress ? 8 : 0;
    const body = e.compress ? zlib.deflateRawSync(e.data) : e.data;
    let extraLen = 0;
    if (e.alignTo) {
      const start = offset + 30 + name.length;
      extraLen = (e.alignTo - (start % e.alignTo)) % e.alignTo;
    }
    if (e.misalignBy) extraLen += e.misalignBy;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(extraLen, 28);
    const local = Buffer.concat([lh, name, Buffer.alloc(extraLen), body]);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, name]));
    locals.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

/**
 * Minimal binary AndroidManifest.xml (AXML) with <manifest package="...">.
 * utf8: string pool encoding; typedOnly: store the value only as a typed string.
 */
export function makeAxml({ pkg = 'com.example.app', utf8 = true, typedOnly = false } = {}) {
  const strings = ['manifest', 'package', pkg];
  const encoded = strings.map((s) => {
    if (utf8) {
      const bytes = Buffer.from(s, 'utf8');
      return Buffer.concat([Buffer.from([s.length, bytes.length]), bytes, Buffer.from([0])]);
    }
    const len = Buffer.alloc(2);
    len.writeUInt16LE(s.length);
    return Buffer.concat([len, Buffer.from(s, 'utf16le'), Buffer.alloc(2)]);
  });
  const offsets = Buffer.alloc(strings.length * 4);
  let o = 0;
  encoded.forEach((e, i) => { offsets.writeUInt32LE(o, i * 4); o += e.length; });
  let data = Buffer.concat(encoded);
  if (data.length % 4) data = Buffer.concat([data, Buffer.alloc(4 - (data.length % 4))]);

  const spHeader = Buffer.alloc(0x1c);
  spHeader.writeUInt16LE(0x0001, 0);
  spHeader.writeUInt16LE(0x1c, 2);
  spHeader.writeUInt32LE(0x1c + offsets.length + data.length, 4);
  spHeader.writeUInt32LE(strings.length, 8);
  spHeader.writeUInt32LE(utf8 ? 0x100 : 0, 16);
  spHeader.writeUInt32LE(0x1c + offsets.length, 20);
  const pool = Buffer.concat([spHeader, offsets, data]);

  const el = Buffer.alloc(0x10 + 0x14 + 0x14);
  el.writeUInt16LE(0x0102, 0);
  el.writeUInt16LE(0x10, 2);
  el.writeUInt32LE(el.length, 4);
  el.writeUInt32LE(1, 8);
  el.writeUInt32LE(0xffffffff, 12);
  el.writeUInt32LE(0xffffffff, 16); // ns
  el.writeUInt32LE(0, 20); // name = "manifest"
  el.writeUInt16LE(0x14, 24);
  el.writeUInt16LE(0x14, 26);
  el.writeUInt16LE(1, 28);
  const a = 0x10 + 0x14;
  el.writeUInt32LE(0xffffffff, a);
  el.writeUInt32LE(1, a + 4); // "package"
  el.writeUInt32LE(typedOnly ? 0xffffffff : 2, a + 8);
  el.writeUInt16LE(8, a + 12);
  el[a + 15] = 0x03; // TYPE_STRING
  el.writeUInt32LE(2, a + 16);

  const header = Buffer.alloc(8);
  header.writeUInt16LE(0x0003, 0);
  header.writeUInt16LE(8, 2);
  header.writeUInt32LE(8 + pool.length + el.length, 4);
  return Buffer.concat([header, pool, el]);
}

/**
 * 64-bit little-endian ELF with explicit program headers.
 * segments: [{ type?: 'load'|'relro', vaddr, memsz, align?, flags? }]
 */
export function makeElfSegments(segments, { machine = 183 } = {}) {
  const buf = Buffer.alloc(64 + 56 * segments.length);
  buf.writeUInt32BE(0x7f454c46, 0);
  buf[4] = 2;
  buf[5] = 1;
  buf[6] = 1;
  buf.writeUInt16LE(3, 16);
  buf.writeUInt16LE(machine, 18);
  buf.writeBigUInt64LE(64n, 32);
  buf.writeUInt16LE(64, 52);
  buf.writeUInt16LE(56, 54);
  buf.writeUInt16LE(segments.length, 56);
  segments.forEach((s, i) => {
    const o = 64 + i * 56;
    buf.writeUInt32LE(s.type === 'relro' ? 0x6474e552 : 1, o);
    buf.writeUInt32LE(s.flags ?? 6, o + 4);
    buf.writeBigUInt64LE(BigInt(s.vaddr), o + 16);
    buf.writeBigUInt64LE(BigInt(s.vaddr), o + 24);
    buf.writeBigUInt64LE(BigInt(s.memsz), o + 32);
    buf.writeBigUInt64LE(BigInt(s.memsz), o + 40);
    buf.writeBigUInt64LE(BigInt(s.align ?? (s.type === 'relro' ? 1 : 0x4000)), o + 48);
  });
  return buf;
}

/**
 * BundleConfig.pb as bundletool writes it (bytes checked against `bundletool build-bundle` 1.18.3):
 * BundleConfig{ bundletool{version}, optimizations{ uncompress_native_libraries{ enabled, alignment } } }.
 * alignment: undefined (not stated) | 1 (PAGE_ALIGNMENT_4K) | 2 (PAGE_ALIGNMENT_16K)
 */
export function makeBundleConfig({ alignment, enabled = true } = {}) {
  const msg = (field, body) => Buffer.concat([Buffer.from([(field << 3) | 2, body.length]), body]);
  const varint = (field, value) => Buffer.from([field << 3, value]);
  const version = msg(1, msg(2, Buffer.from('1.18.3')));
  if (alignment === undefined && !enabled) return version;
  const inner = Buffer.concat([enabled ? varint(1, 1) : Buffer.alloc(0), alignment ? varint(2, alignment) : Buffer.alloc(0)]);
  return Buffer.concat([version, msg(2, msg(2, inner))]);
}
