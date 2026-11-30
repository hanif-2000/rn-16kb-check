// Reads the page alignment an Android App Bundle asks for. APKs are generated
// from the bundle later (by bundletool, on Google Play), and BundleConfig.pb
// tells that step how to zip-align uncompressed native libraries. It is what
// `bundletool dump config --bundle=app.aab | grep alignment` prints.
//
// BundleConfig.pb is a protobuf message; the only path read here is
//   BundleConfig.optimizations (2) -> uncompress_native_libraries (2)
//     -> enabled (1, bool), alignment (2, enum)

const ALIGNMENTS = { 0: 'unspecified', 1: '4K', 2: '16K', 3: '64K' };

/** Decode one level of a protobuf message into [{field, wire, value}]. */
function fields(buf) {
  const out = [];
  let p = 0;
  const varint = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (p >= buf.length) throw new Error('Truncated protobuf');
      const b = buf[p++];
      if (shift < 49) result += (b & 0x7f) * 2 ** shift;
      shift += 7;
      if (!(b & 0x80)) return result;
    }
  };
  while (p < buf.length) {
    const key = varint();
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) out.push({ field, wire, value: varint() });
    else if (wire === 1) p += 8;
    else if (wire === 5) p += 4;
    else if (wire === 2) {
      const len = varint();
      if (p + len > buf.length) throw new Error('Truncated protobuf');
      out.push({ field, wire, value: buf.subarray(p, p + len) });
      p += len;
    } else throw new Error(`Unsupported protobuf wire type ${wire}`);
  }
  return out;
}

const sub = (list, field) => list.find((f) => f.field === field && f.wire === 2)?.value;
const num = (list, field) => list.find((f) => f.field === field && f.wire === 0)?.value;

/**
 * @param {Buffer} buf  BundleConfig.pb from the root of an .aab
 * @returns {{pageAlignment: 'unspecified'|'4K'|'16K'|'64K', uncompressNativeLibraries: boolean}}
 */
export function readBundleConfig(buf) {
  const optimizations = sub(fields(buf), 2);
  const uncompress = optimizations ? sub(fields(optimizations), 2) : undefined;
  const inner = uncompress ? fields(uncompress) : [];
  return {
    pageAlignment: ALIGNMENTS[num(inner, 2) ?? 0] ?? 'unspecified',
    uncompressNativeLibraries: (num(inner, 1) ?? 0) !== 0,
  };
}
