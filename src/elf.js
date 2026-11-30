// Reads just enough of an ELF shared object to tell whether its loadable
// segments are aligned for 16 KB memory pages.

const PT_LOAD = 1;
const PT_GNU_RELRO = 0x6474e552;
export const PAGE_16K = 16384;

const MACHINES = {
  3: 'x86',
  40: 'armeabi-v7a',
  62: 'x86_64',
  183: 'arm64-v8a',
  243: 'riscv64',
};

/**
 * Inspect an ELF file.
 * @param {Buffer} buf  The whole file, or at least its header and program headers.
 * @returns {{bits: 32|64, machine: string|null, loadAligns: number[], minLoadAlign: number|null,
 *            loads: {vaddr: number, memsz: number, align: number}[],
 *            relro: {vaddr: number, memsz: number}|null, relroAligned: boolean}}
 */
export function inspectElf(buf) {
  if (buf.length < 52 || buf.readUInt32BE(0) !== 0x7f454c46) {
    throw new Error('Not an ELF file');
  }
  const elfClass = buf[4]; // 1 = 32-bit, 2 = 64-bit
  const littleEndian = buf[5] === 1;
  if (elfClass !== 1 && elfClass !== 2) throw new Error('Unknown ELF class');
  const is64 = elfClass === 2;
  if (is64 && buf.length < 64) throw new Error('Truncated ELF header');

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
  if (phnum > 0 && phentsize < (is64 ? 56 : 32)) throw new Error('Corrupt ELF program header table');

  const loads = [];
  let relro = null;
  for (let i = 0; i < phnum; i++) {
    const base = phoff + i * phentsize;
    if (base + phentsize > buf.length) throw new Error('Truncated ELF program headers');
    const type = u32(base);
    if (type !== PT_LOAD && type !== PT_GNU_RELRO) continue;
    const seg = is64
      ? { vaddr: u64(base + 16), memsz: u64(base + 40), align: u64(base + 48) }
      : { vaddr: u32(base + 8), memsz: u32(base + 20), align: u32(base + 28) };
    if (type === PT_LOAD) loads.push(seg);
    else relro = { vaddr: seg.vaddr, memsz: seg.memsz };
  }
  if (loads.length === 0) throw new Error('ELF file has no loadable (PT_LOAD) segments');

  const loadAligns = loads.map((l) => l.align);
  return {
    bits: is64 ? 64 : 32,
    machine,
    loadAligns,
    minLoadAlign: Math.min(...loadAligns),
    loads,
    relro,
    relroAligned: isRelroAligned16k(loads, relro),
  };
}

/**
 * The RELRO rule from Android's guide, "Check the RELRO security flag"
 * (https://developer.android.com/guide/practices/page-sizes, read 2026-11-30).
 * A library is 16 KB compliant with respect to RELRO if ANY of these holds:
 *   1. it has no GNU_RELRO segment;
 *   2. the GNU_RELRO end address is 16 KB aligned: (VirtAddr + MemSiz) % 0x4000 == 0;
 *   3. no writable data follows GNU_RELRO in the same LOAD segment, i.e. GNU_RELRO
 *      covers the whole remainder of the LOAD segment that contains it.
 * Otherwise, on a 16 KB device the linker makes the whole page holding the end of
 * RELRO read-only, the writable data sharing that page with it becomes read-only
 * too, and the app crashes with SIGSEGV on the first write.
 *
 * For (3) the guide writes `LOAD end == RELRO end`. Linkers often round the RELRO
 * size up past the end of its LOAD segment; that still leaves nothing writable
 * after it in that segment, so `LOAD end <= RELRO end` is accepted as well.
 */
export function isRelroAligned16k(loads, relro) {
  if (!relro) return true;
  const end = relro.vaddr + relro.memsz;
  if (end % PAGE_16K === 0) return true;
  const container = loads.find((l) => l.vaddr <= relro.vaddr && relro.vaddr < l.vaddr + l.memsz);
  if (!container) return true; // RELRO outside every LOAD: nothing mapped next to it
  return container.vaddr + container.memsz <= end;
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
