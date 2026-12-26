// Finds every native library in an APK, AAB, AAR, single .so or directory,
// and checks its 16 KB alignment.

import fs from 'node:fs';
import path from 'node:path';
import { openZip } from './zip.js';
import { inspectElf, isAligned16k, PAGE_16K } from './elf.js';
import { readBundleConfig } from './bundle.js';

const ABIS = ['arm64-v8a', 'x86_64', 'armeabi-v7a', 'x86', 'armeabi', 'mips', 'mips64', 'riscv64'];
const ABIS_64 = new Set(['arm64-v8a', 'x86_64']);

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
  if (info.bits === 32) {
    // A 32-bit file in a 64-bit ABI folder can't be loaded by a 64-bit process,
    // so it is a broken build, not a library that is exempt.
    if (ABIS_64.has(base.abi)) return { ...result, status: 'fail', abiMismatch: true };
    // Google Play's 16 KB requirement applies to 64-bit native code.
    return { ...result, status: 'skipped', reason: '32-bit (not required)' };
  }
  result.relroAligned = info.relroAligned;
  const zipOk = result.zipAligned !== false;
  return { ...result, status: result.elfAligned && result.relroAligned && zipOk ? 'ok' : 'fail' };
}

const kindOf = (name) => name.split('.').pop().toLowerCase();

// Archives that can hold native libraries.
const ARCHIVE = /\.(apk|aab|aar|apks|zip)$/i;
// Containers whose libraries live in nested packages: bundletool's .apks holds
// split / universal APKs, and a .zip (a CI artifact, a folder of build outputs)
// may hold any of them, including another container. Archives nested in an APK,
// AAB or AAR (e.g. under assets/) are never loaded by the system, so they are
// not scanned.
const NESTED = { apks: /\.apk$/i, zip: ARCHIVE };
const MAX_DEPTH = 4;

// File name of a zip entry. Archives written on Windows by some tools use "\\" between folders.
const entryBase = (name) => name.split(/[\\/]/).pop();

// `label` is how this archive is named in the report ('' for the input itself); it tells
// bundles apart when a .zip or a folder holds several .aab files.
function scanArchive(source, kind, depth = 0, bundles = [], label = '') {
  const zip = openZip(source);
  const results = [];
  try {
    for (const entry of zip.entries) {
      if (entry.name.endsWith('/')) continue;

      // An archive inside the archive (e.g. splits/base-arm64_v8a.apk in an .apks).
      if (NESTED[kind]?.test(entry.name)) {
        const fail = (message) => results.push({ file: entryBase(entry.name), path: entry.name, abi: null, status: 'error', error: message });
        if (depth >= MAX_DEPTH) { fail('Archives nested too deeply to scan'); continue; }
        try {
          for (const r of scanArchive(zip.extract(entry), kindOf(entry.name), depth + 1, bundles, label ? `${label}!/${entry.name}` : entry.name)) {
            results.push({ ...r, path: `${entry.name}!/${r.path}` });
          }
        } catch (err) {
          fail(err.message);
        }
        continue;
      }
      if (kind === 'aab' && entry.name === 'BundleConfig.pb') {
        try {
          bundles.push({ ...readBundleConfig(zip.extract(entry)), ...(label ? { path: label } : {}) });
        } catch {
          // unreadable config: zip alignment of the bundle stays unknown
        }
        continue;
      }
      if (!entry.name.endsWith('.so')) continue;

      const base = {
        file: entryBase(entry.name),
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

const toPosix = (p) => (path.sep === '\\' ? p.split(path.sep).join('/') : p);

// The bundle that decides the result: one that asks for 4 KB alignment if there is any, else the first.
const pickBundle = (bundles) => bundles.find((b) => b.pageAlignment === '4K') ?? bundles[0];

function scanDirectory(dir, bundles) {
  const results = [];
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let dirents;
    try {
      dirents = fs.readdirSync(d, { withFileTypes: true });
    } catch (err) {
      if (d === dir) throw err; // the input itself: a usage error
      // One unreadable folder must not hide the libraries around it.
      results.push({ file: path.basename(d), path: toPosix(path.relative(dir, d)), abi: null, status: 'error', error: err.message });
      continue;
    }
    for (const ent of dirents) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === '.git') continue;
        stack.push(full);
      } else if (ent.isFile()) {
        const rel = toPosix(path.relative(dir, full)); // "/" on every OS, so --ignore patterns are portable
        if (ent.name.endsWith('.so')) {
          const base = { file: ent.name, path: rel, abi: abiFromPath(rel) };
          let buf;
          try {
            buf = fs.readFileSync(full);
          } catch (err) {
            results.push({ ...base, status: 'error', error: err.message });
            continue;
          }
          results.push(evaluate(base, buf));
        } else if (ARCHIVE.test(ent.name)) {
          // One unreadable archive must not hide the libraries around it.
          try {
            for (const r of scanArchive(full, kindOf(ent.name), 0, bundles, rel)) {
              results.push({ ...r, path: `${rel}!/${r.path}` });
            }
          } catch (err) {
            results.push({ file: ent.name, path: rel, abi: null, status: 'error', error: err.message });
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
 * @returns {{kind: string, libraries: object[], bundle?: object}}
 *   bundle: the zip alignment an .aab's BundleConfig.pb asks for. For a .zip or a directory
 *   holding .aab files it is the one asking for 4 KB if any does (with its `path`), else the first.
 */
export function scan(input) {
  const stat = fs.statSync(input);
  const bundles = [];
  if (stat.isDirectory()) {
    const libraries = scanDirectory(input, bundles);
    return bundles.length ? { kind: 'directory', libraries, bundle: pickBundle(bundles) } : { kind: 'directory', libraries };
  }

  const ext = path.extname(input).toLowerCase().slice(1);
  if (ext === 'so') {
    return {
      kind: 'so',
      libraries: [evaluate({ file: path.basename(input), path: input, abi: abiFromPath(input) }, fs.readFileSync(input))],
    };
  }
  if (['apk', 'aab', 'aar', 'zip', 'apks'].includes(ext)) {
    const libraries = scanArchive(input, ext, 0, bundles);
    return bundles.length ? { kind: ext, libraries, bundle: pickBundle(bundles) } : { kind: ext, libraries };
  }
  throw new Error(`Unsupported input: ${input} (expected .apk, .aab, .apks, .aar, .zip, .so or a directory)`);
}
