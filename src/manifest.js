// Reads the package name out of an APK's binary AndroidManifest.xml (AXML),
// so `--boot` can launch the app without needing aapt2 or an explicit --package.

const RES_XML_TYPE = 0x0003;
const RES_STRING_POOL_TYPE = 0x0001;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const UTF8_FLAG = 0x100;
const TYPE_STRING = 0x03;
const NO_INDEX = 0xffffffff;

function readStringPool(buf, start) {
  const headerSize = buf.readUInt16LE(start + 2);
  const count = buf.readUInt32LE(start + 8);
  const flags = buf.readUInt32LE(start + 16);
  const stringsStart = buf.readUInt32LE(start + 20);
  const utf8 = (flags & UTF8_FLAG) !== 0;
  const offsets = start + headerSize;
  const base = start + stringsStart;

  return (index) => {
    if (index === NO_INDEX || index >= count) return null;
    let p = base + buf.readUInt32LE(offsets + index * 4);
    if (utf8) {
      // char count, then byte count; each is 1 byte, or 2 when the high bit is set
      p += buf[p] & 0x80 ? 2 : 1;
      let len = buf[p];
      if (len & 0x80) { len = ((len & 0x7f) << 8) | buf[p + 1]; p += 2; } else p += 1;
      return buf.toString('utf8', p, p + len);
    }
    let len = buf.readUInt16LE(p);
    if (len & 0x8000) { len = ((len & 0x7fff) << 16) | buf.readUInt16LE(p + 2); p += 4; } else p += 2;
    return buf.toString('utf16le', p, p + len * 2);
  };
}

/**
 * Return the `package` attribute of the <manifest> element, or null.
 * @param {Buffer} buf  The binary AndroidManifest.xml from an APK.
 */
export function readPackageName(buf) {
  if (buf.length < 8 || buf.readUInt16LE(0) !== RES_XML_TYPE) {
    throw new Error('Not a binary AndroidManifest.xml');
  }
  let str = null;
  let p = buf.readUInt16LE(2);
  while (p + 8 <= buf.length) {
    const type = buf.readUInt16LE(p);
    const headerSize = buf.readUInt16LE(p + 2);
    const size = buf.readUInt32LE(p + 4);
    if (size < 8 || p + size > buf.length) break;

    if (type === RES_STRING_POOL_TYPE && !str) {
      str = readStringPool(buf, p);
    } else if (type === RES_XML_START_ELEMENT_TYPE && str) {
      const ext = p + headerSize;
      if (str(buf.readUInt32LE(ext + 4)) === 'manifest') {
        const attrStart = buf.readUInt16LE(ext + 8);
        const attrSize = buf.readUInt16LE(ext + 10);
        const attrCount = buf.readUInt16LE(ext + 12);
        for (let i = 0; i < attrCount; i++) {
          const a = ext + attrStart + i * attrSize;
          if (str(buf.readUInt32LE(a + 4)) !== 'package') continue;
          const raw = buf.readUInt32LE(a + 8);
          if (raw !== NO_INDEX) return str(raw);
          if (buf[a + 15] === TYPE_STRING) return str(buf.readUInt32LE(a + 16));
          return null;
        }
        return null;
      }
    }
    p += size;
  }
  return null;
}
