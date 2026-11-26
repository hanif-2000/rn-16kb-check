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
