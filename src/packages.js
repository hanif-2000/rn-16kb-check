// Maps native library file names (libfoo.so) to where they come from:
//   - an npm package that ships the library prebuilt (loose .so or inside an .aar),
//   - an npm package that builds it from source (its CMakeLists.txt, or its
//     React Native codegen name),
//   - a Maven artifact in the local Gradle cache, and the npm package whose
//     build.gradle asks for that artifact.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openZip } from './zip.js';

// Libraries that come from React Native itself or the Android NDK rather than
// from a third-party package. (libreact_codegen_<name>.so is NOT core, apart
// from rncore: it is generated for the package whose codegenConfig has that name.)
const CORE = [
  [/^lib(reactnative|jsi|jsinspector|reactnativejni|fabricjni|turbomodulejsijni|react_codegen_rncore|(?!react_codegen_)react_.*|yoga|folly_runtime|glog|glog_init|fbjni|jscexecutor|logger|mapbufferjni|hermestooling|hermesvm|hermes|hermes_executor|jsijniprofiler|rrc_.*|uimanagerjni)\.so$/,
    'react-native (core)', 'core'],
  [/^libc\+\+_shared\.so$/, 'Android NDK C++ runtime (bundled by React Native or a native module)', 'ndk'],
  // Built in the app's own Gradle project from the autolinked modules.
  [/^libappmodules\.so$/, 'your app (autolinked native modules, built by your app with its NDK)', 'app'],
];

const SKIP_DIRS = new Set(['.git', '.cache', '.gradle']);
// Compiled output inside a package. Libraries found only here are still useful
// (most React Native modules build their .so from source), but they rank below
// prebuilt libraries shipped in the package itself.
const BUILD_DIRS = new Set(['build', '.cxx', 'intermediates']);

