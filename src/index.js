// Programmatic API.
import path from 'node:path';
import { scan } from './scan.js';
import { buildPackageIndex } from './packages.js';
import { enrich, summarize, applyIgnore } from './report.js';

export { inspectElf, isAligned16k, isRelroAligned16k, PAGE_16K } from './elf.js';
export { openZip } from './zip.js';
export { readPackageName } from './manifest.js';
export { readBundleConfig } from './bundle.js';
export { bootCheck, BootSetupError, packageNameFromApk } from './boot.js';
export { summarize, markdownReport } from './report.js';

/**
 * Check every native library in an APK, AAB, .apks, AAR, .zip, .so or directory.
 * @param {string} input
 * @param {{project?: string, ignore?: string[], gradleHome?: string|false}} [options]
 *   project:    React Native project root, used to name the npm package behind each library
 *               (its node_modules and those of its parent directories are read).
 *   ignore:     library names or paths to skip (`*` wildcard).
 *   gradleHome: Gradle user home whose cache names the Maven artifact behind libraries that
 *               no npm package ships (default: $GRADLE_USER_HOME or ~/.gradle); false to skip.
 */
export function check16k(input, options = {}) {
  const { kind, libraries, bundle } = scan(input);
  const index = buildPackageIndex(path.resolve(options.project ?? process.cwd()));
  const enriched = applyIgnore(enrich(libraries, index, { gradleHome: options.gradleHome }), options.ignore);
  return { input, kind, summary: summarize(enriched, bundle), libraries: enriched, ...(bundle ? { bundle } : {}) };
}
