// Maps native library file names (libfoo.so) to the npm package that ships
// them, by scanning node_modules for loose .so files and prebuilt .aar files.

import fs from 'node:fs';
import path from 'node:path';
import { openZip } from './zip.js';

// Libraries that come from React Native itself or the Android NDK rather than
// from a third-party package.
const CORE = [
  [/^lib(reactnative|jsi|jsinspector|reactnativejni|fabricjni|turbomodulejsijni|react_.*|yoga|folly_runtime|glog|glog_init|fbjni|jscexecutor|logger|mapbufferjni|react_newarchdefaults|hermestooling|hermesvm|hermes|hermes_executor|jsijniprofiler|react_codegen_.*|rrc_.*|uimanagerjni|appmodules)\.so$/,
    'react-native (core)'],
  [/^libc\+\+_shared\.so$/, 'Android NDK C++ runtime (bundled by React Native or a native module)'],
];

const SKIP_DIRS = new Set(['.git', '.cache', '.gradle']);
// Compiled output inside a package. Libraries found only here are still useful
// (most React Native modules build their .so from source), but they rank below
// prebuilt libraries shipped in the package itself.
const BUILD_DIRS = new Set(['build', '.cxx', 'intermediates']);

function coreSource(file) {
  for (const [re, label] of CORE) if (re.test(file)) return label;
  return null;
}

function nearestPackage(filePath, root) {
  let dir = path.dirname(filePath);
  while (dir.startsWith(root) && dir !== root) {
    const pj = path.join(dir, 'package.json');
    if (fs.existsSync(pj)) {
      try {
        const { name, version } = JSON.parse(fs.readFileSync(pj, 'utf8'));
        if (name) return version ? `${name}@${version}` : name;
      } catch {
        // ignore unreadable package.json and keep walking up
      }
    }
    dir = path.dirname(dir);
  }
  return null;
}

/**
 * Build a map of `libfoo.so` -> Set of `package@version` from a project's node_modules.
 * @param {string} projectDir
 */
export function buildPackageIndex(projectDir) {
  const shipped = new Map();
  const built = new Map();
  const nodeModules = path.join(projectDir, 'node_modules');
  if (!fs.existsSync(nodeModules)) return { shipped, built };

  const add = (target, lib, pkg) => {
    if (!pkg) return;
    if (!target.has(lib)) target.set(lib, new Set());
    target.get(lib).add(pkg);
  };

  const stack = [{ dir: nodeModules, inBuild: false }];
  while (stack.length) {
    const { dir, inBuild } = stack.pop();
    let dirents;
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      if (d.isSymbolicLink()) continue; // avoid loops (pnpm keeps real copies in .pnpm)
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (SKIP_DIRS.has(d.name)) continue;
        // A nested node_modules starts a fresh package context.
        stack.push({ dir: full, inBuild: d.name === 'node_modules' ? false : inBuild || BUILD_DIRS.has(d.name) });
      } else if (d.isFile()) {
        const target = inBuild ? built : shipped;
        if (d.name.endsWith('.so')) {
          add(target, d.name, nearestPackage(full, nodeModules));
        } else if (d.name.endsWith('.aar')) {
          const pkg = nearestPackage(full, nodeModules);
          try {
            const zip = openZip(full);
            for (const e of zip.entries) {
              if (e.name.endsWith('.so')) add(target, path.posix.basename(e.name), pkg);
            }
            zip.close();
          } catch {
            // not a readable archive; skip
          }
        }
      }
    }
  }
  return { shipped, built };
}

/** Best guess at where a library came from. */
export function sourceFor(libName, index) {
  // React Native's own libraries are copied into many packages' build folders,
  // so name them as core first.
  const core = coreSource(libName);
  if (core) return core;
  for (const map of [index.shipped, index.built]) {
    const pkgs = map?.get(libName);
    if (pkgs && pkgs.size) return [...pkgs].join(', ');
  }
  return null;
}

export function isCoreLibrary(libName) {
  return coreSource(libName) !== null;
}