function coreSource(file) {
  for (const [re, source, kind] of CORE) if (re.test(file)) return { source, kind };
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
 * Every node_modules from the project directory upwards (monorepos hoist packages
 * to the workspace root). The walk stops at the repository root (a directory with
 * .git) and never reaches the home directory, so unrelated trees are not read.
 */
export function findNodeModules(projectDir) {
  const found = [];
  const home = os.homedir();
  let dir = path.resolve(projectDir);
  for (let first = true; ; first = false) {
    if (!first && dir === home) return found;
    const nm = path.join(dir, 'node_modules');
    if (fs.existsSync(nm)) found.push(nm);
    const parent = path.dirname(dir);
    if (parent === dir || fs.existsSync(path.join(dir, '.git'))) return found;
    dir = parent;
  }
}

const unquote = (s) => s.replace(/^"(.*)"$/, '$1');

/**
 * Names of the shared libraries a CMakeLists.txt builds (without lib / .so).
 * Reads add_library(<name> ...), resolving ${VARS} set in the same file; falls
 * back to project(<name>) when no add_library name can be resolved.
 */
export function cmakeLibraryNames(text) {
  const src = text.replace(/#.*$/gm, '');
  const vars = new Map();
  for (const m of src.matchAll(/\bset\s*\(\s*([A-Za-z0-9_]+)\s+("[^"]*"|[^\s)]+)/gi)) {
    if (!vars.has(m[1])) vars.set(m[1], unquote(m[2]));
  }
  const project = /\bproject\s*\(\s*("[^"]*"|[^\s)]+)/i.exec(src);
  if (project) {
    vars.set('PROJECT_NAME', unquote(project[1]));
    vars.set('CMAKE_PROJECT_NAME', unquote(project[1]));
  }
  const resolve = (s, depth = 0) =>
    s.replace(/\$\{([^}]+)\}/g, (_, v) => (vars.has(v) && depth < 5 ? resolve(vars.get(v), depth + 1) : '\0'));
  const valid = (n) => /^[A-Za-z0-9_.+-]+$/.test(n);

  const names = new Set();
  for (const m of src.matchAll(/\badd_library\s*\(\s*("[^"]*"|[^\s)]+)([^)]*)/gi)) {
    // The library type is the token right after the name, and CMake keywords are upper-case only:
    // `add_library(foo SHARED static.cpp)` builds a .so, whatever its sources are called.
    // (`add_library(foo SHARED IMPORTED)` is a prebuilt one: IMPORTED follows the type.)
    const [type = '', second = ''] = m[2].trim().split(/\s+/);
    if (/^(STATIC|INTERFACE|OBJECT|IMPORTED|ALIAS)$/.test(type) || second === 'IMPORTED') continue; // not a .so this package builds
    const name = resolve(unquote(m[1]));
    if (valid(name)) names.add(name);
  }
  if (names.size === 0 && project) {
    const name = resolve(unquote(project[1]));
    if (valid(name)) names.add(name);
  }
  return [...names];
}

// "group:artifact" or "group:artifact:version" string literals in a Gradle file.
const GRADLE_COORDINATE = /['"]([A-Za-z0-9_.-]+\.[A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+)(?::[^'"\s]*)?['"]/g;

/**
 * Index a project's node_modules (and those of its parent directories).
 * @param {string} projectDir
 * @returns {{shipped: Map, source: Map, built: Map, gradle: Map, roots: string[]}}
 *   shipped / source / built: `libfoo.so` -> Set of `package@version`
 *   gradle: `group:artifact` -> Set of `package@version` whose build.gradle names it
 */
export function buildPackageIndex(projectDir) {
  const shipped = new Map();
  const source = new Map();
  const built = new Map();
  const gradle = new Map();
  const roots = findNodeModules(projectDir);

  const add = (target, key, pkg) => {
    if (!pkg) return;
    if (!target.has(key)) target.set(key, new Set());
    target.get(key).add(pkg);
  };
  const readText = (file) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return '';
    }
  };

  // Linked packages (yarn / npm / pnpm workspaces, `npm link`, `link:`) are symlinks in node_modules
  // to folders outside it. Each such folder is read once; links that stay inside a node_modules
  // (pnpm's .pnpm store) are skipped, because the real copies there are read anyway.
  const linked = new Set();
  const linkTarget = (full, root) => {
    try {
      const real = fs.realpathSync(full);
      if (!fs.statSync(real).isDirectory() || linked.has(real)) return null;
      const rootReal = fs.realpathSync(root);
      if (real === rootReal || real.startsWith(rootReal + path.sep)) return null;
      linked.add(real);
      return real;
    } catch {
      return null; // dangling link
    }
  };

  for (const nodeModules of roots) {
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
        const full = path.join(dir, d.name);
        if (d.isSymbolicLink()) {
          // Only a package link: node_modules/<name> or node_modules/@scope/<name>.
          const parent = path.basename(dir);
          const isPackageSlot = parent === 'node_modules' || (parent.startsWith('@') && path.basename(path.dirname(dir)) === 'node_modules');
          if (isPackageSlot && linkTarget(full, nodeModules)) stack.push({ dir: full, inBuild: false });
          continue;
        }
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
                if (e.name.endsWith('.so')) add(target, e.name.split(/[\\/]/).pop(), pkg);
              }
              zip.close();
            } catch {
              // not a readable archive; skip
            }
          } else if (inBuild) {
            // generated files below say nothing about who owns a library
          } else if (d.name === 'CMakeLists.txt') {
            const pkg = nearestPackage(full, nodeModules);
            for (const name of cmakeLibraryNames(readText(full))) add(source, `lib${name}.so`, pkg);
          } else if (d.name === 'build.gradle' || d.name === 'build.gradle.kts') {
            const pkg = nearestPackage(full, nodeModules);
            for (const m of readText(full).matchAll(GRADLE_COORDINATE)) add(gradle, `${m[1]}:${m[2]}`, pkg);
          } else if (d.name === 'package.json') {
            // React Native codegen builds libreact_codegen_<codegenConfig.name>.so for the package.
            try {
              const { name, version, codegenConfig } = JSON.parse(readText(full));
              const specs = [codegenConfig?.name, ...(codegenConfig?.libraries ?? []).map((l) => l?.name)];
              for (const spec of specs) {
                if (name && typeof spec === 'string') add(source, `libreact_codegen_${spec}.so`, version ? `${name}@${version}` : name);
              }
            } catch {
              // not JSON; skip
            }
          }
        }
      }
    }
  }
  return { shipped, source, built, gradle, roots };
}

