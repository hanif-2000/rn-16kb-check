// Finds every native library in an APK, AAB, AAR, single .so or directory,
// and checks its 16 KB alignment.

import fs from 'node:fs';
import path from 'node:path';
import { openZip } from './zip.js';
import { inspectElf, isAligned16k, PAGE_16K } from './elf.js';

const ABIS = ['arm64-v8a', 'x86_64', 'armeabi-v7a', 'x86', 'armeabi', 'mips', 'mips64'];

function abiFromPath(p) {
  const parts = p.split(/[\\/]/);
  return ABIS.find((a) => parts.includes(a)) ?? null;
}

function evaluate(base, buf) {
  let info;
  try {
    info = inspectElf(buf);
  } catch (err) {
    return { ...base, status: 'error', error: err.message };
  }
  const abi = base.abi ?? info.machine;
  const result = {
    ...base,
    abi,
    bits: info.bits,
    loadAlign: info.minLoadAlign,
    elfAligned: isAligned16k(info),
  };
  // Google Play's 16 KB requirement applies to 64-bit native code.
  if (info.bits === 32) return { ...result, status: 'skipped', reason: '32-bit (not required)' };
  const zipOk = result.zipAligned !== false;
  return { ...result, status: result.elfAligned && zipOk ? 'ok' : 'fail' };
}

function scanArchive(file, kind) {
  const zip = openZip(file);
  const results = [];
  try {
    for (const entry of zip.entries) {
      if (!entry.name.endsWith('.so') || entry.name.endsWith('/')) continue;
      const base = {
        file: path.posix.basename(entry.name),
        path: entry.name,
        abi: abiFromPath(entry.name),
        compressed: entry.method !== 0,
      };
      // In an APK, uncompressed libraries are mapped straight from the archive,
      // so their data must also start on a 16 KB boundary (zip alignment).
      if (kind === 'apk' && entry.method === 0) {
        const offset = zip.dataOffset(entry);
        base.zipAligned = offset % PAGE_16K === 0;
        base.zipOffset = offset;
      }
      let buf;
      try {
        buf = zip.extract(entry);
      } catch (err) {
        results.push({ ...base, status: 'error', error: err.message });
        continue;
      }
      results.push(evaluate(base, buf));
    }
  } finally {
    zip.close();
  }
  return results;
}

function scanDirectory(dir) {
  const results = [];
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === '.git') continue;
        stack.push(full);
      } else if (ent.isFile()) {
        if (ent.name.endsWith('.so')) {
          const rel = path.relative(dir, full);
          results.push(evaluate({ file: ent.name, path: rel, abi: abiFromPath(rel) }, fs.readFileSync(full)));
        } else if (/\.(apk|aab|aar)$/.test(ent.name)) {
          const kind = ent.name.split('.').pop();
          for (const r of scanArchive(full, kind)) {
            results.push({ ...r, path: `${path.relative(dir, full)}!/${r.path}` });
          }
        }
      }
    }
  }
  return results;
}

/**
 * Scan an input path.
 * @param {string} input  .apk, .aab, .aar, .zip, .so, or a directory
 * @returns {{kind: string, libraries: object[]}}
 */
export function scan(input) {
  const stat = fs.statSync(input);
  if (stat.isDirectory()) return { kind: 'directory', libraries: scanDirectory(input) };

  const ext = path.extname(input).toLowerCase().slice(1);
  if (ext === 'so') {
    return {
      kind: 'so',
      libraries: [evaluate({ file: path.basename(input), path: input, abi: abiFromPath(input) }, fs.readFileSync(input))],
    };
  }
  if (['apk', 'aab', 'aar', 'zip', 'apks'].includes(ext)) {
    return { kind: ext, libraries: scanArchive(input, ext) };
  }
  throw new Error(`Unsupported input: ${input} (expected .apk, .aab, .aar, .so or a directory)`);
}
