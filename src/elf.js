// Reads just enough of an ELF shared object to tell whether its loadable
// segments are aligned for 16 KB memory pages.

const PT_LOAD = 1;
export const PAGE_16K = 16384;

const MACHINES = {
  3: 'x86',
  40: 'armeabi-v7a',
  62: 'x86_64',
  183: 'arm64-v8a',
};

/**
 * Inspect an ELF file.
 * @param {Buffer} buf  The whole file, or at least its header and program headers.
 * @returns {{bits: 32|64, machine: string|null, loadAligns: number[], minLoadAlign: number|null}}
 */
export function inspectElf(buf) {
  if (buf.length < 52 || buf.readUInt32BE(0) !== 0x7f454c46) {
    throw new Error('Not an ELF file');
  }
  const elfClass = buf[4]; // 1 = 32-bit, 2 = 64-bit
  const littleEndian = buf[5] === 1;
  if (elfClass !== 1 && elfClass !== 2) throw new Error('Unknown ELF class');
  const is64 = elfClass === 2;

  const u16 = (o) => (littleEndian ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (littleEndian ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const u64 = (o) => {
    const v = littleEndian ? buf.readBigUInt64LE(o) : buf.readBigUInt64BE(o);
    return v > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(v);
  };

  const machine = MACHINES[u16(18)] ?? null;
  const phoff = is64 ? u64(32) : u32(28);
  const phentsize = is64 ? u16(54) : u16(42);
  const phnum = is64 ? u16(56) : u16(44);

  const loadAligns = [];
  for (let i = 0; i < phnum; i++) {
    const base = phoff + i * phentsize;
    if (base + phentsize > buf.length) throw new Error('Truncated ELF program headers');
    if (u32(base) !== PT_LOAD) continue;
    loadAligns.push(is64 ? u64(base + 48) : u32(base + 28));
  }

  return {
    bits: is64 ? 64 : 32,
    machine,
    loadAligns,
    minLoadAlign: loadAligns.length ? Math.min(...loadAligns) : null,
  };
}

/** True when every PT_LOAD segment allows 16 KB pages. */
export function isAligned16k(info) {
  return info.minLoadAlign !== null && info.minLoadAlign >= PAGE_16K;
}

export function formatAlign(bytes) {
  if (bytes === null || bytes === undefined) return '-';
  if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024} KB`;
  return `${bytes} B`;
}