/**
 * Index the native libraries inside the AARs of a Gradle cache:
 * `libfoo.so` -> Set of `group:artifact`. Returns an empty map when there is no cache.
 * @param {string} [gradleHome]  default: $GRADLE_USER_HOME or ~/.gradle
 */
export function buildMavenIndex(gradleHome = process.env.GRADLE_USER_HOME || path.join(os.homedir(), '.gradle')) {
  const libs = new Map();
  const base = path.join(gradleHome, 'caches', 'modules-2', 'files-2.1');
  const list = (dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return [];
    }
  };
  for (const group of list(base)) {
    for (const artifact of list(path.join(base, group))) {
      for (const version of list(path.join(base, group, artifact))) {
        for (const hash of list(path.join(base, group, artifact, version))) {
          const dir = path.join(base, group, artifact, version, hash);
          let files = [];
          try {
            files = fs.readdirSync(dir).filter((f) => f.endsWith('.aar'));
          } catch {
            // unreadable; skip
          }
          for (const f of files) {
            try {
              const zip = openZip(path.join(dir, f));
              for (const e of zip.entries) {
                if (!e.name.endsWith('.so')) continue;
                const lib = e.name.split(/[\\/]/).pop();
                if (!libs.has(lib)) libs.set(lib, new Set());
                libs.get(lib).add(`${group}:${artifact}`);
              }
              zip.close();
            } catch {
              // not a readable archive; skip
            }
          }
        }
      }
    }
  }
  return libs;
}

const sorted = (set) => [...set].sort();

/**
 * Where a library comes from.
 * @returns {{source: string|null, kind: 'core'|'ndk'|'app'|'npm'|'maven'|null, packages: string[], maven?: string[]}}
 *   packages: the npm packages to upgrade (for 'maven', the ones whose build.gradle asks for the artifact).
 */
export function describeSource(libName, index) {
  // React Native's own libraries are copied into many packages' build folders,
  // so name them as core first.
  const core = coreSource(libName);
  if (core) return { source: core.source, kind: core.kind, packages: [] };

  // Prebuilt in a package, then built from that package's sources, then found
  // only in build output (which also holds copies of other packages' libraries).
  for (const map of [index.shipped, index.source, index.built]) {
    const pkgs = map?.get(libName);
    if (pkgs && pkgs.size) return { source: sorted(pkgs).join(', '), kind: 'npm', packages: sorted(pkgs) };
  }

  const coords = index.maven?.get(libName);
  if (coords && coords.size) {
    const maven = sorted(coords);
    const users = new Set();
    for (const c of maven) for (const p of index.gradle?.get(c) ?? []) users.add(p);
    const packages = sorted(users);
    const label = `${maven.join(', ')} (Maven)`;
    return { source: packages.length ? `${label}, used by ${packages.join(', ')}` : label, kind: 'maven', packages, maven };
  }
  // Codegen output whose package could not be found: still not a Maven dependency.
  if (/^libreact_codegen_.+\.so$/.test(libName)) {
    return { source: 'React Native codegen for one of your native modules (built by your app with its NDK)', kind: 'app', packages: [] };
  }
  return { source: null, kind: null, packages: [] };
}

/** Best guess at where a library came from, as text. */
export function sourceFor(libName, index) {
  return describeSource(libName, index).source;
}

export function isCoreLibrary(libName) {
  return coreSource(libName) !== null;
}
