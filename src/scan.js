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

// Archives that can hold native libraries.
const ARCHIVE = /\.(apk|aab|aar|apks|zip)$/i;
// Containers whose libraries live in nested packages: bundletool's .apks holds
// split / universal APKs, and a .zip may hold build outputs. Archives nested in
// an APK, AAB or AAR (e.g. under assets/) are never loaded by the system, so
// they are not scanned.
const CONTAINERS = new Set(['apks', 'zip']);
const NESTED = /\.(apk|aab|aar)$/i;

function scanArchive(source, kind, depth = 0) {
  const zip = openZip(source);
  const results = [];
  try {
    for (const entry of zip.entries) {
      if (entry.name.endsWith('/')) continue;

      // An archive inside the archive (e.g. splits/base-arm64_v8a.apk in an .apks).
      if (CONTAINERS.has(kind) && depth === 0 && NESTED.test(entry.name)) {
        const innerKind = entry.name.split('.').pop().toLowerCase();
        try {
          for (const r of scanArchive(zip.extract(entry), innerKind, depth + 1)) {
            results.push({ ...r, path: `${entry.name}!/${r.path}` });
          }
        } catch (err) {
          results.push({ file: path.posix.basename(entry.name), path: entry.name, abi: null, status: 'error', error: err.message });
        }
        continue;
      }
      if (!entry.name.endsWith('.so')) continue;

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
        } else if (ARCHIVE.test(ent.name) && !/\.zip$/i.test(ent.name)) {
          const kind = ent.name.split('.').pop().toLowerCase();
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
 * @param {string} input  .apk, .aab, .apks, .aar, .zip, .so, or a directory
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
  throw new Error(`Unsupported input: ${input} (expected .apk, .aab, .apks, .aar, .zip, .so or a directory)`);
}
